# Screenshot jendela Figma ke PNG.
#
# Dua jalur:
#   1. PrintWindow dengan PW_RENDERFULLCONTENT -> tidak peduli jendela ada di
#      belakang atau tertutup jendela lain. Ini jalur utama.
#   2. fallback CopyFromScreen setelah fokus berhasil.
#
# Pakai: powershell -STA -ExecutionPolicy Bypass -File tools\figma-shot.ps1 [-Out file.png]

param(
    [string]$Out = "spikes\clipboard-dump\rust\rounds\figma-window.png",
    [string]$ProcessName = "Figma"
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

. "$PSScriptRoot\win-focus.ps1"

Add-Type -AssemblyName System.Drawing

if (-not ('W32print' -as [type])) {
Add-Type @"
using System;
using System.Runtime.InteropServices;

public class W32print {
    [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hWnd, IntPtr hdc, uint flags);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT r);
    [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr hWnd, out RECT r);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
    public const uint PW_RENDERFULLCONTENT = 0x00000002;
}
"@
}

$proc = Get-Process $ProcessName -ErrorAction SilentlyContinue |
    Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if (-not $proc) { throw "jendela '$ProcessName' tidak ditemukan" }
$hwnd = $proc.MainWindowHandle

$r = New-Object W32print+RECT
[void][W32print]::GetWindowRect($hwnd, [ref]$r)
$w = $r.Right - $r.Left
$h = $r.Bottom - $r.Top
Write-Host ("title : " + $proc.MainWindowTitle)
Write-Host ("hwnd  : " + $hwnd)
Write-Host ("rect  : " + $r.Left + "," + $r.Top + " " + $w + "x" + $h)

$dir = Split-Path -Parent $Out
if ($dir -and -not (Test-Path $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
$outFull = [System.IO.Path]::GetFullPath((Join-Path (Get-Location).Path $Out))

# --- jalur 1: PrintWindow ----------------------------------------------------
$bmp = New-Object System.Drawing.Bitmap($w, $h)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$hdc = $g.GetHdc()
$printed = [W32print]::PrintWindow($hwnd, $hdc, [W32print]::PW_RENDERFULLCONTENT)
$g.ReleaseHdc($hdc)
$g.Dispose()

$usePrinted = $false
if ($printed) {
    # Deteksi gambar kosong total (semua hitam) -> PrintWindow gagal diam-diam.
    $sample = 0
    $dark = 0
    foreach ($x in 0..([Math]::Min($w - 1, 40))) {
        foreach ($y in 0..([Math]::Min($h - 1, 40))) {
            $c = $bmp.GetPixel($x, $y)
            $sample++
            if ($c.R -lt 8 -and $c.G -lt 8 -and $c.B -lt 8) { $dark++ }
        }
    }
    $usePrinted = ($sample -gt 0) -and ($dark -lt $sample)
    Write-Host ("printwindow: ok, dark-sample " + $dark + "/" + $sample)
}

if ($usePrinted) {
    $bmp.Save($outFull, [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose()
    Write-Host ("saved (printwindow): " + $outFull)
    return
}

$bmp.Dispose()

# --- jalur 2: fokus lalu capture layar --------------------------------------
$res = Focus-Window -ProcessName $ProcessName
Write-Host ("focus: ok=" + $res.Ok + " fg=" + $res.ForegroundTitle)
Start-Sleep -Milliseconds 900

[void][W32print]::GetWindowRect($hwnd, [ref]$r)
$w = $r.Right - $r.Left
$h = $r.Bottom - $r.Top
$bmp2 = New-Object System.Drawing.Bitmap($w, $h)
$g2 = [System.Drawing.Graphics]::FromImage($bmp2)
$g2.CopyFromScreen($r.Left, $r.Top, 0, 0, (New-Object System.Drawing.Size($w, $h)))
$bmp2.Save($outFull, [System.Drawing.Imaging.ImageFormat]::Png)
$g2.Dispose()
$bmp2.Dispose()
Write-Host ("saved (screen): " + $outFull)
