# Hapus layer sisa percobaan otomatis.
#
# Cara kerja: Ctrl+A di canvas lalu Delete. Ini menghapus SEMUA node di page yang
# sedang aktif -- hanya jalankan di page yang memang khusus untuk uji.
#
# Pakai: powershell -STA -ExecutionPolicy Bypass -File tools\figma-wipe.ps1 [-Yes]

param([switch]$Yes)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if (-not $Yes) {
    Write-Host "Butuh -Yes: ini menghapus SELURUH isi page aktif."
    exit 1
}

. "$PSScriptRoot\win-focus.ps1"
Add-Type -AssemblyName System.Windows.Forms

$res = Focus-Window -ProcessName Figma
if (-not $res.Ok) { throw ("tidak bisa memfokuskan Figma: " + $res.ForegroundTitle) }

[void](Click-WindowPoint -Hwnd $res.Hwnd -FracX 0.62 -FracY 0.28)
Start-Sleep -Milliseconds 400
[System.Windows.Forms.SendKeys]::SendWait('{ESC}')
Start-Sleep -Milliseconds 300
[System.Windows.Forms.SendKeys]::SendWait('^a')
Start-Sleep -Milliseconds 1500
[System.Windows.Forms.SendKeys]::SendWait('{DELETE}')
Start-Sleep -Milliseconds 2000
[System.Windows.Forms.SendKeys]::SendWait('{ESC}')
Write-Host "page aktif dikosongkan"
