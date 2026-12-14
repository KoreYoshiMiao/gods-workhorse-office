using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Management;
using System.Runtime.InteropServices;
using System.Text;

namespace AgentHubShell
{
    public sealed class Viewport
    {
        public int X;
        public int Y;
        public int Width;
        public int Height;
        public double Dpr;

        public Viewport()
        {
            Dpr = 1.0;
        }
    }

    public sealed class DockStatus
    {
        public readonly string Tab;
        public readonly bool Docked;
        public readonly bool HwndFound;
        public readonly string Message;

        public DockStatus(string tab, bool docked, bool hwndFound, string message)
        {
            Tab = tab;
            Docked = docked;
            HwndFound = hwndFound;
            Message = message;
        }
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct RECT
    {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct POINT
    {
        public int X;
        public int Y;
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct WINDOWPLACEMENT
    {
        public int length;
        public int flags;
        public int showCmd;
        public POINT ptMinPosition;
        public POINT ptMaxPosition;
        public RECT rcNormalPosition;
    }

    internal sealed class DockState
    {
        public string Tab;
        public IntPtr Handle;
        public IntPtr OriginalOwner;
        public long OriginalExStyle;
        public RECT OriginalRect;
        public bool HasOriginal;
        public bool Applied;
        public bool Visible;
        public bool Detached;
        public bool PrewarmedHidden;
        public bool WasVisible;
        public bool WasIconic;
        public bool WasMaximized;
        public int LastRgnLeft;
        public int LastRgnTop;
        public int LastRgnRight;
        public int LastRgnBottom;
        public bool LastRgnHasNotch;
        public bool HasRegion;
        public bool WasRenderWidgetHidden;
        public DateTime LastWakeAttemptAt;

        public void ResetForHandle(IntPtr handle)
        {
            Handle = handle;
            OriginalOwner = IntPtr.Zero;
            OriginalExStyle = 0;
            OriginalRect = new RECT();
            HasOriginal = false;
            Applied = false;
            Visible = false;
            PrewarmedHidden = false;
            WasVisible = false;
            WasIconic = false;
            WasMaximized = false;
            LastRgnLeft = 0;
            LastRgnTop = 0;
            LastRgnRight = 0;
            LastRgnBottom = 0;
            LastRgnHasNotch = false;
            HasRegion = false;
            WasRenderWidgetHidden = false;
            LastWakeAttemptAt = DateTime.MinValue;
        }
    }

    internal sealed class WindowDocker : IDisposable
    {
        private const int GWL_STYLE = -16;
        private const int GWL_EXSTYLE = -20;
        private const int GWLP_HWNDPARENT = -8;

        private const long WS_VISIBLE = 0x10000000L;
        private const long WS_EX_TOOLWINDOW = 0x00000080L;
        private const long WS_EX_APPWINDOW = 0x00040000L;

        private const uint RDW_INVALIDATE = 0x0001;
        private const uint RDW_ERASE = 0x0004;
        private const uint RDW_ALLCHILDREN = 0x0080;
        private const uint RDW_UPDATENOW = 0x0100;
        private const uint RDW_FRAME = 0x0400;

        private const uint SWP_NOSIZE = 0x0001;
        private const uint SWP_NOMOVE = 0x0002;
        private const uint SWP_NOZORDER = 0x0004;
        private const uint SWP_NOACTIVATE = 0x0010;
        private const uint SWP_FRAMECHANGED = 0x0020;
        private const uint SWP_SHOWWINDOW = 0x0040;
        private const uint SWP_NOOWNERZORDER = 0x0200;

        private const int SW_HIDE = 0;
        private const int SW_MAXIMIZE = 3;
        private const int SW_SHOWNOACTIVATE = 4;
        private const int SW_SHOW = 5;
        private const int SW_MINIMIZE = 6;
        private const int SW_RESTORE = 9;

        private const int DWMWA_EXTENDED_FRAME_BOUNDS = 9;
        private const int DWMWA_WINDOW_CORNER_PREFERENCE = 33;
        private const int DWMWCP_DONOTROUND = 1;
        private const int RGN_DIFF = 4;

        private const uint EVENT_OBJECT_SHOW = 0x8002;
        private const uint WINEVENT_OUTOFCONTEXT = 0x0000;
        private const int OBJID_WINDOW = 0;

        private readonly IntPtr _ownerHandle;
        private readonly string _repoRoot;
        private readonly string _chromeGeminiProfile;
        private readonly Func<Point> _contentOrigin;
        private readonly Action<DockStatus> _statusCallback;
        private readonly Dictionary<string, DockState> _states =
            new Dictionary<string, DockState>(StringComparer.OrdinalIgnoreCase);
        private readonly Dictionary<string, DateTime> _pendingSilentUntil =
            new Dictionary<string, DateTime>(StringComparer.OrdinalIgnoreCase);

        private Viewport _viewport;
        private string _activeTab = "command";
        private bool _suspended;
        private bool _modalHidden;
        private bool _disposed;
        private string _lastStatusKey = string.Empty;
        private HashSet<uint> _geminiProfilePids = new HashSet<uint>();
        private DateTime _geminiPidsRefreshedAt = DateTime.MinValue;
        private IntPtr _winEventHook = IntPtr.Zero;
        private WinEventDelegate _winEventDelegate;

        public WindowDocker(
            IntPtr ownerHandle,
            string repoRoot,
            Func<Point> contentOrigin,
            Action<DockStatus> statusCallback)
        {
            _ownerHandle = ownerHandle;
            _repoRoot = repoRoot;
            _chromeGeminiProfile = System.IO.Path.GetFullPath(
                System.IO.Path.Combine(repoRoot, "profiles", "chrome-gemini"));
            _contentOrigin = contentOrigin;
            _statusCallback = statusCallback;

            _winEventDelegate = new WinEventDelegate(OnWinEvent);
            _winEventHook = SetWinEventHook(
                EVENT_OBJECT_SHOW,
                EVENT_OBJECT_SHOW,
                IntPtr.Zero,
                _winEventDelegate,
                0,
                0,
                WINEVENT_OUTOFCONTEXT);
        }

        public string ActiveTab
        {
            get { return _activeTab; }
        }

        public static bool IsValidTab(string tab)
        {
            return string.Equals(tab, "command", StringComparison.OrdinalIgnoreCase)
                || string.Equals(tab, "happy", StringComparison.OrdinalIgnoreCase)
                || string.Equals(tab, "muse4ai", StringComparison.OrdinalIgnoreCase)
                || string.Equals(tab, "gemini", StringComparison.OrdinalIgnoreCase)
                || string.Equals(tab, "plugins", StringComparison.OrdinalIgnoreCase);
        }

        public static bool IsExternalTab(string tab)
        {
            return string.Equals(tab, "happy", StringComparison.OrdinalIgnoreCase)
                || string.Equals(tab, "muse4ai", StringComparison.OrdinalIgnoreCase)
                || string.Equals(tab, "gemini", StringComparison.OrdinalIgnoreCase);
        }

        public bool IsDetached(string tab)
        {
            DockState state;
            return _states.TryGetValue(tab, out state) && state.Detached;
        }

        public bool HasPendingSilentLaunches
        {
            get
            {
                CleanupExpiredSilentTargets();
                return _pendingSilentUntil.Count > 0;
            }
        }

        public void MarkPendingSilentLaunch(string tab, int timeoutSeconds)
        {
            if (_disposed || !IsExternalTab(tab))
            {
                return;
            }
            _pendingSilentUntil[tab] = DateTime.UtcNow.AddSeconds(Math.Max(3, timeoutSeconds));
            CaptureSilentTargets();
        }

        public void ClearPendingSilentLaunch(string tab)
        {
            _pendingSilentUntil.Remove(tab);
        }

        public void SetViewport(Viewport viewport)
        {
            if (viewport == null)
            {
                return;
            }
            _viewport = viewport;
            RefreshGeometry();
        }

        public void SuspendSync(bool suspended)
        {
            bool wasSuspended = _suspended;
            _suspended = suspended;
            if (wasSuspended && !_suspended)
            {
                RefreshGeometry();
            }
        }

        public void SetModalHidden(bool hidden)
        {
            if (_disposed || _modalHidden == hidden)
            {
                return;
            }
            _modalHidden = hidden;
            if (!IsExternalTab(_activeTab))
            {
                return;
            }
            DockState state;
            if (!_states.TryGetValue(_activeTab, out state) || state.Detached || !state.Applied || !IsWindow(state.Handle))
            {
                return;
            }
            if (_modalHidden)
            {
                HideDocked(state);
            }
            else
            {
                ShowDocked(state);
                SyncState(state, true);
                ForceChromiumRepaint(state.Handle);
            }
        }

        public void RefreshGeometry()
        {
            if (_disposed || _suspended || _modalHidden || !IsExternalTab(_activeTab))
            {
                return;
            }

            DockState state;
            if (!_states.TryGetValue(_activeTab, out state))
            {
                return;
            }
            if (!state.Detached && state.Applied && state.Visible && IsWindow(state.Handle))
            {
                SyncState(state);
            }
        }

        public void SwitchTab(string tab, Viewport viewport, bool forceReattach)
        {
            if (_disposed)
            {
                return;
            }
            if (!IsValidTab(tab))
            {
                EmitStatus(tab, false, false, "Unknown shell tab.");
                return;
            }
            if (viewport != null)
            {
                _viewport = viewport;
            }

            string previousTab = _activeTab;
            _activeTab = tab;
            if (!string.Equals(previousTab, tab, StringComparison.OrdinalIgnoreCase))
            {
                DockState previousState;
                if (_states.TryGetValue(previousTab, out previousState))
                {
                    HideDocked(previousState);
                }
            }

            if (!IsExternalTab(tab))
            {
                EmitStatus(tab, false, false, "Web shell viewport active.");
                return;
            }

            DockState state = GetOrCreateState(tab);
            if (forceReattach)
            {
                state.Detached = false;
            }
            if (state.Detached)
            {
                EmitStatus(tab, false, IsWindow(state.Handle), "Detached. Click Re-attach to dock this window.");
                return;
            }

            IntPtr target = FindTarget(tab);
            if (target == IntPtr.Zero)
            {
                if (state.Handle != IntPtr.Zero && IsWindow(state.Handle))
                {
                    AttachState(state, state.Handle, false);
                }
                else
                {
                    EmitStatus(tab, false, false, "Waiting for the " + tab + " window.");
                }
                return;
            }

            AttachState(state, target, false);
        }

        public void PrewarmSilent(string tab)
        {
            if (_disposed || !IsExternalTab(tab))
            {
                return;
            }

            DockState state = GetOrCreateState(tab);
            if (state.Detached)
            {
                return;
            }

            IntPtr target = FindTarget(tab);
            if (target == IntPtr.Zero)
            {
                if (state.Handle != IntPtr.Zero && IsWindow(state.Handle))
                {
                    target = state.Handle;
                }
                else
                {
                    return;
                }
            }

            bool isActive = string.Equals(_activeTab, tab, StringComparison.OrdinalIgnoreCase) && !_modalHidden;
            AttachState(state, target, !isActive);
            _pendingSilentUntil.Remove(tab);
        }

        public void UndockCurrent()
        {
            if (_disposed || !IsExternalTab(_activeTab))
            {
                EmitStatus(_activeTab, false, false, "No docked external window.");
                return;
            }

            DockState state;
            if (!_states.TryGetValue(_activeTab, out state))
            {
                EmitStatus(_activeTab, false, false, "No docked external window.");
                return;
            }

            bool found = IsWindow(state.Handle);
            RestoreState(state);
            state.Detached = true;
            EmitStatus(_activeTab, false, found, "Window undocked. Click Re-attach to dock it again.");
        }

        public void RaiseActive()
        {
            if (_disposed || _suspended || _modalHidden || !IsExternalTab(_activeTab))
            {
                return;
            }

            DockState state;
            if (!_states.TryGetValue(_activeTab, out state))
            {
                return;
            }
            if (state.Detached || !state.Applied || !state.Visible || !IsWindow(state.Handle))
            {
                return;
            }

            SetWindowPos(
                state.Handle,
                IntPtr.Zero,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOOWNERZORDER);
        }

        public IntPtr FindTargetWindow(string tab)
        {
            return FindTarget(tab);
        }

        public void Poll()
        {
            if (_disposed)
            {
                return;
            }

            CaptureSilentTargets();
            EnforceInactiveHidden();

            if (!IsExternalTab(_activeTab))
            {
                return;
            }

            DockState state;
            if (!_states.TryGetValue(_activeTab, out state))
            {
                state = GetOrCreateState(_activeTab);
            }

            if (state.Handle != IntPtr.Zero && !IsWindow(state.Handle))
            {
                state.ResetForHandle(IntPtr.Zero);
                EmitStatus(_activeTab, false, false, "Target window closed. Waiting for it to restart.");
            }

            if (state.Detached)
            {
                EmitStatus(_activeTab, false, IsWindow(state.Handle), "Detached. Click Re-attach to dock this window.");
                return;
            }

            IntPtr target = FindTarget(_activeTab);
            if (target == IntPtr.Zero)
            {
                if (state.Handle == IntPtr.Zero || !IsWindow(state.Handle))
                {
                    if (_pendingSilentUntil.ContainsKey(_activeTab))
                    {
                        EmitStatus(_activeTab, false, false, "Launching " + _activeTab + ".");
                    }
                    else
                    {
                        EmitStatus(_activeTab, false, false, "Waiting for the " + _activeTab + " window.");
                    }
                    return;
                }
                target = state.Handle;
            }

            if (state.Handle != target)
            {
                if (state.Handle != IntPtr.Zero && state.Applied && IsWindow(state.Handle))
                {
                    RestoreState(state);
                }
                state.ResetForHandle(target);
                AttachState(state, target, _modalHidden);
                return;
            }

            if (!state.Applied)
            {
                AttachState(state, target, _modalHidden);
                return;
            }

            EnsureDockStyle(state, !_modalHidden);
            if (_modalHidden)
            {
                if (state.Visible)
                {
                    HideDocked(state);
                }
                return;
            }

            if (!state.Visible)
            {
                ShowDocked(state);
                WakeHiddenElectronRendererIfNeeded(state);
                SyncState(state, true);
                ForceChromiumRepaint(state.Handle);
            }
            else if (!_suspended)
            {
                bool renderHidden = HasHiddenRenderWidgetChild(state.Handle);
                if (renderHidden)
                {
                    WakeHiddenElectronRendererIfNeeded(state);
                    state.WasRenderWidgetHidden = true;
                }
                else if (state.WasRenderWidgetHidden)
                {
                    state.WasRenderWidgetHidden = false;
                    SyncState(state, true);
                    ForceChromiumRepaint(state.Handle);
                }
                else
                {
                    SyncState(state);
                }
            }
            EmitStatus(_activeTab, true, true, "Docked to the shell viewport.");
        }

        public void RestoreAll()
        {
            List<DockState> states = new List<DockState>(_states.Values);
            foreach (DockState state in states)
            {
                try
                {
                    RestoreState(state);
                }
                catch
                {
                }
            }
            _pendingSilentUntil.Clear();
            _lastStatusKey = string.Empty;
        }

        public void Dispose()
        {
            if (_disposed)
            {
                return;
            }
            if (_winEventHook != IntPtr.Zero)
            {
                try
                {
                    UnhookWinEvent(_winEventHook);
                }
                catch
                {
                }
                _winEventHook = IntPtr.Zero;
            }
            _winEventDelegate = null;
            RestoreAll();
            _disposed = true;
            _states.Clear();
        }

        private void OnWinEvent(
            IntPtr hWinEventHook,
            uint eventType,
            IntPtr hwnd,
            int idObject,
            int idChild,
            uint dwEventThread,
            uint dwmsEventTime)
        {
            if (_disposed || idObject != OBJID_WINDOW || hwnd == IntPtr.Zero || hwnd == _ownerHandle)
            {
                return;
            }
            foreach (DockState st in _states.Values)
            {
                if (!st.Detached
                    && st.Applied
                    && st.Handle == hwnd
                    && (_modalHidden || !string.Equals(st.Tab, _activeTab, StringComparison.OrdinalIgnoreCase)))
                {
                    HideDocked(st);
                    return;
                }
            }
            if (_pendingSilentUntil.Count == 0)
            {
                return;
            }
            CaptureSilentTargets();
        }

        private void EnforceInactiveHidden()
        {
            foreach (DockState st in _states.Values)
            {
                if (st.Detached || !st.Applied || st.Handle == IntPtr.Zero || !IsWindow(st.Handle))
                {
                    continue;
                }
                bool shouldBeHidden = _modalHidden
                    || !string.Equals(st.Tab, _activeTab, StringComparison.OrdinalIgnoreCase);
                if (shouldBeHidden && IsWindowVisible(st.Handle))
                {
                    HideDocked(st);
                }
            }
        }

        private void CleanupExpiredSilentTargets()
        {
            if (_pendingSilentUntil.Count == 0)
            {
                return;
            }
            DateTime now = DateTime.UtcNow;
            List<string> expired = null;
            foreach (KeyValuePair<string, DateTime> entry in _pendingSilentUntil)
            {
                if (entry.Value <= now)
                {
                    if (expired == null)
                    {
                        expired = new List<string>();
                    }
                    expired.Add(entry.Key);
                }
            }
            if (expired != null)
            {
                foreach (string key in expired)
                {
                    _pendingSilentUntil.Remove(key);
                }
            }
        }

        private void CaptureSilentTargets()
        {
            CleanupExpiredSilentTargets();
            if (_pendingSilentUntil.Count == 0)
            {
                return;
            }
            List<string> targets = new List<string>(_pendingSilentUntil.Keys);
            foreach (string tab in targets)
            {
                IntPtr found = FindTarget(tab);
                if (found != IntPtr.Zero)
                {
                    PrewarmSilent(tab);
                }
            }
        }

        private DockState GetOrCreateState(string tab)
        {
            DockState state;
            if (!_states.TryGetValue(tab, out state))
            {
                state = new DockState();
                state.Tab = tab;
                _states[tab] = state;
            }
            return state;
        }

        private void AttachState(DockState state, IntPtr target, bool keepHidden)
        {
            if (state.Handle != target)
            {
                if (state.Handle != IntPtr.Zero && state.Applied && IsWindow(state.Handle))
                {
                    RestoreState(state);
                }
                state.ResetForHandle(target);
            }

            if (!state.HasOriginal)
            {
                SaveOriginalState(state);
            }

            RestoreIfIconicOrZoomed(target, keepHidden);
            ApplyDockStyle(state, !keepHidden);

            if (keepHidden)
            {
                HideDocked(state);
                state.PrewarmedHidden = true;
                return;
            }

            state.PrewarmedHidden = false;
            ShowDocked(state);
            WakeHiddenElectronRendererIfNeeded(state);
            SyncState(state, true);
            ForceChromiumRepaint(state.Handle);
            _pendingSilentUntil.Remove(state.Tab);
            EmitStatus(state.Tab, true, true, "Docked to the shell viewport.");
        }

        private void WakeHiddenElectronRendererIfNeeded(DockState state)
        {
            if (state == null || state.Handle == IntPtr.Zero || !IsWindow(state.Handle))
            {
                return;
            }
            if (!string.Equals(state.Tab, "muse4ai", StringComparison.OrdinalIgnoreCase)
                && !string.Equals(state.Tab, "happy", StringComparison.OrdinalIgnoreCase))
            {
                return;
            }
            if (!HasHiddenRenderWidgetChild(state.Handle))
            {
                return;
            }
            state.WasRenderWidgetHidden = true;
            if ((DateTime.UtcNow - state.LastWakeAttemptAt).TotalSeconds < 6.0)
            {
                return;
            }
            state.LastWakeAttemptAt = DateTime.UtcNow;
            // Electron tray apps that called win.hide() keep Chrome_RenderWidgetHostHWND hidden
            // until the app receives a second-instance wake and calls mainWindow.show().
            AppLauncher.Launch(state.Tab, _repoRoot, false);
        }

        private static bool HasHiddenRenderWidgetChild(IntPtr parentHwnd)
        {
            bool foundHidden = false;
            EnumChildWindows(parentHwnd, delegate(IntPtr child, IntPtr lParam)
            {
                StringBuilder cls = new StringBuilder(64);
                GetClassName(child, cls, cls.Capacity);
                if (string.Equals(cls.ToString(), "Chrome_RenderWidgetHostHWND", StringComparison.Ordinal))
                {
                    long style = GetWindowLongPtr(child, GWL_STYLE).ToInt64();
                    if ((style & WS_VISIBLE) == 0 || !IsWindowVisible(child))
                    {
                        foundHidden = true;
                        return false;
                    }
                }
                return true;
            }, IntPtr.Zero);
            return foundHidden;
        }

        private static void RestoreIfIconicOrZoomed(IntPtr target, bool keepHidden)
        {
            if (!IsIconic(target) && !IsZoomed(target))
            {
                return;
            }

            WINDOWPLACEMENT placement = new WINDOWPLACEMENT();
            placement.length = Marshal.SizeOf(typeof(WINDOWPLACEMENT));
            if (GetWindowPlacement(target, ref placement))
            {
                placement.showCmd = keepHidden ? SW_HIDE : SW_SHOWNOACTIVATE;
                if (SetWindowPlacement(target, ref placement) && !IsIconic(target))
                {
                    return;
                }
            }

            ShowWindow(target, SW_RESTORE);
        }

        private void SaveOriginalState(DockState state)
        {
            state.OriginalOwner = GetWindowLongPtr(state.Handle, GWLP_HWNDPARENT);
            long style = GetWindowLongPtr(state.Handle, GWL_STYLE).ToInt64();
            long exStyle = GetWindowLongPtr(state.Handle, GWL_EXSTYLE).ToInt64();

            bool deadOwner = state.OriginalOwner != IntPtr.Zero && !IsWindow(state.OriginalOwner);
            bool looksPreviouslyDocked = deadOwner
                || state.OriginalOwner == _ownerHandle
                || ((exStyle & WS_EX_TOOLWINDOW) != 0 && (exStyle & WS_EX_APPWINDOW) == 0);
            if (looksPreviouslyDocked)
            {
                exStyle = (exStyle & ~WS_EX_TOOLWINDOW) | WS_EX_APPWINDOW;
                if (deadOwner || state.OriginalOwner == _ownerHandle)
                {
                    state.OriginalOwner = IntPtr.Zero;
                }
            }

            state.OriginalExStyle = exStyle;
            RECT rect;
            if (GetWindowRect(state.Handle, out rect))
            {
                state.OriginalRect = rect;
            }
            state.WasVisible = (style & WS_VISIBLE) != 0 || IsWindowVisible(state.Handle);
            state.WasIconic = IsIconic(state.Handle);
            state.WasMaximized = IsZoomed(state.Handle);
            state.HasOriginal = true;
        }

        private void ApplyDockStyle(DockState state, bool showAfter)
        {
            // Keep original GWL_STYLE untouched so Electron/Chromium DirectComposition
            // (WS_EX_NOREDIRECTIONBITMAP) never loses its GPU swap chain or goes white.
            // Hide the taskbar button via WS_EX_TOOLWINDOW + GWLP_HWNDPARENT, and crop
            // out the native titlebar and resize borders cleanly using SetWindowRgn.
            if (IsWindowVisible(state.Handle))
            {
                ShowWindow(state.Handle, SW_HIDE);
            }

            long dockExStyle = (state.OriginalExStyle | WS_EX_TOOLWINDOW) & ~WS_EX_APPWINDOW;
            SetWindowLongPtr(state.Handle, GWL_EXSTYLE, new IntPtr(dockExStyle));
            SetWindowLongPtr(state.Handle, GWLP_HWNDPARENT, _ownerHandle);
            SetWindowPos(
                state.Handle,
                IntPtr.Zero,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOZORDER | SWP_FRAMECHANGED);

            int cornerPreference = DWMWCP_DONOTROUND;
            DwmSetWindowAttribute(
                state.Handle,
                DWMWA_WINDOW_CORNER_PREFERENCE,
                ref cornerPreference,
                sizeof(int));

            state.Applied = true;
            if (showAfter)
            {
                ShowDocked(state);
            }
        }

        private void EnsureDockStyle(DockState state, bool showAfter)
        {
            if (!state.Applied || state.Handle == IntPtr.Zero || !IsWindow(state.Handle))
            {
                return;
            }

            long exStyle = GetWindowLongPtr(state.Handle, GWL_EXSTYLE).ToInt64();
            IntPtr owner = GetWindowLongPtr(state.Handle, GWLP_HWNDPARENT);
            bool drift = (exStyle & WS_EX_TOOLWINDOW) == 0
                || (exStyle & WS_EX_APPWINDOW) != 0
                || owner != _ownerHandle;
            if (drift)
            {
                ApplyDockStyle(state, showAfter);
                if (showAfter)
                {
                    SyncState(state, true);
                }
            }
        }

        private void ShowDocked(DockState state)
        {
            if (state.Handle == IntPtr.Zero || !IsWindow(state.Handle))
            {
                return;
            }
            RestoreIfIconicOrZoomed(state.Handle, false);
            ShowWindow(state.Handle, SW_SHOWNOACTIVATE);
            state.Visible = true;
            state.PrewarmedHidden = false;
        }

        private void HideDocked(DockState state)
        {
            if (state.Handle != IntPtr.Zero && IsWindow(state.Handle))
            {
                ShowWindow(state.Handle, SW_HIDE);
            }
            state.Visible = false;
        }

        private void RestoreState(DockState state)
        {
            if (!state.HasOriginal)
            {
                state.Applied = false;
                state.Visible = false;
                state.PrewarmedHidden = false;
                state.HasRegion = false;
                return;
            }

            IntPtr handle = state.Handle;
            if (handle != IntPtr.Zero && IsWindow(handle))
            {
                SetWindowRgn(handle, IntPtr.Zero, true);
                SetWindowLongPtr(handle, GWLP_HWNDPARENT, state.OriginalOwner);
                SetWindowLongPtr(handle, GWL_EXSTYLE, new IntPtr(state.OriginalExStyle));

                int width = Math.Max(120, state.OriginalRect.Right - state.OriginalRect.Left);
                int height = Math.Max(80, state.OriginalRect.Bottom - state.OriginalRect.Top);
                SetWindowPos(
                    handle,
                    IntPtr.Zero,
                    state.OriginalRect.Left,
                    state.OriginalRect.Top,
                    width,
                    height,
                    SWP_NOACTIVATE | SWP_NOZORDER | SWP_FRAMECHANGED);

                int cornerPreference = 0;
                DwmSetWindowAttribute(
                    handle,
                    DWMWA_WINDOW_CORNER_PREFERENCE,
                    ref cornerPreference,
                    sizeof(int));

                if (state.WasIconic)
                {
                    ShowWindow(handle, SW_MINIMIZE);
                }
                else if (state.WasMaximized)
                {
                    ShowWindow(handle, SW_MAXIMIZE);
                }
                else if (state.WasVisible)
                {
                    ShowWindow(handle, SW_SHOW);
                }
                else
                {
                    ShowWindow(handle, SW_HIDE);
                }
            }

            state.Applied = false;
            state.Visible = false;
            state.PrewarmedHidden = false;
            state.HasOriginal = false;
            state.HasRegion = false;
        }

        private bool SyncState(DockState state)
        {
            return SyncState(state, false);
        }

        private bool SyncState(DockState state, bool forceRaise)
        {
            if (_viewport == null
                || _viewport.Width <= 0
                || _viewport.Height <= 0
                || state.Handle == IntPtr.Zero
                || !IsWindow(state.Handle))
            {
                return false;
            }

            Point origin = _contentOrigin();
            double dpr = _viewport.Dpr;
            if (dpr < 0.25 || dpr > 8.0)
            {
                dpr = 1.0;
            }

            int targetX = origin.X + (int)Math.Round(_viewport.X * dpr);
            int targetY = origin.Y + (int)Math.Round(_viewport.Y * dpr);
            int targetWidth = Math.Max(1, (int)Math.Round(_viewport.Width * dpr));
            int targetHeight = Math.Max(1, (int)Math.Round(_viewport.Height * dpr));

            RECT windowRect;
            if (!GetWindowRect(state.Handle, out windowRect))
            {
                return false;
            }

            int leftInset;
            int topInset;
            int rightInset;
            int bottomInset;
            int clientWidth;
            int clientHeight;
            if (!TryGetClientInsets(
                state.Handle,
                out leftInset,
                out topInset,
                out rightInset,
                out bottomInset,
                out clientWidth,
                out clientHeight))
            {
                TryGetDwmInsets(
                    state.Handle,
                    windowRect,
                    out leftInset,
                    out topInset,
                    out rightInset,
                    out bottomInset);
                clientWidth = Math.Max(1, (windowRect.Right - windowRect.Left) - leftInset - rightInset);
                clientHeight = Math.Max(1, (windowRect.Bottom - windowRect.Top) - topInset - bottomInset);
            }

            int extraTopCrop = GetExtraTopCrop(state.Tab, dpr);
            int effectiveTop = topInset + extraTopCrop;
            int outerX = targetX - leftInset;
            int outerY = targetY - effectiveTop;
            int outerWidth = targetWidth + leftInset + rightInset;
            int outerHeight = targetHeight + effectiveTop + bottomInset;

            int currentWidth = windowRect.Right - windowRect.Left;
            int currentHeight = windowRect.Bottom - windowRect.Top;
            bool sizeUnchanged =
                Math.Abs(currentWidth - outerWidth) <= 1
                && Math.Abs(currentHeight - outerHeight) <= 1;
            bool alreadyAligned =
                sizeUnchanged
                && Math.Abs(windowRect.Left - outerX) <= 1
                && Math.Abs(windowRect.Top - outerY) <= 1;

            bool moved = true;
            if (!alreadyAligned || forceRaise)
            {
                if (sizeUnchanged && !forceRaise && state.HasRegion)
                {
                    // Fast move-only path: keeps docked window locked 1:1 to shell dragging with zero lag.
                    return SetWindowPos(
                        state.Handle,
                        IntPtr.Zero,
                        outerX,
                        outerY,
                        0,
                        0,
                        SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOOWNERZORDER);
                }

                if (forceRaise && outerWidth > 4)
                {
                    SetWindowPos(
                        state.Handle,
                        IntPtr.Zero,
                        outerX,
                        outerY,
                        outerWidth - 2,
                        outerHeight,
                        SWP_NOACTIVATE | SWP_SHOWWINDOW);
                }

                uint flags = SWP_NOACTIVATE | SWP_SHOWWINDOW;
                if (!forceRaise)
                {
                    flags |= SWP_NOZORDER | SWP_NOOWNERZORDER;
                }

                moved = SetWindowPos(
                    state.Handle,
                    IntPtr.Zero,
                    outerX,
                    outerY,
                    outerWidth,
                    outerHeight,
                    flags);

                int postLeft;
                int postTop;
                int postRight;
                int postBottom;
                int postClientW;
                int postClientH;
                if (TryGetClientInsets(
                    state.Handle,
                    out postLeft,
                    out postTop,
                    out postRight,
                    out postBottom,
                    out postClientW,
                    out postClientH))
                {
                    leftInset = postLeft;
                    topInset = postTop;
                    rightInset = postRight;
                    bottomInset = postBottom;
                    clientWidth = postClientW;
                    clientHeight = postClientH;
                    effectiveTop = topInset + extraTopCrop;

                    int adjustedX = targetX - leftInset;
                    int adjustedY = targetY - effectiveTop;
                    int adjustedW = targetWidth + leftInset + rightInset;
                    int adjustedH = targetHeight + effectiveTop + bottomInset;

                    RECT afterRect;
                    if (GetWindowRect(state.Handle, out afterRect)
                        && (Math.Abs(afterRect.Left - adjustedX) > 1
                            || Math.Abs(afterRect.Top - adjustedY) > 1
                            || Math.Abs(clientWidth - targetWidth) > 1
                            || Math.Abs((clientHeight - extraTopCrop) - targetHeight) > 1))
                    {
                        uint adjustFlags = SWP_NOACTIVATE | SWP_NOZORDER | SWP_NOOWNERZORDER | SWP_SHOWWINDOW;
                        SetWindowPos(
                            state.Handle,
                            IntPtr.Zero,
                            adjustedX,
                            adjustedY,
                            adjustedW,
                            adjustedH,
                            adjustFlags);
                        TryGetClientInsets(
                            state.Handle,
                            out leftInset,
                            out topInset,
                            out rightInset,
                            out bottomInset,
                            out clientWidth,
                            out clientHeight);
                        effectiveTop = topInset + extraTopCrop;
                    }
                }
            }

            int visibleClientHeight = Math.Max(1, clientHeight - extraTopCrop);
            ApplyClientClipRegion(state, leftInset, effectiveTop, clientWidth, visibleClientHeight, false, dpr);
            return moved;
        }

        private static int GetExtraTopCrop(string tab, double dpr)
        {
            // DirectComposition (WS_EX_NOREDIRECTIONBITMAP) composites client-area pixels
            // independently of GDI SetWindowRgn; shifting outerY upward would paint over
            // the shell's dock-toolbar. Always align client top 1:1 with targetY.
            return 0;
        }

        private static bool TryGetClientInsets(
            IntPtr hwnd,
            out int leftInset,
            out int topInset,
            out int rightInset,
            out int bottomInset,
            out int clientWidth,
            out int clientHeight)
        {
            leftInset = 0;
            topInset = 0;
            rightInset = 0;
            bottomInset = 0;
            clientWidth = 0;
            clientHeight = 0;

            RECT windowRect;
            RECT clientRect;
            if (!GetWindowRect(hwnd, out windowRect) || !GetClientRect(hwnd, out clientRect))
            {
                return false;
            }

            int windowWidth = windowRect.Right - windowRect.Left;
            int windowHeight = windowRect.Bottom - windowRect.Top;
            clientWidth = clientRect.Right - clientRect.Left;
            clientHeight = clientRect.Bottom - clientRect.Top;
            if (windowWidth <= 0 || windowHeight <= 0 || clientWidth <= 0 || clientHeight <= 0)
            {
                return false;
            }

            POINT clientOrigin = new POINT { X = clientRect.Left, Y = clientRect.Top };
            if (!ClientToScreen(hwnd, ref clientOrigin))
            {
                return false;
            }

            leftInset = Math.Max(0, clientOrigin.X - windowRect.Left);
            topInset = Math.Max(0, clientOrigin.Y - windowRect.Top);
            rightInset = Math.Max(0, windowWidth - (leftInset + clientWidth));
            bottomInset = Math.Max(0, windowHeight - (topInset + clientHeight));
            return true;
        }

        private static void TryGetDwmInsets(
            IntPtr hwnd,
            RECT windowRect,
            out int leftInset,
            out int topInset,
            out int rightInset,
            out int bottomInset)
        {
            leftInset = 0;
            topInset = 0;
            rightInset = 0;
            bottomInset = 0;

            RECT frameRect;
            int dwmResult = DwmGetWindowAttribute(
                hwnd,
                DWMWA_EXTENDED_FRAME_BOUNDS,
                out frameRect,
                Marshal.SizeOf(typeof(RECT)));
            if (dwmResult == 0)
            {
                leftInset = Math.Max(0, frameRect.Left - windowRect.Left);
                topInset = Math.Max(0, frameRect.Top - windowRect.Top);
                rightInset = Math.Max(0, windowRect.Right - frameRect.Right);
                bottomInset = Math.Max(0, windowRect.Bottom - frameRect.Bottom);
            }
        }

        private static void ApplyClientClipRegion(
            DockState state,
            int clientLeft,
            int clientTop,
            int clientWidth,
            int clientHeight,
            bool notchTopRightControls,
            double dpr)
        {
            if (state.Handle == IntPtr.Zero || !IsWindow(state.Handle) || clientWidth <= 0 || clientHeight <= 0)
            {
                return;
            }

            int right = clientLeft + clientWidth;
            int bottom = clientTop + clientHeight;
            if (state.HasRegion
                && state.LastRgnLeft == clientLeft
                && state.LastRgnTop == clientTop
                && state.LastRgnRight == right
                && state.LastRgnBottom == bottom
                && state.LastRgnHasNotch == notchTopRightControls)
            {
                return;
            }

            IntPtr rgn = CreateRectRgn(clientLeft, clientTop, right, bottom);
            if (rgn == IntPtr.Zero)
            {
                return;
            }

            if (notchTopRightControls && clientWidth > 220 && clientHeight > 60)
            {
                int notchW = (int)Math.Round(144.0 * dpr);
                int notchH = (int)Math.Round(36.0 * dpr);
                IntPtr notchRgn = CreateRectRgn(right - notchW, clientTop, right, clientTop + notchH);
                if (notchRgn != IntPtr.Zero)
                {
                    CombineRgn(rgn, rgn, notchRgn, RGN_DIFF);
                    DeleteObject(notchRgn);
                }
            }

            if (SetWindowRgn(state.Handle, rgn, true) != 0)
            {
                state.LastRgnLeft = clientLeft;
                state.LastRgnTop = clientTop;
                state.LastRgnRight = right;
                state.LastRgnBottom = bottom;
                state.LastRgnHasNotch = notchTopRightControls;
                state.HasRegion = true;
            }
            else
            {
                DeleteObject(rgn);
            }
        }

        private static void ForceChromiumRepaint(IntPtr hwnd)
        {
            if (hwnd == IntPtr.Zero || !IsWindow(hwnd))
            {
                return;
            }
            RedrawWindow(
                hwnd,
                IntPtr.Zero,
                IntPtr.Zero,
                RDW_INVALIDATE | RDW_ERASE | RDW_ALLCHILDREN | RDW_UPDATENOW | RDW_FRAME);
        }

        private IntPtr FindTarget(string tab)
        {
            if (string.Equals(tab, "happy", StringComparison.OrdinalIgnoreCase))
            {
                HashSet<uint> pids = GetProcessIds(new string[] { "Happy" });
                IntPtr named = FindWindowForPids(pids, "Happy", true, false);
                return named != IntPtr.Zero ? named : FindWindowForPids(pids, null, true, false);
            }
            if (string.Equals(tab, "muse4ai", StringComparison.OrdinalIgnoreCase))
            {
                HashSet<uint> pids = GetProcessIds(new string[] { "Muse4AI" });
                IntPtr named = FindWindowForPids(pids, "Muse4AI", true, false);
                return named != IntPtr.Zero ? named : FindWindowForPids(pids, null, true, false);
            }
            if (string.Equals(tab, "gemini", StringComparison.OrdinalIgnoreCase))
            {
                HashSet<uint> chromePids = GetProcessIds(new string[] { "chrome", "chromium" });
                if (chromePids.Count == 0)
                {
                    return IntPtr.Zero;
                }

                // Prefer standalone Chrome --app window (no " - Google Chrome" suffix)
                // so we reuse the user's logged-in Chrome profile + extensions without
                // ever hijacking their regular multi-tab browser window.
                IntPtr appWindow = FindWindowForPids(chromePids, "Gemini", true, true);
                if (appWindow != IntPtr.Zero)
                {
                    return appWindow;
                }

                if ((DateTime.UtcNow - _geminiPidsRefreshedAt).TotalSeconds >= 5.0 || _geminiProfilePids.Count == 0)
                {
                    _geminiProfilePids = FindGeminiProfilePids();
                    _geminiPidsRefreshedAt = DateTime.UtcNow;
                }

                HashSet<uint> liveProfilePids = new HashSet<uint>();
                foreach (uint pid in _geminiProfilePids)
                {
                    if (chromePids.Contains(pid))
                    {
                        liveProfilePids.Add(pid);
                    }
                }
                if (liveProfilePids.Count > 0)
                {
                    IntPtr profileWindow = FindWindowForPids(liveProfilePids, null, true, false);
                    if (profileWindow != IntPtr.Zero)
                    {
                        return profileWindow;
                    }
                }

                return IntPtr.Zero;
            }
            return IntPtr.Zero;
        }

        private static bool IsIgnoredInternalTitle(string titleText)
        {
            if (string.IsNullOrWhiteSpace(titleText))
            {
                return true;
            }
            string trimmed = titleText.Trim();
            if (string.Equals(trimmed, "probe", StringComparison.OrdinalIgnoreCase)
                || string.Equals(trimmed, "DDE Server Window", StringComparison.OrdinalIgnoreCase)
                || string.Equals(trimmed, "Default IME", StringComparison.OrdinalIgnoreCase)
                || string.Equals(trimmed, "MSCTFIME UI", StringComparison.OrdinalIgnoreCase)
                || string.Equals(trimmed, "OleMainThreadWndName", StringComparison.OrdinalIgnoreCase))
            {
                return true;
            }
            if (trimmed.StartsWith("DevTools", StringComparison.OrdinalIgnoreCase)
                || trimmed.StartsWith("Developer Tools", StringComparison.OrdinalIgnoreCase)
                || trimmed.StartsWith("GDI+ Window", StringComparison.OrdinalIgnoreCase))
            {
                return true;
            }
            return false;
        }

        private static HashSet<uint> GetProcessIds(string[] processNames)
        {
            HashSet<uint> result = new HashSet<uint>();
            foreach (string processName in processNames)
            {
                Process[] processes = null;
                try
                {
                    processes = Process.GetProcessesByName(processName);
                    foreach (Process process in processes)
                    {
                        result.Add(unchecked((uint)process.Id));
                    }
                }
                catch
                {
                }
                finally
                {
                    if (processes != null)
                    {
                        foreach (Process process in processes)
                        {
                            process.Dispose();
                        }
                    }
                }
            }
            return result;
        }

        private HashSet<uint> FindGeminiProfilePids()
        {
            HashSet<uint> result = new HashSet<uint>();
            try
            {
                using (ManagementObjectSearcher searcher = new ManagementObjectSearcher(
                    "SELECT ProcessId, CommandLine FROM Win32_Process WHERE Name='chrome.exe'"))
                {
                    using (ManagementObjectCollection collection = searcher.Get())
                    {
                        foreach (ManagementObject item in collection)
                        {
                            using (item)
                            {
                                object commandLineValue = item["CommandLine"];
                                string commandLine = Convert.ToString(commandLineValue);
                                if (!string.IsNullOrEmpty(commandLine)
                                    && commandLine.IndexOf(
                                        _chromeGeminiProfile,
                                        StringComparison.OrdinalIgnoreCase) >= 0)
                                {
                                    object processIdValue = item["ProcessId"];
                                    if (processIdValue != null)
                                    {
                                        result.Add(Convert.ToUInt32(processIdValue));
                                    }
                                }
                            }
                        }
                    }
                }
            }
            catch
            {
            }
            return result;
        }

        private IntPtr FindWindowForPids(
            HashSet<uint> processIds,
            string titleNeedle,
            bool allowHiddenChromium,
            bool excludeRegularChromeBrowser)
        {
            if (processIds == null || processIds.Count == 0)
            {
                return IntPtr.Zero;
            }

            IntPtr bestVisible = IntPtr.Zero;
            long bestVisibleArea = -1;
            IntPtr bestHidden = IntPtr.Zero;
            long bestHiddenArea = -1;

            EnumWindows(delegate(IntPtr hwnd, IntPtr lParam)
            {
                if (hwnd == _ownerHandle)
                {
                    return true;
                }

                uint processId;
                GetWindowThreadProcessId(hwnd, out processId);
                if (!processIds.Contains(processId))
                {
                    return true;
                }

                bool visible = IsWindowVisible(hwnd);
                bool iconic = IsIconic(hwnd);
                if (!visible && !allowHiddenChromium)
                {
                    return true;
                }

                StringBuilder cls = new StringBuilder(128);
                GetClassName(hwnd, cls, cls.Capacity);
                string className = cls.ToString();
                if ((!visible || iconic) && !string.Equals(className, "Chrome_WidgetWin_1", StringComparison.Ordinal))
                {
                    return true;
                }

                int titleLength = GetWindowTextLength(hwnd);
                if (titleLength <= 0)
                {
                    return true;
                }
                StringBuilder title = new StringBuilder(titleLength + 1);
                GetWindowText(hwnd, title, title.Capacity);
                string titleText = title.ToString();
                if (IsIgnoredInternalTitle(titleText))
                {
                    return true;
                }
                if (titleNeedle != null
                    && titleText.IndexOf(titleNeedle, StringComparison.OrdinalIgnoreCase) < 0)
                {
                    return true;
                }
                if (excludeRegularChromeBrowser
                    && (titleText.EndsWith(" - Google Chrome", StringComparison.OrdinalIgnoreCase)
                        || titleText.EndsWith(" - Chromium", StringComparison.OrdinalIgnoreCase)))
                {
                    return true;
                }

                long area = 1;
                if (!iconic)
                {
                    RECT rect;
                    if (!GetWindowRect(hwnd, out rect))
                    {
                        return true;
                    }
                    int width = rect.Right - rect.Left;
                    int height = rect.Bottom - rect.Top;
                    if (width < 120 || height < 80)
                    {
                        return true;
                    }
                    area = (long)width * height;
                }

                if (visible)
                {
                    if (area > bestVisibleArea)
                    {
                        bestVisibleArea = area;
                        bestVisible = hwnd;
                    }
                }
                else if (area > bestHiddenArea)
                {
                    bestHiddenArea = area;
                    bestHidden = hwnd;
                }
                return true;
            }, IntPtr.Zero);

            return bestVisible != IntPtr.Zero ? bestVisible : bestHidden;
        }

        private void EmitStatus(string tab, bool docked, bool hwndFound, string message)
        {
            string key = string.Format(
                "{0}|{1}|{2}|{3}",
                tab,
                docked,
                hwndFound,
                message);
            if (string.Equals(key, _lastStatusKey, StringComparison.Ordinal))
            {
                return;
            }
            _lastStatusKey = key;
            if (_statusCallback != null)
            {
                _statusCallback(new DockStatus(tab, docked, hwndFound, message));
            }
        }

        private delegate bool EnumWindowsProc(IntPtr hwnd, IntPtr lParam);
        private delegate void WinEventDelegate(
            IntPtr hWinEventHook,
            uint eventType,
            IntPtr hwnd,
            int idObject,
            int idChild,
            uint dwEventThread,
            uint dwmsEventTime);

        [DllImport("user32.dll")]
        private static extern IntPtr SetWinEventHook(
            uint eventMin,
            uint eventMax,
            IntPtr hmodWinEventProc,
            WinEventDelegate lpfnWinEventProc,
            uint idProcess,
            uint idThread,
            uint dwFlags);

        [DllImport("user32.dll")]
        private static extern bool UnhookWinEvent(IntPtr hWinEventHook);

        [DllImport("user32.dll")]
        private static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);

        [DllImport("user32.dll")]
        private static extern bool EnumChildWindows(IntPtr parentHwnd, EnumWindowsProc callback, IntPtr lParam);

        [DllImport("user32.dll")]
        private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);

        [DllImport("user32.dll")]
        private static extern bool IsWindow(IntPtr hwnd);

        [DllImport("user32.dll")]
        private static extern bool IsWindowVisible(IntPtr hwnd);

        [DllImport("user32.dll")]
        private static extern bool IsIconic(IntPtr hwnd);

        [DllImport("user32.dll")]
        private static extern bool IsZoomed(IntPtr hwnd);

        [DllImport("user32.dll")]
        private static extern int GetWindowTextLength(IntPtr hwnd);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int maxCount);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern int GetClassName(IntPtr hwnd, StringBuilder className, int maxCount);

        [DllImport("user32.dll")]
        private static extern bool RedrawWindow(
            IntPtr hwnd,
            IntPtr updateRect,
            IntPtr updateRegion,
            uint flags);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool GetClientRect(IntPtr hwnd, out RECT rect);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool ClientToScreen(IntPtr hwnd, ref POINT point);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool GetWindowPlacement(IntPtr hwnd, ref WINDOWPLACEMENT lpwndpl);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool SetWindowPlacement(IntPtr hwnd, [In] ref WINDOWPLACEMENT lpwndpl);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern int SetWindowRgn(IntPtr hwnd, IntPtr hRgn, bool redraw);

        [DllImport("gdi32.dll", SetLastError = true)]
        private static extern IntPtr CreateRectRgn(int left, int top, int right, int bottom);

        [DllImport("gdi32.dll", SetLastError = true)]
        private static extern int CombineRgn(IntPtr hrgnDest, IntPtr hrgnSrc1, IntPtr hrgnSrc2, int fnCombineMode);

        [DllImport("gdi32.dll", SetLastError = true)]
        private static extern bool DeleteObject(IntPtr hObject);

        [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW", SetLastError = true)]
        private static extern IntPtr GetWindowLongPtr(IntPtr hwnd, int index);

        [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW", SetLastError = true)]
        private static extern IntPtr SetWindowLongPtr(IntPtr hwnd, int index, IntPtr newValue);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool SetWindowPos(
            IntPtr hwnd,
            IntPtr insertAfter,
            int x,
            int y,
            int width,
            int height,
            uint flags);

        [DllImport("user32.dll")]
        private static extern bool ShowWindow(IntPtr hwnd, int command);

        [DllImport("dwmapi.dll")]
        private static extern int DwmGetWindowAttribute(
            IntPtr hwnd,
            int attribute,
            out RECT value,
            int valueSize);

        [DllImport("dwmapi.dll")]
        private static extern int DwmSetWindowAttribute(
            IntPtr hwnd,
            int attribute,
            ref int value,
            int valueSize);
    }
}
