# Harness uji paste yang TIDAK bisa false-positive.
#
# Kenapa perlu: setelah Ctrl+V, Figma kadang tidak menyeleksi apa pun, sehingga
# Ctrl+C hanya mengembalikan HTML clipboard kita sendiri. Itu terlihat seperti
# "berhasil" padahal node tidak pernah masuk.
#
# Protokol di sini:
#   1. Ctrl+A lalu Ctrl+C untuk mengukur isi file SEBELUM paste (baseline nodes)
#   2. paste payload
#   3. Ctrl+A lalu Ctrl+C lagi untuk mengukur isi file SESUDAH paste
#   4. PASS hanya jika jumlah node bertambah DAN nama penanda muncul
#
# Pakai: powershell -STA -ExecutionPolicy Bypass -File tools\figma-verify.ps1 -Payload <html> -Marker "nama"

param(
    [Parameter(Mandatory = $true)][string]$Payload,
    [Parameter(Mandatory = $true)][string]$Marker,
    [string]$OutDir = "spikes\clipboard-dump\rust\rounds",
    [int]$PasteWaitMs = 5500,
    [int]$CopyWaitMs = 7000,
    [switch]$NoPaste
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

. "$PSScriptRoot\win-focus.ps1"
Add-Type -AssemblyName System.Windows.Forms

$payloadFull = (Resolve-Path $Payload).Path
$name = [System.IO.Path]::GetFileNameWithoutExtension($payloadFull)
if (-not (Test-Path $OutDir)) { New-Item -ItemType Directory -Path $OutDir -Force | Out-Null }
$beforeFile = Join-Path $OutDir "$name.before.html"
$afterFile = Join-Path $OutDir "$name.after.html"
foreach ($f in @($beforeFile, $afterFile)) { if (Test-Path $f) { Remove-Item $f -Force } }

function Grab-All {
    param([string]$OutFile)
    $res = Focus-Window -ProcessName Figma
    if (-not $res.Ok) { throw ("tidak bisa memfokuskan Figma: " + $res.ForegroundTitle) }
    [void](Click-WindowPoint -Hwnd $res.Hwnd -FracX 0.62 -FracY 0.30)
    Start-Sleep -Milliseconds 350
    [System.Windows.Forms.SendKeys]::SendWait('{ESC}')
    Start-Sleep -Milliseconds 300
    # Kosongkan clipboard dulu. Kalau Ctrl+C tidak menghasilkan apa pun, clipboard
    # tetap kosong dan kita tahu hasilnya tidak sah -- bukan mengembalikan payload
    # kita sendiri (yang dulu membuat verdict PASS palsu).
    [System.Windows.Forms.Clipboard]::Clear()
    Start-Sleep -Milliseconds 250
    [System.Windows.Forms.SendKeys]::SendWait('^a')
    Start-Sleep -Milliseconds 1500
    [System.Windows.Forms.SendKeys]::SendWait('^c')
    Start-Sleep -Milliseconds $CopyWaitMs
    $obj = [System.Windows.Forms.Clipboard]::GetDataObject()
    if (-not $obj.GetDataPresent('HTML Format')) {
        Write-Host "  (clipboard tanpa HTML Format setelah Ctrl+A/Ctrl+C)"
        return $false
    }
    [System.IO.File]::WriteAllText($OutFile, [string]$obj.GetData('HTML Format'))
    return $true
}

Write-Host "[1] baseline: Ctrl+A / Ctrl+C sebelum paste"
$okBefore = Grab-All -OutFile $beforeFile
Write-Host ("    baseline dumped: " + $okBefore)

if (-not $NoPaste) {
    Write-Host "[2] menyiapkan clipboard + paste"
    $html = [System.IO.File]::ReadAllText($payloadFull)
    $data = New-Object System.Windows.Forms.DataObject
    $data.SetData('HTML Format', $html)
    [System.Windows.Forms.Clipboard]::SetDataObject($data, $true)
    Start-Sleep -Milliseconds 400

    $res = Focus-Window -ProcessName Figma
    if (-not $res.Ok) { throw "fokus Figma hilang sebelum paste" }
    [void](Click-WindowPoint -Hwnd $res.Hwnd -FracX 0.62 -FracY 0.30)
    Start-Sleep -Milliseconds 350
    [System.Windows.Forms.SendKeys]::SendWait('{ESC}')
    Start-Sleep -Milliseconds 300
    [System.Windows.Forms.SendKeys]::SendWait('^v')
    Start-Sleep -Milliseconds $PasteWaitMs
    Write-Host "    Ctrl+V sent"
}

Write-Host "[3] sesudah paste: Ctrl+A / Ctrl+C"
$okAfter = Grab-All -OutFile $afterFile
Write-Host ("    after dumped: " + $okAfter)

Write-Output "BEFORE=$beforeFile"
Write-Output "AFTER=$afterFile"
Write-Output "MARKER=$Marker"
