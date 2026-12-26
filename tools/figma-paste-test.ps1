# Uji paste Figma tanpa tangan manusia.
#
# Alur: pasang payload di clipboard -> fokus jendela Figma -> klik canvas ->
# Ctrl+V -> tunggu -> Ctrl+A -> Ctrl+C -> simpan isi clipboard ke file.
# Kalau Figma menolak payload, clipboard hasil Ctrl+C tidak akan berisi
# scene yang kita kirim, jadi hasilnya bisa dinilai objektif tanpa mata.
#
# Pakai: powershell -STA -ExecutionPolicy Bypass -File tools\figma-paste-test.ps1 <payload.html> <dump.txt>

param(
    [Parameter(Mandatory = $true)][string]$PayloadPath,
    [Parameter(Mandatory = $true)][string]$DumpPath,
    [int]$WaitAfterPasteMs = 3500,
    [int]$WaitAfterCopyMs = 1500
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

Add-Type @"
using System;
using System.Runtime.InteropServices;
public class Win32 {
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
    [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, IntPtr dwExtraInfo);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
    public const uint LEFTDOWN = 0x0002;
    public const uint LEFTUP   = 0x0004;
}
"@

function Send-Keys {
    param([string]$Keys)
    [System.Windows.Forms.SendKeys]::SendWait($Keys)
}

# --- 1. payload ke clipboard -------------------------------------------------
$html = [System.IO.File]::ReadAllText($PayloadPath)
$data = New-Object System.Windows.Forms.DataObject
$data.SetData('HTML Format', $html)
[System.Windows.Forms.Clipboard]::SetDataObject($data, $true)
Write-Host ("clipboard set: " + $html.Length + " chars from " + $PayloadPath)

# --- 2. cari jendela Figma ---------------------------------------------------
$proc = Get-Process Figma -ErrorAction SilentlyContinue |
    Where-Object { $_.MainWindowHandle -ne 0 } |
    Select-Object -First 1
if (-not $proc) { throw "jendela Figma tidak ditemukan" }
$hwnd = $proc.MainWindowHandle
Write-Host ("figma window: " + $proc.MainWindowTitle + " hwnd=" + $hwnd)

[void][Win32]::ShowWindow($hwnd, 9)          # SW_RESTORE
[void][Win32]::SetForegroundWindow($hwnd)
Start-Sleep -Milliseconds 900

$rect = New-Object Win32+RECT
[void][Win32]::GetWindowRect($hwnd, [ref]$rect)
$w = $rect.Right - $rect.Left
$h = $rect.Bottom - $rect.Top
Write-Host ("window rect: " + $rect.Left + "," + $rect.Top + " " + $w + "x" + $h)

# Klik di tengah area canvas (agak ke kanan-tengah, menghindari panel kiri).
$clickX = $rect.Left + [int]($w * 0.55)
$clickY = $rect.Top + [int]($h * 0.45)
Write-Host ("clicking canvas at " + $clickX + "," + $clickY)

[void][Win32]::SetCursorPos($clickX, $clickY)
Start-Sleep -Milliseconds 250
[Win32]::mouse_event([Win32]::LEFTDOWN, 0, 0, 0, [IntPtr]::Zero)
Start-Sleep -Milliseconds 60
[Win32]::mouse_event([Win32]::LEFTUP, 0, 0, 0, [IntPtr]::Zero)
Start-Sleep -Milliseconds 700

if ([Win32]::GetForegroundWindow() -ne $hwnd) {
    Write-Host "WARNING: Figma bukan foreground window, hasil mungkin tidak sah"
}

# --- 3. paste ----------------------------------------------------------------
Send-Keys('{ESC}')
Start-Sleep -Milliseconds 300
Write-Host "sending Ctrl+V"
Send-Keys('^v')
Start-Sleep -Milliseconds $WaitAfterPasteMs

# --- 4. salin balik apa pun yang sekarang ada ------------------------------
Write-Host "sending Ctrl+A then Ctrl+C"
Send-Keys('^a')
Start-Sleep -Milliseconds 500
Send-Keys('^c')
Start-Sleep -Milliseconds $WaitAfterCopyMs

# --- 5. dump clipboard -------------------------------------------------------
$out = [System.Collections.Generic.List[string]]::new()
$obj = [System.Windows.Forms.Clipboard]::GetDataObject()
$formats = $obj.GetFormats($true)
$out.Add('formats: ' + ($formats -join ', '))

$stamp = (Get-Date).ToString('yyyyMMdd-HHmmss')
$dir = Split-Path -Parent $DumpPath
if ($dir -and -not (Test-Path $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }

if ($obj.GetDataPresent('HTML Format')) {
    $resultHtml = [string]$obj.GetData('HTML Format')
    $htmlPath = [System.IO.Path]::ChangeExtension($DumpPath, $null) + 'html'
    [System.IO.File]::WriteAllText($htmlPath, $resultHtml)
    $out.Add('html length: ' + $resultHtml.Length)
    $out.Add('html saved: ' + $htmlPath)
} else {
    $out.Add('HTML Format NOT present after Ctrl+C')
}

if ($obj.GetDataPresent([System.Windows.Forms.DataFormats]::UnicodeText)) {
    $out.Add('text: ' + [string]$obj.GetData([System.Windows.Forms.DataFormats]::UnicodeText))
}

$out | Set-Content -Path $DumpPath -Encoding UTF8
$out | ForEach-Object { Write-Host $_ }
Write-Host ("dump: " + $DumpPath)
