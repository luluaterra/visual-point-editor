using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: System.Reflection.AssemblyTitle("可视化点位编辑器")]
[assembly: System.Reflection.AssemblyDescription("AI 图片点位与 XY 数据编辑器原生窗口")]
[assembly: System.Reflection.AssemblyProduct("可视化点位编辑器")]
[assembly: System.Reflection.AssemblyVersion("1.98.0.0")]

internal static class NativeProgram
{
    private const int ProcessPerMonitorDpiAware = 2;
    // 多开：一个全局互斥体改为「按槽位」互斥。槽位号同时决定 WebView2 的用户数据目录。
    internal const string SingleInstanceMutexPrefix = "Local\\AIImagePointEditor.Native.v1.slot";
    internal const int MaxInstances = 6;
    private static readonly IntPtr DpiAwarenessContextPerMonitorV2 = new IntPtr(-4);
    // 必须留在静态字段里：Mutex 被 GC 终结就会释放句柄，槽位会被后来的实例抢走。
    private static Mutex instanceMutex;
    private static int instanceSlot = 1;

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool SetProcessDpiAwarenessContext(IntPtr value);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr FindWindow(string className, string windowName);

    private delegate bool EnumWindowsProc(IntPtr handle, IntPtr param);

    [DllImport("user32.dll")]
    private static extern bool EnumWindows(EnumWindowsProc callback, IntPtr param);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr handle, StringBuilder text, int maxCount);

    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr handle);

    [DllImport("user32.dll")]
    private static extern bool IsZoomed(IntPtr handle);

    [DllImport("user32.dll")]
    private static extern bool ShowWindow(IntPtr handle, int command);

    [DllImport("user32.dll")]
    private static extern bool SetForegroundWindow(IntPtr handle);

    private const int ShowWindowMaximized = 3;
    private const int ShowWindowRestore = 9;

    [DllImport("shcore.dll")]
    private static extern int SetProcessDpiAwareness(int value);

    [STAThread]
    private static int Main(string[] args)
    {
        int updateWorkerExit;
        if (UpdateManager.TryRunWorker(args, out updateWorkerExit)) return updateWorkerExit;
        if (UpdateManager.IsUpdateRunning())
        {
            MessageBox.Show("正在更新可视化点位编辑器，请稍候…", "可视化点位编辑器", MessageBoxButtons.OK, MessageBoxIcon.Information);
            return 0;
        }

        string profileDir;
        if (!TryAcquireInstance(out profileDir))
        {
            // 槽位全部占满：沿用原来的单实例行为，把已经打开的窗口提到前面。
            BringExistingWindowToFront();
            return 0;
        }

        EnablePerMonitorDpi();
        string baseDir = AppDomain.CurrentDomain.BaseDirectory;
        UpdateManager.CleanupTransientFiles(baseDir);
        string nodePath = FindNode(baseDir);
        string scriptPath = Path.Combine(baseDir, "launcher.js");
        if (nodePath == null || !File.Exists(scriptPath))
        {
            ShowError("未找到 Node.js 或 launcher.js。请确认 Node.js 22+ 已安装，并且 launcher.js 位于 EXE 同目录。", null);
            return 1;
        }

        BackendHost backend = new BackendHost(baseDir, nodePath, scriptPath);
        try
        {
            string url = backend.StartAndWait(20000);
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new EditorForm(url, backend, baseDir, profileDir, instanceSlot));
            return 0;
        }
        catch (Exception error)
        {
            backend.Stop();
            ShowError("原生窗口启动失败。\n\n" + error.Message, error);
            return 1;
        }
    }

    // 多开：给每个窗口占一个槽位。槽位 1 沿用原来的用户数据目录名，
    // 保证老用户已导入的图纸库 / 本地缓存不丢；槽位 2 起各自独立目录 ——
    // WebView2 的用户数据目录不能被两个进程同时占用，这是多开必须分开的原因。
    // 槽位是持久可复用的：窗口关掉后进程退出，系统释放互斥体，该槽位下次可以再用。
    private static bool TryAcquireInstance(out string profileDir)
    {
        string root = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "AI图片点位编辑器");
        for (int slot = 1; slot <= MaxInstances; slot++)
        {
            Mutex candidate = null;
            bool createdNew = false;
            try
            {
                candidate = new Mutex(true, SingleInstanceMutexPrefix + slot, out createdNew);
            }
            catch (Exception)
            {
                continue;
            }
            if (createdNew)
            {
                instanceMutex = candidate;
                instanceSlot = slot;
                profileDir = Path.Combine(root, slot == 1 ? "NativeWebViewProfile" : "NativeWebViewProfile-" + slot);
                return true;
            }
            candidate.Dispose();
        }
        profileDir = null;
        return false;
    }

    private const string MainWindowTitlePrefix = "可视化点位编辑器";

    private static void BringExistingWindowToFront()
    {
        try
        {
            IntPtr handle = FindMainWindowByPrefix();
            if (handle == IntPtr.Zero) return;
            // 主窗口默认是最大化的。SW_RESTORE 会把最大化窗口「还原」成普通大小，
            // 表现成「再双击一次，已有窗口反而缩小了」。所以先看是不是最大化状态，
            // 是就按最大化显示，只有本来就是普通大小才用 SW_RESTORE。
            ShowWindow(handle, IsZoomed(handle) ? ShowWindowMaximized : ShowWindowRestore);
            SetForegroundWindow(handle);
        }
        catch { }
    }

    private static IntPtr FindMainWindowByPrefix()
    {
        IntPtr found = IntPtr.Zero;
        try
        {
            EnumWindows(delegate(IntPtr handle, IntPtr param)
            {
                try
                {
                    if (!IsWindowVisible(handle)) return true;
                    StringBuilder text = new StringBuilder(256);
                    if (GetWindowText(handle, text, text.Capacity) <= 0) return true;
                    if (text.ToString().StartsWith(MainWindowTitlePrefix, StringComparison.Ordinal))
                    {
                        found = handle;
                        return false;
                    }
                }
                catch { }
                return true;
            }, IntPtr.Zero);
        }
        catch { }
        return found;
    }

    private static void ShowError(string message, Exception error)
    {
        string detail = message;
        if (error != null && error.InnerException != null && !string.IsNullOrWhiteSpace(error.InnerException.Message))
        {
            detail += "\n\n" + error.InnerException.Message;
        }
        MessageBox.Show(detail, "可视化点位编辑器", MessageBoxButtons.OK, MessageBoxIcon.Error);
    }

    private static void EnablePerMonitorDpi()
    {
        try
        {
            if (SetProcessDpiAwarenessContext(DpiAwarenessContextPerMonitorV2)) return;
        }
        catch (EntryPointNotFoundException) { }
        catch (DllNotFoundException) { }
        catch (UnauthorizedAccessException) { }

        try
        {
            SetProcessDpiAwareness(ProcessPerMonitorDpiAware);
        }
        catch (EntryPointNotFoundException) { }
        catch (DllNotFoundException) { }
        catch (UnauthorizedAccessException) { }
    }

    private static string FindNode(string baseDir)
    {
        string[] candidates = new[]
        {
            Path.Combine(baseDir, "node.exe"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "nodejs", "node.exe"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "nodejs", "node.exe")
        };
        foreach (string candidate in candidates)
        {
            if (!string.IsNullOrEmpty(candidate) && File.Exists(candidate)) return candidate;
        }

        string path = Environment.GetEnvironmentVariable("PATH") ?? string.Empty;
        foreach (string folder in path.Split(Path.PathSeparator))
        {
            if (string.IsNullOrWhiteSpace(folder)) continue;
            string candidate = Path.Combine(folder.Trim(), "node.exe");
            if (File.Exists(candidate)) return candidate;
        }
        return null;
    }
}

internal sealed class BackendHost
{
    private readonly string baseDir;
    private readonly string nodePath;
    private readonly string scriptPath;
    private Process process;
    private readonly ManualResetEvent ready = new ManualResetEvent(false);
    private string editorUrl;
    private string outputError;

    internal BackendHost(string baseDir, string nodePath, string scriptPath)
    {
        this.baseDir = baseDir;
        this.nodePath = nodePath;
        this.scriptPath = scriptPath;
    }

    internal string StartAndWait(int timeoutMs)
    {
        ProcessStartInfo startInfo = new ProcessStartInfo
        {
            FileName = nodePath,
            Arguments = Quote(scriptPath) + " --native",
            WorkingDirectory = baseDir,
            UseShellExecute = false,
            CreateNoWindow = true,
            WindowStyle = ProcessWindowStyle.Hidden,
            RedirectStandardOutput = true,
            RedirectStandardError = true
        };
        startInfo.EnvironmentVariables["XY_EDITOR_NATIVE"] = "1";
        process = Process.Start(startInfo);
        if (process == null) throw new InvalidOperationException("Node.js 启动失败。");

        Task.Run(delegate { ReadOutput(); });
        Task.Run(delegate { DrainError(); });
        if (!ready.WaitOne(timeoutMs)) throw new TimeoutException("本地数据服务启动超时。请检查 Node.js 版本和 launcher.js。" + ErrorSuffix());
        if (string.IsNullOrWhiteSpace(editorUrl)) throw new InvalidOperationException("本地数据服务未返回地址。" + ErrorSuffix());
        return editorUrl;
    }

    private void ReadOutput()
    {
        try
        {
            string line;
            while ((line = process.StandardOutput.ReadLine()) != null)
            {
                const string prefix = "XY_EDITOR_READY ";
                if (line.StartsWith(prefix, StringComparison.Ordinal))
                {
                    editorUrl = line.Substring(prefix.Length).Trim();
                    ready.Set();
                    return;
                }
            }
            if (string.IsNullOrWhiteSpace(outputError)) outputError = "Node.js 进程提前结束。";
        }
        catch (Exception error)
        {
            outputError = error.Message;
        }
        finally
        {
            ready.Set();
        }
    }

    private void DrainError()
    {
        try
        {
            string line;
            while ((line = process.StandardError.ReadLine()) != null)
            {
                if (!string.IsNullOrWhiteSpace(line)) outputError = line.Trim();
            }
        }
        catch (Exception error)
        {
            if (string.IsNullOrWhiteSpace(outputError)) outputError = error.Message;
        }
    }

    private string ErrorSuffix()
    {
        return string.IsNullOrWhiteSpace(outputError) ? string.Empty : "\n" + outputError;
    }

    internal void Stop()
    {
        Process child = process;
        if (child == null) return;
        try
        {
            string url = editorUrl;
            if (!string.IsNullOrWhiteSpace(url))
            {
                Uri address = new Uri(url);
                HttpWebRequest request = (HttpWebRequest)WebRequest.Create(new Uri(address, "/__shutdown"));
                    request.Headers["X-XY-Native-File"] = "1";   // 本地服务要求来源标记
                request.Method = "GET";
                request.Timeout = 1000;
                using (WebResponse response = request.GetResponse()) { }
            }
        }
        catch { }

        try
        {
            if (!child.HasExited && !child.WaitForExit(1500)) child.Kill();
        }
        catch { }
        finally
        {
            child.Dispose();
            process = null;
        }
    }

    private static string Quote(string value)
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
}

internal sealed class EditorForm : Form
{
    private readonly string editorUrl;
    private readonly BackendHost backend;
    private readonly string baseDir;
    private readonly string profileDir;
    private readonly int instanceSlot;
    private WebView2 webView;
    private bool closing;
    private bool closePrompting;
    private bool updateCheckStarted;
    private bool updatePrompting;
    private UpdateManifest pendingUpdate;
    private Label splash;

    internal EditorForm(string editorUrl, BackendHost backend, string baseDir, string profileDir, int instanceSlot)
    {
        this.editorUrl = editorUrl;
        this.backend = backend;
        this.baseDir = baseDir;
        this.profileDir = profileDir;
        this.instanceSlot = instanceSlot;

        // 第 2 个窗口起在标题里标出窗口号，方便在任务栏区分（前缀保持不变，
        // 这样「槽位占满时把已有窗口提到前面」的查找逻辑仍然有效）。
        Text = WindowTitle();
        AutoScaleMode = AutoScaleMode.Dpi;
        StartPosition = FormStartPosition.CenterScreen;
        ClientSize = new Size(1800, 1080);
        MinimumSize = new Size(1100, 700);
        FormBorderStyle = FormBorderStyle.Sizable;
        // 默认按截图铺满当前工作区，保留标题栏、边框和系统任务栏。
        WindowState = FormWindowState.Maximized;
        ShowInTaskbar = true;
        try
        {
            string iconPath = Path.Combine(baseDir, "可视化点位编辑器.ico");
            if (File.Exists(iconPath)) Icon = new Icon(iconPath);
        }
        catch { }

        webView = new WebView2 { Dock = DockStyle.Fill };
        Controls.Add(webView);
        splash = new Label
        {
            Dock = DockStyle.Fill,
            Text = "正在启动编辑器…",
            TextAlign = ContentAlignment.MiddleCenter,
            Font = new Font("Microsoft YaHei UI", 14F),
            BackColor = Color.White
        };
        Controls.Add(splash);
        splash.BringToFront();
        Load += delegate { InitializeWebView(); };
        FormClosing += OnFormClosing;
    }

    private void QueueUpdateCheck()
    {
        if (instanceSlot != 1 || updateCheckStarted) return;
        updateCheckStarted = true;
        Task.Run(delegate
        {
            try
            {
                Task<UpdateManifest> check = Task.Run(delegate { return UpdateManager.CheckForUpdate(baseDir); });
                if (!check.Wait(2500)) return;
                UpdateManifest manifest = check.Result;
                if (manifest == null || IsDisposed || Disposing) return;
                try { BeginInvoke(new Action(delegate { PromptForUpdate(manifest); })); }
                catch (InvalidOperationException) { }
            }
            catch (Exception error)
            {
                UpdateManager.Log("启动更新检查异常：" + error.Message);
            }
        });
    }

    private void PromptForUpdate(UpdateManifest manifest)
    {
        if (closing || updatePrompting || pendingUpdate != null) return;
        updatePrompting = true;
        try
        {
            Version current = typeof(NativeProgram).Assembly.GetName().Version;
            Version minimum;
            bool manual = Version.TryParse(manifest.MinUpdaterVersion, out minimum) && current < minimum;
            string notes = manifest.Notes == null || manifest.Notes.Length == 0
                ? "（无更新说明）"
                : "• " + String.Join("\n• ", manifest.Notes);
            string message = "发现新版本 " + (String.IsNullOrWhiteSpace(manifest.DisplayVersion) ? manifest.Version : manifest.DisplayVersion) +
                "\n当前版本 v" + current.Major + "." + current.Minor +
                "\n\n更新内容：\n" + notes;
            if (manual)
            {
                MessageBox.Show(this,
                    message + "\n\n这个版本需要手动安装，请从共享盘复制完整发布包覆盖当前工具。",
                    "需要手动更新",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Information);
                return;
            }
            if (UpdateManager.HasOtherInstances(instanceSlot))
            {
                MessageBox.Show(this,
                    message + "\n\n检测到其它编辑器窗口正在运行。请先保存并关闭所有窗口，再重新打开本工具更新。",
                    "发现新版本",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Information);
                return;
            }
            DialogResult answer = MessageBox.Show(this,
                message + "\n\n立即更新会关闭当前窗口，完成后自动重新打开。是否继续？",
                "发现新版本",
                MessageBoxButtons.YesNo,
                MessageBoxIcon.Question);
            if (answer != DialogResult.Yes) return;
            pendingUpdate = manifest;
            Close();
        }
        finally
        {
            updatePrompting = false;
        }
    }

    // 窗口标题 = 页面 document.title（「可视化点位编辑器 vX.YZ - 当前数据文件名」）+ 多开时的窗口号。
    // 页面在导入/清空数据时会改 document.title，这里订阅 DocumentTitleChanged 跟着更新，
    // 于是「现在这个窗口编辑的是哪张表」在标题栏就能看到，也省掉了「升版本号要重编 EXE 才改得动标题」的麻烦。
    private string WindowTitle()
    {
        string baseTitle = TitlePrefix;
        try
        {
            if (webView != null && webView.CoreWebView2 != null)
            {
                string documentTitle = (webView.CoreWebView2.DocumentTitle ?? "").Trim();
                if (documentTitle.Length > 0) baseTitle = documentTitle;
            }
        }
        catch { }
        return instanceSlot > 1 ? baseTitle + " · 窗口 " + instanceSlot : baseTitle;
    }

    // 版本号从程序集版本（AssemblyVersion）推导，不再手写一份：
    // 历史上就是因为「EXE 里的标题版本号」和源码里的版本号各写各的，长期对不上。
    private static readonly string TitlePrefix = "可视化点位编辑器-v" + AssemblyMajorMinor();

    private static string AssemblyMajorMinor()
    {
        try
        {
            Version version = System.Reflection.Assembly.GetExecutingAssembly().GetName().Version;
            if (version != null) return version.Major + "." + version.Minor;
        }
        catch { }
        return "0.0";
    }

    private async void InitializeWebView()
    {
        try
        {
            // 每个槽位一个独立目录（由 TryAcquireInstance 决定），
            // 否则第二个窗口会因用户数据目录被占用而无法初始化 WebView2。
            Directory.CreateDirectory(profileDir);
            CoreWebView2Environment environment = await CoreWebView2Environment.CreateAsync(null, profileDir, null);
            await webView.EnsureCoreWebView2Async(environment);
            if (webView.CoreWebView2 != null)
            {
                webView.CoreWebView2.Settings.IsStatusBarEnabled = false;
                webView.CoreWebView2.Settings.AreDefaultScriptDialogsEnabled = true;
                webView.CoreWebView2.DocumentTitleChanged += delegate { Text = WindowTitle(); };
                webView.CoreWebView2.NavigationCompleted += delegate(object navSender, CoreWebView2NavigationCompletedEventArgs navArgs)
                {
                    try { if (splash != null) { splash.Visible = false; splash.Dispose(); splash = null; } }
                    catch { }
                    QueueUpdateCheck();
                    if (!navArgs.IsSuccess)
                    {
                        MessageBox.Show(this, "页面加载失败（" + navArgs.WebErrorStatus + "）。\n请确认本地服务是否仍在运行。", "可视化点位编辑器", MessageBoxButtons.OK, MessageBoxIcon.Error);
                    }
                };
                webView.CoreWebView2.Navigate(editorUrl);
            }
        }
        catch (Exception error)
        {
            MessageBox.Show(
                "无法初始化 Microsoft Edge WebView2。\n\n请安装 Microsoft Edge WebView2 Runtime 后重试。\n\n" + error.Message,
                "可视化点位编辑器", MessageBoxButtons.OK, MessageBoxIcon.Error);
            Close();
        }
    }

    // WebView2 的 CoreWebView2Controller.Close() 不会触发页面的 beforeunload（微软文档明确说明），
    // 所以原生壳必须在关闭前自己问一次页面：有未保存修改时弹出确认框，避免点 X 直接丢数据。
    private async void OnFormClosing(object sender, FormClosingEventArgs e)
    {
        if (closing) return;
        e.Cancel = true;
        if (closePrompting) return;
        closePrompting = true;
        try
        {
            bool dirty = false;
            try
            {
                if (webView != null && webView.CoreWebView2 != null)
                {
                    Task<string> ask = webView.ExecuteScriptAsync("(window.__xyHasUnsavedChanges&&window.__xyHasUnsavedChanges())?1:0");
                    Task finished = await Task.WhenAny(ask, Task.Delay(2000));
                    // 页面无响应时按「有未保存修改」处理：宁可多问一次，也不要静默丢数据。
                    if (finished == ask) dirty = !string.IsNullOrEmpty(ask.Result) && ask.Result.Contains("1");
                    else dirty = true;
                }
            }
            catch { dirty = true; }
            if (dirty)
            {
                DialogResult answer = MessageBox.Show(
                    this,
                    "当前有未保存的修改，确定要退出吗？\n\n选择「否」可以回到窗口继续保存。",
                    "可视化点位编辑器",
                    MessageBoxButtons.YesNo,
                    MessageBoxIcon.Warning);
                if (answer != DialogResult.Yes)
                {
                    pendingUpdate = null;
                    return;
                }
            }
            if (pendingUpdate != null)
            {
                string updateError;
                if (!UpdateManager.StartWorker(baseDir, pendingUpdate, out updateError))
                {
                    pendingUpdate = null;
                    MessageBox.Show(
                        this,
                        "无法启动自动更新。\n\n" + updateError,
                        "可视化点位编辑器",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Error);
                    return;
                }
            }
            closing = true;
            // 关闭窗口不应等待本地服务的 HTTP/进程清理；先立即隐藏窗口，
            // 后台完成关闭后再真正结束消息循环，避免点击 X 后卡住 1~2 秒。
            Hide();
            await Task.Run(delegate { try { backend.Stop(); } catch { } });
            try { BeginInvoke(new Action(delegate { Close(); })); } catch { }
        }
        finally { closePrompting = false; }
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing && webView != null) webView.Dispose();
        base.Dispose(disposing);
    }
}
