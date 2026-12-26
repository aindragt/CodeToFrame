# Baca isi clipboard mentah dari sisi Windows, tanpa lewat browser.
#
# Ini ground truth: apa yang benar-benar ada di clipboard, yang akan dibaca
# Figma saat Ctrl+V. Read-back lewat navigator.clipboard di halaman bisa
# disanitasi Chrome, jadi hasilnya tidak bisa dipakai untuk menyimpulkan apa pun
# tentang apa yang ditulis.
#
# Pakai: powershell -STA -ExecutionPolicy Bypass -File tools\read-clipboard.ps1 -Out <file>

param(
    [Parameter(Mandatory = $true)][string]$Out
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.Windows.Forms

$obj = [System.Windows.Forms.Clipboard]::GetDataObject()
if ($null -eq $obj) {
    Write-Output "CLIPBOARD=empty"
    exit 1
}

$formats = $obj.GetFormats()
Write-Output ("FORMATS=" + ($formats -join "|"))

if (-not $obj.GetDataPresent('HTML Format')) {
    Write-Output "HTML_FORMAT=absent"
    exit 1
}

$html = [string]$obj.GetData('HTML Format')
[System.IO.File]::WriteAllText($Out, $html)

Write-Output "HTML_FORMAT=present"
Write-Output ("CHARS=" + $html.Length)
Write-Output ("BYTES=" + [System.Text.Encoding]::UTF8.GetByteCount($html))
Write-Output ("HAS_BOM=" + $html.StartsWith([char]0xFEFF))
Write-Output ("HAS_FIGMA_MARKER=" + $html.Contains('<!--(figma)'))
Write-Output ("HAS_ESCAPED_MARKER=" + $html.Contains('&lt;!--(figma)'))
Write-Output ("HAS_HTML_TAG=" + $html.Contains('<html>'))
Write-Output ("HAS_BODY_TAG=" + $html.Contains('<body>'))
Write-Output ("SAVED=" + $Out)
