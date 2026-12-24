using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.Serialization;
using System.Runtime.Serialization.Json;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Windows.Forms;

[DataContract]
internal sealed class UpdateFile
{
    [DataMember(Name = "path")]
    public string Path { get; set; }

    [DataMember(Name = "size")]
    public long Size { get; set; }

    [DataMember(Name = "sha256")]
    public string Sha256 { get; set; }
}

[DataContract]
internal sealed class UpdateManifest
{
    [DataMember(Name = "format")]
    public string Format { get; set; }

    [DataMember(Name = "version")]
    public string Version { get; set; }

    [DataMember(Name = "displayVersion")]
    public string DisplayVersion { get; set; }

    [DataMember(Name = "minUpdaterVersion")]
    public string MinUpdaterVersion { get; set; }

    [DataMember(Name = "package")]
    public string Package { get; set; }

    [DataMember(Name = "publishedAt")]
    public string PublishedAt { get; set; }

    [DataMember(Name = "notes")]
    public string[] Notes { get; set; }

    [DataMember(Name = "files")]
    public UpdateFile[] Files { get; set; }

    internal string SourceRoot { get; set; }
    internal string ManifestPath { get; set; }
}

internal static class UpdateManager
{
    private const string ManifestFileName = "update-manifest.json";
    private const string SourceFileName = "update-source.txt";
    private const string UpdateFlag = "--apply-update";
    private const string UpdateMutexName = "Local\\AIImagePointEditor.Update.v1";

    internal static UpdateManifest CheckForUpdate(string baseDir)
    {
        try
        {
            string sourceFile = Path.Combine(baseDir, SourceFileName);
            if (!File.Exists(sourceFile)) return null;
            string sourceRoot = File.ReadAllText(sourceFile, Encoding.UTF8).Trim().TrimStart('\uFEFF');
            if (String.IsNullOrWhiteSpace(sourceRoot)) return null;
            if (IsNetworkPath(baseDir)) return null;

            string manifestPath = Path.Combine(sourceRoot, ManifestFileName);
            if (!File.Exists(manifestPath)) return null;
            UpdateManifest manifest = ReadManifest(manifestPath);
            Version current = typeof(NativeProgram).Assembly.GetName().Version;
            Version remote;
            if (!Version.TryParse(manifest.Version, out remote) || remote <= current) return null;
            manifest.SourceRoot = Path.GetFullPath(sourceRoot);
            manifest.ManifestPath = Path.GetFullPath(manifestPath);
            ValidateManifestShape(manifest);
            return manifest;
        }
        catch (Exception error)
        {
            WriteLog("检查更新失败：" + error.Message);
            return null;
        }
    }

    internal static bool HasOtherInstances(int currentSlot)
    {
        for (int slot = 1; slot <= NativeProgram.MaxInstances; slot++)
        {
            if (slot == currentSlot) continue;
            try
            {
                using (Mutex mutex = Mutex.OpenExisting(NativeProgram.SingleInstanceMutexPrefix + slot))
                {
                    if (mutex != null) return true;
                }
            }
            catch (WaitHandleCannotBeOpenedException) { }
            catch (UnauthorizedAccessException) { }
        }
        return false;
    }

    internal static bool IsUpdateRunning()
    {
        try
        {
            using (Mutex mutex = new Mutex(false, UpdateMutexName))
            {
                bool acquired = false;
                try { acquired = mutex.WaitOne(0); }
                catch (AbandonedMutexException) { acquired = true; }
                if (acquired)
                {
                    mutex.ReleaseMutex();
                    return false;
                }
                return true;
            }
        }
        catch
        {
            return false;
        }
    }

    internal static void CleanupTransientFiles(string baseDir)
    {
        try
        {
            if (IsUpdateRunning()) return;
            string updatesDir = Path.Combine(baseDir, "local-data", "updates");
            if (!Directory.Exists(updatesDir)) return;
            foreach (string directory in Directory.GetDirectories(updatesDir, "staging-*"))
            {
                TryDeleteDirectory(directory);
            }
            foreach (string file in Directory.GetFiles(updatesDir, "runner-*.exe"))
            {
                try
                {
                    if (DateTime.UtcNow - File.GetLastWriteTimeUtc(file) > TimeSpan.FromDays(1))
                        File.Delete(file);
                }
                catch { }
            }
            string[] backups = Directory.GetDirectories(updatesDir, "backup-*");
            Array.Sort(backups, delegate(string left, string right)
            {
                return File.GetLastWriteTimeUtc(right).CompareTo(File.GetLastWriteTimeUtc(left));
            });
            for (int i = 1; i < backups.Length; i++) TryDeleteDirectory(backups[i]);
        }
        catch (Exception error)
        {
            WriteLog("清理更新临时文件失败：" + error.Message);
        }
    }

    internal static bool StartWorker(string baseDir, UpdateManifest manifest, out string error)
    {
        error = null;
        try
        {
            if (IsNetworkPath(baseDir))
            {
                error = "当前从网络目录运行，不能自动更新。请先把整个工具目录复制到本机后使用。";
                return false;
            }
            string probe = Path.Combine(baseDir, ".xy-update-write-" + Guid.NewGuid().ToString("N") + ".tmp");
            File.WriteAllText(probe, "ok");
            File.Delete(probe);

            string updatesDir = Path.Combine(baseDir, "local-data", "updates");
            Directory.CreateDirectory(updatesDir);
            string runner = Path.Combine(updatesDir, "runner-" + Guid.NewGuid().ToString("N") + ".exe");
            File.Copy(Application.ExecutablePath, runner, true);

            ProcessStartInfo start = new ProcessStartInfo
            {
                FileName = runner,
                Arguments = JoinArgs(new[]
                {
                    UpdateFlag,
                    "--manifest", QuoteArg(manifest.ManifestPath),
                    "--source", QuoteArg(manifest.SourceRoot),
                    "--target", QuoteArg(baseDir),
                    "--parent", Process.GetCurrentProcess().Id.ToString(),
                    "--current", QuoteArg(typeof(NativeProgram).Assembly.GetName().Version.ToString())
                }),
                WorkingDirectory = baseDir,
                UseShellExecute = false,
                CreateNoWindow = true,
                WindowStyle = ProcessWindowStyle.Hidden
            };
            Process.Start(start);
            return true;
        }
        catch (Exception exception)
        {
            error = exception.Message;
            return false;
        }
    }

    internal static bool TryRunWorker(string[] args, out int exitCode)
    {
        exitCode = 0;
        if (args == null || args.Length == 0 || !String.Equals(args[0], UpdateFlag, StringComparison.Ordinal)) return false;
        try
        {
            Dictionary<string, string> values = ParseArgs(args);
            RunWorker(values);
            return true;
        }
        catch (Exception error)
        {
            WriteLog("更新失败：" + error.Message);
            MessageBox.Show(
                "自动更新失败，当前版本仍会保留。\n\n" + error.Message,
                "可视化点位编辑器",
                MessageBoxButtons.OK,
                MessageBoxIcon.Error);
            exitCode = 1;
            TryRestart(GetArg(args, "--target"));
            return true;
        }
    }

    private static void RunWorker(Dictionary<string, string> args)
    {
        string launchTarget = null;
        string restoreTarget = null;
        string restoreBackup = null;
        UpdateManifest restoreManifest = null;
        Dictionary<string, bool> restoreExisted = null;
        using (Mutex updateMutex = new Mutex(false, UpdateMutexName))
        {
            bool acquired = false;
            try
            {
                try { acquired = updateMutex.WaitOne(0); }
                catch (AbandonedMutexException) { acquired = true; }
                if (!acquired) throw new InvalidOperationException("已有另一个自动更新进程正在运行。");

                string manifestPath = RequiredArg(args, "--manifest");
                string sourceRoot = Path.GetFullPath(RequiredArg(args, "--source"));
                string targetDir = Path.GetFullPath(RequiredArg(args, "--target"));
                string currentVersion = RequiredArg(args, "--current");
                int parentPid = Int32.Parse(RequiredArg(args, "--parent"));

                WaitForParent(parentPid);
                WaitForOtherInstances();
                ValidateInstallTarget(targetDir);

                UpdateManifest manifest = ReadManifest(manifestPath);
                ValidateManifestShape(manifest);
                Version current = Version.Parse(currentVersion);
                Version remote = Version.Parse(manifest.Version);
                if (remote <= current) throw new InvalidOperationException("更新清单版本不高于当前版本。");

                string packageRoot = ResolveInside(sourceRoot, manifest.Package, "更新包");
                string updatesRoot = Path.Combine(targetDir, "local-data", "updates");
                Directory.CreateDirectory(updatesRoot);
                string nonce = Guid.NewGuid().ToString("N");
                string staging = Path.Combine(updatesRoot, "staging-" + manifest.Version + "-" + nonce);
                string backup = Path.Combine(updatesRoot, "backup-" + currentVersion + "-" + nonce);
                Directory.CreateDirectory(staging);
                Directory.CreateDirectory(backup);

                Dictionary<string, bool> existed = new Dictionary<string, bool>(StringComparer.OrdinalIgnoreCase);
                try
                {
                    foreach (UpdateFile file in manifest.Files)
                    {
                        string source = ResolveInside(packageRoot, file.Path, "发布文件");
                        string staged = ResolveInside(staging, file.Path, "暂存文件");
                        Directory.CreateDirectory(System.IO.Path.GetDirectoryName(staged));
                        CopyAndVerify(source, staged, file);
                    }

                    string stagedExe = ResolveInside(staging, "可视化点位编辑器.exe", "发布 EXE");
                    FileVersionInfo stagedVersion = FileVersionInfo.GetVersionInfo(stagedExe);
                    if (!String.Equals(stagedVersion.FileVersion, manifest.Version, StringComparison.OrdinalIgnoreCase))
                        throw new InvalidOperationException("更新包 EXE 版本与清单不一致。");

                    foreach (UpdateFile file in manifest.Files)
                    {
                        string target = ResolveInside(targetDir, file.Path, "安装文件");
                        bool exists = File.Exists(target);
                        existed[file.Path] = exists;
                        if (exists)
                        {
                            string backupFile = ResolveInside(backup, file.Path, "备份文件");
                            Directory.CreateDirectory(System.IO.Path.GetDirectoryName(backupFile));
                            CopyWithRetry(target, backupFile, true);
                        }
                    }

                    try
                    {
                        foreach (UpdateFile file in manifest.Files)
                        {
                            string staged = ResolveInside(staging, file.Path, "暂存文件");
                            string target = ResolveInside(targetDir, file.Path, "安装文件");
                            Directory.CreateDirectory(System.IO.Path.GetDirectoryName(target));
                            CopyWithRetry(staged, target, true);
                        }
                        string installedExe = Path.Combine(targetDir, "可视化点位编辑器.exe");
                        FileVersionInfo installedVersion = FileVersionInfo.GetVersionInfo(installedExe);
                        if (!String.Equals(installedVersion.FileVersion, manifest.Version, StringComparison.OrdinalIgnoreCase))
                            throw new InvalidOperationException("更新后的 EXE 版本校验失败。");
                    }
                    catch
                    {
                        RestoreBackup(targetDir, backup, manifest, existed);
                        throw;
                    }

                    TryDeleteDirectory(staging);
                    launchTarget = targetDir;
                    restoreTarget = targetDir;
                    restoreBackup = backup;
                    restoreManifest = manifest;
                    restoreExisted = existed;
                }
                catch
                {
                    TryDeleteDirectory(staging);
                    throw;
                }
            }
            finally
            {
                if (acquired) updateMutex.ReleaseMutex();
            }
        }
        if (!String.IsNullOrWhiteSpace(launchTarget))
        {
            try
            {
                Process started = StartNewVersion(launchTarget);
                if (started == null)
                    throw new InvalidOperationException("新版进程启动失败，已恢复旧版本。");
                if (started.WaitForExit(4000))
                    throw new InvalidOperationException("新版启动后立即退出，已恢复旧版本。");
            }
            catch
            {
                if (restoreManifest != null && !String.IsNullOrWhiteSpace(restoreBackup))
                    RestoreBackup(restoreTarget, restoreBackup, restoreManifest, restoreExisted);
                throw;
            }
        }
    }

    private static void WaitForParent(int pid)
    {
        try
        {
            Process parent = Process.GetProcessById(pid);
            if (!parent.WaitForExit(60000)) throw new TimeoutException("等待旧编辑器退出超时。");
        }
        catch (ArgumentException) { }
        Thread.Sleep(1200);
    }

    private static void WaitForOtherInstances()
    {
        for (int attempt = 0; attempt < 40; attempt++)
        {
            bool running = false;
            for (int slot = 1; slot <= NativeProgram.MaxInstances; slot++)
            {
                try
                {
                    using (Mutex mutex = Mutex.OpenExisting(NativeProgram.SingleInstanceMutexPrefix + slot))
                    {
                        if (mutex != null) { running = true; break; }
                    }
                }
                catch (WaitHandleCannotBeOpenedException) { }
                catch (UnauthorizedAccessException) { }
            }
            if (!running) return;
            Thread.Sleep(500);
        }
        throw new InvalidOperationException("仍有其它编辑器窗口在运行，请关闭全部窗口后重试。");
    }

    private static void ValidateInstallTarget(string targetDir)
    {
        if (!Directory.Exists(targetDir)) throw new InvalidOperationException("安装目录不存在。");
        if (IsNetworkPath(targetDir)) throw new InvalidOperationException("安装目录必须是本机目录。");
        string probe = Path.Combine(targetDir, ".xy-update-write-" + Guid.NewGuid().ToString("N") + ".tmp");
        File.WriteAllText(probe, "ok");
        File.Delete(probe);
    }

    private static void CopyAndVerify(string source, string destination, UpdateFile expected)
    {
        if (!File.Exists(source)) throw new FileNotFoundException("更新文件不存在", source);
        FileInfo sourceInfo = new FileInfo(source);
        if (sourceInfo.Length != expected.Size) throw new InvalidDataException("文件大小不匹配：" + expected.Path);
        using (FileStream input = File.OpenRead(source))
        using (FileStream output = File.Create(destination))
        using (SHA256 sha = SHA256.Create())
        {
            byte[] buffer = new byte[1024 * 128];
            int read;
            while ((read = input.Read(buffer, 0, buffer.Length)) > 0)
            {
                output.Write(buffer, 0, read);
                sha.TransformBlock(buffer, 0, read, null, 0);
            }
            sha.TransformFinalBlock(new byte[0], 0, 0);
            string actual = ToHex(sha.Hash);
            if (!String.Equals(actual, expected.Sha256, StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException("文件哈希不匹配：" + expected.Path);
        }
    }

    private static void RestoreBackup(string targetDir, string backup, UpdateManifest manifest, Dictionary<string, bool> existed)
    {
        foreach (UpdateFile file in manifest.Files)
        {
            try
            {
                string target = ResolveInside(targetDir, file.Path, "安装文件");
                string backupFile = ResolveInside(backup, file.Path, "备份文件");
                if (File.Exists(backupFile)) CopyWithRetry(backupFile, target, true);
                else if (!existed.ContainsKey(file.Path) || !existed[file.Path]) TryDeleteFile(target);
            }
            catch (Exception error)
            {
                WriteLog("恢复失败：" + file.Path + "：" + error.Message);
            }
        }
    }

    private static Process StartNewVersion(string targetDir)
    {
        string exe = Path.Combine(targetDir, "可视化点位编辑器.exe");
        return Process.Start(new ProcessStartInfo
        {
            FileName = exe,
            WorkingDirectory = targetDir,
            UseShellExecute = true
        });
    }

    private static void CopyWithRetry(string source, string destination, bool overwrite)
    {
        for (int attempt = 0; ; attempt++)
        {
            try
            {
                File.Copy(source, destination, overwrite);
                return;
            }
            catch (IOException)
            {
                if (attempt >= 12) throw;
                Thread.Sleep(250);
            }
            catch (UnauthorizedAccessException)
            {
                if (attempt >= 12) throw;
                Thread.Sleep(250);
            }
        }
    }

    private static void TryRestart(string targetDir)
    {
        try
        {
            if (!String.IsNullOrWhiteSpace(targetDir)) StartNewVersion(targetDir);
        }
        catch { }
    }

    private static UpdateManifest ReadManifest(string manifestPath)
    {
        FileInfo info = new FileInfo(manifestPath);
        if (info.Length > 2 * 1024 * 1024) throw new InvalidDataException("更新清单过大。");
        DataContractJsonSerializer serializer = new DataContractJsonSerializer(typeof(UpdateManifest));
        using (FileStream stream = File.OpenRead(manifestPath))
        {
            UpdateManifest manifest = serializer.ReadObject(stream) as UpdateManifest;
            if (manifest == null) throw new InvalidDataException("更新清单为空。");
            return manifest;
        }
    }

    private static void ValidateManifestShape(UpdateManifest manifest)
    {
        if (!String.Equals(manifest.Format, "可视化点位编辑器更新清单", StringComparison.Ordinal))
            throw new InvalidDataException("更新清单格式不正确。");
        Version parsed;
        if (!Version.TryParse(manifest.Version, out parsed)) throw new InvalidDataException("更新清单版本号不正确。");
        if (!String.IsNullOrWhiteSpace(manifest.MinUpdaterVersion) &&
            !Version.TryParse(manifest.MinUpdaterVersion, out parsed))
            throw new InvalidDataException("最低更新器版本号不正确。");
        if (String.IsNullOrWhiteSpace(manifest.Package)) throw new InvalidDataException("更新包路径为空。");
        ResolveInside("C:\\", manifest.Package, "更新包");
        if (manifest.Files == null || manifest.Files.Length == 0) throw new InvalidDataException("更新清单没有文件。");
        HashSet<string> seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        bool hasExecutable = false;
        foreach (UpdateFile file in manifest.Files)
        {
            if (file == null || String.IsNullOrWhiteSpace(file.Path) || file.Size < 0 || String.IsNullOrWhiteSpace(file.Sha256))
                throw new InvalidDataException("更新清单文件项不完整。");
            ResolveInside("C:\\", file.Path, "发布文件");
            if (file.Path.Replace('\\', '/').StartsWith("local-data/", StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException("更新清单不能包含 local-data。");
            string normalized = file.Path.Replace('\\', '/');
            if (!seen.Add(normalized)) throw new InvalidDataException("更新清单文件重复：" + file.Path);
            if (String.Equals(normalized, "可视化点位编辑器.exe", StringComparison.OrdinalIgnoreCase)) hasExecutable = true;
        }
        if (!hasExecutable) throw new InvalidDataException("更新清单缺少可视化点位编辑器.exe。");
    }

    private static string ResolveInside(string root, string relative, string label)
    {
        string text = (relative ?? "").Replace('/', '\\');
        if (String.IsNullOrWhiteSpace(text) || Path.IsPathRooted(text)) throw new InvalidDataException(label + "路径不安全：" + relative);
        string[] parts = text.Split('\\');
        foreach (string part in parts)
        {
            if (part == ".." || part == "." || part.Length == 0) throw new InvalidDataException(label + "路径不安全：" + relative);
        }
        string resolvedRoot = Path.GetFullPath(root).TrimEnd('\\') + "\\";
        string full = Path.GetFullPath(Path.Combine(resolvedRoot, text));
        if (!full.StartsWith(resolvedRoot, StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException(label + "路径越界：" + relative);
        return full;
    }

    private static bool IsNetworkPath(string directory)
    {
        try
        {
            if (directory.StartsWith("\\\\")) return true;
            string root = Path.GetPathRoot(directory);
            return !String.IsNullOrWhiteSpace(root) && new DriveInfo(root).DriveType == DriveType.Network;
        }
        catch
        {
            return true;
        }
    }

    private static Dictionary<string, string> ParseArgs(string[] args)
    {
        Dictionary<string, string> values = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        for (int i = 0; i < args.Length; i++)
        {
            if (!args[i].StartsWith("--", StringComparison.Ordinal)) continue;
            string key = args[i];
            string value = i + 1 < args.Length && !args[i + 1].StartsWith("--", StringComparison.Ordinal) ? args[++i] : "";
            values[key] = value;
        }
        return values;
    }

    private static string RequiredArg(Dictionary<string, string> args, string key)
    {
        string value;
        if (!args.TryGetValue(key, out value) || String.IsNullOrWhiteSpace(value)) throw new ArgumentException("缺少参数：" + key);
        return value;
    }

    private static string GetArg(string[] args, string key)
    {
        Dictionary<string, string> values = ParseArgs(args);
        string value;
        return values.TryGetValue(key, out value) ? value : "";
    }

    private static string JoinArgs(string[] values)
    {
        StringBuilder result = new StringBuilder();
        foreach (string value in values)
        {
            if (result.Length > 0) result.Append(' ');
            result.Append(value);
        }
        return result.ToString();
    }

    private static string QuoteArg(string value)
    {
        string text = value ?? "";
        System.Text.StringBuilder builder = new System.Text.StringBuilder();
        builder.Append('"');
        for (int i = 0; i < text.Length; i++)
        {
            int backslashes = 0;
            while (i < text.Length && text[i] == '\\')
            {
                backslashes++;
                i++;
            }
            if (i == text.Length)
            {
                builder.Append('\\', backslashes * 2);
                break;
            }
            if (text[i] == '"')
            {
                builder.Append('\\', backslashes * 2 + 1);
                builder.Append('"');
            }
            else
            {
                builder.Append('\\', backslashes);
                builder.Append(text[i]);
            }
        }
        builder.Append('"');
        return builder.ToString();
    }

    private static string ToHex(byte[] bytes)
    {
        StringBuilder text = new StringBuilder(bytes.Length * 2);
        foreach (byte value in bytes) text.Append(value.ToString("x2"));
        return text.ToString();
    }

    private static void TryDeleteDirectory(string directory)
    {
        try { if (Directory.Exists(directory)) Directory.Delete(directory, true); } catch { }
    }

    private static void TryDeleteFile(string file)
    {
        try { if (File.Exists(file)) File.Delete(file); } catch { }
    }

    internal static void Log(string message)
    {
        WriteLog(message);
    }

    private static void WriteLog(string message)
    {
        try
        {
            string dir = Path.Combine(Path.GetTempPath(), "AI图片点位编辑器");
            Directory.CreateDirectory(dir);
            File.AppendAllText(Path.Combine(dir, "update.log"),
                DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + " " + message + Environment.NewLine,
                Encoding.UTF8);
        }
        catch { }
    }
}
