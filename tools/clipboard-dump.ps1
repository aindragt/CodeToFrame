# Dump semua format clipboard dari Windows Clipboard ke folder out.
# Pakai: powershell -STA -ExecutionPolicy Bypass -File tools\clipboard-dump.ps1
# Jalankan setelah menekan Ctrl+C pada objek di Figma.

param(
    [string]$OutDir = ""
)

Set-StrictMode -Version Latest
Add-Type -AssemblyName System.Windows.Forms

if (-not $OutDir) {
    $OutDir = Join-Path $PSScriptRoot "..\spikes\clipboard-dump\out"
}

$stamp = Get-Date -Format "yyyyMMdd-HHmmss"
$dir = Join-Path $OutDir $stamp
New-Item -ItemType Directory -Force -Path $dir | Out-Null
$summary = Join-Path $dir "summary.txt"

function Get-ClipDataObject {
    for ($i = 0; $i -lt 10; $i++) {
        try {
            $d = [System.Windows.Forms.Clipboard]::GetDataObject()
            if ($d) { return $d }
        } catch { }
        Start-Sleep -Milliseconds 200
    }
    return $null
}

$do = Get-ClipDataObject
if (-not $do) {
    Write-Host "Clipboard kosong atau tidak bisa dibaca."
    exit 1
}

$allFormats = $do.GetFormats($true)
$nativeFormats = $do.GetFormats($false)

$lines = @()
$lines += "Dump: $stamp"
$lines += "Formats (all): $($allFormats -join ', ')"
$lines += "Formats (native): $($nativeFormats -join ', ')"
$lines += ""

foreach ($fmt in $allFormats) {
    $safe = ($fmt -replace '[^A-Za-z0-9._-]', '_')
    $entry = "== $fmt =="
    try {
        $data = $do.GetData($fmt)
    } catch {
        $lines += "$entry ERROR: $($_.Exception.Message)"
        continue
    }

    if ($null -eq $data) {
        $lines += "$entry null"
        continue
    }

    $typeName = $data.GetType().FullName

    if ($data -is [System.IO.MemoryStream]) {
        $bytes = $data.ToArray()
        $path = Join-Path $dir "$safe.bin"
        [System.IO.File]::WriteAllBytes($path, $bytes)
        $entry += " type=$typeName size=$($bytes.Length) file=$safe.bin"
    } elseif ($data -is [byte[]]) {
        $path = Join-Path $dir "$safe.bin"
        [System.IO.File]::WriteAllBytes($path, $data)
        $entry += " type=$typeName size=$($data.Length) file=$safe.bin"
    } elseif ($data -is [string]) {
        $path = Join-Path $dir "$safe.txt"
        [System.IO.File]::WriteAllText($path, $data, [System.Text.Encoding]::UTF8)
        $entry += " type=$typeName chars=$($data.Length) file=$safe.txt"
    } else {
        $path = Join-Path $dir "$safe.txt"
        $text = try { $data.ToString() } catch { "<ToString failed>" }
        [System.IO.File]::WriteAllText($path, $text, [System.Text.Encoding]::UTF8)
        $entry += " type=$typeName (converted) file=$safe.txt"
    }

    if ($data -is [System.IO.MemoryStream] -or $data -is [byte[]]) {
        $bytes = if ($data -is [System.IO.MemoryStream]) { $data.ToArray() } else { $data }
        $sha = [System.Security.Cryptography.SHA256]::Create().ComputeHash($bytes)
        $entry += " sha256=$([BitConverter]::ToString($sha).Replace('-','').ToLower())"
    }

    $lines += $entry
}

$lines | Set-Content -Path $summary -Encoding UTF8
Write-Host "Dump tersimpan di: $dir"
Write-Host ""
$lines | ForEach-Object { Write-Host $_ }
