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
function Get-AccountTask { @(Get-ScheduledTask | Where-Object { $_.Principal.UserId -in @($short, $full, $sid) }) }
# With the service disabled no transfer can run, and listing them would fail.
$bits = Get-Service -Name BITS -ErrorAction SilentlyContinue
$hasBits = $bits -and $bits.StartType -ne 'Disabled'
function Get-AccountTransfer {
    if (-not $hasBits) { return @() }
    @(Get-BitsTransfer -AllUsers | Where-Object { $_.OwnerAccount -in @($full, $sid) })
}

$ended = 0
$processes = @(); $tasks = @(); $transfers = @()
for ($round = 0; $round -lt 3; $round++) {
    # Processes first, so none makes a task behind the listing, and again
    # last, for one a task started meanwhile.
    foreach ($p in Get-AccountProcess) { $ended++; Stop-Process -InputObject $p -Force -ErrorAction SilentlyContinue }
    foreach ($t in Get-AccountTask) { $ended++; $t | Unregister-ScheduledTask -Confirm:$false -ErrorAction SilentlyContinue }
    foreach ($b in Get-AccountTransfer) { $ended++; $b | Remove-BitsTransfer -Confirm:$false -ErrorAction SilentlyContinue }
    foreach ($p in Get-AccountProcess) {
        $ended++
        Stop-Process -InputObject $p -Force -ErrorAction SilentlyContinue
        [void]$p.WaitForExit(5000)
    }
    $processes = @(Get-AccountProcess); $tasks = @(Get-AccountTask); $transfers = @(Get-AccountTransfer)
    if (-not ($processes.Count + $tasks.Count + $transfers.Count)) { break }
    Start-Sleep -Milliseconds 500
}
[Console]::Out.WriteLine("left $($processes.Count) $($tasks.Count) $($transfers.Count) ended $ended")
exit 0
