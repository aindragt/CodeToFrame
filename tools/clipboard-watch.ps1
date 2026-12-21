# Tunggu clipboard berubah, lalu jalankan clipboard-dump.ps1.
# Pakai: powershell -STA -ExecutionPolicy Bypass -File tools\clipboard-watch.ps1 [-TimeoutSec 120]

param(
    [int]$TimeoutSec = 120
)

Set-StrictMode -Version Latest
Add-Type -AssemblyName System.Windows.Forms

function Snapshot {
    try {
        $d = [System.Windows.Forms.Clipboard]::GetDataObject()
        if (-not $d) { return "" }
        $fmt = ($d.GetFormats($true) | Sort-Object) -join '|'
        $txt = ""
        if ($d.GetDataPresent([System.Windows.Forms.DataFormats]::UnicodeText)) {
            $txt = [string]$d.GetData([System.Windows.Forms.DataFormats]::UnicodeText)
        }
        return "$fmt::$($txt.GetHashCode())::$($txt.Length)"
    } catch {
        return ""
    }
}

$baseline = Snapshot
Write-Host "Menunggu perubahan clipboard (maks $TimeoutSec dtk)... Salin objek dari Figma dengan Ctrl+C."
$sw = [System.Diagnostics.Stopwatch]::StartNew()

while ($sw.Elapsed.TotalSeconds -lt $TimeoutSec) {
    Start-Sleep -Milliseconds 300
    $now = Snapshot
    if ($now -and $now -ne $baseline) {
        Start-Sleep -Milliseconds 800
        Write-Host "Clipboard berubah, mendump..."
        & (Join-Path $PSScriptRoot "clipboard-dump.ps1")
        exit 0
    }
}

Write-Host "Timeout: clipboard tidak berubah."
exit 2
