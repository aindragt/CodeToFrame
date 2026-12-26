# Uji definitif: paste payload, lalu salin SELURUH isi file (Ctrl+A/Ctrl+C) dan
# cari nama penanda di dalam hasilnya.
#
# Ini tidak bisa false-positive: kalau nama penanda muncul di dump seluruh file,
# berarti node-nya benar-benar ada di file Figma. Kalau tidak muncul, paste gagal.
#
# Pakai: powershell -STA -ExecutionPolicy Bypass -File tools\figma-fullscan.ps1 -Payload <html> -Marker "nama"

param(
    [Parameter(Mandatory = $true)][string]$Payload,
    [Parameter(Mandatory = $true)][string]$Marker,
    [string]$OutDir = "spikes\clipboard-dump\rust\rounds",
    [int]$PasteWaitMs = 5000,
    [int]$CopyWaitMs = 6000,
    [switch]$SkipPaste
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

. "$PSScriptRoot\win-focus.ps1"
Add-Type -AssemblyName System.Windows.Forms

$payloadFull = (Resolve-Path $Payload).Path
$name = [System.IO.Path]::GetFileNameWithoutExtension($payloadFull)
$dump = Join-Path $OutDir "$name.fullscan.html"
if (-not (Test-Path $OutDir)) { New-Item -ItemType Directory -Path $OutDir -Force | Out-Null }
if (Test-Path $dump) { Remove-Item $dump -Force }

$res = Focus-Window -ProcessName Figma
if (-not $res.Ok) { throw ("tidak bisa memfokuskan Figma: " + $res.ForegroundTitle) }
Write-Host ("focused: " + $res.Title)

[void](Click-WindowPoint -Hwnd $res.Hwnd -FracX 0.62 -FracY 0.30)
Start-Sleep -Milliseconds 400
[System.Windows.Forms.SendKeys]::SendWait('{ESC}')
Start-Sleep -Milliseconds 300

if (-not $SkipPaste) {
    $html = [System.IO.File]::ReadAllText($payloadFull)
    $data = New-Object System.Windows.Forms.DataObject
    $data.SetData('HTML Format', $html)
    [System.Windows.Forms.Clipboard]::SetDataObject($data, $true)
    Write-Host ("clipboard <- " + $html.Length + " chars")

    [void](Focus-Window -ProcessName Figma)
    [System.Windows.Forms.SendKeys]::SendWait('^v')
    Start-Sleep -Milliseconds $PasteWaitMs
    Write-Host "pasted"
}

# Ctrl+A memilih semua di canvas, Ctrl+C menyalin seluruh file.
[void](Focus-Window -ProcessName Figma)
[System.Windows.Forms.SendKeys]::SendWait('^a')
Start-Sleep -Milliseconds 1500
[System.Windows.Forms.SendKeys]::SendWait('^c')
Start-Sleep -Milliseconds $CopyWaitMs

$obj = [System.Windows.Forms.Clipboard]::GetDataObject()
if (-not $obj.GetDataPresent('HTML Format')) {
    Write-Host "FAIL: clipboard tanpa HTML Format setelah Ctrl+C"
    exit 1
}
$copied = [string]$obj.GetData('HTML Format')
[System.IO.File]::WriteAllText($dump, $copied)
Write-Host ("full file dumped: " + $copied.Length + " chars -> " + $dump)
Write-Host ("marker present in dump: " + $copied.Contains($Marker))

Write-Output "DUMP=$dump"
Write-Output "MARKER=$Marker"
