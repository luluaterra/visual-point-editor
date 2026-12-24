using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Windows.Forms;

[assembly: AssemblyTitle("可视化点位编辑器")]
[assembly: AssemblyDescription("AI 图片点位与 XY 数据编辑器启动器")]
[assembly: AssemblyProduct("可视化点位编辑器")]
[assembly: AssemblyVersion("1.35.0.0")]

internal static class Program
{
    [STAThread]
    private static int Main()
    {
        var baseDir = AppDomain.CurrentDomain.BaseDirectory;
        var scriptPath = Path.Combine(baseDir, "launcher.js");
        var nodePath = FindNode(baseDir);
        if (nodePath == null || !File.Exists(scriptPath))
        {
            MessageBox.Show(
                "未找到 Node.js 或 launcher.js。请先安装 Node.js 22+，并确认文件位于 EXE 同目录。",
                "可视化点位编辑器",
                MessageBoxButtons.OK,
                MessageBoxIcon.Error);
            return 1;
        }

        var startInfo = new ProcessStartInfo
        {
            FileName = nodePath,
            Arguments = Quote(scriptPath),
            WorkingDirectory = baseDir,
            UseShellExecute = false,
            CreateNoWindow = true,
            WindowStyle = ProcessWindowStyle.Hidden
        };

        try
        {
            using (var child = Process.Start(startInfo))
            {
                if (child == null)
                {
                    throw new InvalidOperationException("Node.js 启动失败。");
                }
                child.WaitForExit();
                return child.ExitCode;
            }
        }
        catch (Exception error)
        {
            MessageBox.Show(
                "启动编辑器失败：\n" + error.Message,
                "可视化点位编辑器",
                MessageBoxButtons.OK,
                MessageBoxIcon.Error);
            return 1;
        }
    }

    private static string FindNode(string baseDir)
    {
        var candidates = new[]
        {
            Path.Combine(baseDir, "node.exe"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "nodejs", "node.exe"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "nodejs", "node.exe")
        };

        foreach (var candidate in candidates)
        {
            if (!string.IsNullOrEmpty(candidate) && File.Exists(candidate))
            {
                return candidate;
            }
        }

        var path = Environment.GetEnvironmentVariable("PATH") ?? string.Empty;
        foreach (var folder in path.Split(Path.PathSeparator))
        {
            if (string.IsNullOrWhiteSpace(folder))
            {
                continue;
            }
            var candidate = Path.Combine(folder.Trim(), "node.exe");
            if (File.Exists(candidate))
            {
                return candidate;
            }
        }

        return null;
    }

    private static string Quote(string value)
    {
        return "\"" + value.Replace("\"", "\\\"") + "\"";
    }
}
