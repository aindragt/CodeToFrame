# Ukur apakah isi clipboard yang SUDAH ADA (ditaruh proses lain, misalnya Chrome)
# diterima Figma. Skrip ini tidak pernah menyentuh clipboard sebelum Ctrl+V.
#
# Itu penting: harness lain menaruh payload dari file lalu menekan Ctrl+V, jadi
# mereka tidak bisa membuktikan bahwa Chrome/Browser bisa menulis CF_HTML yang
# sama. Skrip ini menguji jalur yang dipakai extension.
#
# Pakai:
#   powershell -STA -ExecutionPolicy Bypass -File tools\figma-paste-only.ps1 -Tag chrome

param(
    [Parameter(Mandatory = $true)][string]$Tag,
    [string]$OutDir = "spikes\clipboard-dump\rust\rounds",
    [int]$PasteWaitMs = 6000,
    [int]$CopyWaitMs = 7000,
    [string]$Marker = ""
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

$before = Join-Path $OutDir "$Tag.before.html"
$after = Join-Path $OutDir "$Tag.after.html"
$shot = Join-Path $OutDir "$Tag.after.png"
foreach ($f in @($before, $after, $shot)) { if (Test-Path $f) { Remove-Item $f -Force } }

# Simpan isi clipboard DULU. Mengukur baseline butuh Clipboard.Clear(), yang
# akan menghapus payload yang baru saja ditaruh proses lain (misalnya Chrome).
# Kalau tidak dipulihkan, Ctrl+V di bawah akan menempel clipboard kosong dan
# hasilnya FAIL palsu.
$snapshot = [System.Windows.Forms.Clipboard]::GetDataObject()
if ($null -eq $snapshot) { throw "clipboard kosong saat mulai; tidak ada yang bisa di-paste" }
$snapshotFormats = $snapshot.GetFormats()
Write-Host ("[clipboard] formats: " + ($snapshotFormats -join ","))
if (-not $snapshot.GetDataPresent('HTML Format')) {
    throw "clipboard tidak berisi 'HTML Format'"
}
$snapshotHtml = [string]$snapshot.GetData('HTML Format')
$snapshotHtmlFile = Join-Path $OutDir "$Tag.clipboard.html"
[System.IO.File]::WriteAllText($snapshotHtmlFile, $snapshotHtml)
Write-Host ("[clipboard] saved " + $snapshotHtml.Length + " chars -> " + $snapshotHtmlFile)
$fresh = New-Object System.Windows.Forms.DataObject
foreach ($fmt in $snapshotFormats) {
    try { $fresh.SetData($fmt, $snapshot.GetData($fmt)) } catch { }
}

$res = Bring
ClickCanvas $res.Hwnd
[void](Grab $before)
$nBefore = CountNodes $before
Write-Host ("[baseline] nodes=" + $nBefore)

# --- kembalikan clipboard seperti semula, lalu paste -------------------------
[System.Windows.Forms.Clipboard]::SetDataObject($fresh, $true)
Start-Sleep -Milliseconds 500
$restored = [System.Windows.Forms.Clipboard]::GetDataObject()
if ($null -ne $restored -and $restored.GetDataPresent('HTML Format')) {
    $check = [string]$restored.GetData('HTML Format')
    if ($check.Length -ne $snapshotHtml.Length) {
        Write-Host ("[warn] restore berubah panjang: " + $check.Length + " vs " + $snapshotHtml.Length)
    } else {
        Write-Host "[clipboard] dipulihkan"
    }
} else {
    Write-Host "[warn] restore gagal: 'HTML Format' hilang"
}

$res = Bring
ClickCanvas $res.Hwnd
[System.Windows.Forms.SendKeys]::SendWait('^v')
Start-Sleep -Milliseconds $PasteWaitMs
Write-Host "[paste] Ctrl+V sent (clipboard dari proses lain)"

$bmp = New-Object System.Drawing.Bitmap(1200, 800)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$hdc = $g.GetHdc()
[void][TS]::PrintWindow($res.Hwnd, $hdc, 2)
$g.ReleaseHdc($hdc); $g.Dispose()
$bmp.Save((Join-Path (Get-Location).Path $shot), [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()
Write-Host ("[shot] " + $shot)

$res = Bring
ClickCanvas $res.Hwnd
[void](Grab $after)
$nAfter = CountNodes $after
Write-Host ("[after] nodes=" + $nAfter)

$markerFound = $false
if ($Marker -ne "" -and (Test-Path $after)) {
    $hit = & node tools/find-nodes.mjs $after $Marker 2>&1
    $markerFound = @($hit | Select-String "contains").Count -gt 0
    if ($markerFound) { Write-Host ("[marker] found: " + $Marker) }
}

Write-Output "TAG=$Tag"
Write-Output "BEFORE_NODES=$nBefore"
Write-Output "AFTER_NODES=$nAfter"
Write-Output "DELTA=$($nAfter - $nBefore)"
Write-Output "PASS=$(($nAfter - $nBefore) -gt 0 -and $nAfter -gt 0)"
Write-Output "SHOT=$shot"
