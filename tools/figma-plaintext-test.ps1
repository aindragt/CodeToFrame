# Uji apakah Ctrl+V benar-benar sampai ke Figma: paste teks biasa.
#
# Figma mengubah teks biasa yang di-paste menjadi node TEXT. Jadi kalau jumlah
# node bertambah, jalur input (fokus + Ctrl+V) terbukti bekerja, dan kegagalan
# payload fig-kiwi bukan soal input.
#
# Pakai: powershell -STA -ExecutionPolicy Bypass -File tools\figma-plaintext-test.ps1

param(
    [string]$Text = "ZZPLAINTEST",
    [string]$OutDir = "spikes\clipboard-dump\rust\rounds",
    [int]$PasteWaitMs = 5000,
    [int]$CopyWaitMs = 7000
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

. "$PSScriptRoot\win-focus.ps1"
Add-Type -AssemblyName System.Windows.Forms

if (-not (Test-Path $OutDir)) { New-Item -ItemType Directory -Path $OutDir -Force | Out-Null }
$before = Join-Path $OutDir "plain.before.html"
$after = Join-Path $OutDir "plain.after.html"
foreach ($f in @($before, $after)) { if (Test-Path $f) { Remove-Item $f -Force } }

function Bring {
    $r = Focus-Window -ProcessName Figma
    if (-not $r.Ok) { throw ("fokus gagal: " + $r.ForegroundTitle) }
    return $r
}

function Grab($outFile) {
    [System.Windows.Forms.Clipboard]::Clear()
    Start-Sleep -Milliseconds 300
    [System.Windows.Forms.SendKeys]::SendWait('^a')
    Start-Sleep -Milliseconds 1800
    [System.Windows.Forms.SendKeys]::SendWait('^c')
    Start-Sleep -Milliseconds $CopyWaitMs
    $obj = [System.Windows.Forms.Clipboard]::GetDataObject()
    if (-not $obj.GetDataPresent('HTML Format')) { return $false }
    [System.IO.File]::WriteAllText($outFile, [string]$obj.GetData('HTML Format'))
    return $true
}

$r = Bring
[void](Click-WindowPoint -Hwnd $r.Hwnd -FracX 0.62 -FracY 0.28)
Start-Sleep -Milliseconds 400
[System.Windows.Forms.SendKeys]::SendWait('{ESC}')
Start-Sleep -Milliseconds 300
[void](Grab $before)
Write-Host "[baseline] dumped"

# teks biasa ke clipboard
[System.Windows.Forms.Clipboard]::SetText($Text)
Start-Sleep -Milliseconds 400
Write-Host ("[clipboard] text set: " + $Text)

$r = Bring
[void](Click-WindowPoint -Hwnd $r.Hwnd -FracX 0.62 -FracY 0.28)
Start-Sleep -Milliseconds 400
[System.Windows.Forms.SendKeys]::SendWait('{ESC}')
Start-Sleep -Milliseconds 300
[System.Windows.Forms.SendKeys]::SendWait('^v')
Start-Sleep -Milliseconds $PasteWaitMs
Write-Host "[paste] Ctrl+V (plain text) sent"

$r = Bring
[void](Click-WindowPoint -Hwnd $r.Hwnd -FracX 0.62 -FracY 0.28)
Start-Sleep -Milliseconds 400
[void](Grab $after)
Write-Host "[after] dumped"

Write-Output "BEFORE=$before"
Write-Output "AFTER=$after"
Write-Output "TEXT=$Text"
