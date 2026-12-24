param(
  [string]$TitlePrefix = '可视化点位编辑器',
  [int]$TimeoutMs = 10000
)

$ErrorActionPreference = 'SilentlyContinue'

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class XyEditorWindow {
    [StructLayout(LayoutKind.Sequential)]
    public struct RECT {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    [DllImport("user32.dll")]
    public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);

    [DllImport("user32.dll")]
    public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int x, int y, int cx, int cy, uint flags);

    [DllImport("user32.dll")]
    public static extern bool ShowWindowAsync(IntPtr hWnd, int command);

    [DllImport("user32.dll")]
    public static extern bool SetForegroundWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int maxCount);

    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr hWnd);

    private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    private static string Compact(string value) {
        var compact = new StringBuilder(value.Length);
        foreach (var ch in value) {
            if (!Char.IsWhiteSpace(ch)) {
                compact.Append(ch);
            }
        }
        return compact.ToString();
    }

    public static IntPtr FindWindowByTitlePrefix(string prefix) {
        IntPtr found = IntPtr.Zero;
        if (String.IsNullOrEmpty(prefix)) {
            return found;
        }
        var compactPrefix = Compact(prefix);
        EnumWindows((hWnd, lParam) => {
            if (!IsWindowVisible(hWnd)) {
                return true;
            }
            var text = new StringBuilder(512);
            GetWindowText(hWnd, text, text.Capacity);
            var title = text.ToString();
            if (text.Length > 0 && (title.StartsWith(prefix, StringComparison.OrdinalIgnoreCase) || Compact(title).StartsWith(compactPrefix, StringComparison.OrdinalIgnoreCase))) {
                found = hWnd;
                return false;
            }
            return true;
        }, IntPtr.Zero);
        return found;
    }

    public static readonly IntPtr HWND_TOP = IntPtr.Zero;
    public const uint SWP_SHOWWINDOW = 0x0040;
}
'@
Add-Type -AssemblyName System.Windows.Forms

$workArea = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
$deadline = [DateTime]::UtcNow.AddMilliseconds([Math]::Max(1000, $TimeoutMs))
$settleUntil = $null
$foregroundSet = $false

while ([DateTime]::UtcNow -lt $deadline) {
  $handle = [XyEditorWindow]::FindWindowByTitlePrefix($TitlePrefix)

  if ($handle -ne [IntPtr]::Zero) {
    [XyEditorWindow]::ShowWindowAsync($handle, 9) | Out-Null
    Start-Sleep -Milliseconds 50
    $rect = New-Object XyEditorWindow+RECT
    if ([XyEditorWindow]::GetWindowRect($handle, [ref]$rect)) {
      $width = [Math]::Max(1, $rect.Right - $rect.Left)
      $height = [Math]::Max(1, $rect.Bottom - $rect.Top)
      $x = [Math]::Max($workArea.Left, [Math]::Round($workArea.Left + ($workArea.Width - $width) / 2))
      $y = [Math]::Max($workArea.Top, [Math]::Round($workArea.Top + ($workArea.Height - $height) / 2))
      if ([Math]::Abs($rect.Left - $x) -gt 2 -or [Math]::Abs($rect.Top - $y) -gt 2) {
        [XyEditorWindow]::SetWindowPos($handle, [XyEditorWindow]::HWND_TOP, $x, $y, $width, $height, [XyEditorWindow]::SWP_SHOWWINDOW) | Out-Null
      }
      if (-not $foregroundSet) {
        [XyEditorWindow]::SetForegroundWindow($handle) | Out-Null
        $foregroundSet = $true
      }
      if ($null -eq $settleUntil) {
        # Chrome may restore the saved bounds after the first frame is shown;
        # keep correcting briefly so that late restoration cannot put it at (10,10).
        $settleUntil = [DateTime]::UtcNow.AddMilliseconds(5000)
      }
      if ([DateTime]::UtcNow -ge $settleUntil) {
        exit 0
      }
    } else {
      $settleUntil = $null
    }
  } else {
    $settleUntil = $null
    $foregroundSet = $false
  }
  Start-Sleep -Milliseconds 120
}

exit 1
