param([string]$Path)
Set-StrictMode -Version Latest
Add-Type -AssemblyName System.Windows.Forms
$d = [System.Windows.Forms.Clipboard]::GetDataObject()
Write-Host ("formats: " + ($d.GetFormats($true) -join ', '))
if ($d.GetDataPresent('HTML Format')) {
    $html = [string]$d.GetData('HTML Format')
    $file = [System.IO.File]::ReadAllText($Path)
    Write-Host ("clipboard length: " + $html.Length)
    Write-Host ("file length:      " + $file.Length)
    Write-Host ("identical:        " + ($html -eq $file))
    if ($html -ne $file) {
        $n = [Math]::Min($html.Length, $file.Length)
        for ($i = 0; $i -lt $n; $i++) {
            if ($html[$i] -ne $file[$i]) {
                Write-Host ("first diff at " + $i)
                Write-Host ("clipboard: " + $html.Substring([Math]::Max(0,$i-40), [Math]::Min(80, $html.Length-[Math]::Max(0,$i-40))))
                Write-Host ("file:      " + $file.Substring([Math]::Max(0,$i-40), [Math]::Min(80, $file.Length-[Math]::Max(0,$i-40))))
                break
            }
        }
    }
} else {
    Write-Host "HTML Format NOT present on clipboard"
}
