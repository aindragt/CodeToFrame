# Set isi clipboard dari file HTML CF_HTML (hasil tools/figma-clipboard.mjs).
# Pakai: powershell -STA -ExecutionPolicy Bypass -File tools\set-clipboard-html.ps1 <file>

param(
    [Parameter(Mandatory = $true)][string]$Path
)

Set-StrictMode -Version Latest
Add-Type -AssemblyName System.Windows.Forms

$html = [System.IO.File]::ReadAllText($Path)
$data = New-Object System.Windows.Forms.DataObject
$data.SetData("HTML Format", $html)
[System.Windows.Forms.Clipboard]::SetDataObject($data, $true)

$check = [System.Windows.Forms.Clipboard]::GetDataObject()
Write-Host "Clipboard diset. Formats: $(($check.GetFormats($true)) -join ', ')"
