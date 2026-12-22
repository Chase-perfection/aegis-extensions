# Gives back to the service everything the folders of AEGIS_TAKE_BACK (a JSON
# array of { path, except }) hold: TakeBack.cs says what and why. The paths never
# travel on a command line. Prints the number of entries; anything that cannot
# be given back exits non-zero.
$ErrorActionPreference = 'Stop'
trap { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }
$folders = ConvertFrom-Json $env:AEGIS_TAKE_BACK
Add-Type -Path (Join-Path $PSScriptRoot 'TakeBack.cs')
$count = 0
foreach ($folder in $folders) { $count += [TakeBack]::Below($folder.path, $folder.except) }
[Console]::Out.WriteLine($count)
exit 0
