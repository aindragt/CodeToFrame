# Satu putaran uji paste Figma, otomatis penuh.
#
# Alur: payload -> clipboard, fokus Figma (trik ALT+AttachThreadInput), klik
# canvas, Ctrl+V, tunggu, Ctrl+C untuk menyalin balik node hasil paste,
# simpan hasilnya, lalu nilai dengan tools\round-verdict.mjs.
#
# Tidak ada Ctrl+Z di sini. Undo dipisah (tools\figma-undo.ps1) supaya hanya
# dijalankan kalau paste memang berhasil.
#
# Pakai:
#   powershell -STA -ExecutionPolicy Bypass -File tools\figma-round.ps1 `
#       -Payload <html> -Marker "nama layer"

param(
    [Parameter(Mandatory = $true)][string]$Payload,
    [Parameter(Mandatory = $true)][string]$Marker,
    [string]$OutDir = "spikes\clipboard-dump\rust\rounds",
    [int]$PasteWaitMs = 5000,
    [int]$CopyWaitMs = 2500,
    [double]$ClickX = 0.55,
    [double]$ClickY = 0.45,
    [switch]$SelectAllFirst
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

. "$PSScriptRoot\win-focus.ps1"

Add-Type -AssemblyName System.Windows.Forms

function Send-Keys([string]$k) { [System.Windows.Forms.SendKeys]::SendWait($k) }

$payloadFull = (Resolve-Path $Payload).Path
$name = [System.IO.Path]::GetFileNameWithoutExtension($payloadFull)
$copyFile = Join-Path $OutDir "$name.copy.html"
if (-not (Test-Path $OutDir)) { New-Item -ItemType Directory -Path $OutDir -Force | Out-Null }
if (Test-Path $copyFile) { Remove-Item $copyFile -Force }

# --- 1. payload -> clipboard -------------------------------------------------
$html = [System.IO.File]::ReadAllText($payloadFull)
$data = New-Object System.Windows.Forms.DataObject
$data.SetData('HTML Format', $html)
[System.Windows.Forms.Clipboard]::SetDataObject($data, $true)
Write-Host ("[1] clipboard <- " + $html.Length + " chars (" + $name + ")")

# --- 2. fokus Figma ---------------------------------------------------------
$focus = Focus-Window -ProcessName Figma
Write-Host ("[2] focus ok=" + $focus.Ok + " title=" + $focus.Title)
if (-not $focus.Ok) {
    throw ("gagal memfokuskan Figma; foreground = " + $focus.ForegroundTitle)
}

# --- 3. klik canvas ---------------------------------------------------------
$click = Click-WindowPoint -Hwnd $focus.Hwnd -FracX $ClickX -FracY $ClickY
Write-Host ("[3] clicked " + $click.X + "," + $click.Y + " in " + $click.W + "x" + $click.H)

# pastikan fokus tetap di Figma setelah klik
$fg = [W32focus]::GetForegroundWindow()
if ($fg -ne $focus.Hwnd) {
    Write-Host ("[3b] fokus berpindah ke " + [W32focus]::TitleOf($fg) + ", fokus ulang")
    $focus = Focus-Window -ProcessName Figma
}

# --- 4. paste ---------------------------------------------------------------
Send-Keys('{ESC}')
Start-Sleep -Milliseconds 300
Send-Keys('^v')
Start-Sleep -Milliseconds $PasteWaitMs
Write-Host "[4] Ctrl+V sent (+$PasteWaitMs ms)"

if ($SelectAllFirst) {
    Send-Keys('^a')
    Start-Sleep -Milliseconds 900
}

# --- 5. salin balik ---------------------------------------------------------
Send-Keys('^c')
Start-Sleep -Milliseconds $CopyWaitMs

$obj = [System.Windows.Forms.Clipboard]::GetDataObject()
$hasHtml = $obj.GetDataPresent('HTML Format')
$copiedLen = 0
if ($hasHtml) {
    $copied = [string]$obj.GetData('HTML Format')
    $copiedLen = $copied.Length
    [System.IO.File]::WriteAllText($copyFile, $copied)
}

$unchanged = ($hasHtml -and $copiedLen -eq $html.Length)

Write-Host ("[5] copied back " + $copiedLen + " chars (payload was " + $html.Length + ")")
if ($unchanged) {
    Write-Host "[5b] PERINGATAN: clipboard tidak berubah -> Ctrl+C tidak sampai ke Figma"
}

Write-Output "ROUND=$name"
Write-Output "MARKER=$Marker"
Write-Output "COPYFILE=$copyFile"
Write-Output "HASHtml=$hasHtml"
Write-Output "UNCHANGED=$unchanged"
