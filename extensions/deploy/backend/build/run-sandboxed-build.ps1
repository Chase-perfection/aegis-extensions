<#
Runs an install command then a build command as a restricted local account,
inside a Win32 Job Object that caps active process count and memory and is
killed outright on timeout. No Docker, no WSL2 -- see
docs/superpowers/specs/2026-08-18-deploy-build-sandbox-design.md.

The account's password arrives via the AEGIS_BUILD_ACCOUNT_SECRET
environment variable, never as a command-line argument (which would land in
a process listing) and never written to disk.

The project's own build variables arrive the same way, as a JSON object in
AEGIS_BUILD_ENV_JSON. Both variables are removed from this process before any
child starts, so the environment block a child inherits carries the project's
values and neither of the two Aegis used to deliver them.

To stop a build, the backend ends this script's stdin; it never kills pwsh. A
pwsh killed while Windows starts the process as the account leaves that
process suspended, outside any Job, for good. Whichever way a command ends,
its Job is ended and the script waits until the Job holds no process before
it goes on: what the backend does next in the account's folders is safe only
then. Exit 4 says the Job still held a process 30 s after it was ended.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$WorkspaceDir,
    [Parameter(Mandatory)][string]$AccountName,
    [string]$InstallCmd = '',
    # Optional: a project served by a process may need `npm ci` and no build at
    # all. Invoke-Capped skips an empty command.
    [string]$BuildCmd = '',
    [Parameter(Mandatory)][int]$TimeoutMs,
    # The build account's profile for this build: npm's cache, temp files.
    # Beside the workspace and never inside it, so a site served from `.` does
    # not publish it. Empty for the probe, which runs `exit 0` and needs none.
    [string]$HomeDir = '',
    # Where the install and build output go: a folder only the backend can
    # open (deploy-build\<account>.logs), never the workspace, which the
    # account writes and a site served from `.` would publish.
    [Parameter(Mandatory)][string]$InstallLog,
    [Parameter(Mandatory)][string]$BuildLog
)

$ErrorActionPreference = 'Stop'
# What this script prints is read by Node as UTF-8 and shown in the build
# console. Without these two lines an error arrives wrapped in ANSI colour codes
# and in the console code page, so "Accès refusé" reads "Acc�s refus�".
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
if ($PSStyle) { $PSStyle.OutputRendering = 'PlainText' }

# The password and the project's variables, read once and removed from this
# process before any child starts. See sandbox-common.ps1.
. (Join-Path $PSScriptRoot 'sandbox-common.ps1')
$securePassword = Read-AccountSecret
$buildEnv = Read-ProjectEnv

# --- Job Object wrapper: verified standalone before being embedded here. ---
Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;

namespace AegisBuild {
    [StructLayout(LayoutKind.Sequential)]
    public struct JOBOBJECT_BASIC_ACCOUNTING_INFORMATION {
        public long TotalUserTime;
        public long TotalKernelTime;
        public long ThisPeriodTotalUserTime;
        public long ThisPeriodTotalKernelTime;
        public uint TotalPageFaultCount;
        public uint TotalProcesses;
        public uint ActiveProcesses;
        public uint TotalTerminatedProcesses;
    }

    /// <summary>
    /// Whether the backend has ended this script's stdin, its way of asking for
    /// a stop. Read on a thread of its own: a read of Console.In would block
    /// the script until the end.
    /// </summary>
    public static class StopRequest {
        static Task reader;
        public static void Watch() {
            reader = Task.Run(() => {
                try {
                    var input = Console.OpenStandardInput();
                    var buffer = new byte[256];
                    while (input.Read(buffer, 0, buffer.Length) > 0) { }
                } catch (Exception) { }
            });
        }
        public static bool Asked { get { return reader != null && reader.IsCompleted; } }
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct JOBOBJECT_BASIC_LIMIT_INFORMATION {
        public long PerProcessUserTimeLimit;
        public long PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize;
        public UIntPtr MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass;
        public uint SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct IO_COUNTERS {
        public ulong ReadOperationCount;
        public ulong WriteOperationCount;
        public ulong OtherOperationCount;
        public ulong ReadTransferCount;
        public ulong WriteTransferCount;
        public ulong OtherTransferCount;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION {
        public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
        public IO_COUNTERS IoInfo;
        public UIntPtr ProcessMemoryLimit;
        public UIntPtr JobMemoryLimit;
        public UIntPtr PeakProcessMemoryUsed;
        public UIntPtr PeakJobMemoryUsed;
    }

    public static class JobObject {
        public const int JobObjectExtendedLimitInformation = 9;
        public const uint JOB_OBJECT_LIMIT_ACTIVE_PROCESS = 0x00000008;
        public const uint JOB_OBJECT_LIMIT_PROCESS_MEMORY = 0x00000100;
        public const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern IntPtr CreateJobObject(IntPtr lpJobAttributes, string lpName);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern bool SetInformationJobObject(IntPtr hJob, int JobObjectInfoClass,
            ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION lpJobObjectInfo, uint cbJobObjectInfoLength);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern bool TerminateJobObject(IntPtr hJob, uint uExitCode);

        [DllImport("kernel32.dll", SetLastError = true)]
        static extern bool QueryInformationJobObject(IntPtr hJob, int JobObjectInfoClass,
            out JOBOBJECT_BASIC_ACCOUNTING_INFORMATION lpJobObjectInfo, uint cbJobObjectInfoLength, IntPtr lpReturnLength);

        /// <summary>
        /// Ends every process of the job, then waits until the job holds none.
        /// TerminateJobObject only starts the end. False when a process is
        /// still there after timeoutMs, or the job cannot be read.
        /// </summary>
        public static bool EndAndDrain(IntPtr job, uint exitCode, int timeoutMs) {
            if (job == IntPtr.Zero) return true;
            TerminateJobObject(job, exitCode);
            var clock = Stopwatch.StartNew();
            uint size = (uint)Marshal.SizeOf(typeof(JOBOBJECT_BASIC_ACCOUNTING_INFORMATION));
            while (true) {
                JOBOBJECT_BASIC_ACCOUNTING_INFORMATION info;
                if (!QueryInformationJobObject(job, 1, out info, size, IntPtr.Zero)) return false;
                if (info.ActiveProcesses == 0) return true;
                if (clock.ElapsedMilliseconds >= timeoutMs) return false;
                Thread.Sleep(25);
            }
        }

        public static IntPtr CreateCappedJob(int activeProcessLimit, ulong memoryLimitBytes) {
            IntPtr job = CreateJobObject(IntPtr.Zero, null);
            if (job == IntPtr.Zero) throw new InvalidOperationException("CreateJobObject failed: " + Marshal.GetLastWin32Error());

            var info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
            info.BasicLimitInformation.LimitFlags =
                JOB_OBJECT_LIMIT_ACTIVE_PROCESS | JOB_OBJECT_LIMIT_PROCESS_MEMORY | JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            info.BasicLimitInformation.ActiveProcessLimit = (uint)activeProcessLimit;
            info.ProcessMemoryLimit = (UIntPtr)memoryLimitBytes;

            uint size = (uint)Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
            if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, ref info, size))
                throw new InvalidOperationException("SetInformationJobObject failed: " + Marshal.GetLastWin32Error());

            return job;
        }
    }
}
'@

# The Job Object of the command running now, made by Invoke-Capped: one per
# command. A process started with a token is already in a job of the Secondary
# Logon service when it is put in ours, so ours ends up nested under that job,
# and the next command, in a job of its own from the service, was refused with
# error 5. 64 processes (a package manager's install tree can fork many), 2 GiB
# -- both generous but real caps, so a runaway build cannot take the host down.
$job = $null

# Set when a Job still held a process after it was ended (EndAndDrain).
$script:undrained = $false

# The backend asks for a stop by ending stdin (see the header).
[AegisBuild.StopRequest]::Watch()

# Logon as a batch job, a suspended start and the Job Object before the first
# instruction: see SandboxProcess.cs for why Process.Start could not do this.
Add-Type -Path (Join-Path $PSScriptRoot 'SandboxProcess.cs')

function Start-AsBuildAccount {
    param([string]$CommandLine, [System.Collections.IDictionary]$Environment, [string]$LogFile)
    try {
        return [AegisSandbox.SandboxProcess]::Start($AccountName, $securePassword, $CommandLine, $WorkspaceDir, $Environment, $job, $LogFile)
    } catch {
        $code, $message = Get-Win32Code $_.Exception
        $hint = Get-StartFailureHint -Code $code -AccountName $AccountName -WorkspaceDir $WorkspaceDir
        # Exit 3, not a throw (which exits 1): the launcher reads 3 as "the
        # sandbox is broken, nothing of the project ran", which is what lets the
        # backend take this account out of the pool and retry on another.
        [Console]::Error.WriteLine("could not start the build as $AccountName (Windows error $code, $message): $hint")
        exit 3
    }
}

function Get-BuildEnvironment {
    return Get-SandboxEnvironment -AccountName $AccountName -HomeDir $HomeDir -ProjectEnv $buildEnv
}

function Invoke-Capped {
    param([string]$Command, [string]$LogFile)
    if (-not $Command) { return }

    # The output goes to $LogFile as the process's own handle, not through a
    # redirect. With a home, the account first makes the profile folders the
    # previous command may have deleted (sandbox-common.ps1).
    $commandLine = Format-SandboxCommandLine -Command $Command -WithProfile:([bool]$HomeDir)

    $environment = Get-BuildEnvironment

    if ([AegisBuild.StopRequest]::Asked) { throw "command cancelled before it started: $Command" }
    $script:job = [AegisBuild.JobObject]::CreateCappedJob(64, 2GB)
    $proc = Start-AsBuildAccount -CommandLine $commandLine -Environment $environment -LogFile $LogFile
    try {
        $clock = [System.Diagnostics.Stopwatch]::StartNew()
        while (-not $proc.Wait(200)) {
            if ([AegisBuild.StopRequest]::Asked) { throw "command cancelled: $Command" }
            if ($clock.ElapsedMilliseconds -ge $TimeoutMs) { throw "command timed out after ${TimeoutMs}ms: $Command" }
        }
        if ($proc.ExitCode -ne 0) {
            throw "command exited $($proc.ExitCode): $Command (see $LogFile)"
        }
    } finally {
        $proc.Dispose()
        # What the command left running in the background goes with it, and
        # the next step waits until it has gone.
        if (-not [AegisBuild.JobObject]::EndAndDrain($script:job, 1, 30000)) { $script:undrained = $true }
    }
}

$failure = $null
try {
    Invoke-Capped -Command $InstallCmd -LogFile $InstallLog
    Invoke-Capped -Command $BuildCmd -LogFile $BuildLog
} catch {
    $failure = $_
}
if ($script:undrained) {
    # The build's own error first, so the console still says what failed.
    if ($failure) { [Console]::Error.WriteLine($failure.Exception.Message) }
    [Console]::Error.WriteLine("processes of $AccountName were still running 30 s after their Job was ended: the account is left out of service")
    exit 4
}
if ($failure) { throw $failure }
Write-Output 'OK'
