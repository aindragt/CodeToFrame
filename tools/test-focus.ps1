# Uji fokus jendela: pastikan kita benar-benar bisa membawa Figma ke depan.
#
# Pakai: powershell -STA -ExecutionPolicy Bypass -File tools\test-focus.ps1

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

. "$PSScriptRoot\win-focus.ps1"

Add-Type -AssemblyName System.Windows.Forms

$before = [W32focus]::GetForegroundWindow()
Write-Host ("foreground BEFORE: " + $before + " [" + [W32focus]::TitleOf($before) + "]")

$res = Focus-Window -ProcessName Figma
Write-Host ("focus ok        : " + $res.Ok)
Write-Host ("target hwnd     : " + $res.Hwnd + " [" + $res.Title + "]")
Write-Host ("foreground AFTER: " + $res.Foreground + " [" + $res.ForegroundTitle + "]")

if (-not $res.Ok) {
    Write-Host "RETRY: klik jendela secara langsung"
    $click = Click-WindowPoint -Hwnd $res.Hwnd -FracX 0.55 -FracY 0.12
    Write-Host ("clicked titlebar-ish at " + $click.X + "," + $click.Y)
    $after = [W32focus]::GetForegroundWindow()
    Write-Host ("foreground RETRY: " + $after + " [" + [W32focus]::TitleOf($after) + "]")
}
