#requires -Version 5.1
<#
  uia-driver.ps1 - 桌面端 UIA 注入驱动（Gemini / Muse）

  用法：
    powershell -NoProfile -ExecutionPolicy Bypass -File uia-driver.ps1 -Action status -Target gemini
    powershell -NoProfile -ExecutionPolicy Bypass -File uia-driver.ps1 -Action inject -Target muse -PromptFile C:\tmp\prompt.txt
    powershell -NoProfile -ExecutionPolicy Bypass -File uia-driver.ps1 -Action inject -Target gemini -PromptFile C:\tmp\prompt.txt -NewChat -TaskMode task -Model "2.5 Pro"

  约定：stdout 只输出单行 UTF-8 JSON；诊断信息一律走 stderr。
  兼容 Windows PowerShell 5.1（不使用 PS7+ 语法）。
#>
param(
    [string]$Action = 'status',
    [string]$Target = 'gemini',
    [string]$PromptFile = '',
    [switch]$NewChat,
    [string]$Model = '',
    [string]$TaskMode = ''
)

$ErrorActionPreference = 'Stop'
try {
    [Console]::OutputEncoding = New-Object System.Text.Encoding([System.Text.Encoding]::UTF8.CodePage)
} catch {
    try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }
}

# ---------- 最小 Win32 P/Invoke ----------
try {
    Add-Type -AssemblyName UIAutomationClient
    Add-Type -AssemblyName UIAutomationTypes
} catch {
    Write-Output (@{ ok = $false; target = $Target; mode = 'unavailable'; error = ('UIA assemblies load failed: ' + $_.Exception.Message) } | ConvertTo-Json -Compress)
    exit 0
}

try { Add-Type -AssemblyName System.Windows.Forms } catch { }

if (-not ('NativeUiaWin32' -as [type])) {
    $win32Src = "using System;`n"
    $win32Src += "using System.Runtime.InteropServices;`n"
    $win32Src += "`n"
    $win32Src += "public static class NativeUiaWin32`n"
    $win32Src += "{`n"
    $win32Src += "    [DllImport(`"user32.dll`")]`n"
    $win32Src += "    public static extern IntPtr GetForegroundWindow();`n"
    $win32Src += "    [DllImport(`"user32.dll`")]`n"
    $win32Src += "    public static extern bool SetForegroundWindow(IntPtr hWnd);`n"
    $win32Src += "    [DllImport(`"user32.dll`")]`n"
    $win32Src += "    public static extern bool BringWindowToTop(IntPtr hWnd);`n"
    $win32Src += "    [DllImport(`"user32.dll`")]`n"
    $win32Src += "    public static extern void SwitchToThisWindow(IntPtr hWnd, bool fAltTab);`n"
    $win32Src += "    [DllImport(`"user32.dll`")]`n"
    $win32Src += "    public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);`n"
    $win32Src += "    [DllImport(`"kernel32.dll`")]`n"
    $win32Src += "    public static extern uint GetCurrentThreadId();`n"
    $win32Src += "    [DllImport(`"user32.dll`")]`n"
    $win32Src += "    public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);`n"
    $win32Src += "    [DllImport(`"user32.dll`")]`n"
    $win32Src += "    public static extern bool IsIconic(IntPtr hWnd);`n"
    $win32Src += "    [DllImport(`"user32.dll`")]`n"
    $win32Src += "    public static extern bool IsWindow(IntPtr hWnd);`n"
    $win32Src += "    [DllImport(`"user32.dll`")]`n"
    $win32Src += "    public static extern bool IsWindowVisible(IntPtr hWnd);`n"
    $win32Src += "    [DllImport(`"user32.dll`")]`n"
    $win32Src += "    public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);`n"
    $win32Src += "    [DllImport(`"user32.dll`")]`n"
    $win32Src += "    public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);`n"
    $win32Src += "    [DllImport(`"user32.dll`")]`n"
    $win32Src += "    public static extern bool SetCursorPos(int X, int Y);`n"
    $win32Src += "    [DllImport(`"user32.dll`")]`n"
    $win32Src += "    public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, UIntPtr dwExtraInfo);`n"
    $win32Src += "    [DllImport(`"user32.dll`")]`n"
    $win32Src += "    public static extern uint MapVirtualKey(uint wVk, uint uMapType);`n"
    $win32Src += "    [DllImport(`"user32.dll`")]`n"
    $win32Src += "    public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);`n"
    $win32Src += "    [DllImport(`"user32.dll`")]`n"
    $win32Src += "    public static extern bool SetProcessDPIAware();`n"
    $win32Src += "    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);`n"
    $win32Src += "    [DllImport(`"user32.dll`")]`n"
    $win32Src += "    public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);`n"
    $win32Src += "    [DllImport(`"user32.dll`")]`n"
    $win32Src += "    public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);`n"
    $win32Src += "    [DllImport(`"user32.dll`", CharSet=CharSet.Unicode)]`n"
    $win32Src += "    public static extern int GetWindowText(IntPtr hWnd, System.Text.StringBuilder sb, int maxCount);`n"
    $win32Src += "    [DllImport(`"user32.dll`", CharSet=CharSet.Unicode)]`n"
    $win32Src += "    public static extern int GetClassName(IntPtr hWnd, System.Text.StringBuilder sb, int maxCount);`n"
    $win32Src += "    public static long FindTopWindowByPidAndClass(uint targetPid, string targetClass, string titleHint)`n"
    $win32Src += "    {`n"
    $win32Src += "        long found = 0;`n"
    $win32Src += "        long fallback = 0;`n"
    $win32Src += "        EnumWindows((h, l) => {`n"
    $win32Src += "            uint pid = 0;`n"
    $win32Src += "            GetWindowThreadProcessId(h, out pid);`n"
    $win32Src += "            if (pid != targetPid) return true;`n"
    $win32Src += "            var cls = new System.Text.StringBuilder(128);`n"
    $win32Src += "            GetClassName(h, cls, 128);`n"
    $win32Src += "            if (cls.ToString() != targetClass) return true;`n"
    $win32Src += "            var txt = new System.Text.StringBuilder(256);`n"
    $win32Src += "            GetWindowText(h, txt, 256);`n"
    $win32Src += "            string t = txt.ToString();`n"
    $win32Src += "            if (!string.IsNullOrEmpty(titleHint) && t.Equals(titleHint, StringComparison.OrdinalIgnoreCase)) { found = h.ToInt64(); return false; }`n"
    $win32Src += "            if (fallback == 0 && !string.IsNullOrEmpty(t)) fallback = h.ToInt64();`n"
    $win32Src += "            return true;`n"
    $win32Src += "        }, IntPtr.Zero);`n"
    $win32Src += "        return found != 0 ? found : fallback;`n"
    $win32Src += "    }`n"
    $win32Src += "    [DllImport(`"user32.dll`")]`n"
    $win32Src += "    public static extern int GetWindowLong(IntPtr hWnd, int nIndex);`n"
    $win32Src += "    [DllImport(`"user32.dll`")]`n"
    $win32Src += "    public static extern bool GetLayeredWindowAttributes(IntPtr hWnd, out uint crKey, out byte bAlpha, out uint dwFlags);`n"
    $win32Src += "    public static bool IsWindowTransparentHidden(IntPtr hWnd)`n"
    $win32Src += "    {`n"
    $win32Src += "        if (hWnd == IntPtr.Zero || !IsWindow(hWnd)) return true;`n"
    $win32Src += "        if (!IsWindowVisible(hWnd)) return true;`n"
    $win32Src += "        int ex = GetWindowLong(hWnd, -20);`n"
    $win32Src += "        if ((ex & 0x00080000) != 0)`n"
    $win32Src += "        {`n"
    $win32Src += "            uint key = 0, flags = 0;`n"
    $win32Src += "            byte alpha = 255;`n"
    $win32Src += "            if (GetLayeredWindowAttributes(hWnd, out key, out alpha, out flags))`n"
    $win32Src += "            {`n"
    $win32Src += "                if ((flags & 2) != 0 && alpha == 0) return true;`n"
    $win32Src += "            }`n"
    $win32Src += "        }`n"
    $win32Src += "        return false;`n"
    $win32Src += "    }`n"
    $win32Src += "    public static long FindLargestTopWindowByPidAndClass(uint targetPid, string targetClass, string titleHint, int minW, int minH)`n"
    $win32Src += "    {`n"
    $win32Src += "        long bestHwnd = 0;`n"
    $win32Src += "        double bestScore = -1;`n"
    $win32Src += "        EnumWindows((h, l) => {`n"
    $win32Src += "            uint pid = 0;`n"
    $win32Src += "            GetWindowThreadProcessId(h, out pid);`n"
    $win32Src += "            if (pid != targetPid) return true;`n"
    $win32Src += "            var cls = new System.Text.StringBuilder(128);`n"
    $win32Src += "            GetClassName(h, cls, 128);`n"
    $win32Src += "            if (cls.ToString() != targetClass) return true;`n"
    $win32Src += "            if (!string.IsNullOrEmpty(titleHint))`n"
    $win32Src += "            {`n"
    $win32Src += "                var txt = new System.Text.StringBuilder(256);`n"
    $win32Src += "                GetWindowText(h, txt, 256);`n"
    $win32Src += "                if (!txt.ToString().Equals(titleHint, StringComparison.OrdinalIgnoreCase)) return true;`n"
    $win32Src += "            }`n"
    $win32Src += "            RECT r;`n"
    $win32Src += "            if (!GetWindowRect(h, out r)) return true;`n"
    $win32Src += "            int w = r.Right - r.Left;`n"
    $win32Src += "            int hgt = r.Bottom - r.Top;`n"
    $win32Src += "            if (w < minW || hgt < minH) return true;`n"
    $win32Src += "            double score = (double)w * (double)hgt;`n"
    $win32Src += "            if (IsWindowVisible(h) && !IsWindowTransparentHidden(h)) score += 100000000.0;`n"
    $win32Src += "            if (score > bestScore) { bestScore = score; bestHwnd = h.ToInt64(); }`n"
    $win32Src += "            return true;`n"
    $win32Src += "        }, IntPtr.Zero);`n"
    $win32Src += "        return bestHwnd;`n"
    $win32Src += "    }`n"
    $win32Src += "    [StructLayout(LayoutKind.Sequential)]`n"
    $win32Src += "    public struct RECT`n"
    $win32Src += "    {`n"
    $win32Src += "        public int Left;`n"
    $win32Src += "        public int Top;`n"
    $win32Src += "        public int Right;`n"
    $win32Src += "        public int Bottom;`n"
    $win32Src += "    }`n"
    $win32Src += "}`n"
    $win32CacheDir = if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA 'agenthub-mesh' } else { Join-Path ([System.IO.Path]::GetTempPath()) 'agenthub-mesh' }
    $win32Dll = Join-Path $win32CacheDir 'NativeUiaWin32.v5.dll'
    if (Test-Path $win32Dll) {
        try { Add-Type -Path $win32Dll -ErrorAction Stop } catch { }
    }
    if (-not ('NativeUiaWin32' -as [type])) {
        try {
            if (-not (Test-Path $win32CacheDir)) { New-Item -ItemType Directory -Path $win32CacheDir -Force | Out-Null }
            $tmpDll = Join-Path $win32CacheDir ('NativeUiaWin32.' + $PID + '.' + ([guid]::NewGuid().ToString('N').Substring(0, 8)) + '.dll')
            Add-Type -TypeDefinition $win32Src -Language CSharp -OutputAssembly $tmpDll -OutputType Library -ErrorAction Stop
            try {
                Move-Item -Path $tmpDll -Destination $win32Dll -Force -ErrorAction Stop
                Add-Type -Path $win32Dll -ErrorAction Stop
            } catch {
                try { Remove-Item -Path $tmpDll -Force -ErrorAction SilentlyContinue } catch { }
                try { Add-Type -Path $win32Dll -ErrorAction Stop } catch { }
            }
        } catch {
            try { Add-Type -TypeDefinition $win32Src -Language CSharp -ErrorAction Stop } catch { }
        }
    }
    if (-not ('NativeUiaWin32' -as [type])) {
        try { Add-Type -TypeDefinition $win32Src -Language CSharp -ErrorAction Stop } catch { }
    }
}

try {
    if ('NativeUiaWin32' -as [type]) { [void][NativeUiaWin32]::SetProcessDPIAware() }
} catch { }

function Emit([hashtable]$obj) {
    Write-Output ($obj | ConvertTo-Json -Compress -Depth 4)
    exit 0
}

function Get-StderrSafe([string]$msg) {
    try { [Console]::Error.WriteLine("[uia-driver] " + $msg) } catch { }
}

function Sleep-Safe([int]$ms) {
    try { Start-Sleep -Milliseconds $ms } catch { }
}

function Get-RootElement {
    return [System.Windows.Automation.AutomationElement]::RootElement
}

function Find-ElementsByRegex($parent, [string]$controlTypeId, [string]$regex) {
    $list = New-Object System.Collections.ArrayList
    if ($null -eq $parent) { return ,$list.ToArray() }
    try {
        $ct = [System.Windows.Automation.ControlType]::Edit
        switch ($controlTypeId) {
            'Edit'       { $ct = [System.Windows.Automation.ControlType]::Edit }
            'Button'     { $ct = [System.Windows.Automation.ControlType]::Button }
            'Hyperlink'  { $ct = [System.Windows.Automation.ControlType]::Hyperlink }
            'Document'   { $ct = [System.Windows.Automation.ControlType]::Document }
            'MenuItem'   { $ct = [System.Windows.Automation.ControlType]::MenuItem }
            'ListItem'   { $ct = [System.Windows.Automation.ControlType]::ListItem }
            'RadioButton' { $ct = [System.Windows.Automation.ControlType]::RadioButton }
            'TabItem'    { $ct = [System.Windows.Automation.ControlType]::TabItem }
            'Text'       { $ct = [System.Windows.Automation.ControlType]::Text }
            'ComboBox'   { $ct = [System.Windows.Automation.ControlType]::ComboBox }
        }
        $condType = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, $ct)
        $found = $parent.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condType)
        foreach ($e in $found) {
            try {
                $nm = $e.Current.Name
                if ($nm -match $regex) { [void]$list.Add($e) }
            } catch { }
        }
    } catch {
        Get-StderrSafe ("find elements failed: " + $_.Exception.Message)
    }
    return ,$list.ToArray()
}

function Get-ElementRect($el) {
    try { return $el.Current.BoundingRectangle } catch { return $null }
}

function Is-VisibleRect($r) {
    try { return ($null -ne $r -and $r.Width -gt 5 -and $r.Height -gt 3) } catch { return $false }
}

function Get-UiaRootForHwnd([long]$hwnd) {
    try {
        $el = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$hwnd)
        if ($null -ne $el) { return $el }
    } catch { }
    try {
        $root = Get-RootElement
        $cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NativeWindowHandleProperty, [int]$hwnd)
        $el2 = $root.FindFirst([System.Windows.Automation.TreeScope]::Children, $cond)
        if ($null -ne $el2) { return $el2 }
    } catch { }
    try { return (Get-RootElement) } catch { return $null }
}

function Test-WindowMinimized([long]$hwnd) {
    try { return [int]($hwnd -ne 0 -and [NativeUiaWin32]::IsIconic([IntPtr]$hwnd)) } catch { return 0 }
}

function Test-WindowHidden([long]$hwnd) {
    try { return ($hwnd -ne 0 -and (-not [NativeUiaWin32]::IsWindowVisible([IntPtr]$hwnd))) } catch { return $false }
}

function Get-DownmostVisibleEdit($parent, [string]$strictRegex, [string]$looseRegex) {
    # 先按 strictRegex 找 Edit；没有则按 looseRegex（通常 .*）取最靠下的可见 Edit
    $edits = Find-ElementsByRegex $parent 'Edit' $strictRegex
    if ($edits.Count -gt 0) { return $edits[0] }
    $all = Find-ElementsByRegex $parent 'Edit' $looseRegex
    $best = $null
    $bestBottom = -1
    foreach ($e in $all) {
        try {
            $r = Get-ElementRect $e
            if (-not (Is-VisibleRect $r)) { continue }
            $b = [double]$r.Bottom
            if ($b -gt $bestBottom) { $bestBottom = $b; $best = $e }
        } catch { }
    }
    return $best
}

function Test-Generating($parent, [string]$stopRegex) {
    $btns = Find-ElementsByRegex $parent 'Button' $stopRegex
    foreach ($b in $btns) {
        try {
            $r = Get-ElementRect $b
            if (Is-VisibleRect $r) { return $true }
        } catch { }
    }
    return $false
}

function Find-ActionButton($parent, [string]$sendRegex, [string]$excludeRegex) {
    $btns = Find-ElementsByRegex $parent 'Button' $sendRegex
    foreach ($b in $btns) {
        try {
            $nm = [string]$b.Current.Name
            if ($nm -match $excludeRegex) { continue }
            $r = Get-ElementRect $b
            if (Is-VisibleRect $r) { return $b }
        } catch { }
    }
    return $null
}

# 返回第一个匹配控件（可指定类型组合），供 Gemini 的新建对话 / 任务模式 / 模式选择器使用。
function Find-Control($parent, [string[]]$controlTypes, [string]$regex) {
    if ($null -eq $parent) { return $null }
    foreach ($ct in $controlTypes) {
        $els = Find-ElementsByRegex $parent $ct $regex
        if ($els.Count -gt 0) { return $els[0] }
    }
    return $null
}

# 对元素尝试 GetCurrentPattern，兼容失败返回 $null（不抛异常）。
function Try-GetPattern($el, [object]$pattern) {
    try {
        $p = $null
        if ($el.TryGetCurrentPattern($pattern, [ref]$p)) { return $p }
    } catch { }
    return $null
}

function Get-ValueReadback($el) {
    try {
        $vp = Try-GetPattern $el ([System.Windows.Automation.ValuePattern]::Pattern)
        if ($null -ne $vp) { return [string]$vp.Current.Value }
    } catch { }
    return ''
}

function Test-PromptReadbackMatched([string]$readback, [string]$prompt) {
    if ([string]::IsNullOrWhiteSpace($readback) -or [string]::IsNullOrWhiteSpace($prompt)) { return $false }
    $trimmedPrompt = $prompt.Trim()
    if ($trimmedPrompt -match 'taskId=([A-Za-z0-9_-]+)') {
        return $readback.Contains($Matches[0])
    }
    $probeLen = [Math]::Min(12, $trimmedPrompt.Length)
    return $readback.Contains($trimmedPrompt.Substring(0, $probeLen))
}

function Send-PasteV {
    try {
        [System.Windows.Forms.SendKeys]::SendWait('^v')
        return $true
    } catch { }
    try {
        [NativeUiaWin32]::keybd_event([byte]0x11, 0, 0, [UIntPtr]::Zero)
        [NativeUiaWin32]::keybd_event([byte]0x56, 0, 0, [UIntPtr]::Zero)
        [NativeUiaWin32]::keybd_event([byte]0x56, 0, 2, [UIntPtr]::Zero)
        [NativeUiaWin32]::keybd_event([byte]0x11, 0, 2, [UIntPtr]::Zero)
        return $true
    } catch { return $false }
}

function Test-TaskModeActive($root, [string]$taskRegex) {
    try {
        $btn = Find-ActionButton $root $taskRegex ''
        if ($null -ne $btn) {
            $tp = Try-GetPattern $btn ([System.Windows.Automation.TogglePattern]::Pattern)
            if ($null -ne $tp) {
                $st = [string]$tp.Current.ToggleState
                return ($st -in @('On', 'Indeterminate'))
            }
        }
    } catch { }
    return $false
}

function Invoke-GeminiTaskMode($root, [string]$mode) {
    # mode: 'task' 开启任务模式；'chat' 切换对话模式。严格精确匹配 ^(?:任务|Task)$ / ^(?:对话|Chat)$，避免误匹配左侧边栏历史标题。
    $wantTask = ([string]$mode -ne 'chat')
    $targetRegex = if ($wantTask) { '^(?:任务|Task)$' } else { '^(?:对话|Chat)$' }
    try {
        $btn = $null
        for ($retry = 0; $retry -lt 12; $retry++) {
            $curRoot = if ($retry -eq 0) { $root } else {
                $p = Resolve-GeminiWindow
                if ($null -ne $p) { Get-UiaRootForHwnd ([long]$p.MainWindowHandle) } else { $root }
            }
            $btn = Find-ActionButton $curRoot $targetRegex '更多选项|more'
            if ($null -ne $btn) { break }
            Sleep-Safe 300
        }
        if ($null -eq $btn) { return $false }
        $tp = Try-GetPattern $btn ([System.Windows.Automation.TogglePattern]::Pattern)
        if ($null -ne $tp) {
            $st = [string]$tp.Current.ToggleState
            if ($st -notin @('On', 'Indeterminate')) {
                $tp.Toggle()
                for ($w = 0; $w -lt 10; $w++) {
                    Sleep-Safe 200
                    $st2 = ''
                    try { $st2 = [string]$tp.Current.ToggleState } catch { $st2 = '' }
                    if ($st2 -in @('On', 'Indeterminate')) { return $true }
                    # Re-query fresh button in case Chromium replaced the DOM node on toggle.
                    if ($w -ge 2) {
                        $p2 = Resolve-GeminiWindow
                        $r2 = if ($null -ne $p2) { Get-UiaRootForHwnd ([long]$p2.MainWindowHandle) } else { $root }
                        $freshBtn = Find-ActionButton $r2 $targetRegex '更多选项|more'
                        if ($null -ne $freshBtn) {
                            $tp2 = Try-GetPattern $freshBtn ([System.Windows.Automation.TogglePattern]::Pattern)
                            if ($null -ne $tp2 -and ([string]$tp2.Current.ToggleState -in @('On', 'Indeterminate'))) { return $true }
                        }
                    }
                }
            } else {
                return $true
            }
            try { return ([string]$tp.Current.ToggleState -in @('On', 'Indeterminate')) } catch { return $false }
        }
        $ip = Try-GetPattern $btn ([System.Windows.Automation.InvokePattern]::Pattern)
        if ($null -ne $ip) {
            $ip.Invoke()
            Sleep-Safe 250
            return $true
        }
        return $false
    } catch {
        Get-StderrSafe ("task mode toggle failed: " + $_.Exception.Message)
        return $false
    }
}

function Invoke-GeminiModelSelect($root, [string]$model) {
    # 展开模式选择器 -> 匹配 $model 的菜单项点击 -> 找不到则 Collapse 跳过（不阻塞派单）。
    if ([string]::IsNullOrWhiteSpace($model)) { return $false }
    $selRegex = '打开模式选择器|模式选择器|Mode selector|模型'
    $menuRegex = 'MenuItem|ListItem|RadioButton|TabItem|Button'
    $selector = $null
    foreach ($ct in @('Button', 'ComboBox', 'MenuItem')) {
        $els = Find-ElementsByRegex $root $ct $selRegex
        if ($els.Count -gt 0) { $selector = $els[0]; break }
    }
    if ($null -eq $selector) { return $false }
    $ec = Try-GetPattern $selector ([System.Windows.Automation.ExpandCollapsePattern]::Pattern)
    if ($null -eq $ec) { return $false }
    try {
        $ec.Expand()
        Sleep-Safe 200
        $escaped = [regex]::Escape($model)
        foreach ($ct in @('MenuItem', 'ListItem', 'RadioButton', 'TabItem', 'Button')) {
            $items = Find-ElementsByRegex $root $ct $escaped
            foreach ($it in $items) {
                if ($null -eq $it) { continue }
                if ($it -eq $selector) { continue }
                try {
                    $ip = Try-GetPattern $it ([System.Windows.Automation.InvokePattern]::Pattern)
                    if ($null -ne $ip) {
                        $ip.Invoke()
                        Sleep-Safe 180
                        return $true
                    }
                    $sel = Try-GetPattern $it ([System.Windows.Automation.SelectionItemPattern]::Pattern)
                    if ($null -ne $sel) {
                        $sel.Select()
                        Sleep-Safe 180
                        return $true
                    }
                } catch { }
            }
        }
        try { $ec.Collapse() } catch { }
        return $false
    } catch {
        Get-StderrSafe ("model select failed: " + $_.Exception.Message)
        try { $ec.Collapse() } catch { }
        return $false
    }
}

function Invoke-GeminiNewChat($root) {
    # 优先精确匹配侧栏「发起新对话」，避免误点顶部 logo 链接；点击后等待输入框与任务/对话切换栏出现（最长 5 秒）。
    $exactRegex = '^(?:发起新对话|新对话|New chat)$'
    $fallbackRegex = 'Gemini.*发起新对话|发起新对话|新对话|New chat'
    $btn = Find-Control $root @('Hyperlink', 'Button') $exactRegex
    if ($null -eq $btn) {
        $btn = Find-Control $root @('Hyperlink', 'Button') $fallbackRegex
    }
    if ($null -eq $btn) { return $false }
    $ip = Try-GetPattern $btn ([System.Windows.Automation.InvokePattern]::Pattern)
    if ($null -eq $ip) { return $false }
    try {
        $ip.Invoke()
        for ($i = 0; $i -lt 16; $i++) {
            Sleep-Safe 400
            $st = Get-GeminiState
            if ($st.inputFound) {
                $modeBtn = Find-ActionButton $st.root '^(?:任务|Task|对话|Chat)$' '更多选项|more'
                if ($null -ne $modeBtn) { return $true }
            }
        }
        $stFinal = Get-GeminiState
        return [bool]$stFinal.inputFound
    } catch {
        Get-StderrSafe ("new chat failed: " + $_.Exception.Message)
        return $false
    }
}

function Focus-InputViaClick($el) {
    try {
        $r = Get-ElementRect $el
        if (-not (Is-VisibleRect $r)) { return $false }
        $x = [int]($r.Left + ($r.Width / 2.0))
        $y = [int]($r.Top + ($r.Height / 2.0))
        if ($x -le 0 -or $y -le 0) { return $false }
        [void][NativeUiaWin32]::SetCursorPos($x, $y)
        Sleep-Safe 40
        [NativeUiaWin32]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
        Sleep-Safe 30
        [NativeUiaWin32]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
        Sleep-Safe 60
        return $true
    } catch {
        Get-StderrSafe ("focus click failed: " + $_.Exception.Message)
        return $false
    }
}

function Send-EnterKey {
    try {
        $vk = [byte]0x0D
        $scan = [byte][NativeUiaWin32]::MapVirtualKey(0x0D, 0)
        [NativeUiaWin32]::keybd_event($vk, $scan, 0, [UIntPtr]::Zero)
        Sleep-Safe 20
        [NativeUiaWin32]::keybd_event($vk, $scan, 2, [UIntPtr]::Zero)
        return $true
    } catch {
        Get-StderrSafe ("send enter failed: " + $_.Exception.Message)
        return $false
    }
}

function Set-ValuePattern($el, [string]$text) {
    try {
        $vp = $null
        if ($el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) {
            $vp.SetValue($text)
            return $true
        }
    } catch {
        Get-StderrSafe ("SetValue failed: " + $_.Exception.Message)
    }
    try {
        $el.SetFocus()
        [System.Windows.Forms.SendKeys]::SendWait($text)
        return $true
    } catch { return $false }
}

function Invoke-Pattern($el) {
    try {
        $ip = $null
        if ($el.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$ip)) {
            $ip.Invoke()
            return $true
        }
    } catch {
        Get-StderrSafe ("Invoke failed: " + $_.Exception.Message)
    }
    return $false
}

function Read-PromptText([string]$file) {
    if ([string]::IsNullOrWhiteSpace($file)) { return $null }
    if (-not (Test-Path -LiteralPath $file)) { return $null }
    $raw = Get-Content -LiteralPath $file -Raw -Encoding UTF8
    if ($null -eq $raw) { return '' }
    return $raw.TrimEnd([char]0xFEFF)
}

# ---------- 进程 / 窗口定位 ----------
function Resolve-MuseWindow {
    $result = @{ hwnd = 0; pid = 0; title = '' }
    $seen = New-Object 'System.Collections.Generic.HashSet[long]'
    $candidates = New-Object System.Collections.ArrayList
    try {
        $procs = Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" -ErrorAction SilentlyContinue
        foreach ($p in $procs) {
            try {
                $cl = [string]$p.CommandLine
                if ($cl -notmatch '--webview-exe-name=Muse\.Root\.exe') { continue }
                if ($p.ProcessId -eq 0) { continue }
                $win = Get-Process -Id ([int]$p.ProcessId) -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
                if ($null -ne $win) {
                    $mh = [long]$win.MainWindowHandle
                    if ($mh -ne 0 -and $seen.Add($mh)) {
                        [void]$candidates.Add(@{ hwnd = $mh; pid = [int]$p.ProcessId; title = [string]$win.MainWindowTitle })
                    }
                }
                # WebView2 host window is often hidden or detached from MainWindowHandle; use EnumWindows by PID.
                $eh = [NativeUiaWin32]::FindTopWindowByPidAndClass([uint32]$p.ProcessId, 'Chrome_WidgetWin_1', 'Hatch')
                if ($eh -ne 0 -and $seen.Add([long]$eh)) {
                    [void]$candidates.Add(@{ hwnd = [long]$eh; pid = [int]$p.ProcessId; title = 'Hatch' })
                }
            } catch { }
        }
    } catch { }
    try {
        $all = Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -eq 'Hatch' }
        foreach ($hatch in $all) {
            $hh = [long]$hatch.MainWindowHandle
            if ($hh -ne 0 -and $seen.Add($hh)) {
                [void]$candidates.Add(@{ hwnd = $hh; pid = [int]$hatch.Id; title = [string]$hatch.MainWindowTitle })
            }
        }
    } catch { }
    $bestScore = [double]-1
    foreach ($cand in $candidates) {
        try {
            $ch = [long]$cand.hwnd
            $ptr = [IntPtr]$ch
            if (-not [NativeUiaWin32]::IsWindow($ptr)) { continue }
            $vis = $false
            try { $vis = [NativeUiaWin32]::IsWindowVisible($ptr) } catch { $vis = $false }
            $iconic = $false
            try { $iconic = [NativeUiaWin32]::IsIconic($ptr) } catch { $iconic = $false }
            $rect = New-Object NativeUiaWin32+RECT
            $rectOk = $false
            try { $rectOk = [NativeUiaWin32]::GetWindowRect($ptr, [ref]$rect) } catch { $rectOk = $false }
            $w = if ($rectOk) { $rect.Right - $rect.Left } else { 0 }
            $h = if ($rectOk) { $rect.Bottom - $rect.Top } else { 0 }
            $area = if ($iconic) { 500000.0 } else { [double]([Math]::Max(0, $w) * [Math]::Max(0, $h)) }
            $bigEnough = ($w -ge 300 -and $h -ge 200)
            $titleBonus = if ([string]$cand.title -eq 'Hatch') { 100000.0 } else { 0.0 }
            $score = $area + $titleBonus
            if ($vis -and (-not $iconic) -and $bigEnough) { $score += 100000000.0 }
            elseif ((-not $iconic) -and $bigEnough) { $score += 10000000.0 }
            elseif ($vis -and (-not $iconic)) { $score += 1000000.0 }
            if ($score -gt $bestScore) {
                $bestScore = $score
                $result.hwnd = $ch
                $result.pid = [int]$cand.pid
                $result.title = [string]$cand.title
            }
        } catch { }
    }
    return $result
}

function Resolve-GeminiWindow {
    $hwnd = Resolve-GeminiMainWindowHandle
    if ($hwnd -ne 0) {
        return [pscustomobject]@{ MainWindowHandle = [IntPtr]$hwnd }
    }
    $proc = Get-Process -Name 'Gemini' -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
    if ($null -eq $proc) { return $null }
    return $proc
}

# ---------- Muse ----------
$MuseEditRegex = '消息|Message'
$MuseSendRegex = '^(?:发送|Send)$'
$MuseStopRegex = '停止|Stop'
$GeminiEditRegex = '为 Gemini 输入提示|接着提问|Enter a prompt|Ask Gemini|輸入提示|输入提示|Type a prompt|Message Gemini'
$GeminiSendRegex = '发送|傳送|Send'
$GeminiStopRegex = '停止回答|停止生成|Stop'
$VoiceExcludeRegex = '语音|Voice'

function Resolve-MuseHostWindow {
    try {
        $procs = Get-Process -Name 'Muse.Root' -ErrorAction SilentlyContinue
        foreach ($p in $procs) {
            try {
                $hh = [NativeUiaWin32]::FindLargestTopWindowByPidAndClass([uint32]$p.Id, 'WinUIDesktopWin32WindowClass', 'Muse', 400, 300)
                if ($hh -ne 0) { return [long]$hh }
            } catch { }
        }
    } catch { }
    return [long]0
}

function Test-MuseWindowHidden([long]$hatchHwnd, [long]$hostHwnd) {
    if ($hatchHwnd -eq 0) { return $true }
    # WinUI 3 + WebView2 DirectComposition keeps the inner Hatch HWND permanently layered at alpha=0;
    # the real visibility state lives on the 1000x681 Muse.Root host window whenever present.
    if ($hostHwnd -ne 0) {
        try {
            return [NativeUiaWin32]::IsWindowTransparentHidden([IntPtr]$hostHwnd)
        } catch { }
    }
    try {
        return [NativeUiaWin32]::IsWindowTransparentHidden([IntPtr]$hatchHwnd)
    } catch { }
    return $false
}

function Get-MuseState {
    $win = Resolve-MuseWindow
    $hostHwnd = Resolve-MuseHostWindow
    $state = @{ found = $false; hwnd = 0; hostHwnd = $hostHwnd; minimized = $false; hidden = $false; root = $null; input = $null; inputFound = $false; generating = $false }
    $hwnd = [long]$win.hwnd
    if ($hwnd -eq 0) { return $state }
    $state.found = $true
    $state.hwnd = $hwnd
    $state.minimized = (Test-WindowMinimized $hwnd) -or ($hostHwnd -ne 0 -and (Test-WindowMinimized $hostHwnd))
    $state.hidden = Test-MuseWindowHidden $hwnd $hostHwnd
    $root = Get-UiaRootForHwnd $hwnd
    $state.root = $root
    $edits = Find-ElementsByRegex $root 'Edit' $MuseEditRegex
    if ($edits.Count -eq 0) {
        $all = Find-ElementsByRegex $root 'Edit' '.*'
        $best = $null
        $bestBottom = -1
        foreach ($e in $all) {
            try {
                $r = Get-ElementRect $e
                if (-not (Is-VisibleRect $r)) { continue }
                if ([double]$r.Bottom -gt $bestBottom) { $bestBottom = [double]$r.Bottom; $best = $e }
            } catch { }
        }
        if ($null -ne $best) { $edits = @($best) }
    }
    if ($edits.Count -gt 0) {
        $state.input = $edits[0]
        $state.inputFound = $true
    }
    $state.generating = Test-Generating $root $MuseStopRegex
    return $state
}

function Get-MuseStatus {
    $state = Get-MuseState
    if (-not $state.found) {
        return @{ ok = $true; target = 'muse'; running = $false; hwnd = 0; hostHwnd = [long]$state.hostHwnd; minimized = $false; hidden = $false; uiaActive = $false; mode = 'uia'; generating = $false; inputFound = $false }
    }
    $isHidden = [bool]$state.hidden
    $isMin = [bool]$state.minimized
    return @{
        ok = $true; target = 'muse'; running = $true; hwnd = [long]$state.hwnd; hostHwnd = [long]$state.hostHwnd;
        minimized = $isMin; hidden = $isHidden; uiaActive = [bool]($state.inputFound -and (-not $isHidden)); mode = 'uia';
        generating = [bool]$state.generating; inputFound = [bool]$state.inputFound
    }
}

function Test-ForegroundBelongsToTarget([long]$targetHwnd, [string]$targetName = '') {
    if ($targetHwnd -eq 0) { return $false }
    try {
        $fg = [NativeUiaWin32]::GetForegroundWindow()
        if ($fg -eq [IntPtr]::Zero) { return $false }
        if ($fg.ToInt64() -eq $targetHwnd) { return $true }
        [uint32]$fgPid = 0
        [uint32]$tgPid = 0
        [void][NativeUiaWin32]::GetWindowThreadProcessId($fg, [ref]$fgPid)
        [void][NativeUiaWin32]::GetWindowThreadProcessId([IntPtr]$targetHwnd, [ref]$tgPid)
        if ($fgPid -ne 0 -and $fgPid -eq $tgPid) { return $true }
        if ($fgPid -ne 0) {
            $fgProc = Get-Process -Id ([int]$fgPid) -ErrorAction SilentlyContinue
            if ($null -ne $fgProc) {
                $pn = [string]$fgProc.ProcessName
                if ($targetName -eq 'muse' -and ($pn -eq 'Muse.Root' -or $pn -eq 'msedgewebview2')) { return $true }
                if ($targetName -eq 'gemini' -and ($pn -eq 'Gemini' -or $pn -eq 'msedgewebview2')) { return $true }
            }
        }
        return $false
    } catch {
        return $false
    }
}

function Invoke-ForceForeground([IntPtr]$ptr) {
    if ($ptr -eq [IntPtr]::Zero -or -not [NativeUiaWin32]::IsWindow($ptr)) { return }
    $attached = $false
    [uint32]$fgTid = 0
    [uint32]$curTid = 0
    try {
        $fg = [NativeUiaWin32]::GetForegroundWindow()
        if ($fg -ne [IntPtr]::Zero) {
            [uint32]$dummyPid = 0
            $fgTid = [NativeUiaWin32]::GetWindowThreadProcessId($fg, [ref]$dummyPid)
        }
        $curTid = [NativeUiaWin32]::GetCurrentThreadId()
        if ($fgTid -ne 0 -and $curTid -ne 0 -and $fgTid -ne $curTid) {
            $attached = [NativeUiaWin32]::AttachThreadInput($curTid, $fgTid, $true)
        }
        [void][NativeUiaWin32]::BringWindowToTop($ptr)
        [void][NativeUiaWin32]::SetForegroundWindow($ptr)
    } catch { }
    finally {
        if ($attached) {
            try { [void][NativeUiaWin32]::AttachThreadInput($curTid, $fgTid, $false) } catch { }
        }
    }
}

function Focus-TargetWindowSafely([long]$targetHwnd, [int]$retries = 3, [string]$targetName = '') {
    $ptr = if ($targetHwnd -ne 0) { [IntPtr]$targetHwnd } else { [IntPtr]::Zero }
    if ($targetName -eq 'muse') {
        # Prefer the real visible 1000x681 Muse.Root host window (NEVER the 84x72 floating pill!).
        $hostHwnd = Resolve-MuseHostWindow
        if ($hostHwnd -ne 0) {
            try {
                if (-not [NativeUiaWin32]::IsWindowTransparentHidden([IntPtr]$hostHwnd)) {
                    $ptr = [IntPtr]$hostHwnd
                }
            } catch { }
        }
    }
    if ($ptr -eq [IntPtr]::Zero -or (-not [NativeUiaWin32]::IsWindow($ptr))) { return $false }
    $effectiveHwnd = [long]$ptr.ToInt64()
    for ($i = 0; $i -lt $retries; $i++) {
        try {
            if ([NativeUiaWin32]::IsIconic($ptr)) { [void][NativeUiaWin32]::ShowWindowAsync($ptr, 9) }
            if (-not [NativeUiaWin32]::IsWindowVisible($ptr)) { [void][NativeUiaWin32]::ShowWindowAsync($ptr, 5) }
            Invoke-ForceForeground $ptr
        } catch { }
        Sleep-Safe 100
        if (Test-ForegroundBelongsToTarget $effectiveHwnd $targetName) { return $true }
        try {
            [NativeUiaWin32]::SwitchToThisWindow($ptr, $true)
        } catch { }
        Sleep-Safe 100
        if (Test-ForegroundBelongsToTarget $effectiveHwnd $targetName) { return $true }
    }
    return $false
}

function Restore-WindowFocusSafely([IntPtr]$hwnd) {
    try {
        if ($hwnd -eq [IntPtr]::Zero -or -not [NativeUiaWin32]::IsWindow($hwnd)) { return }
        Invoke-ForceForeground $hwnd
        Sleep-Safe 40
        $fg = [NativeUiaWin32]::GetForegroundWindow()
        if ($fg -ne $hwnd) {
            [NativeUiaWin32]::SwitchToThisWindow($hwnd, $true)
        }
    } catch { }
}

function Test-MusePromptSubmitted([long]$hwnd, [string]$prompt) {
    $postRoot = Get-UiaRootForHwnd $hwnd
    $postGen = Test-Generating $postRoot $MuseStopRegex
    if ($postGen) { return @{ submitted = $true; root = $postRoot; generating = $true; value = '' } }
    $postEdits = Find-ElementsByRegex $postRoot 'Edit' $MuseEditRegex
    $postVal = if ($postEdits.Count -gt 0) { Get-ValueReadback $postEdits[0] } else { '' }
    $stillPresent = Test-PromptReadbackMatched $postVal $prompt
    return @{ submitted = (-not $stillPresent); root = $postRoot; generating = $false; value = $postVal }
}

function Invoke-MusePasteAndSubmit([long]$hwnd, $state, [string]$prompt) {
    $prevFg = [IntPtr]::Zero
    $prevClip = $null
    $clipSaved = $false
    try {
        try { $prevFg = [NativeUiaWin32]::GetForegroundWindow() } catch { }
        try {
            $c = Get-Clipboard -Raw -ErrorAction SilentlyContinue
            if ($c -is [string]) { $prevClip = $c; $clipSaved = $true }
        } catch { $clipSaved = $false }
        if (-not (Focus-TargetWindowSafely $hwnd 3 'muse')) {
            return @{ ok = $false; target = 'muse'; mode = 'uia-paste'; injected = $false; error = 'foreground window mismatch; aborted paste to protect user active window' }
        }
        $freshRoot = Get-UiaRootForHwnd $hwnd
        $freshEdits = Find-ElementsByRegex $freshRoot 'Edit' $MuseEditRegex
        $targetInput = if ($freshEdits.Count -gt 0) { $freshEdits[0] } else { $state.input }
        try { $targetInput.SetFocus() } catch { }
        Sleep-Safe 60
        try {
            $er = Get-ElementRect $targetInput
            if (Is-VisibleRect $er) {
                $cx = [int]($er.Left + [Math]::Min(80.0, $er.Width / 2.0))
                $cy = [int]($er.Top + [Math]::Min(30.0, $er.Height / 2.0))
                if ($cx -gt 0 -and $cy -gt 0) {
                    [void][NativeUiaWin32]::SetCursorPos($cx, $cy)
                    Sleep-Safe 40
                    [NativeUiaWin32]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
                    Sleep-Safe 30
                    [NativeUiaWin32]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
                    Sleep-Safe 60
                }
            }
        } catch { }
        Sleep-Safe 80
        if (-not (Test-ForegroundBelongsToTarget $hwnd 'muse')) {
            Sleep-Safe 120
            if (-not (Focus-TargetWindowSafely $hwnd 2 'muse')) {
                return @{ ok = $false; target = 'muse'; mode = 'uia-paste'; injected = $false; error = 'foreground lost before paste; aborted to protect user active window' }
            }
        }
        try { Set-Clipboard -Value $prompt -ErrorAction Stop } catch { }
        Sleep-Safe 80
        try {
            [System.Windows.Forms.SendKeys]::SendWait('^a')
            Sleep-Safe 40
        } catch { }
        $pasted = Send-PasteV
        if (-not $pasted) {
            return @{ ok = $false; target = 'muse'; mode = 'uia-paste'; injected = $false; error = 'paste failed' }
        }
        Sleep-Safe 250
        $sendRoot = Get-UiaRootForHwnd $hwnd
        $sendBtn = Find-ActionButton $sendRoot $MuseSendRegex $VoiceExcludeRegex
        if ($null -ne $sendBtn) {
            $clicked = Focus-InputViaClick $sendBtn
            if (-not $clicked) { [void](Invoke-Pattern $sendBtn) }
        } elseif (Test-ForegroundBelongsToTarget $hwnd 'muse') {
            Send-EnterKey | Out-Null
        }
        Sleep-Safe 450
        $chk1 = Test-MusePromptSubmitted $hwnd $prompt
        if (-not $chk1.submitted) {
            $retryEdits = Find-ElementsByRegex $chk1.root 'Edit' $MuseEditRegex
            $retryInput = if ($retryEdits.Count -gt 0) { $retryEdits[0] } else { $targetInput }
            if (Test-ForegroundBelongsToTarget $hwnd 'muse') {
                Focus-InputViaClick $retryInput | Out-Null
                Sleep-Safe 60
                Send-EnterKey | Out-Null
                Sleep-Safe 450
            }
            $chk2 = Test-MusePromptSubmitted $hwnd $prompt
            if (-not $chk2.submitted) {
                return @{ ok = $false; target = 'muse'; mode = 'uia-paste'; injected = $false; error = 'muse send did not submit prompt' }
            }
        }
        return @{ ok = $true; target = 'muse'; mode = 'uia-paste'; injected = $true }
    } catch {
        return @{ ok = $false; target = 'muse'; mode = 'uia-paste'; injected = $false; error = $_.Exception.Message }
    } finally {
        try {
            if ($prevFg -ne [IntPtr]::Zero -and [NativeUiaWin32]::IsWindow($prevFg)) { Restore-WindowFocusSafely $prevFg }
        } catch { }
        try {
            if ($clipSaved) {
                if ($null -eq $prevClip) { Set-Clipboard -Value '' } else { Set-Clipboard -Value ([string]$prevClip) }
            }
        } catch { }
    }
}

function Invoke-MuseInjection {
    $state = Get-MuseState
    if (-not $state.found) { return @{ ok = $false; target = 'muse'; mode = 'uia'; injected = $false; error = 'muse window not found' } }
    if ($state.hidden -or $state.minimized -or (-not $state.inputFound)) {
        try {
            Start-Process -FilePath 'explorer.exe' -ArgumentList 'shell:AppsFolder\Facebook.Muse_8xx8rvfyw5nnt!App' -ErrorAction SilentlyContinue | Out-Null
        } catch { }
        $wakeDeadline = [DateTime]::UtcNow.AddSeconds(8)
        $triedOpenChat = $false
        while ([DateTime]::UtcNow -lt $wakeDeadline) {
            Sleep-Safe 250
            $state = Get-MuseState
            if (-not $state.found) { continue }
            if ([long]$state.hostHwnd -ne 0 -and (Test-WindowMinimized ([long]$state.hostHwnd))) {
                try { [void][NativeUiaWin32]::ShowWindowAsync([IntPtr]([long]$state.hostHwnd), 9) } catch { }
            }
            if ((-not $state.hidden) -and (-not $state.inputFound) -and (-not $triedOpenChat) -and $null -ne $state.root) {
                $openChatBtn = Find-ActionButton $state.root '打开并排聊天|打开聊天|聊天 打开聊天|Open side-by-side chat|Open chat|^聊天$' '档案馆|记录'
                if ($null -ne $openChatBtn) {
                    [void](Invoke-Pattern $openChatBtn)
                    $triedOpenChat = $true
                }
            }
            if ((-not $state.hidden) -and (-not $state.minimized) -and $state.inputFound) {
                Sleep-Safe 300
                break
            }
        }
    }
    if (-not $state.found) { return @{ ok = $false; target = 'muse'; mode = 'uia'; injected = $false; error = 'muse window lost after wake' } }
    if ($state.hidden) { return @{ ok = $false; target = 'muse'; mode = 'uia'; injected = $false; error = 'muse main window remained hidden/transparent (alpha=0) after wake' } }
    if (-not $state.inputFound) { return @{ ok = $false; target = 'muse'; mode = 'uia'; injected = $false; error = 'muse input (Edit) not found' } }
    $prompt = Read-PromptText $PromptFile
    if ($null -eq $prompt) { return @{ ok = $false; target = 'muse'; mode = 'uia'; injected = $false; error = ('PromptFile missing: ' + $PromptFile) } }

    # 纯 UIA 注入：SetValue 后必须验证是否真正提交；失败或仍停在输入框则走 Ctrl+A + 粘贴 + 真实点击发送兜底。
    $readback = ''
    $setOk = Set-ValuePattern $state.input $prompt
    if ($setOk) {
        Sleep-Safe 120
        $readback = Get-ValueReadback $state.input
    }
    if (-not $setOk -or (-not (Test-PromptReadbackMatched $readback $prompt))) {
        return Invoke-MusePasteAndSubmit ([long]$state.hwnd) $state $prompt
    }

    Sleep-Safe 130
    $sendBtn = Find-ActionButton $state.root $MuseSendRegex $VoiceExcludeRegex
    if ($null -ne $sendBtn) {
        $invoked = Invoke-Pattern $sendBtn
        if ($invoked) {
            for ($p = 0; $p -lt 5; $p++) {
                Sleep-Safe 300
                $chk = Test-MusePromptSubmitted ([long]$state.hwnd) $prompt
                if ($chk.submitted) {
                    return @{ ok = $true; target = 'muse'; mode = 'uia'; injected = $true }
                }
            }
        }
    }
    # Light focus + click Send / Enter retry before resorting to clipboard paste.
    $prevFgLight = [IntPtr]::Zero
    try { $prevFgLight = [NativeUiaWin32]::GetForegroundWindow() } catch { }
    try {
        if (Focus-TargetWindowSafely ([long]$state.hwnd) 2 'muse') {
            $lightRoot = Get-UiaRootForHwnd ([long]$state.hwnd)
            $lightSend = Find-ActionButton $lightRoot $MuseSendRegex $VoiceExcludeRegex
            if ($null -ne $lightSend) {
                [void](Focus-InputViaClick $lightSend)
                for ($p = 0; $p -lt 4; $p++) {
                    Sleep-Safe 300
                    $chkL = Test-MusePromptSubmitted ([long]$state.hwnd) $prompt
                    if ($chkL.submitted) {
                        return @{ ok = $true; target = 'muse'; mode = 'uia-click'; injected = $true }
                    }
                }
            }
            $lightEdits = Find-ElementsByRegex $lightRoot 'Edit' $MuseEditRegex
            if ($lightEdits.Count -gt 0 -and (Test-ForegroundBelongsToTarget ([long]$state.hwnd) 'muse')) {
                try { $lightEdits[0].SetFocus() } catch { }
                Sleep-Safe 60
                Send-EnterKey | Out-Null
                for ($p = 0; $p -lt 4; $p++) {
                    Sleep-Safe 300
                    $chkE = Test-MusePromptSubmitted ([long]$state.hwnd) $prompt
                    if ($chkE.submitted) {
                        return @{ ok = $true; target = 'muse'; mode = 'uia-enter'; injected = $true }
                    }
                }
            }
        }
    } finally {
        try {
            if ($prevFgLight -ne [IntPtr]::Zero -and [NativeUiaWin32]::IsWindow($prevFgLight)) { Restore-WindowFocusSafely $prevFgLight }
        } catch { }
    }
    return Invoke-MusePasteAndSubmit ([long]$state.hwnd) $state $prompt
}

# ---------- Gemini ----------
function Get-GeminiState {
    $proc = Resolve-GeminiWindow
    $state = @{ found = $false; hwnd = 0; minimized = $false; hidden = $false; root = $null; input = $null; inputFound = $false; generating = $false }
    if ($null -eq $proc) { return $state }
    $state.found = $true
    $state.hwnd = [long]$proc.MainWindowHandle
    $state.minimized = Test-WindowMinimized $state.hwnd
    $state.hidden = Test-WindowHidden $state.hwnd
    $root = Get-UiaRootForHwnd $state.hwnd
    $state.root = $root
    $edits = Find-ElementsByRegex $root 'Edit' $GeminiEditRegex
    if ($edits.Count -eq 0) {
        $all = Find-ElementsByRegex $root 'Edit' '.*'
        $vis = @()
        foreach ($e in $all) {
            try {
                $r = Get-ElementRect $e
                if (Is-VisibleRect $r) { $vis += $e }
            } catch { }
        }
        $edits = $vis
    }
    if ($edits.Count -gt 0) {
        $state.input = $edits[0]
        $state.inputFound = $true
    }
    $state.generating = Test-Generating $root $GeminiStopRegex
    return $state
}

function Get-GeminiStatus {
    $state = Get-GeminiState
    if (-not $state.found) {
        return @{ ok = $true; target = 'gemini'; running = $false; hwnd = 0; minimized = $false; hidden = $false; uiaActive = $false; mode = 'unavailable'; generating = $false; inputFound = $false }
    }
    $isHidden = [bool]$state.hidden
    $isMinimized = [bool]($state.minimized -or $isHidden)
    if ($state.inputFound -and (-not $isHidden)) {
        return @{
            ok = $true; target = 'gemini'; running = $true; hwnd = [long]$state.hwnd;
            minimized = $isMinimized; hidden = $false; uiaActive = $true; mode = 'uia';
            generating = [bool]$state.generating; inputFound = $true
        }
    }
    return @{
        ok = $true; target = 'gemini'; running = $true; hwnd = [long]$state.hwnd;
        minimized = $isMinimized; hidden = $isHidden; uiaActive = $false; mode = 'fallback-paste';
        generating = [bool]$state.generating; inputFound = $false
    }
}

function Invoke-GeminiInjection {
    $state = Get-GeminiState
    if (-not $state.found) { return @{ ok = $false; target = 'gemini'; mode = 'unavailable'; injected = $false; error = 'gemini window not found' } }
    if ($state.minimized -or $state.hidden) {
        try {
            if ($state.minimized) { [void][NativeUiaWin32]::ShowWindowAsync([IntPtr]$state.hwnd, 9) } # SW_RESTORE
            [void][NativeUiaWin32]::ShowWindowAsync([IntPtr]$state.hwnd, 5) # SW_SHOW
            [void][NativeUiaWin32]::BringWindowToTop([IntPtr]$state.hwnd)
        } catch { }
        for ($r = 0; $r -lt 10; $r++) {
            Sleep-Safe 300
            $state = Get-GeminiState
            if (-not $state.found) { return @{ ok = $false; target = 'gemini'; mode = 'unavailable'; injected = $false; error = 'gemini window lost after restore' } }
            if ((-not $state.hidden) -and (-not $state.minimized) -and $state.inputFound) { break }
        }
    }
    $prompt = Read-PromptText $PromptFile
    if ($null -eq $prompt) { return @{ ok = $false; target = 'gemini'; mode = 'uia'; injected = $false; error = ('PromptFile missing: ' + $PromptFile) } }

    if ($state.inputFound) {
        # 纯 UIA 前置操作：新建对话 -> 任务模式 -> 模式选择器（按需，失败安全跳过）。
        $didNewChat = $false
        if ($NewChat) {
            $newOk = Invoke-GeminiNewChat $state.root
            if ($newOk) {
                $didNewChat = $true
                $state.root = Get-UiaRootForHwnd $state.hwnd
                # 新对话后重新取输入框引用，避免再次整树 Get-GeminiState 扫描
                $edits = Find-ElementsByRegex $state.root 'Edit' $GeminiEditRegex
                if ($edits.Count -gt 0) { $state.input = $edits[0]; $state.inputFound = $true }
            }
        }
        $effectiveTaskMode = if ([string]::IsNullOrWhiteSpace($TaskMode)) { 'task' } else { ([string]$TaskMode).ToLowerInvariant() }
        $taskModeOk = Invoke-GeminiTaskMode $state.root $effectiveTaskMode
        if (-not $taskModeOk -and $effectiveTaskMode -eq 'task') {
            # 若未点过新对话（仍在旧对话里），补点一次「发起新对话」；若刚点过则先多等 2 秒避免打断水合，仍无按钮再补点一次。
            if ($didNewChat) {
                Sleep-Safe 2000
                $state.root = Get-UiaRootForHwnd $state.hwnd
                $taskModeOk = Invoke-GeminiTaskMode $state.root 'task'
            }
            if (-not $taskModeOk) {
                [void](Invoke-GeminiNewChat $state.root)
                $state.root = Get-UiaRootForHwnd $state.hwnd
                $taskModeOk = Invoke-GeminiTaskMode $state.root 'task'
            }
        }
        if (-not $taskModeOk -and $effectiveTaskMode -eq 'task') {
            return @{ ok = $false; target = 'gemini'; mode = 'uia'; injected = $false; error = 'failed to activate Gemini task mode (任务按钮未就绪或切换未生效)' }
        }
        Sleep-Safe 150
        if (-not [string]::IsNullOrWhiteSpace($Model)) {
            [void](Invoke-GeminiModelSelect $state.root $Model)
            Sleep-Safe 120
        }
        # 重新获取当前 root 与输入框，避免操作后元素句柄过期
        $state.root = Get-UiaRootForHwnd $state.hwnd
        $freshEdits = Find-ElementsByRegex $state.root 'Edit' $GeminiEditRegex
        if ($freshEdits.Count -gt 0) { $state.input = $freshEdits[0] }
        $setOk = Set-ValuePattern $state.input $prompt
        $verifyText = ''
        if ($setOk) {
            Sleep-Safe 250
            $verifyText = Get-ValueReadback $state.input
        }
        if (-not $setOk -or (-not (Test-PromptReadbackMatched $verifyText $prompt))) {
            # 安全粘贴兜底（Gemini 富文本输入框或最小化恢复后 SetValue 无效时自动走 uia-paste）
            $prevFg = [IntPtr]::Zero
            $prevClip = $null
            $clipSaved = $false
            try {
                try { $prevFg = [NativeUiaWin32]::GetForegroundWindow() } catch { }
                try {
                    $c = Get-Clipboard -Raw -ErrorAction SilentlyContinue
                    if ($c -is [string]) { $prevClip = $c; $clipSaved = $true }
                } catch { $clipSaved = $false }
                if (-not (Focus-TargetWindowSafely ([long]$state.hwnd) 3 'gemini')) {
                    return @{ ok = $false; target = 'gemini'; mode = 'uia-paste'; injected = $false; error = 'foreground window mismatch; aborted paste to protect user active window' }
                }
                $state.root = Get-UiaRootForHwnd $state.hwnd
                $freshEdits2 = Find-ElementsByRegex $state.root 'Edit' $GeminiEditRegex
                if ($freshEdits2.Count -gt 0) { $state.input = $freshEdits2[0] }
                try { $state.input.SetFocus() } catch { }
                Sleep-Safe 60
                Focus-InputViaClick $state.input | Out-Null
                Sleep-Safe 80
                if (-not (Test-ForegroundBelongsToTarget ([long]$state.hwnd) 'gemini')) {
                    return @{ ok = $false; target = 'gemini'; mode = 'uia-paste'; injected = $false; error = 'foreground lost before paste; aborted to protect user active window' }
                }
                try { Set-Clipboard -Value $prompt -ErrorAction Stop } catch { }
                Sleep-Safe 80
                $pasted = Send-PasteV
                if (-not $pasted) {
                    return @{ ok = $false; target = 'gemini'; mode = 'uia-paste'; injected = $false; error = 'paste failed' }
                }
                Sleep-Safe 250
                $sendBtn = Find-ActionButton $state.root $GeminiSendRegex $VoiceExcludeRegex
                if ($null -ne $sendBtn) {
                    $invoked = Invoke-Pattern $sendBtn
                    if (-not $invoked -and (Test-ForegroundBelongsToTarget ([long]$state.hwnd) 'gemini')) { Send-EnterKey | Out-Null }
                } elseif (Test-ForegroundBelongsToTarget ([long]$state.hwnd) 'gemini') {
                    Send-EnterKey | Out-Null
                }
                Sleep-Safe 150
                return @{ ok = $true; target = 'gemini'; mode = 'uia-paste'; injected = $true }
            } catch {
                return @{ ok = $false; target = 'gemini'; mode = 'uia-paste'; injected = $false; error = $_.Exception.Message }
            } finally {
                try {
                    if ($prevFg -ne [IntPtr]::Zero -and [NativeUiaWin32]::IsWindow($prevFg)) { Restore-WindowFocusSafely $prevFg }
                } catch { }
                try {
                    if ($clipSaved) {
                        if ($null -eq $prevClip) { Set-Clipboard -Value '' } else { Set-Clipboard -Value ([string]$prevClip) }
                    }
                } catch { }
            }
        }
        $sendBtn = Find-ActionButton $state.root $GeminiSendRegex $VoiceExcludeRegex
        if ($null -ne $sendBtn) {
            $invoked = Invoke-Pattern $sendBtn
            if (-not $invoked) { return @{ ok = $false; target = 'gemini'; mode = 'uia'; injected = $false; error = 'InvokePattern.Invoke failed' } }
            # Verify prompt actually submitted (either generating started or input box cleared).
            Sleep-Safe 450
            $postRoot = Get-UiaRootForHwnd $state.hwnd
            $postGen = Test-Generating $postRoot $GeminiStopRegex
            $postEdits = Find-ElementsByRegex $postRoot 'Edit' $GeminiEditRegex
            $postVal = if ($postEdits.Count -gt 0) { Get-ValueReadback $postEdits[0] } else { '' }
            if ((-not $postGen) -and (Test-PromptReadbackMatched $postVal $prompt)) {
                $prevFgRetry = [IntPtr]::Zero
                try { $prevFgRetry = [NativeUiaWin32]::GetForegroundWindow() } catch { }
                try {
                    if (Focus-TargetWindowSafely ([long]$state.hwnd) 2 'gemini') {
                        $retryBtn = Find-ActionButton $postRoot $GeminiSendRegex $VoiceExcludeRegex
                        if ($null -ne $retryBtn) { [void](Focus-InputViaClick $retryBtn) }
                        else { [void](Send-EnterKey) }
                        Sleep-Safe 450
                    }
                } finally {
                    try {
                        if ($prevFgRetry -ne [IntPtr]::Zero -and [NativeUiaWin32]::IsWindow($prevFgRetry)) { Restore-WindowFocusSafely $prevFgRetry }
                    } catch { }
                }
                $postRoot2 = Get-UiaRootForHwnd $state.hwnd
                $postGen2 = Test-Generating $postRoot2 $GeminiStopRegex
                $postEdits2 = Find-ElementsByRegex $postRoot2 'Edit' $GeminiEditRegex
                $postVal2 = if ($postEdits2.Count -gt 0) { Get-ValueReadback $postEdits2[0] } else { '' }
                if ((-not $postGen2) -and (Test-PromptReadbackMatched $postVal2 $prompt)) {
                    return @{ ok = $false; target = 'gemini'; mode = 'uia'; injected = $false; error = 'gemini send did not submit prompt' }
                }
            }
        } else {
            $prevFg = [IntPtr]::Zero
            try { $prevFg = [NativeUiaWin32]::GetForegroundWindow() } catch { }
            try {
                if (Focus-TargetWindowSafely ([long]$state.hwnd) 3 'gemini') {
                    Focus-InputViaClick $state.input | Out-Null
                    Sleep-Safe 80
                    if (Test-ForegroundBelongsToTarget ([long]$state.hwnd) 'gemini') { Send-EnterKey | Out-Null }
                    Sleep-Safe 120
                } else {
                    return @{ ok = $false; target = 'gemini'; mode = 'uia'; injected = $false; error = 'foreground window mismatch; aborted Enter' }
                }
            } finally {
                try {
                    if ($prevFg -ne [IntPtr]::Zero -and [NativeUiaWin32]::IsWindow($prevFg)) { Restore-WindowFocusSafely $prevFg }
                } catch { }
            }
        }
        return @{ ok = $true; target = 'gemini'; mode = 'uia'; injected = $true }
    }

    # 兜底模式：fallback-paste（UIA 休眠）
    if ($state.minimized -or $state.hidden) {
        return @{ ok = $false; target = 'gemini'; mode = 'fallback-paste'; injected = $false; error = 'gemini window is minimized or hidden' }
    }
    $prevFg = [IntPtr]::Zero
    $prevClip = $null
    $clipSaved = $false
    try {
        try { $prevFg = [NativeUiaWin32]::GetForegroundWindow() } catch { }
        try {
            $c = Get-Clipboard -Raw -ErrorAction SilentlyContinue
            if ($c -is [string]) { $prevClip = $c; $clipSaved = $true }
        } catch { $clipSaved = $false }
        try { Set-Clipboard -Value $prompt -ErrorAction Stop } catch { }
        Sleep-Safe 80
        if (-not (Focus-TargetWindowSafely ([long]$state.hwnd) 3 'gemini')) {
            return @{ ok = $false; target = 'gemini'; mode = 'fallback-paste'; injected = $false; error = 'foreground window mismatch; aborted paste to protect user active window' }
        }
        $rect = New-Object NativeUiaWin32+RECT
        $rectOk = $false
        try { $rectOk = [NativeUiaWin32]::GetWindowRect([IntPtr]$state.hwnd, [ref]$rect) } catch { $rectOk = $false }
        if ($rectOk) {
            $x = [int]($rect.Left + (($rect.Right - $rect.Left) * 0.55))
            $y = [int]($rect.Bottom - 85)
            try {
                [void][NativeUiaWin32]::SetCursorPos($x, $y)
                Sleep-Safe 40
                [NativeUiaWin32]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
                Sleep-Safe 30
                [NativeUiaWin32]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
            } catch { }
        }
        Sleep-Safe 120
        if (-not (Test-ForegroundBelongsToTarget ([long]$state.hwnd) 'gemini')) {
            return @{ ok = $false; target = 'gemini'; mode = 'fallback-paste'; injected = $false; error = 'foreground lost before paste; aborted to protect user active window' }
        }
        try { [System.Windows.Forms.SendKeys]::SendWait('^v') } catch {
            try {
                [NativeUiaWin32]::keybd_event([byte]0x11, 0, 0, [UIntPtr]::Zero)
                [NativeUiaWin32]::keybd_event([byte]0x56, 0, 0, [UIntPtr]::Zero)
                [NativeUiaWin32]::keybd_event([byte]0x56, 0, 2, [UIntPtr]::Zero)
                [NativeUiaWin32]::keybd_event([byte]0x11, 0, 2, [UIntPtr]::Zero)
            } catch { }
        }
        Sleep-Safe 200
        try { [System.Windows.Forms.SendKeys]::SendWait('{ENTER}') } catch { Send-EnterKey | Out-Null }
        Sleep-Safe 150
        return @{ ok = $true; target = 'gemini'; mode = 'fallback-paste'; injected = $true }
    } catch {
        return @{ ok = $false; target = 'gemini'; mode = 'fallback-paste'; injected = $false; error = $_.Exception.Message }
    } finally {
        try {
            if ($prevFg -ne [IntPtr]::Zero -and [NativeUiaWin32]::IsWindow($prevFg)) { Restore-WindowFocusSafely $prevFg }
        } catch { }
        try {
            if ($clipSaved) {
                if ($null -eq $prevClip) { Set-Clipboard -Value '' } else { Set-Clipboard -Value ([string]$prevClip) }
            }
        } catch { }
    }
}

function Resolve-GeminiMainWindowHandle {
    $procs = Get-Process -Name 'Gemini' -ErrorAction SilentlyContinue
    if ($null -eq $procs -or $procs.Count -eq 0) { return [long]0 }
    $seen = New-Object 'System.Collections.Generic.HashSet[long]'
    $candidates = New-Object System.Collections.ArrayList
    foreach ($p in $procs) {
        try {
            $mh = [long]$p.MainWindowHandle
            if ($mh -ne 0 -and $seen.Add($mh)) { [void]$candidates.Add($mh) }
        } catch { }
        try {
            $eh = [NativeUiaWin32]::FindTopWindowByPidAndClass([uint32]$p.Id, 'Chrome_WidgetWin_1', 'Gemini')
            if ($eh -ne 0 -and $seen.Add([long]$eh)) { [void]$candidates.Add([long]$eh) }
        } catch { }
        try {
            $rootEl = Get-RootElement
            if ($null -ne $rootEl) {
                $condPid = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ProcessIdProperty, [int]$p.Id)
                $wins = $rootEl.FindAll([System.Windows.Automation.TreeScope]::Children, $condPid)
                foreach ($w in $wins) {
                    try {
                        $wh = [long]$w.Current.NativeWindowHandle
                        if ($wh -ne 0 -and $seen.Add($wh)) { [void]$candidates.Add($wh) }
                    } catch { }
                }
            }
        } catch { }
    }
    $bestHwnd = [long]0
    $bestScore = [double]-1
    foreach ($ch in $candidates) {
        try {
            $ptr = [IntPtr]$ch
            if (-not [NativeUiaWin32]::IsWindow($ptr)) { continue }
            $sb = New-Object System.Text.StringBuilder 256
            [void][NativeUiaWin32]::GetWindowText($ptr, $sb, 256)
            $title = $sb.ToString().Trim()
            $isIconic = $false
            try { $isIconic = [NativeUiaWin32]::IsIconic($ptr) } catch { $isIconic = $false }
            $rect = New-Object NativeUiaWin32+RECT
            $rectOk = [NativeUiaWin32]::GetWindowRect($ptr, [ref]$rect)
            $w = if ($rectOk) { $rect.Right - $rect.Left } else { 0 }
            $h = if ($rectOk) { $rect.Bottom - $rect.Top } else { 0 }
            # 必须排除标题为 Google Gemini 的 540x500 迷你小窗
            if ($title -eq 'Google Gemini' -and $w -gt 0 -and $h -gt 0 -and $w -le 600 -and $h -le 560) {
                continue
            }
            if (-not $isIconic -and ($w -le 50 -or $h -le 50)) { continue }
            $vis = $false
            try { $vis = [NativeUiaWin32]::IsWindowVisible($ptr) } catch { $vis = $false }
            $area = if ($isIconic) { 600000.0 } else { [double]$w * [double]$h }
            $bonus = if ($vis -and -not $isIconic) { 100000000.0 } else { 0.0 }
            $score = $area + $bonus
            if ($score -gt $bestScore) {
                $bestScore = $score
                $bestHwnd = [long]$ch
            }
        } catch { }
    }
    return $bestHwnd
}

function Invoke-GeminiDownloadMedia {
    $hwnd = Resolve-GeminiMainWindowHandle
    if ($hwnd -eq 0) {
        return @{ ok = $false; clicked = $false; buttonName = ''; error = 'gemini main window not found' }
    }
    $winRect = New-Object NativeUiaWin32+RECT
    $rectOk = $false
    try { $rectOk = [NativeUiaWin32]::GetWindowRect([IntPtr]$hwnd, [ref]$winRect) } catch { $rectOk = $false }
    $winW = if ($rectOk) { $winRect.Right - $winRect.Left } else { 0 }
    $root = Get-UiaRootForHwnd $hwnd
    if ($null -eq $root) {
        return @{ ok = $false; clicked = $false; buttonName = ''; error = 'gemini uia root unavailable' }
    }
    $downloadRegex = '下载原尺寸|下载图片|下载视频|下载|Download full size|Download image|Download video|Download'
    $excludeRegex = '更多选项|固定|重命名|删除|历史|对话|发起新对话|New chat|Recent|Pinned'
    $btns = Find-ElementsByRegex $root 'Button' $downloadRegex
    $matched = New-Object System.Collections.ArrayList
    foreach ($b in $btns) {
        try {
            $nm = [string]$b.Current.Name
            if ([string]::IsNullOrWhiteSpace($nm)) { continue }
            if ($nm.Length -gt 48) { continue }
            if ($nm -match $excludeRegex) { continue }
            $r = Get-ElementRect $b
            if (-not (Is-VisibleRect $r)) { continue }
            # 排除左侧边栏历史标题区域
            if ($rectOk -and $winW -ge 800 -and ($r.Right - $winRect.Left) -lt 310) { continue }
            [void]$matched.Add($b)
        } catch { }
    }
    if ($matched.Count -eq 0) {
        return @{ ok = $true; clicked = $false; buttonName = ''; error = 'no download button found' }
    }
    $targetBtn = $matched[$matched.Count - 1]
    $btnName = ''
    try { $btnName = [string]$targetBtn.Current.Name } catch { $btnName = '' }
    $invoked = Invoke-Pattern $targetBtn
    if (-not $invoked) {
        return @{ ok = $false; clicked = $false; buttonName = $btnName; error = 'InvokePattern.Invoke failed' }
    }
    return @{ ok = $true; clicked = $true; buttonName = $btnName; error = '' }
}

function Invoke-WakeWindow([string]$targetName) {
    $prevFg = [IntPtr]::Zero
    try { $prevFg = [NativeUiaWin32]::GetForegroundWindow() } catch { $prevFg = [IntPtr]::Zero }
    $hwnd = [long]0
    $waitMs = 250
    if ($targetName -eq 'muse') {
        try {
            $mState = Get-MuseState
            $hwnd = [long]$mState.hwnd
            $hostHwnd = [long]$mState.hostHwnd

            # If hidden (including Hatch alpha=0 or Muse.Root 1000x681 host hidden), minimized, or no input:
            # trigger the official shell:AppsFolder activation so WinUI3 OnActivated unhides host & makes Hatch opaque.
            if ([bool]$mState.hidden -or [bool]$mState.minimized -or (-not [bool]$mState.inputFound) -or $hwnd -eq 0) {
                try {
                    Start-Process -FilePath 'explorer.exe' -ArgumentList 'shell:AppsFolder\Facebook.Muse_8xx8rvfyw5nnt!App' -ErrorAction SilentlyContinue | Out-Null
                } catch { }
                $pollDeadline = [DateTime]::UtcNow.AddSeconds(8)
                $triedOpenChat = $false
                while ([DateTime]::UtcNow -lt $pollDeadline) {
                    Sleep-Safe 250
                    $mState = Get-MuseState
                    if ([long]$mState.hwnd -ne 0) { $hwnd = [long]$mState.hwnd }
                    if ([long]$mState.hostHwnd -ne 0) { $hostHwnd = [long]$mState.hostHwnd }
                    if ($hostHwnd -ne 0 -and (Test-WindowMinimized $hostHwnd)) {
                        try { [void][NativeUiaWin32]::ShowWindowAsync([IntPtr]$hostHwnd, 9) } catch { }
                    }
                    if ($hwnd -ne 0 -and (-not [bool]$mState.hidden) -and (-not [bool]$mState.inputFound) -and (-not $triedOpenChat) -and $null -ne $mState.root) {
                        $openChatBtn = Find-ActionButton $mState.root '打开并排聊天|打开聊天|聊天 打开聊天|Open side-by-side chat|Open chat|^聊天$' '档案馆|记录'
                        if ($null -ne $openChatBtn) {
                            [void](Invoke-Pattern $openChatBtn)
                            $triedOpenChat = $true
                        }
                    }
                    if ((-not [bool]$mState.hidden) -and [bool]$mState.inputFound) {
                        Sleep-Safe 300
                        break
                    }
                }
            }
            if ([long]$mState.hwnd -ne 0) { $hwnd = [long]$mState.hwnd }
            if ([long]$mState.hostHwnd -ne 0) { $hostHwnd = [long]$mState.hostHwnd }
            $isHidden = [bool]$mState.hidden
            $isReady = ((-not $isHidden) -and [bool]$mState.inputFound)
            if ($hwnd -eq 0) {
                return @{ ok = $false; target = 'muse'; woke = $false; hwnd = 0; hostHwnd = $hostHwnd; hidden = $true; inputFound = $false; uiaActive = $false; error = 'window not found' }
            }
            return @{
                ok = $isReady; target = 'muse'; woke = $true; hwnd = [long]$hwnd; hostHwnd = [long]$hostHwnd;
                hidden = $isHidden; inputFound = [bool]$mState.inputFound; uiaActive = $isReady
            }
        } catch {
            return @{ ok = $false; target = 'muse'; woke = $false; hwnd = [long]$hwnd; hostHwnd = [long]0; hidden = $true; inputFound = $false; uiaActive = $false; error = $_.Exception.Message }
        } finally {
            try {
                if ($prevFg -ne [IntPtr]::Zero -and $prevFg -ne [IntPtr]$hwnd -and [NativeUiaWin32]::IsWindow($prevFg)) {
                    Restore-WindowFocusSafely $prevFg
                }
            } catch { }
        }
    } elseif ($targetName -eq 'gemini') {
        $hwnd = Resolve-GeminiMainWindowHandle
        if ($hwnd -eq 0) {
            return @{ ok = $false; target = 'gemini'; woke = $false; hwnd = 0; inputFound = $false; uiaActive = $false; error = 'window not found' }
        }
        try {
            $ptr = [IntPtr]$hwnd
            if ([NativeUiaWin32]::IsIconic($ptr)) {
                [void][NativeUiaWin32]::ShowWindowAsync($ptr, 9) # SW_RESTORE
                Sleep-Safe 150
            }
            try { [void][NativeUiaWin32]::ShowWindowAsync($ptr, 5) } catch { } # SW_SHOW
            try { [void][NativeUiaWin32]::BringWindowToTop($ptr) } catch { }
            Invoke-ForceForeground $ptr
            if (-not (Test-ForegroundBelongsToTarget $hwnd 'gemini')) {
                [void](Focus-TargetWindowSafely $hwnd 2 'gemini')
            }
            $pollDeadline = [DateTime]::UtcNow.AddSeconds(5)
            $gState = Get-GeminiState
            while ((-not [bool]$gState.inputFound) -and ([DateTime]::UtcNow -lt $pollDeadline)) {
                Sleep-Safe 250
                $gState = Get-GeminiState
            }
            if ($gState.hwnd -ne 0) { $hwnd = [long]$gState.hwnd }
            return @{
                ok = $true; target = 'gemini'; woke = $true; hwnd = [long]$hwnd;
                inputFound = [bool]$gState.inputFound; uiaActive = [bool]$gState.inputFound
            }
        } catch {
            return @{ ok = $false; target = 'gemini'; woke = $false; hwnd = [long]$hwnd; inputFound = $false; uiaActive = $false; error = $_.Exception.Message }
        } finally {
            try {
                if ($prevFg -ne [IntPtr]::Zero -and $prevFg -ne [IntPtr]$hwnd -and [NativeUiaWin32]::IsWindow($prevFg)) {
                    Restore-WindowFocusSafely $prevFg
                }
            } catch { }
        }
    } else {
        return @{ ok = $false; target = $targetName; woke = $false; hwnd = 0; error = ('unknown target: ' + $targetName) }
    }

    if ($hwnd -eq 0) {
        return @{ ok = $false; target = $targetName; woke = $false; hwnd = 0; error = 'window not found' }
    }

    try {
        $ptr = [IntPtr]$hwnd
        if ([NativeUiaWin32]::IsIconic($ptr)) {
            [void][NativeUiaWin32]::ShowWindowAsync($ptr, 9) # SW_RESTORE
            Sleep-Safe 150
        }
        Invoke-ForceForeground $ptr
        Sleep-Safe $waitMs
        return @{ ok = $true; target = $targetName; woke = $true; hwnd = $hwnd }
    } catch {
        return @{ ok = $false; target = $targetName; woke = $false; hwnd = $hwnd; error = $_.Exception.Message }
    } finally {
        try {
            if ($prevFg -ne [IntPtr]::Zero -and $prevFg -ne [IntPtr]$hwnd -and [NativeUiaWin32]::IsWindow($prevFg)) {
                Restore-WindowFocusSafely $prevFg
            }
        } catch { }
    }
}

# ---------- 入口 ----------
try {
    $Action = ([string]$Action).ToLowerInvariant()
    $Target = ([string]$Target).ToLowerInvariant()

    if ($Action -eq 'status') {
        if ($Target -eq 'muse') {
            Emit (Get-MuseStatus)
        } elseif ($Target -eq 'gemini') {
            Emit (Get-GeminiStatus)
        } else {
            Emit @{ ok = $false; target = $Target; running = $false; hwnd = 0; minimized = $false; uiaActive = $false; mode = 'unavailable'; generating = $false; inputFound = $false; error = ('unknown target: ' + $Target) }
        }
    } elseif ($Action -eq 'wake') {
        Emit (Invoke-WakeWindow $Target)
    } elseif ($Action -eq 'download_media') {
        if ($Target -eq 'gemini') {
            Emit (Invoke-GeminiDownloadMedia)
        } else {
            Emit @{ ok = $false; clicked = $false; buttonName = ''; error = ('download_media not supported for target: ' + $Target) }
        }
    } elseif ($Action -eq 'inject') {
        if ($Target -eq 'muse') {
            Emit (Invoke-MuseInjection)
        } elseif ($Target -eq 'gemini') {
            Emit (Invoke-GeminiInjection)
        } else {
            Emit @{ ok = $false; target = $Target; mode = 'unavailable'; injected = $false; error = ('unknown target: ' + $Target) }
        }
    } else {
        Emit @{ ok = $false; target = $Target; mode = 'unavailable'; error = ('unknown action: ' + $Action) }
    }
} catch {
    Emit @{ ok = $false; target = $Target; mode = 'unavailable'; error = ('fatal: ' + $_.Exception.Message) }
}
