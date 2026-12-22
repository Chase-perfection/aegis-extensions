# Ends whatever still runs, or would run later, as one restricted account:
# processes, scheduled tasks and BITS transfers. A process can leave the Job
# of its build (WMI starts one outside it), and a task or a transfer starts
# one with no build running.
#
# The name comes in AEGIS_END_ACCOUNT, never on a command line. The last line
# printed is `left <processes> <tasks> <transfers> ended <n>`: numbers only, no
# localised text is read. Exit 3: the account does not exist. Any other failure
# exits non-zero, and the caller then uses nothing of the account.
$ErrorActionPreference = 'Stop'
# Loaded by path, nothing looked up: with the small environment this runs in,
# the first command of a module made PowerShell read every module on the host,
# twenty seconds on some.
$PSModuleAutoLoadingPreference = 'None'
foreach ($m in 'Microsoft.PowerShell.Management', 'Microsoft.PowerShell.Utility', 'BitsTransfer') {
    if ($m -ne 'BitsTransfer' -or [IO.Directory]::Exists("$PSHOME\Modules\$m")) { Import-Module "$PSHOME\Modules\$m\$m.psd1" }
}
trap { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }

$short = $env:AEGIS_END_ACCOUNT
if ($short -notmatch '^[A-Za-z0-9._-]{1,20}$') { [Console]::Error.WriteLine('not a local account name'); exit 1 }
$full = "$([Environment]::MachineName)\$short"
try {
    $sid = ([Security.Principal.NTAccount]$full).Translate([Security.Principal.SecurityIdentifier]).Value
} catch {
    [Console]::Error.WriteLine("$full does not exist"); exit 3
}

# A process can take SYSTEM out of its own access list; the debug privilege
# opens it all the same.
[Diagnostics.Process]::EnterDebugMode()

function Get-AccountProcess { @(Get-Process -IncludeUserName | Where-Object { $_.UserName -eq $full }) }
# Through the scheduler's own interface, several times faster than
# Get-ScheduledTask. Hidden tasks included. A task whose definition cannot be
# read cannot run either.
$scheduler = New-Object -ComObject Schedule.Service
$scheduler.Connect()
function Get-AccountTask {
    $folders = New-Object System.Collections.Queue
    $folders.Enqueue($scheduler.GetFolder('\'))
    while ($folders.Count) {
        $folder = $folders.Dequeue()
        foreach ($sub in $folder.GetFolders(0)) { $folders.Enqueue($sub) }
        foreach ($task in $folder.GetTasks(1)) {
            $user = try { $task.Definition.Principal.UserId } catch { $null }
            if ($user -in @($short, $full, $sid)) { [pscustomobject]@{ Folder = $folder; Task = $task } }
        }
    }
}
# With the service disabled no transfer can run, and listing them would fail.
$bits = Get-Service -Name BITS -ErrorAction SilentlyContinue
$hasBits = $bits -and $bits.StartType -ne 'Disabled'
function Get-AccountTransfer {
    if (-not $hasBits) { return @() }
    @(Get-BitsTransfer -AllUsers | Where-Object { $_.OwnerAccount -in @($full, $sid) })
}

# A pass that finds nothing is the answer. Processes are listed first, so none
# makes a task behind the listing, and again last, for one a task started
# meanwhile.
$ended = 0
for ($round = 0; $round -lt 4; $round++) {
    $processes = @(Get-AccountProcess)
    foreach ($p in $processes) {
        Stop-Process -InputObject $p -Force -ErrorAction SilentlyContinue
        try { [void]$p.WaitForExit(5000) } catch { }
    }
    $tasks = @(Get-AccountTask)
    foreach ($t in $tasks) {
        try { $t.Task.Stop(0) } catch { }
        try { $t.Folder.DeleteTask($t.Task.Name, 0) } catch { }
    }
    $transfers = @(Get-AccountTransfer)
    foreach ($b in $transfers) { $b | Remove-BitsTransfer -Confirm:$false -ErrorAction SilentlyContinue }
    $late = @(Get-AccountProcess)
    foreach ($p in $late) { Stop-Process -InputObject $p -Force -ErrorAction SilentlyContinue }
    $processes = @($processes) + @($late)
    $found = $processes.Count + $tasks.Count + $transfers.Count
    if (-not $found) { break }
    # The last pass only counts: what it still finds was not ended.
    if ($round -lt 3) { $ended += $found; Start-Sleep -Milliseconds 300 }
}
[Console]::Out.WriteLine("left $($processes.Count) $($tasks.Count) $($transfers.Count) ended $ended")
exit 0
