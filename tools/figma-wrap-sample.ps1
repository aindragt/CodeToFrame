# Buat satu TEXT layer yang wrap di Figma, copy, lalu dump clipboard-nya.
#
# Tujuannya ground truth: bagaimana Figma mengisi derivedTextData untuk teks
# multi-baris (baselines, glyph per baris, lineY, logicalIndexToCharacterOffsetMap).
# Tanpa sampel ini, layout multi-baris hanya tebakan.
#
# Layer dibiarkan di file (tidak dihapus), sesuai kebiasaan repo ini. Teks yang
# diketik polos ASCII supaya aman untuk SendKeys.
#
# Pakai:
#   powershell -STA -ExecutionPolicy Bypass -File tools\figma-wrap-sample.ps1

param(
    [double]$StartFracX = 0.62,
    [double]$StartFracY = 0.16,
    [int]$BoxWidthPx = 240,
    [int]$BoxHeightPx = 90,
    [string]$Text = "The quick brown fox jumps over the lazy dog and keeps on running until this line wraps several times."
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

. "$PSScriptRoot\win-focus.ps1"
Add-Type -AssemblyName System.Windows.Forms

$res = Focus-Window -ProcessName Figma
if (-not $res.Ok) { throw ("tidak bisa memfokuskan Figma: " + $res.ForegroundTitle) }
$hwnd = $res.Hwnd

$r = New-Object W32focus+RECT
[void][W32focus]::GetWindowRect($hwnd, [ref]$r)
$w = $r.Right - $r.Left
$h = $r.Bottom - $r.Top

function Move-To([int]$x, [int]$y) {
    [void][W32focus]::SetCursorPos($x, $y)
    Start-Sleep -Milliseconds 40
}

$ax = $r.Left + [int]($w * $StartFracX)
$ay = $r.Top + [int]($h * $StartFracY)
$bx = $ax + $BoxWidthPx
$by = $ay + $BoxHeightPx

# Fokus ke canvas dan lepas seleksi apa pun.
[void](Click-WindowPoint -Hwnd $hwnd -FracX $StartFracX -FracY $StartFracY -PauseMs 500)
[System.Windows.Forms.SendKeys]::SendWait('{ESC}')
Start-Sleep -Milliseconds 400

# Alat teks, lalu drag kotak berukuran tetap: ini yang membuat teks wrap.
[System.Windows.Forms.SendKeys]::SendWait('t')
Start-Sleep -Milliseconds 500
Move-To $ax $ay
[W32focus]::mouse_event([W32focus]::LD, 0, 0, 0, [IntPtr]::Zero)
Start-Sleep -Milliseconds 120
for ($i = 1; $i -le 8; $i++) {
    Move-To ($ax + [int](($bx - $ax) * $i / 8)) ($ay + [int](($by - $ay) * $i / 8))
}
Start-Sleep -Milliseconds 120
[W32focus]::mouse_event([W32focus]::LU, 0, 0, 0, [IntPtr]::Zero)
Start-Sleep -Milliseconds 700

# Ketik kalimatnya; teks akan membungkus di lebar kotak.
[System.Windows.Forms.SendKeys]::SendWait($Text)
Start-Sleep -Milliseconds 900

# Selesai edit -> layer terpilih, lalu copy.
[System.Windows.Forms.SendKeys]::SendWait('{ESC}')
Start-Sleep -Milliseconds 600
[System.Windows.Forms.SendKeys]::SendWait('^c')
Start-Sleep -Milliseconds 2500

Write-Output ("box: " + $ax + "," + $ay + " -> " + $bx + "," + $by + " (window " + $w + "x" + $h + ")")
Write-Output "Ctrl+C sent; clipboard now holds the wrapped text layer."
