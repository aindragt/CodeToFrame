. "$PSScriptRoot\win-focus.ps1"
$r = Focus-Window -ProcessName Figma
Write-Host ("ok=" + $r.Ok + " attempts=" + $r.Attempts + " fg=" + $r.ForegroundTitle)
