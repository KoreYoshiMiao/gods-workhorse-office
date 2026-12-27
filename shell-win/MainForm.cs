using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace AgentHubShell
{
    internal sealed class MainForm : Form
    {
        private const string ShellUrl = "http://127.0.0.1:47880/?shell=1";

        private readonly string _repoRoot;
        private readonly JavaScriptSerializer _serializer = new JavaScriptSerializer();
        private readonly WebView2 _webView;
        private readonly WindowDocker _windowDocker;
        private readonly Timer _pollTimer;
        private readonly Timer _fastCaptureTimer;
        private readonly Timer _geometryTimer;
        private readonly Timer _autoPrewarmTimer;
        private readonly Dictionary<string, DateTime> _lastLaunchAt =
            new Dictionary<string, DateTime>(StringComparer.OrdinalIgnoreCase);

        private Viewport _lastViewport;
        private DockStatus _lastStatus;
        private Icon _appIcon;
        private bool _autoPrewarmed;
        private bool _closing;
        private NotifyIcon _trayIcon;
        private ContextMenuStrip _trayMenu;
        private ToolStripMenuItem _trayShowItem;
        private ToolStripMenuItem _trayExitItem;
        private Font _trayBoldFont;
        private bool _allowExit;
        private bool _hiddenToTray;
        private bool _trayHintShown;
        private FormWindowState _restoreWindowState = FormWindowState.Normal;
        private readonly uint _wakeMessage;
        private string _currentLang = "zh";

        public MainForm()
        {
            _wakeMessage = RegisterWindowMessage("AgentHubShell_WakeFromTray");
            _repoRoot = ResolveRepoRoot();
            Text = "上帝的牛马办公室 — AgentHub Mesh";
            BackColor = Color.FromArgb(247, 248, 252);
            ForeColor = Color.FromArgb(30, 36, 56);
            StartPosition = FormStartPosition.CenterScreen;
            Size = new Size(1400, 880);
            MinimumSize = new Size(1024, 640);
            AutoScaleMode = AutoScaleMode.Dpi;
            DoubleBuffered = true;
            Font = new Font("Segoe UI", 9.0F, FontStyle.Regular, GraphicsUnit.Point);

            string iconPath = Path.Combine(_repoRoot, "assets", "icon.ico");
            if (File.Exists(iconPath))
            {
                try
                {
                    _appIcon = new Icon(iconPath);
                    Icon = _appIcon;
                }
                catch
                {
                }
            }

            _webView = new WebView2();
            _webView.Dock = DockStyle.Fill;
            _webView.Margin = new Padding(0);
            string userDataFolder = Path.Combine(_repoRoot, "profiles", "shell-webview2");
            Directory.CreateDirectory(userDataFolder);
            _webView.CreationProperties = new CoreWebView2CreationProperties();
            _webView.CreationProperties.UserDataFolder = userDataFolder;
            Controls.Add(_webView);

            IntPtr ownerHandle = Handle;
            _windowDocker = new WindowDocker(
                ownerHandle,
                _repoRoot,
                GetContentOrigin,
                OnDockStatus);

            _pollTimer = new Timer();
            _pollTimer.Interval = 400;
            _pollTimer.Tick += delegate { _windowDocker.Poll(); };

            _fastCaptureTimer = new Timer();
            _fastCaptureTimer.Interval = 35;
            _fastCaptureTimer.Tick += delegate
            {
                _windowDocker.Poll();
                if (!_windowDocker.HasPendingSilentLaunches)
                {
                    _fastCaptureTimer.Stop();
                }
            };

            _geometryTimer = new Timer();
            _geometryTimer.Interval = 18;
            _geometryTimer.Tick += delegate
            {
                _geometryTimer.Stop();
                _windowDocker.RefreshGeometry();
            };

            _autoPrewarmTimer = new Timer();
            _autoPrewarmTimer.Interval = 350;
            _autoPrewarmTimer.Tick += delegate
            {
                _autoPrewarmTimer.Stop();
                if (!_closing)
                {
                    HandleLaunchAll();
                }
            };

            Shown += delegate
            {
                ApplyTitleBarTheme(false);
                InitializeWebViewAsync();
            };
            ResizeEnd += OnResizeEnd;
            LocationChanged += delegate
            {
                if (!_closing && !_hiddenToTray && WindowState != FormWindowState.Minimized)
                {
                    _windowDocker.RefreshGeometry();
                }
            };
            SizeChanged += delegate
            {
                if (!_closing && !_hiddenToTray)
                {
                    bool minimized = WindowState == FormWindowState.Minimized;
                    _windowDocker.SetOwnerMinimized(minimized);
                    if (!minimized)
                    {
                        _windowDocker.RefreshGeometry();
                        ScheduleGeometrySync();
                    }
                }
            };
            Activated += delegate
            {
                ScheduleGeometrySync();
                _windowDocker.RaiseActive();
            };
            FormClosing += OnFormClosing;
            Application.ApplicationExit += delegate { RestoreDockedWindows(); };
            AppDomain.CurrentDomain.ProcessExit += delegate { RestoreDockedWindows(); };

            InitializeTrayIcon();
        }

        private void InitializeTrayIcon()
        {
            _trayMenu = new ContextMenuStrip();
            _trayShowItem = new ToolStripMenuItem(string.Empty);
            Font baseFont = Font;
            _trayBoldFont = baseFont != null
                ? new Font(baseFont, FontStyle.Bold)
                : new Font("Segoe UI", 9.0F, FontStyle.Bold, GraphicsUnit.Point);
            _trayShowItem.Font = _trayBoldFont;
            _trayShowItem.Click += delegate { RestoreFromTray(); };

            _trayExitItem = new ToolStripMenuItem(string.Empty);
            _trayExitItem.Click += delegate { ExitFromTray(); };

            _trayMenu.Items.Add(_trayShowItem);
            _trayMenu.Items.Add(new ToolStripSeparator());
            _trayMenu.Items.Add(_trayExitItem);

            _trayIcon = new NotifyIcon();
            _trayIcon.Icon = _appIcon ?? SystemIcons.Application;
            _trayIcon.ContextMenuStrip = _trayMenu;
            _trayIcon.Visible = true;
            _trayIcon.MouseClick += delegate(object sender, MouseEventArgs e)
            {
                if (e.Button == MouseButtons.Left)
                {
                    RestoreFromTray();
                }
            };
            _trayIcon.DoubleClick += delegate { RestoreFromTray(); };

            ApplyTrayLanguage(_currentLang);
        }

        private void ApplyTrayLanguage(string lang)
        {
            bool english = string.Equals(lang, "en", StringComparison.OrdinalIgnoreCase);
            _currentLang = english ? "en" : "zh";
            if (_trayIcon != null)
            {
                // NotifyIcon.Text must stay at or below 63 characters.
                _trayIcon.Text = english
                    ? "God's Workhorse Office — AgentHub Mesh"
                    : "上帝的牛马办公室 — AgentHub Mesh";
            }
            if (_trayShowItem != null)
            {
                _trayShowItem.Text = english ? "Show Main Window" : "显示主窗口";
            }
            if (_trayExitItem != null)
            {
                _trayExitItem.Text = english ? "Exit Office" : "退出办公室";
            }
        }

        private void HideToTray()
        {
            if (_hiddenToTray)
            {
                return;
            }
            _restoreWindowState = WindowState == FormWindowState.Maximized
                ? FormWindowState.Maximized
                : FormWindowState.Normal;
            _hiddenToTray = true;
            if (_windowDocker != null)
            {
                _windowDocker.SetOwnerMinimized(true);
            }
            ShowInTaskbar = false;
            Hide();

            if (!_trayHintShown && _trayIcon != null)
            {
                _trayHintShown = true;
                try
                {
                    bool english = string.Equals(_currentLang, "en", StringComparison.Ordinal);
                    _trayIcon.ShowBalloonTip(
                        2200,
                        english ? "God's Workhorse Office" : "上帝的牛马办公室",
                        english
                            ? "Still running in the system tray. Click the tray icon to restore the window."
                            : "办公室仍在后台常驻。点击托盘图标即可恢复窗口。",
                        ToolTipIcon.Info);
                }
                catch
                {
                }
            }
        }

        private void RestoreFromTray()
        {
            if (_closing)
            {
                return;
            }
            bool wasHidden = _hiddenToTray;
            _hiddenToTray = false;
            ShowInTaskbar = true;
            Show();
            if (WindowState == FormWindowState.Minimized)
            {
                WindowState = _restoreWindowState;
            }
            if (wasHidden && _windowDocker != null)
            {
                _windowDocker.SetOwnerMinimized(false);
            }
            Activate();
            BringToFront();
            ScheduleGeometrySync();
            if (_windowDocker != null)
            {
                _windowDocker.RaiseActive();
            }
        }

        private void ExitFromTray()
        {
            _allowExit = true;
            Close();
        }

        private static string ResolveRepoRoot()
        {
            string baseDirectory = AppDomain.CurrentDomain.BaseDirectory;
            return Path.GetFullPath(Path.Combine(baseDirectory, "..", ".."));
        }

        private Point GetContentOrigin()
        {
            if (!_webView.IsHandleCreated)
            {
                return Point.Empty;
            }
            return _webView.PointToScreen(Point.Empty);
        }

        private async void InitializeWebViewAsync()
        {
            try
            {
                await _webView.EnsureCoreWebView2Async();
                if (_closing || _webView.CoreWebView2 == null)
                {
                    return;
                }

                CoreWebView2 core = _webView.CoreWebView2;
                core.Settings.IsStatusBarEnabled = false;
                core.Settings.AreDevToolsEnabled = false;
                core.Settings.AreDefaultContextMenusEnabled = true;
                core.WebMessageReceived += OnWebMessageReceived;
                core.NavigationCompleted += OnNavigationCompleted;
                core.Navigate(ShellUrl);

                _pollTimer.Start();
                if (_lastStatus == null)
                {
                    _lastStatus = new DockStatus("command", false, false, "Shell ready.");
                }
                PostDockStatus(_lastStatus);
            }
            catch (Exception exception)
            {
                if (!_closing)
                {
                    MessageBox.Show(
                        "The WebView2 runtime could not start.\r\n\r\n" + exception.Message,
                        "AgentHub Mesh",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Error);
                }
            }
        }

        private void OnNavigationCompleted(object sender, CoreWebView2NavigationCompletedEventArgs args)
        {
            if (_closing)
            {
                return;
            }
            if (_lastStatus != null)
            {
                PostDockStatus(_lastStatus);
            }
            if (!_pollTimer.Enabled)
            {
                _pollTimer.Start();
            }
            if (!_autoPrewarmed)
            {
                _autoPrewarmed = true;
                string skipPrewarm = Environment.GetEnvironmentVariable("AGENTHUB_NO_AUTO_PREWARM");
                if (!string.Equals(skipPrewarm, "1", StringComparison.OrdinalIgnoreCase)
                    && !string.Equals(skipPrewarm, "true", StringComparison.OrdinalIgnoreCase))
                {
                    _autoPrewarmTimer.Start();
                }
            }
        }

        private void OnWebMessageReceived(object sender, CoreWebView2WebMessageReceivedEventArgs args)
        {
            try
            {
                object parsed = _serializer.DeserializeObject(args.WebMessageAsJson);
                IDictionary<string, object> message = parsed as IDictionary<string, object>;
                if (message == null)
                {
                    SendProtocolError("The shell message was not a JSON object.");
                    return;
                }

                string messageType = ReadString(message, "type");
                if (string.Equals(messageType, "switchTab", StringComparison.Ordinal))
                {
                    HandleSwitchTab(message);
                }
                else if (string.Equals(messageType, "updateViewport", StringComparison.Ordinal))
                {
                    _lastViewport = ParseViewport(message);
                    _windowDocker.SetViewport(_lastViewport);
                }
                else if (string.Equals(messageType, "launchApp", StringComparison.Ordinal))
                {
                    HandleLaunchApp(message);
                }
                else if (string.Equals(messageType, "launchAll", StringComparison.Ordinal))
                {
                    HandleLaunchAll();
                }
                else if (string.Equals(messageType, "setModalVisible", StringComparison.Ordinal))
                {
                    _windowDocker.SetModalHidden(ReadBool(message, "visible", false));
                }
                else if (string.Equals(messageType, "undockCurrent", StringComparison.Ordinal))
                {
                    _windowDocker.UndockCurrent();
                }
                else if (string.Equals(messageType, "reattach", StringComparison.Ordinal))
                {
                    HandleReattach(message);
                }
                else if (string.Equals(messageType, "openExternal", StringComparison.Ordinal))
                {
                    OpenExternal(ReadString(message, "url"));
                }
                else if (string.Equals(messageType, "setTheme", StringComparison.Ordinal))
                {
                    string theme = ReadString(message, "theme");
                    ApplyTitleBarTheme(string.Equals(theme, "dark", StringComparison.OrdinalIgnoreCase));
                }
                else if (string.Equals(messageType, "setLang", StringComparison.Ordinal))
                {
                    string lang = ReadString(message, "lang");
                    Text = string.Equals(lang, "en", StringComparison.OrdinalIgnoreCase)
                        ? "God's Workhorse Office — AgentHub Mesh"
                        : "上帝的牛马办公室 — AgentHub Mesh";
                    ApplyTrayLanguage(lang);
                }
                else if (string.Equals(messageType, "wakeGemini", StringComparison.Ordinal))
                {
                    _windowDocker.PulseWakeGemini();
                }
            }
            catch (Exception exception)
            {
                SendProtocolError("Message handling failed: " + exception.Message);
            }
        }

        private void HandleSwitchTab(IDictionary<string, object> message)
        {
            string tab = ReadString(message, "tab");
            if (!WindowDocker.IsValidTab(tab))
            {
                SendProtocolError("Unknown tab: " + tab);
                return;
            }
            _lastViewport = ParseViewport(message);
            _windowDocker.SwitchTab(tab, _lastViewport, false);

            if (WindowDocker.IsExternalTab(tab)
                && !_windowDocker.IsDetached(tab)
                && _windowDocker.FindTargetWindow(tab) == IntPtr.Zero
                && ShouldAutoLaunch(tab))
            {
                TriggerSilentLaunch(tab, true);
            }
        }

        private void HandleReattach(IDictionary<string, object> message)
        {
            string tab = ReadString(message, "tab");
            if (!WindowDocker.IsValidTab(tab))
            {
                SendProtocolError("Unknown tab: " + tab);
                return;
            }
            _lastViewport = ParseViewport(message);
            _windowDocker.SwitchTab(tab, _lastViewport, true);
        }

        private void HandleLaunchApp(IDictionary<string, object> message)
        {
            string target = ReadString(message, "target");
            if (!WindowDocker.IsExternalTab(target))
            {
                SendProtocolError("Unsupported launch target: " + target);
                return;
            }

            _lastViewport = ParseViewport(message);
            if (_windowDocker.FindTargetWindow(target) == IntPtr.Zero)
            {
                TriggerSilentLaunch(target, false);
            }

            _pollTimer.Stop();
            _pollTimer.Start();
            _windowDocker.SwitchTab(target, _lastViewport, true);
        }

        private void HandleLaunchAll()
        {
            string[] targets = new string[] { "happy", "muse", "muse4ai", "gemini" };
            foreach (string target in targets)
            {
                if (_windowDocker.IsDetached(target))
                {
                    continue;
                }
                if (_windowDocker.FindTargetWindow(target) != IntPtr.Zero)
                {
                    _windowDocker.PrewarmSilent(target);
                    continue;
                }
                if (ShouldAutoLaunch(target))
                {
                    TriggerSilentLaunch(target, true);
                }
            }
        }

        private bool ShouldAutoLaunch(string target)
        {
            DateTime lastLaunch;
            if (_lastLaunchAt.TryGetValue(target, out lastLaunch))
            {
                if ((DateTime.UtcNow - lastLaunch).TotalSeconds < 10.0)
                {
                    return false;
                }
            }
            return true;
        }

        private void TriggerSilentLaunch(string target, bool minimized)
        {
            _lastLaunchAt[target] = DateTime.UtcNow;
            LaunchResult launchResult = AppLauncher.Launch(target, _repoRoot, minimized);
            if (!launchResult.Success)
            {
                if (string.Equals(_windowDocker.ActiveTab, target, StringComparison.OrdinalIgnoreCase))
                {
                    PostDockStatus(new DockStatus(target, false, false, launchResult.Message));
                }
                return;
            }

            _windowDocker.MarkPendingSilentLaunch(target, 15);
            _fastCaptureTimer.Start();
            if (string.Equals(_windowDocker.ActiveTab, target, StringComparison.OrdinalIgnoreCase))
            {
                PostDockStatus(new DockStatus(target, false, false, launchResult.Message));
            }
        }

        private void OpenExternal(string url)
        {
            Uri uri;
            if (!Uri.TryCreate(url, UriKind.Absolute, out uri)
                || (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps))
            {
                SendProtocolError("Only HTTP and HTTPS links may be opened externally.");
                return;
            }
            try
            {
                ProcessStartInfo startInfo = new ProcessStartInfo();
                startInfo.FileName = uri.AbsoluteUri;
                startInfo.UseShellExecute = true;
                Process.Start(startInfo);
            }
            catch (Exception exception)
            {
                SendProtocolError("Could not open the browser: " + exception.Message);
            }
        }

        private Viewport ParseViewport(IDictionary<string, object> message)
        {
            IDictionary<string, object> source = message;
            object nestedValue;
            if (message.TryGetValue("viewport", out nestedValue))
            {
                IDictionary<string, object> nested = nestedValue as IDictionary<string, object>;
                if (nested != null)
                {
                    source = nested;
                }
            }

            Viewport viewport = new Viewport();
            viewport.X = ReadInt(source, "x", 0);
            viewport.Y = ReadInt(source, "y", 0);
            viewport.Width = ReadInt(source, "w", 0);
            viewport.Height = ReadInt(source, "h", 0);
            viewport.Dpr = ReadDouble(source, "dpr", CurrentDpr());
            if (viewport.Dpr < 0.25 || viewport.Dpr > 8.0)
            {
                viewport.Dpr = CurrentDpr();
            }
            return viewport;
        }

        private double CurrentDpr()
        {
            try
            {
                using (Graphics graphics = Graphics.FromHwnd(_webView.Handle))
                {
                    return Math.Max(1.0, graphics.DpiX / 96.0);
                }
            }
            catch
            {
                return 1.0;
            }
        }

        private static string ReadString(IDictionary<string, object> source, string key)
        {
            object value;
            if (!source.TryGetValue(key, out value) || value == null)
            {
                return string.Empty;
            }
            return Convert.ToString(value, CultureInfo.InvariantCulture);
        }

        private static int ReadInt(
            IDictionary<string, object> source,
            string key,
            int fallback)
        {
            double value = ReadDouble(source, key, fallback);
            double rounded = Math.Round(value);
            if (rounded > 100000.0)
            {
                return 100000;
            }
            if (rounded < -100000.0)
            {
                return -100000;
            }
            return (int)rounded;
        }

        private static double ReadDouble(
            IDictionary<string, object> source,
            string key,
            double fallback)
        {
            object value;
            if (!source.TryGetValue(key, out value) || value == null)
            {
                return fallback;
            }
            try
            {
                return Convert.ToDouble(value, CultureInfo.InvariantCulture);
            }
            catch
            {
                return fallback;
            }
        }

        private static bool ReadBool(
            IDictionary<string, object> source,
            string key,
            bool fallback)
        {
            object value;
            if (!source.TryGetValue(key, out value) || value == null)
            {
                return fallback;
            }
            try
            {
                return Convert.ToBoolean(value, CultureInfo.InvariantCulture);
            }
            catch
            {
                return fallback;
            }
        }

        private void ScheduleGeometrySync()
        {
            if (_closing)
            {
                return;
            }
            _geometryTimer.Stop();
            _geometryTimer.Start();
        }

        private void OnResizeEnd(object sender, EventArgs args)
        {
            if (!_closing)
            {
                _windowDocker.RefreshGeometry();
            }
        }

        protected override void WndProc(ref Message m)
        {
            if (_wakeMessage != 0 && m.Msg == (int)_wakeMessage)
            {
                RestoreFromTray();
                return;
            }
            base.WndProc(ref m);
            const int WM_MOVE = 0x0003;
            const int WM_WINDOWPOSCHANGED = 0x0047;
            if ((m.Msg == WM_MOVE || m.Msg == WM_WINDOWPOSCHANGED)
                && !_closing
                && !_hiddenToTray
                && _windowDocker != null)
            {
                _windowDocker.RefreshGeometry();
            }
        }

        private void OnFormClosing(object sender, FormClosingEventArgs args)
        {
            if (!_allowExit && !_closing && args.CloseReason == CloseReason.UserClosing)
            {
                args.Cancel = true;
                HideToTray();
                return;
            }
            if (_closing)
            {
                return;
            }
            _closing = true;
            if (_trayIcon != null)
            {
                _trayIcon.Visible = false;
            }
            _pollTimer.Stop();
            _fastCaptureTimer.Stop();
            _geometryTimer.Stop();
            _autoPrewarmTimer.Stop();
            if (_windowDocker != null)
            {
                _windowDocker.SetOwnerMinimized(false);
            }
            RestoreDockedWindows();
        }

        private void RestoreDockedWindows()
        {
            if (_windowDocker != null)
            {
                _windowDocker.RestoreAll();
            }
        }

        private void OnDockStatus(DockStatus status)
        {
            if (_closing)
            {
                return;
            }
            if (InvokeRequired)
            {
                try
                {
                    BeginInvoke(new Action<DockStatus>(OnDockStatus), new object[] { status });
                }
                catch
                {
                }
                return;
            }
            PostDockStatus(status);
        }

        private void PostDockStatus(DockStatus status)
        {
            _lastStatus = status;
            if (_webView == null || _webView.CoreWebView2 == null)
            {
                return;
            }

            try
            {
                Dictionary<string, object> payload = new Dictionary<string, object>();
                payload["type"] = "dockStatus";
                payload["tab"] = status.Tab;
                payload["docked"] = status.Docked;
                payload["hwndFound"] = status.HwndFound;
                payload["message"] = status.Message;
                _webView.CoreWebView2.PostWebMessageAsJson(_serializer.Serialize(payload));
            }
            catch
            {
            }
        }

        private void SendProtocolError(string message)
        {
            string tab = _windowDocker == null ? "command" : _windowDocker.ActiveTab;
            PostDockStatus(new DockStatus(tab, false, false, message));
        }

        private void ApplyTitleBarTheme(bool dark)
        {
            BackColor = dark ? Color.FromArgb(17, 20, 34) : Color.FromArgb(247, 248, 252);
            ForeColor = dark ? Color.FromArgb(238, 242, 248) : Color.FromArgb(30, 36, 56);
            if (!IsHandleCreated)
            {
                return;
            }
            int enabled = dark ? 1 : 0;
            int result = DwmSetWindowAttribute(Handle, 20, ref enabled, sizeof(int));
            if (result != 0)
            {
                DwmSetWindowAttribute(Handle, 19, ref enabled, sizeof(int));
            }
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                if (_pollTimer != null)
                {
                    _pollTimer.Stop();
                    _pollTimer.Dispose();
                }
                if (_fastCaptureTimer != null)
                {
                    _fastCaptureTimer.Stop();
                    _fastCaptureTimer.Dispose();
                }
                if (_geometryTimer != null)
                {
                    _geometryTimer.Stop();
                    _geometryTimer.Dispose();
                }
                if (_autoPrewarmTimer != null)
                {
                    _autoPrewarmTimer.Stop();
                    _autoPrewarmTimer.Dispose();
                }
                if (_windowDocker != null)
                {
                    _windowDocker.Dispose();
                }
                if (_trayIcon != null)
                {
                    try
                    {
                        _trayIcon.Visible = false;
                    }
                    catch
                    {
                    }
                    _trayIcon.Dispose();
                    _trayIcon = null;
                }
                if (_trayMenu != null)
                {
                    _trayMenu.Dispose();
                    _trayMenu = null;
                }
                if (_trayBoldFont != null)
                {
                    _trayBoldFont.Dispose();
                    _trayBoldFont = null;
                }
                if (_appIcon != null)
                {
                    _appIcon.Dispose();
                    _appIcon = null;
                }
            }
            base.Dispose(disposing);
        }

        [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern uint RegisterWindowMessage(string lpString);

        [DllImport("dwmapi.dll")]
        private static extern int DwmSetWindowAttribute(
            IntPtr hwnd,
            int attribute,
            ref int value,
            int valueSize);
    }
}
