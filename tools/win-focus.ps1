# Utilitas fokus jendela yang benar-benar bekerja di Windows.
#
# `SetForegroundWindow` dari proses background diblokir Windows: OS hanya
# mengizinkan proses yang sedang menjadi foreground untuk memindahkan
# foreground. Trik yang dipakai di sini:
#
#   1. kirim satu ketukan ALT (membuat thread kita "punya" input terakhir)
#   2. AttachThreadInput ke thread jendela target
#   3. SetForegroundWindow + BringWindowToTop
#   4. Lepas attach
#   5. verifikasi dengan GetForegroundWindow
#
# Dipakai lewat dot-sourcing:
#   . "$PSScriptRoot\win-focus.ps1"
#   $ok = Focus-Window -ProcessName Figma

Add-Type -AssemblyName System.Windows.Forms

if (-not ('W32focus' -as [type])) {
Add-Type @"
using System;
using System.Runtime.InteropServices;

public class W32focus {
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern IntPtr SetActiveWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
    [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint attach, uint attachTo, bool attachFlag);
    [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
    [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint d, IntPtr e);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT r);
    [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr hWnd);

    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
    public const uint LD = 0x0002, LU = 0x0004;

    public static string TitleOf(IntPtr hWnd) {
        int len = GetWindowTextLength(hWnd);
        if (len <= 0) return "";
        var sb = new System.Text.StringBuilder(len + 2);
        GetWindowText(hWnd, sb, sb.Capacity);
        return sb.ToString();
    }

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr hWnd, System.Text.StringBuilder text, int maxCount);
}
"@
}

function Focus-Window {
    param(
        [Parameter(Mandatory = $true)][string]$ProcessName,
        [int]$SettleMs = 900,
        [int]$Attempts = 4
    )

    $proc = Get-Process $ProcessName -ErrorAction SilentlyContinue |
        Where-Object { $_.MainWindowHandle -ne 0 } |
        Sort-Object -Property MainWindowHandle -Descending |
        Select-Object -First 1
    if (-not $proc) { throw "proses '$ProcessName' dengan jendela tidak ditemukan" }

    $hwnd = $proc.MainWindowHandle

    for ($attempt = 1; $attempt -le $Attempts; $attempt++) {
        # 1. ketuk ALT supaya Windows mengizinkan kita memindahkan foreground
        try { [System.Windows.Forms.SendKeys]::SendWait('%') } catch {}
        Start-Sleep -Milliseconds 140

        $pidRef = [uint32]0
        $targetThread = [W32focus]::GetWindowThreadProcessId($hwnd, [ref]$pidRef)
        $ourThread = [W32focus]::GetCurrentThreadId()
        $fgRef = [uint32]0
        $fgWindow = [W32focus]::GetForegroundWindow()
        $foregroundThread = [W32focus]::GetWindowThreadProcessId($fgWindow, [ref]$fgRef)

        $attachedSelf = $false
        $attachedFg = $false
        try {
            if ($ourThread -ne $targetThread) {
                $attachedSelf = [W32focus]::AttachThreadInput($ourThread, $targetThread, $true)
            }
            if ($foregroundThread -ne 0 -and $foregroundThread -ne $targetThread) {
                $attachedFg = [W32focus]::AttachThreadInput($foregroundThread, $targetThread, $true)
            }

            if ([W32focus]::IsIconic($hwnd)) { [void][W32focus]::ShowWindow($hwnd, 9) }
            [void][W32focus]::BringWindowToTop($hwnd)
            [void][W32focus]::SetForegroundWindow($hwnd)
            [void][W32focus]::SetActiveWindow($hwnd)
        } finally {
            if ($attachedFg) { [void][W32focus]::AttachThreadInput($foregroundThread, $targetThread, $false) }
            if ($attachedSelf) { [void][W32focus]::AttachThreadInput($ourThread, $targetThread, $false) }
        }

        Start-Sleep -Milliseconds $SettleMs

        if ([W32focus]::GetForegroundWindow() -eq $hwnd) {
            return [pscustomobject]@{
                Ok              = $true
                Hwnd            = $hwnd
                Title           = $proc.MainWindowTitle
                Foreground      = $hwnd
                ForegroundTitle = $proc.MainWindowTitle
                Attempts        = $attempt
            }
        }

        # Fallback: klik di dalam area jendela (klik biasanya mengangkat jendela).
        $r = New-Object W32focus+RECT
        [void][W32focus]::GetWindowRect($hwnd, [ref]$r)
        $cx = $r.Left + [int](($r.Right - $r.Left) * 0.2)
        $cy = $r.Top + [int](($r.Bottom - $r.Top) * 0.03)
        [void][W32focus]::SetCursorPos($cx, $cy)
        Start-Sleep -Milliseconds 120
        [W32focus]::mouse_event([W32focus]::LD, 0, 0, 0, [IntPtr]::Zero)
        Start-Sleep -Milliseconds 70
        [W32focus]::mouse_event([W32focus]::LU, 0, 0, 0, [IntPtr]::Zero)
        Start-Sleep -Milliseconds 700
    }

    $nowForeground = [W32focus]::GetForegroundWindow()
    return [pscustomobject]@{
        Ok              = ($nowForeground -eq $hwnd)
        Hwnd            = $hwnd
        Title           = $proc.MainWindowTitle
        Foreground      = $nowForeground
        ForegroundTitle = [W32focus]::TitleOf($nowForeground)
        Attempts        = $Attempts
    }
}

function Click-WindowPoint {
    param(
        [Parameter(Mandatory = $true)][IntPtr]$Hwnd,
        [double]$FracX = 0.55,
        [double]$FracY = 0.45,
        [int]$PauseMs = 800
    )

    $r = New-Object W32focus+RECT
    [void][W32focus]::GetWindowRect($Hwnd, [ref]$r)
    $w = $r.Right - $r.Left
    $h = $r.Bottom - $r.Top
    $x = $r.Left + [int]($w * $FracX)
    $y = $r.Top + [int]($h * $FracY)

    [void][W32focus]::SetCursorPos($x, $y)
    Start-Sleep -Milliseconds 220
    [W32focus]::mouse_event([W32focus]::LD, 0, 0, 0, [IntPtr]::Zero)
    Start-Sleep -Milliseconds 70
    [W32focus]::mouse_event([W32focus]::LU, 0, 0, 0, [IntPtr]::Zero)
    Start-Sleep -Milliseconds $PauseMs

    return [pscustomobject]@{ X = $x; Y = $y; W = $w; H = $h }
}
