#requires -Version 5.1
<#
  register-hub-autostart.ps1 - 为当前用户注册 / 注销 AgentHubMeshHub 登录自启计划任务

  用法：
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\register-hub-autostart.ps1 -Action status
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\register-hub-autostart.ps1 -Action register
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\register-hub-autostart.ps1 -Action unregister

  约定：
    - 兼容 Windows PowerShell 5.1；
    - 计划任务名：AgentHubMeshHub（当前用户登录时触发，静默无黑框）；
    - 启动器为 scripts\run-hub-hidden.vbs（wscript 无窗口拉起 hub），找不到 wscript 时回退
      powershell.exe -WindowStyle Hidden；
    - 不触碰任何端口或其它服务。
#>
param(
    [ValidateSet('register', 'unregister', 'status')]
    [string]$Action = 'status'
)

$ErrorActionPreference = 'Stop'
try {
    [Console]::OutputEncoding = New-Object System.Text.Encoding([System.Text.Encoding]::UTF8.CodePage)
} catch {
    try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }
}

$TaskName = 'AgentHubMeshHub'
$RepoRoot = Split-Path -Parent $PSScriptRoot
$ScriptsDir = Join-Path $RepoRoot 'scripts'
$HubServer = Join-Path $RepoRoot 'hub\server.mjs'
$LogDir = Join-Path $env:LOCALAPPDATA 'AgentHubMesh'
$LogFile = Join-Path $LogDir 'hub-autostart.log'
$HiddenLauncher = Join-Path $LogDir 'run-hub-hidden.vbs'
$NodeExe = 'node'

function Write-JsonOut([hashtable]$obj) {
    Write-Output ($obj | ConvertTo-Json -Depth 6 -Compress)
}

function Ensure-HiddenLauncher {
    # 生成极简静默启动脚本 run-hub-hidden.vbs：wscript 以 0 窗口方式拉起 node hub\server.mjs。
    $nodeExe = 'node'
    try {
        $cmd = Get-Command 'node.exe' -ErrorAction SilentlyContinue
        if ($null -ne $cmd -and $cmd.Source) { $nodeExe = [string]$cmd.Source }
    } catch { }
    $launchCmd = '"' + $nodeExe + '" "' + $HubServer + '"'
    $esc = { param([string]$s) return $s.Replace('"', '""') }
    $vbs = New-Object System.Collections.ArrayList
    [void]$vbs.Add('Option Explicit')
    [void]$vbs.Add('Dim fso, shell, logDir, launchCmd')
    [void]$vbs.Add('Set fso = CreateObject("Scripting.FileSystemObject")')
    [void]$vbs.Add('logDir = "' + (& $esc $LogDir) + '"')
    [void]$vbs.Add('If Not fso.FolderExists(logDir) Then fso.CreateFolder logDir')
    [void]$vbs.Add('Set shell = CreateObject("WScript.Shell")')
    [void]$vbs.Add('shell.CurrentDirectory = "' + (& $esc $RepoRoot) + '"')
    [void]$vbs.Add('launchCmd = "' + (& $esc $launchCmd) + '"')
    [void]$vbs.Add('On Error Resume Next')
    [void]$vbs.Add('shell.Run launchCmd, 0, False')
    $vbsText = (($vbs.ToArray()) -join "`r`n") + "`r`n"
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($HiddenLauncher, $vbsText, $utf8NoBom)
}

function New-HubAction {
    $wscript = Get-Command 'wscript.exe' -ErrorAction SilentlyContinue
    if ($null -ne $wscript) {
        $exec = $wscript.Source
        $arg = '"' + $HiddenLauncher + '"'
    } else {
        $ps = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
        $exec = $ps
        $arg = '-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $HiddenLauncher + '"'
    }
    return New-ScheduledTaskAction -Execute $exec -Argument $arg -WorkingDirectory $RepoRoot
}

function New-HubTriggers {
    $user = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
    $logon = New-ScheduledTaskTrigger -AtLogOn -User $user
    return @($logon)
}

function New-HubSettings {
    return New-ScheduledTaskSettingsSet `
        -AllowStartIfOnBatteries `
        -DontStopIfGoingOnBatteries `
        -StartWhenAvailable `
        -RestartCount 3 `
        -RestartInterval (New-TimeSpan -Minutes 1) `
        -ExecutionTimeLimit (New-TimeSpan -Hours 0) `
        -MultipleInstances IgnoreNew `
        -Hidden
}

function Get-HubTask {
    return Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
}

function Show-Status {
    $task = Get-HubTask
    if ($null -eq $task) {
        Write-JsonOut @{
            ok         = $true
            action     = 'status'
            taskName   = $TaskName
            registered = $false
            state      = 'Missing'
            lastRunTime = $null
            lastTaskResult = $null
            nextRunTime = $null
        }
        return
    }
    $info = $null
    try { $info = Get-ScheduledTaskInfo -TaskName $TaskName -ErrorAction SilentlyContinue } catch { }
    Write-JsonOut @{
        ok         = $true
        action     = 'status'
        taskName   = $TaskName
        registered = $true
        state      = [string]$task.State
        lastRunTime = $(if ($null -ne $info -and $info.LastRunTime) { $info.LastRunTime.ToString('o') } else { $null })
        lastTaskResult = $(if ($null -ne $info) { [int]$info.LastTaskResult } else { $null })
        nextRunTime = $(if ($null -ne $info -and $info.NextRunTime) { $info.NextRunTime.ToString('o') } else { $null })
        launcher   = $HiddenLauncher
    }
}

try {
    switch ($Action) {
        'status' {
            Show-Status
        }
        'register' {
            if (-not (Test-Path -LiteralPath $HubServer)) {
                Write-JsonOut @{ ok = $false; action = 'register'; taskName = $TaskName; registered = $false; error = ('hub server not found: ' + $HubServer) }
                exit 1
            }
            if (-not (Test-Path -LiteralPath $LogDir)) {
                try { [void](New-Item -ItemType Directory -Path $LogDir -Force) } catch { }
            }
            Ensure-HiddenLauncher

            $user = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
            $actionObj = New-HubAction
            $triggers = New-HubTriggers
            $settings = New-HubSettings
            $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited

            $existing = Get-HubTask
            if ($null -ne $existing) {
                try { Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue } catch { }
            }

            $task = New-ScheduledTask -Action $actionObj -Trigger $triggers -Settings $settings -Principal $principal -Description 'AgentHub Mesh Hub (静默登录自启)'
            Register-ScheduledTask -TaskName $TaskName -InputObject $task -Force | Out-Null

            Write-JsonOut @{
                ok         = $true
                action     = 'register'
                taskName   = $TaskName
                registered = $true
                launcher   = $HiddenLauncher
                user       = $user
                hub        = $HubServer
                logFile    = $LogFile
            }
        }
        'unregister' {
            $existing = Get-HubTask
            if ($null -eq $existing) {
                Write-JsonOut @{ ok = $true; action = 'unregister'; taskName = $TaskName; removed = $false; note = 'task not registered' }
            } else {
                Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction Stop
                Write-JsonOut @{ ok = $true; action = 'unregister'; taskName = $TaskName; removed = $true }
            }
        }
    }
} catch {
    Write-JsonOut @{ ok = $false; action = $Action; taskName = $TaskName; error = $_.Exception.Message }
    exit 1
}
