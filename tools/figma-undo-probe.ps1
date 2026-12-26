# Batalkan pergeseran node layar yang tidak diinginkan (scroll/pan), dengan
# membandingkan screenshot sebelum vs sesudah.
#
# Self-contained: tidak butuh state dari skrip lain.

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms

Add-Type @"
using System;
using System.Runtime.InteropServices;
public class TS {
    [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hWnd, IntPtr hdc, uint flags);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindow(string cls, string win);
    [DllImport("user32.dll")] public static extern ushort GetAsyncKeyState(int vk);
}
"@

$logOut = "spikes\clipboard-dump\rust\rounds\rounds.log"
$runId = (Get-Date).ToString("yyyyMMdd-HHmmss")

function Shot([string]$tag) {
    $p = Get-Process Figma -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
    if (-not $p) { return $null }
    $h = $p.MainWindowHandle
    # size from window rect
    Add-Type -AssemblyName System.Drawing
    $bmp = New-Object System.Drawing.Bitmap(1200, 800)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $hdc = $g.GetHdc()
    [void][TS]::PrintWindow($h, $hdc, 2)
    $g.ReleaseHdc($hdc); $g.Dispose()
    $path = "spikes\clipboard-dump\rust\rounds\$runId-$tag.png"
    $bmp.Save((Join-Path (Get-Location).Path $path), [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose()
    return $path
}

# --- 0. tekan Ctrl lalu Ctrl+Z tiga kali untuk membatalkan paste percobaan ---
$fg = (Get-Process Figma -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1)
if ($fg) {
    [void][TS]::FindWindow($null, $null)
    # fokus Figma dulu
    $focus = & "$PSScriptRoot\win-focus.ps1" 2>$null
    . "$PSScriptRoot\win-focus.ps1"
    [void](Focus-Window -ProcessName Figma)
    Start-Sleep -Milliseconds 600
    for ($i = 0; $i -lt 3; $i++) {
        [System.Windows.Forms.SendKeys]::SendWait('^z')
        Start-Sleep -Milliseconds 900
    }
    [System.Windows.Forms.SendKeys]::SendWait('{ESC}')
}

$shots = @()
foreach ($tag in @('a','b')) {
    $s = Shot $tag
    if ($s) { $shots += $s; Start-Sleep -Milliseconds 700 }
}
$shots | ForEach-Object { Write-Host $_ }
