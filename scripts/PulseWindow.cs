using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

internal sealed class PulseWindow : Form
{
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern bool RegisterHotKey(IntPtr hwnd, int id, uint modifiers, uint key);
    [DllImport("user32.dll")] private static extern bool UnregisterHotKey(IntPtr hwnd, int id);
    [DllImport("user32.dll")] private static extern uint GetDpiForWindow(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongW")] private static extern int GetWindowLong(IntPtr hwnd, int index);
    [DllImport("user32.dll", EntryPoint = "SetWindowLongW")] private static extern int SetWindowLong(IntPtr hwnd, int index, int value);
    [DllImport("user32.dll", SetLastError = true)] private static extern bool SetWindowPos(
        IntPtr hwnd, IntPtr insertAfter, int x, int y, int width, int height, uint flags);
    [DllImport("gdi32.dll")] private static extern IntPtr CreateRoundRectRgn(int left, int top, int right, int bottom, int width, int height);
    [DllImport("gdi32.dll")] private static extern bool DeleteObject(IntPtr handle);

    private readonly WebView2 view = new WebView2();
    private readonly JavaScriptSerializer json = new JavaScriptSerializer();
    private static readonly StreamWriter Out = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true };
    private readonly StreamReader input = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
    private readonly string html, profile, runtime;
    private readonly long invoker;
    private string position = "top-right";
    private int registeredModifier, registeredKey;
    private bool initialized, navigating, fitted, activationRequested;
    private bool pageReady, readyReported, allowClose;
    private string runtimeVersion;
    private bool topmost = true;
    private bool preferencesReady;
    private int[] pendingFit;
    private double opacity = 1;

    private PulseWindow(string[] args)
    {
        html = args[0];
        profile = args[1];
        runtime = args[2].Length == 0 ? null : args[2];
        invoker = GetForegroundWindow().ToInt64();
        Text = "MI Pulse";
        FormBorderStyle = FormBorderStyle.None;
        ShowInTaskbar = false;
        StartPosition = FormStartPosition.Manual;
        ClientSize = new Size(330, 600);
        BackColor = Color.FromArgb(37, 54, 77);
        view.DefaultBackgroundColor = BackColor;
        Opacity = 0;
        Controls.Add(view);
    }

    protected override bool ShowWithoutActivation { get { return true; } }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        ApplyTopmost();
    }

    private void ApplyTopmost()
    {
        const uint keepBoundsAndFocus = 0x0001 | 0x0002 | 0x0010; // NOSIZE | NOMOVE | NOACTIVATE
        if (!SetWindowPos(Handle, new IntPtr(topmost ? -1 : -2), 0, 0, 0, 0, keepBoundsAndFocus))
            Console.Error.WriteLine("Pulse SetWindowPos failed: " + Marshal.GetLastWin32Error());
    }

    protected override CreateParams CreateParams
    {
        get
        {
            var options = base.CreateParams;
            options.ExStyle |= 0x80; // WS_EX_TOOLWINDOW
            if (!fitted) options.ExStyle |= 0x08000000; // WS_EX_NOACTIVATE during renderer startup
            return options;
        }
    }

    protected override async void OnShown(EventArgs e)
    {
        base.OnShown(e);
        try
        {
            SizeViewport();
            var options = new CoreWebView2EnvironmentOptions(
                "--disable-background-networking --disable-sync --no-proxy-server --host-resolver-rules=\"MAP * ~NOTFOUND\"");
            var environment = await CoreWebView2Environment.CreateAsync(runtime, profile, options);
            await view.EnsureCoreWebView2Async(environment);
            var web = view.CoreWebView2;
            runtimeVersion = environment.BrowserVersionString;
            web.Settings.AreDevToolsEnabled = false;
            web.Settings.AreDefaultContextMenusEnabled = false;
            web.Settings.AreBrowserAcceleratorKeysEnabled = false;
            web.Settings.IsStatusBarEnabled = false;
            web.Settings.AreHostObjectsAllowed = false;
            web.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All);
            web.WebResourceRequested += (sender, args) => {
                if (!IsLocalDocument(args.Request.Uri))
                    args.Response = environment.CreateWebResourceResponse(null, 403, "Local Pulse content only", "");
            };
            web.NavigationStarting += (sender, args) => {
                args.Cancel = !navigating || !IsLocalDocument(args.Uri);
                navigating = false;
            };
            web.NavigationCompleted += (sender, args) => {
                if (!args.IsSuccess)
                {
                    Report(new { type = "error", message = "Pulse 로컬 화면을 읽지 못했어요. " + args.WebErrorStatus });
                    ExitWindow();
                    return;
                }
                initialized = true;
                Report(new { type = "loaded", hwnd = Handle.ToInt64(), invoker, browser = web.BrowserProcessId,
                             runtime = runtimeVersion });
            };
            web.NewWindowRequested += (sender, args) => { args.Handled = true; };
            web.DownloadStarting += (sender, args) => { args.Cancel = true; };
            web.PermissionRequested += (sender, args) => { args.State = CoreWebView2PermissionState.Deny; };
            web.WebMessageReceived += (sender, args) => {
                string message = args.WebMessageAsJson;
                var data = json.Deserialize<Dictionary<string, object>>(message);
                object kind, width, height, radius;
                if (data.TryGetValue("type", out kind) && Equals(kind, "fit"))
                {
                    if (data.TryGetValue("width", out width) && width is int
                        && data.TryGetValue("height", out height) && height is int
                        && data.TryGetValue("radius", out radius) && radius is int
                        && (int)width >= 250 && (int)width <= 330 && (int)height >= 42 && (int)height <= 4096)
                    {
                        int safeRadius = Math.Min(100, Math.Max(0, (int)radius));
                        if (preferencesReady) Fit((int)width, (int)height, safeRadius);
                        else pendingFit = new[] { (int)width, (int)height, safeRadius };
                    }
                }
                else if (Equals(kind, "pageReady"))
                {
                    pageReady = true;
                    ReportReady();
                }
                else if (initialized) ReportRaw(message);
            };
            web.ProcessFailed += (sender, args) => {
                if (allowClose) return;
                Report(new { type = "error", message = "Pulse 화면 프로세스가 종료됐어요. " + args.ProcessFailedKind });
                ExitWindow();
            };
            navigating = true;
            web.NavigateToString(File.ReadAllText(html));
            await Task.Run((Action)ReadCommands);
        }
        catch (Exception error)
        {
            int code = error is UnauthorizedAccessException || error.HResult == unchecked((int)0x80070005) ? 4 :
                runtime == null && error is WebView2RuntimeNotFoundException ? 7 :
                error is WebView2RuntimeNotFoundException || error is FileNotFoundException ||
                error is DllNotFoundException ? 3 : 1;
            Report(new { type = "error", message = error.Message, code });
            ExitWindow();
        }
    }

    private static bool IsLocalDocument(string uri)
    {
        return uri == "about:blank" || uri.StartsWith("data:text/html", StringComparison.Ordinal);
    }

    private void ReadCommands()
    {
        string line;
        while ((line = input.ReadLine()) != null)
        {
            var command = line;
            BeginInvoke((Action)(() => Execute(command)));
        }
        if (IsHandleCreated)
            BeginInvoke((Action)ExitWindow);
    }

    private void Execute(string input)
    {
        var data = json.Deserialize<Dictionary<string, object>>(input);
        switch ((string)data["type"])
        {
            case "state":
            case "flushDraft":
            case "resumeDraft":
                view.CoreWebView2.PostWebMessageAsJson(input);
                break;
            case "preferences":
                position = (string)data["position"];
                topmost = (bool)data["topmost"];
                opacity = Convert.ToInt32(data["opacity"]) / 100.0;
                if (fitted) Opacity = opacity;
                ConfigureKey(Convert.ToInt32(data["modifier"]), Convert.ToInt32(data["key"]));
                PinToScreen();
                ApplyTopmost();
                preferencesReady = true;
                if (pendingFit != null)
                {
                    Fit(pendingFit[0], pendingFit[1], pendingFit[2]);
                    pendingFit = null;
                }
                break;
            case "activate":
                if (fitted) ActivateView();
                else activationRequested = true;
                break;
            case "restore":
                if (GetForegroundWindow() == Handle)
                    Report(new { type = "restored", success = SetForegroundWindow(new IntPtr(Convert.ToInt64(data["hwnd"]))) });
                break;
            case "close": ExitWindow(); break;
        }
    }

    private void ActivateView()
    {
        if (SetForegroundWindow(Handle)) view.Focus();
    }

    private void Fit(int width, int height, int radius)
    {
        var scale = GetDpiForWindow(Handle) / 96.0;
        int pixelsWide = (int)Math.Ceiling(width * scale);
        int pixelsHigh = Math.Min(Screen.FromHandle(Handle).WorkingArea.Height, (int)Math.Ceiling(height * scale));
        SizeViewport();
        ClientSize = new Size(pixelsWide, pixelsHigh);
        int diameter = Math.Min(Height, (int)Math.Ceiling(2 * radius * scale));
        var shape = CreateRoundRectRgn(0, 0, Width + 1, Height + 1, diameter, diameter);
        var previous = Region;
        Region = Region.FromHrgn(shape);
        if (previous != null) previous.Dispose();
        DeleteObject(shape);
        PinToScreen();
        if (!fitted)
        {
            Opacity = opacity;
            fitted = true;
            SetWindowLong(Handle, -20, GetWindowLong(Handle, -20) & ~0x08000000);
        }
        ApplyTopmost();
        ReportReady();
        if (activationRequested)
        {
            activationRequested = false;
            ActivateView();
        }
    }

    private void ReportReady()
    {
        if (readyReported || !initialized || !fitted || !pageReady) return;
        readyReported = true;
        Report(new { type = "ready" });
    }

    private void ExitWindow()
    {
        if (allowClose) return;
        allowClose = true;
        try { view.Dispose(); }
        finally { Close(); }
    }

    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        if (!allowClose && readyReported && e.CloseReason == CloseReason.UserClosing)
        {
            e.Cancel = true;
            Report(new { type = "requestClose" });
        }
        base.OnFormClosing(e);
    }

    private void SizeViewport()
    {
        // Keep the browser surface allocated as the HWND reveals or clips it during the animation.
        var work = Screen.FromHandle(Handle).WorkingArea;
        var width = (int)Math.Ceiling(330 * GetDpiForWindow(Handle) / 96.0);
        view.Size = new Size(width, work.Height);
    }

    private void PinToScreen()
    {
        var work = Screen.FromHandle(Handle).WorkingArea;
        var margin = (int)Math.Ceiling(16 * GetDpiForWindow(Handle) / 96.0);
        Left = position.EndsWith("right") ? work.Right - Width - margin : work.Left + margin;
        Top = position.StartsWith("bottom") ? Math.Max(work.Top, work.Bottom - Height - margin) : work.Top + margin;
    }

    private void ConfigureKey(int modifier, int key)
    {
        if (registeredKey == key && registeredModifier == modifier) return;
        if (registeredKey != 0) UnregisterHotKey(Handle, 1);
        registeredKey = registeredModifier = 0;
        if (key == 0) { Report(new { type = "hotkeyStatus", success = true }); return; }
        bool success = RegisterHotKey(Handle, 1, (uint)modifier | 0x4000, (uint)key);
        if (success) { registeredKey = key; registeredModifier = modifier; }
        Report(new { type = "hotkeyStatus", success });
    }

    protected override void WndProc(ref Message message)
    {
        if (initialized)
        {
            if (message.Msg == 0x21 && GetForegroundWindow() != Handle)
                Report(new { type = "capture", hwnd = GetForegroundWindow().ToInt64() });
            if (message.Msg == 0x06 && (message.WParam.ToInt64() & 0xFFFF) != 0 && fitted)
                BeginInvoke((Action)(() => { if (GetForegroundWindow() == Handle) view.Focus(); }));
            if (message.Msg == 0x312 && message.WParam.ToInt64() == 1)
            {
                Report(new { type = "hotkey", hwnd = GetForegroundWindow().ToInt64() });
                return;
            }
        }
        base.WndProc(ref message);
    }

    private void Report(object payload) { ReportRaw(json.Serialize(payload)); }

    private static void ReportRaw(string value)
    {
        Out.WriteLine(value);
    }

    [STAThread]
    private static void Main(string[] args)
    {
        if (args.Length != 3 || Console.ReadLine() != "start") return;
        foreach (string name in Environment.GetEnvironmentVariables().Keys)
            if (name.StartsWith("WEBVIEW2_", StringComparison.OrdinalIgnoreCase))
                Environment.SetEnvironmentVariable(name, null);
        SetProcessDpiAwarenessContext(new IntPtr(-4));
        Application.EnableVisualStyles();
        Application.Run(new PulseWindow(args));
    }
}
