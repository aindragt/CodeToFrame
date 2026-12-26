# Batalkan aksi-aksi paste dengan Ctrl+Z berulang, sambil memantau layar.
#
# Berhenti kalau jumlah langkah habis. TIDAK memakai Ctrl+A atau apa pun yang
# bisa mengubah seleksi banyak node.
#
# Pakai: powershell -STA -ExecutionPolicy Bypass -File tools\figma-undo.ps1 [-Steps 15]

param(
    [int]$Steps = 15,
    [int]$StepDelayMs = 900
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

. "$PSScriptRoot\win-focus.ps1"

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$res = Focus-Window -ProcessName Figma
if (-not $res.Ok) { throw ("tidak bisa memfokuskan Figma: " + $res.ForegroundTitle) }
Write-Host ("focused: " + $res.Title)

# Klik area canvas kosong supaya tidak ada node terpilih / tidak ada text caret.
$click = Click-WindowPoint -Hwnd $res.Hwnd -FracX 0.55 -FracY 0.45
Write-Host ("clicked " + $click.X + "," + $click.Y)

[System.Windows.Forms.SendKeys]::SendWait('{ESC}')
Start-Sleep -Milliseconds 400

for ($i = 1; $i -le $Steps; $i++) {
    [System.Windows.Forms.SendKeys]::SendWait('^z')
    Start-Sleep -Milliseconds $StepDelayMs
    Write-Host ("undo step " + $i)
}

[System.Windows.Forms.SendKeys]::SendWait('{ESC}')
Start-Sleep -Milliseconds 500
Write-Host "done"
