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
        private const long WS_CAPTION = 0x00C00000L;
        private const long WS_THICKFRAME = 0x00040000L;
        private const long WS_EX_TOPMOST = 0x00000008L;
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
        private const int GEMINI_MAIN_WINDOW_MIN_WIDTH = 700;
        private const int GEMINI_MAIN_WINDOW_MIN_HEIGHT = 500;
        private const int MUSE_MAIN_WINDOW_MIN_WIDTH = 300;
        private const int MUSE_MAIN_WINDOW_MIN_HEIGHT = 200;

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
        private bool _ownerMinimized;
        private DateTime _ownerMinimizedAtUtc = DateTime.MinValue;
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
                || string.Equals(tab, "muse", StringComparison.OrdinalIgnoreCase)
                || string.Equals(tab, "muse4ai", StringComparison.OrdinalIgnoreCase)
                || string.Equals(tab, "gemini", StringComparison.OrdinalIgnoreCase)
                || string.Equals(tab, "plugins", StringComparison.OrdinalIgnoreCase);
        }

        public static bool IsExternalTab(string tab)
        {
            return string.Equals(tab, "happy", StringComparison.OrdinalIgnoreCase)
                || string.Equals(tab, "muse", StringComparison.OrdinalIgnoreCase)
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

        public void SetOwnerMinimized(bool minimized)
        {
            if (_disposed || _ownerMinimized == minimized)
            {
                return;
            }
            _ownerMinimized = minimized;
            if (minimized)
            {
                _ownerMinimizedAtUtc = DateTime.UtcNow;
                foreach (DockState st in _states.Values)
                {
                    if (!st.Detached && st.Applied && st.Handle != IntPtr.Zero && IsWindow(st.Handle))
                    {
                        ShowWindow(st.Handle, SW_HIDE);
                        st.Visible = false;
                    }
                }
                return;
            }
            _ownerMinimizedAtUtc = DateTime.MinValue;
            foreach (DockState st in _states.Values)
            {
                if (st.Detached || !st.Applied || st.Handle == IntPtr.Zero || !IsWindow(st.Handle))
                {
                    continue;
                }
                if (string.Equals(st.Tab, _activeTab, StringComparison.OrdinalIgnoreCase) && !_modalHidden)
                {
                    ShowDocked(st);
                    SyncState(st, true);
                    ForceChromiumRepaint(st.Handle);
                }
                else if (ShouldParkBehindOwner(st.Tab))
                {
                    ParkGeminiBehindOwner(st);
                }
            }
        }

        public void RefreshGeometry()
        {
            if (_disposed || _suspended)
            {
                return;
            }
            if (!_ownerMinimized && !IsIconic(_ownerHandle))
            {
                foreach (DockState parked in _states.Values)
                {
                    if (!parked.Detached
                        && parked.Applied
                        && parked.Handle != IntPtr.Zero
                        && IsWindow(parked.Handle)
                        && !string.Equals(parked.Tab, _activeTab, StringComparison.OrdinalIgnoreCase)
                        && ShouldParkBehindOwner(parked.Tab))
                    {
                        ParkGeminiBehindOwner(parked);
                    }
                }
            }

            if (_modalHidden || !IsExternalTab(_activeTab))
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
            if (_ownerMinimized || IsIconic(_ownerHandle))
            {
                ShowWindow(state.Handle, SW_HIDE);
                state.Visible = false;
                return;
            }
            SyncState(state);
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

            if (IsOwnerMinimizedOrHidden())
            {
                if (state.Applied && state.Handle != IntPtr.Zero && IsWindow(state.Handle) && IsWindowVisible(state.Handle))
                {
                    if (IsPastMinimizeGrace())
                    {
                        ReleaseDockedForExternalShow(state);
                    }
                    else
                    {
                        ShowWindow(state.Handle, SW_HIDE);
                        state.Visible = false;
                    }
                }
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

        private bool IsOwnerMinimizedOrHidden()
        {
            return _ownerMinimized || IsIconic(_ownerHandle);
        }

        private bool IsPastMinimizeGrace()
        {
            return _ownerMinimizedAtUtc == DateTime.MinValue
                || (DateTime.UtcNow - _ownerMinimizedAtUtc).TotalMilliseconds >= 800.0;
        }

        private void ReleaseDockedForExternalShow(DockState state)
        {
            if (state == null)
            {
                return;
            }
            IntPtr handle = state.Handle;
            RestoreState(state);
            state.Detached = true;
            if (handle != IntPtr.Zero && IsWindow(handle))
            {
                if (GetWindowLongPtr(handle, GWLP_HWNDPARENT) == _ownerHandle)
                {
                    SetWindowLongPtr(handle, GWLP_HWNDPARENT, IntPtr.Zero);
                }
                long exStyle = GetWindowLongPtr(handle, GWL_EXSTYLE).ToInt64();
                long desiredExStyle = (exStyle & ~WS_EX_TOOLWINDOW) | WS_EX_APPWINDOW;
                if (desiredExStyle != exStyle)
                {
                    SetWindowLongPtr(handle, GWL_EXSTYLE, new IntPtr(desiredExStyle));
                    SetWindowPos(
                        handle,
                        IntPtr.Zero,
                        0,
                        0,
                        0,
                        0,
                        SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_FRAMECHANGED);
                }
                if (IsIconic(handle))
                {
                    ShowWindow(handle, SW_RESTORE);
                }
                else
                {
                    ShowWindow(handle, SW_SHOW);
                }
            }
            if (string.Equals(state.Tab, _activeTab, StringComparison.OrdinalIgnoreCase))
            {
                EmitStatus(
                    state.Tab,
                    false,
                    handle != IntPtr.Zero && IsWindow(handle),
                    "Opened externally. Click Re-attach to dock this window again.");
            }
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
                if (!st.Detached && st.Applied && st.Handle == hwnd)
                {
                    if (IsOwnerMinimizedOrHidden())
                    {
                        if (eventType == EVENT_OBJECT_SHOW && IsPastMinimizeGrace())
                        {
                            ReleaseDockedForExternalShow(st);
                            return;
                        }
                        ShowWindow(st.Handle, SW_HIDE);
                        st.Visible = false;
                        return;
                    }
                    if (_modalHidden || !string.Equals(st.Tab, _activeTab, StringComparison.OrdinalIgnoreCase))
                    {
                        if (ShouldParkBehindOwner(st.Tab))
                        {
                            ParkGeminiBehindOwner(st);
                        }
                        else
                        {
                            HideDocked(st);
                        }
                        return;
                    }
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
                if (IsOwnerMinimizedOrHidden())
                {
                    if (IsWindowVisible(st.Handle))
                    {
                        if (IsPastMinimizeGrace())
                        {
                            ReleaseDockedForExternalShow(st);
                        }
                        else
                        {
                            ShowWindow(st.Handle, SW_HIDE);
                            st.Visible = false;
                        }
                    }
                    continue;
                }
                bool shouldBeHidden = _modalHidden
                    || !string.Equals(st.Tab, _activeTab, StringComparison.OrdinalIgnoreCase);
                if (shouldBeHidden)
                {
                    if (ShouldParkBehindOwner(st.Tab))
                    {
                        if (st.Visible)
                        {
                            ParkGeminiBehindOwner(st);
                        }
                    }
                    else if (IsWindowVisible(st.Handle))
                    {
                        HideDocked(st);
                    }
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
            bool wakeAllowed = string.Equals(state.Tab, "muse4ai", StringComparison.OrdinalIgnoreCase)
                || string.Equals(state.Tab, "happy", StringComparison.OrdinalIgnoreCase);
            if (!wakeAllowed && IsGeminiTab(state.Tab))
            {
                wakeAllowed = IsProcessNameForWindow(state.Handle, "Gemini");
            }
            if (!wakeAllowed)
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

        private static bool IsProcessNameForWindow(IntPtr hwnd, string processName)
        {
            if (hwnd == IntPtr.Zero || string.IsNullOrEmpty(processName))
            {
                return false;
            }
            uint processId;
            GetWindowThreadProcessId(hwnd, out processId);
            if (processId == 0)
            {
                return false;
            }
            Process process = null;
            try
            {
                process = Process.GetProcessById(unchecked((int)processId));
                return string.Equals(process.ProcessName, processName, StringComparison.OrdinalIgnoreCase);
            }
            catch
            {
                return false;
            }
            finally
            {
                if (process != null)
                {
                    process.Dispose();
                }
            }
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
            bool ownerMismatch = ShouldParkBehindOwner(state.Tab) && !showAfter
                ? false
                : owner != _ownerHandle;
            bool drift = (exStyle & WS_EX_TOOLWINDOW) == 0
                || (exStyle & WS_EX_APPWINDOW) != 0
                || ownerMismatch;
            if (drift)
            {
                ApplyDockStyle(state, showAfter);
                if (showAfter)
                {
                    SyncState(state, true);
                }
            }
        }

        private static bool IsGeminiTab(string tab)
        {
            return string.Equals(tab, "gemini", StringComparison.OrdinalIgnoreCase);
        }

        private static bool IsMuseDesktopTab(string tab)
        {
            return string.Equals(tab, "muse", StringComparison.OrdinalIgnoreCase);
        }

        private static bool ShouldParkBehindOwner(string tab)
        {
            return IsGeminiTab(tab) || IsMuseDesktopTab(tab);
        }

        private void ParkGeminiBehindOwner(DockState state)
        {
            if (state == null || state.Handle == IntPtr.Zero || !IsWindow(state.Handle))
            {
                if (state != null) state.Visible = false;
                return;
            }
            if (_ownerMinimized || IsIconic(_ownerHandle))
            {
                ShowWindow(state.Handle, SW_HIDE);
                state.Visible = false;
                return;
            }
            // Keep WS_VISIBLE on so Chrome does not hard-freeze the renderer / rAF
            // when the user switches back to Command Room. Clear owner z-lock and
            // tuck the window strictly behind the main Office window.
            SetWindowLongPtr(state.Handle, GWLP_HWNDPARENT, IntPtr.Zero);
            RECT ownerRect;
            int x = 0;
            int y = 0;
            int width = 1040;
            int height = 720;
            if (GetWindowRect(_ownerHandle, out ownerRect))
            {
                int ow = Math.Max(320, ownerRect.Right - ownerRect.Left);
                int oh = Math.Max(240, ownerRect.Bottom - ownerRect.Top);
                int inset = 12;
                x = ownerRect.Left + inset;
                y = ownerRect.Top + inset;
                width = Math.Max(320, ow - inset * 2);
                height = Math.Max(240, oh - inset * 2);
            }
            RestoreIfIconicOrZoomed(state.Handle, false);
            SetWindowPos(
                state.Handle,
                _ownerHandle,
                x,
                y,
                width,
                height,
                SWP_NOACTIVATE | SWP_NOOWNERZORDER | SWP_SHOWWINDOW);
            state.Visible = false;
        }

        public void PulseWakeGemini()
        {
            if (_ownerMinimized || IsIconic(_ownerHandle))
            {
                return;
            }
            DockState state;
            if (!_states.TryGetValue("gemini", out state))
            {
                return;
            }
            if (state.Detached || !state.Applied || state.Handle == IntPtr.Zero || !IsWindow(state.Handle))
            {
                return;
            }
            if (!state.Visible)
            {
                ParkGeminiBehindOwner(state);
            }
            ForceChromiumRepaint(state.Handle);
        }

        private void ShowDocked(DockState state)
        {
            if (_ownerMinimized || IsIconic(_ownerHandle))
            {
                if (state.Handle != IntPtr.Zero && IsWindow(state.Handle))
                {
                    ShowWindow(state.Handle, SW_HIDE);
                }
                state.Visible = false;
                return;
            }
            if (state.Handle == IntPtr.Zero || !IsWindow(state.Handle))
            {
                return;
            }
            if (ShouldParkBehindOwner(state.Tab))
            {
                SetWindowLongPtr(state.Handle, GWLP_HWNDPARENT, _ownerHandle);
            }
            RestoreIfIconicOrZoomed(state.Handle, false);
            ShowWindow(state.Handle, SW_SHOWNOACTIVATE);
            state.Visible = true;
            state.PrewarmedHidden = false;
        }

        private void HideDocked(DockState state)
        {
            if (ShouldParkBehindOwner(state.Tab))
            {
                ParkGeminiBehindOwner(state);
                return;
            }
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
            if (string.Equals(tab, "muse", StringComparison.OrdinalIgnoreCase))
            {
                HashSet<uint> musePids = GetProcessIds(new string[] { "Muse.Root" });
                return FindMuseDesktopWindow(musePids);
            }
            if (string.Equals(tab, "muse4ai", StringComparison.OrdinalIgnoreCase))
            {
                HashSet<uint> pids = GetProcessIds(new string[] { "Muse4AI" });
                IntPtr named = FindWindowForPids(pids, "Muse4AI", true, false);
                return named != IntPtr.Zero ? named : FindWindowForPids(pids, null, true, false);
            }
            if (string.Equals(tab, "gemini", StringComparison.OrdinalIgnoreCase))
            {
                if (!AppLauncher.IsGeminiChromeMode())
                {
                    HashSet<uint> geminiPids = GetProcessIds(new string[] { "Gemini" });
                    if (geminiPids.Count > 0)
                    {
                        IntPtr desktopWindow = FindGeminiDesktopWindow(geminiPids);
                        if (desktopWindow != IntPtr.Zero)
                        {
                            return desktopWindow;
                        }
                    }
                }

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

        private IntPtr FindGeminiDesktopWindow(HashSet<uint> processIds)
        {
            if (processIds == null || processIds.Count == 0)
            {
                return IntPtr.Zero;
            }

            IntPtr bestVisibleLarge = IntPtr.Zero;
            long bestVisibleLargeArea = -1;
            IntPtr bestVisibleSmall = IntPtr.Zero;
            long bestVisibleSmallArea = -1;
            IntPtr bestHiddenLarge = IntPtr.Zero;
            long bestHiddenLargeArea = -1;
            IntPtr bestHiddenSmall = IntPtr.Zero;
            long bestHiddenSmallArea = -1;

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

                StringBuilder cls = new StringBuilder(128);
                GetClassName(hwnd, cls, cls.Capacity);
                if (!string.Equals(cls.ToString(), "Chrome_WidgetWin_1", StringComparison.Ordinal))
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
                string titleText = title.ToString().Trim();
                // The Gemini desktop app shows a second 540x500 mini window titled
                // "Google Gemini"; only the main window's title is exactly "Gemini".
                if (!string.Equals(titleText, "Gemini", StringComparison.Ordinal))
                {
                    return true;
                }

                long area = 1;
                bool isLarge = false;
                if (!iconic)
                {
                    RECT windowRect;
                    if (!GetWindowRect(hwnd, out windowRect))
                    {
                        return true;
                    }
                    int width = windowRect.Right - windowRect.Left;
                    int height = windowRect.Bottom - windowRect.Top;
                    if (width < 120 || height < 80)
                    {
                        return true;
                    }
                    area = (long)width * height;
                    isLarge = width >= GEMINI_MAIN_WINDOW_MIN_WIDTH && height >= GEMINI_MAIN_WINDOW_MIN_HEIGHT;
                }

                if (visible && !iconic)
                {
                    if (isLarge)
                    {
                        if (area > bestVisibleLargeArea)
                        {
                            bestVisibleLargeArea = area;
                            bestVisibleLarge = hwnd;
                        }
                    }
                    else if (area > bestVisibleSmallArea)
                    {
                        bestVisibleSmallArea = area;
                        bestVisibleSmall = hwnd;
                    }
                }
                else if (isLarge)
                {
                    if (area > bestHiddenLargeArea)
                    {
                        bestHiddenLargeArea = area;
                        bestHiddenLarge = hwnd;
                    }
                }
                else if (area > bestHiddenSmallArea)
                {
                    bestHiddenSmallArea = area;
                    bestHiddenSmall = hwnd;
                }
                return true;
            }, IntPtr.Zero);

            if (bestVisibleLarge != IntPtr.Zero) return bestVisibleLarge;
            if (bestVisibleSmall != IntPtr.Zero) return bestVisibleSmall;
            if (bestHiddenLarge != IntPtr.Zero) return bestHiddenLarge;
            return bestHiddenSmall;
        }

        private IntPtr FindMuseDesktopWindow(HashSet<uint> processIds)
        {
            if (processIds == null || processIds.Count == 0)
            {
                return IntPtr.Zero;
            }

            IntPtr bestVisibleLarge = IntPtr.Zero;
            long bestVisibleLargeArea = -1;
            IntPtr bestVisibleSmall = IntPtr.Zero;
            long bestVisibleSmallArea = -1;
            IntPtr bestHiddenLarge = IntPtr.Zero;
            long bestHiddenLargeArea = -1;
            IntPtr bestHiddenSmall = IntPtr.Zero;
            long bestHiddenSmallArea = -1;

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

                StringBuilder cls = new StringBuilder(128);
                GetClassName(hwnd, cls, cls.Capacity);
                if (!string.Equals(cls.ToString(), "WinUIDesktopWin32WindowClass", StringComparison.Ordinal))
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
                if (!string.Equals(title.ToString().Trim(), "Muse", StringComparison.Ordinal))
                {
                    return true;
                }

                // Exclude the 100x72 topmost floating orb without filtering WS_EX_TOOLWINDOW
                // (ApplyDockStyle sets WS_EX_TOOLWINDOW once the main window is docked).
                long style = GetWindowLongPtr(hwnd, GWL_STYLE).ToInt64();
                if ((style & (WS_CAPTION | WS_THICKFRAME)) == 0)
                {
                    return true;
                }
                long exStyle = GetWindowLongPtr(hwnd, GWL_EXSTYLE).ToInt64();
                if ((exStyle & WS_EX_TOPMOST) != 0)
                {
                    return true;
                }

                bool visible = IsWindowVisible(hwnd);
                bool iconic = IsIconic(hwnd);
                long area = 1;
                bool isLarge = false;
                if (!iconic)
                {
                    RECT windowRect;
                    if (!GetWindowRect(hwnd, out windowRect))
                    {
                        return true;
                    }
                    int width = windowRect.Right - windowRect.Left;
                    int height = windowRect.Bottom - windowRect.Top;
                    if (width < MUSE_MAIN_WINDOW_MIN_WIDTH || height < MUSE_MAIN_WINDOW_MIN_HEIGHT)
                    {
                        return true;
                    }
                    area = (long)width * height;
                    isLarge = width >= 600 && height >= 400;
                }

                if (visible && !iconic)
                {
                    if (isLarge)
                    {
                        if (area > bestVisibleLargeArea)
                        {
                            bestVisibleLargeArea = area;
                            bestVisibleLarge = hwnd;
                        }
                    }
                    else if (area > bestVisibleSmallArea)
                    {
                        bestVisibleSmallArea = area;
                        bestVisibleSmall = hwnd;
                    }
                }
                else if (isLarge)
                {
                    if (area > bestHiddenLargeArea)
                    {
                        bestHiddenLargeArea = area;
                        bestHiddenLarge = hwnd;
                    }
                }
                else if (area > bestHiddenSmallArea)
                {
                    bestHiddenSmallArea = area;
                    bestHiddenSmall = hwnd;
                }
                return true;
            }, IntPtr.Zero);

            if (bestVisibleLarge != IntPtr.Zero) return bestVisibleLarge;
            if (bestVisibleSmall != IntPtr.Zero) return bestVisibleSmall;
            if (bestHiddenLarge != IntPtr.Zero) return bestHiddenLarge;
            return bestHiddenSmall;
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
