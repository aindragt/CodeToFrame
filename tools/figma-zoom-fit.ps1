# Zoom to fit di Figma lalu screenshot. Dipakai untuk membuktikan hasil paste
# benar-benar terlihat di canvas.

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

. "$PSScriptRoot\win-focus.ps1"
Add-Type -AssemblyName System.Windows.Forms

$res = Focus-Window -ProcessName Figma
if (-not $res.Ok) { throw ("tidak bisa memfokuskan Figma: " + $res.ForegroundTitle) }

# klik area canvas supaya shortcut diarahkan ke canvas, bukan panel Layers
[void](Click-WindowPoint -Hwnd $res.Hwnd -FracX 0.60 -FracY 0.40)
Start-Sleep -Milliseconds 500

# Shift+1 = zoom to fit
[System.Windows.Forms.SendKeys]::SendWait('+1')
Start-Sleep -Milliseconds 1600

Write-Host "zoom to fit sent"
