# One operation on a file of a project's data folder, described by
# AEGIS_DATA_FILE (JSON): DataFile.cs says what and why. Paths never travel on a
# command line. Prints the answer; a refusal prints `refused:<code>` and exits 2,
# anything else exits 1 with the message on stderr.
$ErrorActionPreference = 'Stop'
trap {
    $e = $_.Exception
    while ($e.InnerException) { $e = $e.InnerException }
    if ($e.GetType().Name -eq 'Refused') { [Console]::Out.WriteLine('refused:' + $e.Message); exit 2 }
    [Console]::Error.WriteLine($e.Message)
    exit 1
}
# By name first: looked up instead, the first command below makes PowerShell read
# every module on the host, up to 37 seconds measured.
Import-Module ($PSHOME + '\Modules\Microsoft.PowerShell.Utility')
$op = ConvertFrom-Json $env:AEGIS_DATA_FILE
Add-Type -Path ($PSScriptRoot + '\DataFile.cs')
$names = [string[]]@($op.names)
switch ($op.verb) {
    'put' { [DataFile]::Put($op.file, $op.root, $names, $op.temporary, [bool]$op.replace); [Console]::Out.WriteLine('ok') }
    'list' { [Console]::Out.Write([DataFile]::List($op.root, $names, $op.temporary, $op.hidden, $op.max)) }
    'take' { [Console]::Out.WriteLine([DataFile]::Take($op.root, $names, $op.file)) }
    'remove' { [Console]::Out.WriteLine([DataFile]::Remove($op.root, $names)) }
    default { throw "unknown verb $($op.verb)" }
}
exit 0
