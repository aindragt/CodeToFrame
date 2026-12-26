# Paste lalu zoom ke seleksi hasil paste, supaya hasilnya terlihat di tengah
# canvas. Dipakai untuk bukti visual bahwa paste benar-benar masuk.
#
# Pakai: powershell -STA -ExecutionPolicy Bypass -File tools\figma-paste-zoom.ps1 -Payload <html>

param(
    [Parameter(Mandatory = $true)][string]$Payload,
    [int]$PasteWaitMs = 5000
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

. "$PSScriptRoot\win-focus.ps1"
Add-Type -AssemblyName System.Windows.Forms

# payload ke clipboard
$html = [System.IO.File]::ReadAllText((Resolve-Path $Payload).Path)
$data = New-Object System.Windows.Forms.DataObject
$data.SetData('HTML Format', $html)
[System.Windows.Forms.Clipboard]::SetDataObject($data, $true)
Write-Host ("clipboard <- " + $html.Length + " chars")

$res = Focus-Window -ProcessName Figma
if (-not $res.Ok) { throw ("tidak bisa memfokuskan Figma: " + $res.ForegroundTitle) }

# klik canvas kosong supaya fokus di canvas, bukan panel
[void](Click-WindowPoint -Hwnd $res.Hwnd -FracX 0.62 -FracY 0.30)
Start-Sleep -Milliseconds 400
[System.Windows.Forms.SendKeys]::SendWait('{ESC}')
Start-Sleep -Milliseconds 300

# paste
[System.Windows.Forms.SendKeys]::SendWait('^v')
Start-Sleep -Milliseconds $PasteWaitMs
Write-Host "pasted"

# Shift+2 = zoom to selection (hasil paste otomatis terseleksi)
[System.Windows.Forms.SendKeys]::SendWait('+2')
Start-Sleep -Milliseconds 1800
Write-Host "zoom to selection sent"
