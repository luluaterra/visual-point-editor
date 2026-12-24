# Verify the Windows command-line quoting helper in src/native/update_manager.cs.
# The real parser (CommandLineToArgvW) is used, not a re-implementation of the rules.
# Run from the project root:  powershell.exe -NoProfile -ExecutionPolicy Bypass -File tests/verify_quote_arg.ps1
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$sourcePath = Join-Path $root 'src\native\update_manager.cs'
if (-not (Test-Path -LiteralPath $sourcePath)) { throw "missing $sourcePath" }

$text = [System.IO.File]::ReadAllText($sourcePath)

# Extract the production QuoteArg method (brace matching; the method body has no braces in literals).
$start = $text.IndexOf('private static string QuoteArg(string value)')
if ($start -lt 0) { throw 'QuoteArg not found' }
$braceStart = $text.IndexOf('{', $start)
$depth = 0
$end = -1
for ($i = $braceStart; $i -lt $text.Length; $i++) {
    if ($text[$i] -eq '{') { $depth++ }
    elseif ($text[$i] -eq '}') {
        $depth--
        if ($depth -eq 0) { $end = $i; break }
    }
}
if ($end -lt 0) { throw 'unterminated QuoteArg' }
$method = $text.Substring($start, $end - $start + 1)
# The production method is private; make the extracted copy callable from the test class.
$method = $method.Replace('private static string QuoteArg', 'public static string QuoteArg')

$template = @'
using System;
using System.Text;
using System.Runtime.InteropServices;

public static class QuoteProbe
{
__METHOD__
}

// The pre-fix implementation, kept only to prove the test can detect the bug.
public static class LegacyQuoteProbe
{
    public static string Quote(string value)
    {
        return "\"" + value.Replace("\"", "\\\"") + "\"";
    }
}

public static class ArgvProbe
{
    [DllImport("shell32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr CommandLineToArgvW(string lpCmdLine, out int pNumArgs);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr LocalFree(IntPtr hMem);

    public static string[] Parse(string commandLine)
    {
        int count;
        IntPtr ptr = CommandLineToArgvW(commandLine, out count);
        if (ptr == IntPtr.Zero) throw new InvalidOperationException("CommandLineToArgvW failed");
        try
        {
            string[] result = new string[count];
            for (int i = 0; i < count; i++)
            {
                IntPtr item = Marshal.ReadIntPtr(ptr, i * IntPtr.Size);
                result[i] = Marshal.PtrToStringUni(item);
            }
            return result;
        }
        finally { LocalFree(ptr); }
    }
}
'@
$code = $template.Replace('__METHOD__', $method)
Add-Type -TypeDefinition $code -Language CSharp

$failed = 0
function Check([string]$name, [bool]$ok, [string]$detail) {
    if ($ok) { Write-Output ("PASS  " + $name) }
    else { Write-Output ("FAIL  " + $name + "  " + $detail); $script:failed++ }
}

# 1) trailing backslash directory (the original failure: E:\app\ made \" escape the closing quote)
$target = 'E:\app\'
$argv = [ArgvProbe]::Parse('--target ' + [QuoteProbe]::QuoteArg($target) + ' --parent 4242 --current ' + [QuoteProbe]::QuoteArg('1.86.0.0'))
Check 'trailing backslash: token count' ($argv.Count -eq 6) ('got ' + $argv.Count + ': ' + ($argv -join ' | '))
Check 'trailing backslash: target value' ($argv.Count -eq 6 -and $argv[1] -eq $target) ('got ' + ($argv[1]))
Check 'trailing backslash: parent survives' ($argv.Count -eq 6 -and $argv[2] -eq '--parent' -and $argv[3] -eq '4242') ('got ' + ($argv -join ' | '))
Check 'trailing backslash: current survives' ($argv.Count -eq 6 -and $argv[4] -eq '--current' -and $argv[5] -eq '1.86.0.0') ('got ' + ($argv -join ' | '))

# 2) spaces + trailing backslash
$target2 = 'C:\Program Files\XY Tool\'
$argv2 = [ArgvProbe]::Parse('--target ' + [QuoteProbe]::QuoteArg($target2) + ' --parent 7')
Check 'spaces: target value' ($argv2.Count -eq 4 -and $argv2[1] -eq $target2) ('got ' + ($argv2 -join ' | '))

# 3) no trailing separator
$argv3 = [ArgvProbe]::Parse('--target ' + [QuoteProbe]::QuoteArg('C:\tools\app') + ' --parent 7')
Check 'no trailing separator' ($argv3.Count -eq 4 -and $argv3[1] -eq 'C:\tools\app') ('got ' + ($argv3 -join ' | '))

# 4) embedded quote (unusual but must round-trip)
$target4 = 'C:\a"b\'
$argv4 = [ArgvProbe]::Parse('--target ' + [QuoteProbe]::QuoteArg($target4) + ' --parent 7')
Check 'embedded quote' ($argv4.Count -eq 4 -and $argv4[1] -eq $target4) ('got ' + ($argv4 -join ' | '))

# 5) empty value
$argv5 = [ArgvProbe]::Parse('--x ' + [QuoteProbe]::QuoteArg(''))
Check 'empty value' ($argv5.Count -eq 2 -and $argv5[1] -eq '') ('got ' + ($argv5 -join ' | '))

# 6) the legacy implementation must FAIL the same case (proves this test has teeth)
$legacy = [ArgvProbe]::Parse('--target ' + [LegacyQuoteProbe]::Quote($target) + ' --parent 4242 --current ' + [LegacyQuoteProbe]::Quote('1.86.0.0'))
Check 'legacy implementation is detected as broken' ($legacy.Count -ne 6) ('legacy unexpectedly parsed into ' + $legacy.Count + ' tokens')

if ($failed -gt 0) {
    throw ("quote arg verification failed: " + $failed + " case(s)")
}
Write-Output 'QuoteArg verification passed.'
