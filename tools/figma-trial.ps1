# Ukur apakah satu payload menghasilkan node baru di Figma, dengan protokol yang
# tidak bisa false-positive, dan ambil screenshot sesudah paste untuk melihat
# apakah Figma menampilkan dialog atau pesan error.
#
# Pakai: powershell -STA -ExecutionPolicy Bypass -File tools\figma-trial.ps1 -Payload <html> -Tag <nama>

param(
    [Parameter(Mandatory = $true)][string]$Payload,
    [Parameter(Mandatory = $true)][string]$Tag,
    [string]$OutDir = "spikes\clipboard-dump\rust\rounds",
    [int]$PasteWaitMs = 6000,
    [int]$CopyWaitMs = 7000
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

. "$PSScriptRoot\win-focus.ps1"
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

if (-not ('TS' -as [type])) {
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class TS {
    [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hWnd, IntPtr hdc, uint flags);
}
"@
}

if (-not (Test-Path $OutDir)) { New-Item -ItemType Directory -Path $OutDir -Force | Out-Null }

function Bring {
    $res = Focus-Window -ProcessName Figma
    if (-not $res.Ok) { throw ("tidak bisa memfokuskan Figma: " + $res.ForegroundTitle) }
    return $res
}

function ClickCanvas($hwnd) {
    [void](Click-WindowPoint -Hwnd $hwnd -FracX 0.62 -FracY 0.28)
    Start-Sleep -Milliseconds 350
    [System.Windows.Forms.SendKeys]::SendWait('{ESC}')
    Start-Sleep -Milliseconds 300
}

function CountNodes($file) {
    if (-not (Test-Path $file)) { return -1 }
    $out = & node tools/count-nodes.mjs $file 2>&1
    $line = ($out | Select-String "NODES=").ToString()
    if (-not $line) { return -1 }
    return [int]($line -replace "NODES=", "")
}

function Grab($outFile) {
    [System.Windows.Forms.Clipboard]::Clear()
    Start-Sleep -Milliseconds 250
    [System.Windows.Forms.SendKeys]::SendWait('^a')
    Start-Sleep -Milliseconds 1600
    [System.Windows.Forms.SendKeys]::SendWait('^c')
    Start-Sleep -Milliseconds $CopyWaitMs
    $obj = [System.Windows.Forms.Clipboard]::GetDataObject()
    if (-not $obj.GetDataPresent('HTML Format')) { return $false }
    [System.IO.File]::WriteAllText($outFile, [string]$obj.GetData('HTML Format'))
    return $true
}

# --- baseline ----------------------------------------------------------------
$before = Join-Path $OutDir "$Tag.before.html"
$after = Join-Path $OutDir "$Tag.after.html"
$shot = Join-Path $OutDir "$Tag.after.png"
foreach ($f in @($before, $after, $shot)) { if (Test-Path $f) { Remove-Item $f -Force } }

$res = Bring
ClickCanvas $res.Hwnd
[void](Grab $before)
$nBefore = CountNodes $before
Write-Host ("[baseline] nodes=" + $nBefore)

# --- paste -------------------------------------------------------------------
$html = [System.IO.File]::ReadAllText((Resolve-Path $Payload).Path)
$data = New-Object System.Windows.Forms.DataObject
$data.SetData('HTML Format', $html)
[System.Windows.Forms.Clipboard]::SetDataObject($data, $true)
Start-Sleep -Milliseconds 400

$res = Bring
ClickCanvas $res.Hwnd
[System.Windows.Forms.SendKeys]::SendWait('^v')
Start-Sleep -Milliseconds $PasteWaitMs
Write-Host "[paste] Ctrl+V sent"

# --- screenshot sesudah paste (menangkap dialog error kalau ada) -------------
$bmp = New-Object System.Drawing.Bitmap(1200, 800)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$hdc = $g.GetHdc()
[void][TS]::PrintWindow($res.Hwnd, $hdc, 2)
$g.ReleaseHdc($hdc); $g.Dispose()
$bmp.Save((Join-Path (Get-Location).Path $shot), [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()
Write-Host ("[shot] " + $shot)

# --- after -------------------------------------------------------------------
# `Ctrl+A` selects all layers; if the canvas has a focused text layer or no
# selection context, `Ctrl+C` can produce nothing and the dump fails. That is a
# measurement failure, not a paste failure, so retry before giving up.
$nAfter = -1
for ($attempt = 1; $attempt -le 3; $attempt++) {
    $res = Bring
    ClickCanvas $res.Hwnd
    if (Grab $after) {
        $nAfter = CountNodes $after
        if ($nAfter -gt 0) { break }
    }
    Write-Host ("[after] dump attempt " + $attempt + " failed, retrying")
    Start-Sleep -Milliseconds 1200
}

if ($nAfter -le 0) {
    Write-Host "[after] node count unavailable after 3 attempts"
}

Write-Output "TAG=$Tag"
Write-Output "BEFORE_NODES=$nBefore"
Write-Output "AFTER_NODES=$nAfter"
$delta = if ($nAfter -gt 0 -and $nBefore -gt 0) { $nAfter - $nBefore } else { -1 }
Write-Output "DELTA=$delta"
# PASS only on a measured increase. When the after dump failed we cannot claim a
# verdict at all, so report it as inconclusive rather than passing on a guess.
$pass = ($nAfter -gt 0 -and $nBefore -gt 0 -and ($nAfter - $nBefore) -gt 0)
Write-Output "PASS=$pass"
Write-Output "INCONCLUSIVE=$($nAfter -le 0)"
Write-Output "SHOT=$shot"
