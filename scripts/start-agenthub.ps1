[CmdletBinding()]
param()

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'
$repoRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$localAppData = [Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)
$logDirectory = Join-Path $localAppData 'AgentHubMesh\logs'
New-Item -ItemType Directory -Force -Path $logDirectory | Out-Null

$nodeCommand = Get-Command node -ErrorAction SilentlyContinue
if ($null -eq $nodeCommand) {
    throw 'Node.js is required but was not found on PATH.'
}
$nodeExe = $nodeCommand.Source
if ([string]::IsNullOrWhiteSpace($nodeExe)) {
    $nodeExe = $nodeCommand.Path
}

$nodeVersion = (& $nodeExe --version 2>&1 | Select-Object -First 1)
if ($LASTEXITCODE -ne 0) {
    throw 'Node.js was found but could not be started.'
}
Write-Host "Node.js $nodeVersion detected."

function Ensure-NodeModules {
    param([string]$ServiceDirectory)

    $packageJson = Join-Path $ServiceDirectory 'package.json'
    if (-not (Test-Path -LiteralPath $packageJson)) {
        return
    }
    if (Test-Path -LiteralPath (Join-Path $ServiceDirectory 'node_modules')) {
        return
    }

    $npmCommand = Get-Command npm.cmd -ErrorAction SilentlyContinue
    if ($null -eq $npmCommand) {
        throw "npm.cmd was not found; cannot install dependencies in $ServiceDirectory."
    }

    Write-Host "Installing Node.js dependencies in $ServiceDirectory..."
    Push-Location -LiteralPath $ServiceDirectory
    try {
        & $npmCommand.Source install --no-audit --no-fund
        if ($LASTEXITCODE -ne 0) {
            throw "npm install failed in $ServiceDirectory."
        }
    }
    finally {
        Pop-Location
    }
}

function Test-LocalPort {
    param([int]$Port)

    $client = $null
    try {
        $client = New-Object System.Net.Sockets.TcpClient
        $connect = $client.BeginConnect('127.0.0.1', $Port, $null, $null)
        if (-not $connect.AsyncWaitHandle.WaitOne(250)) {
            return $false
        }
        $client.EndConnect($connect)
        return $true
    }
    catch {
        return $false
    }
    finally {
        if ($null -ne $client) {
            $client.Close()
        }
    }
}

function Ensure-LoopbackNoProxy {
    foreach ($varName in @('NO_PROXY', 'no_proxy')) {
        $raw = [Environment]::GetEnvironmentVariable($varName, 'Process')
        $items = @()
        if (-not [string]::IsNullOrWhiteSpace($raw)) {
            $items = @($raw.Split(',') | ForEach-Object { $_.Trim() } | Where-Object { $_ -ne '' })
        }
        foreach ($hostName in @('127.0.0.1', 'localhost', '::1')) {
            if ($items -notcontains $hostName) {
                $items += $hostName
            }
        }
        [Environment]::SetEnvironmentVariable($varName, ($items -join ','), 'Process')
    }
}

Ensure-LoopbackNoProxy

function Start-NodeService {
    param(
        [string]$Name,
        [string]$WorkingDirectory,
        [string]$ScriptName,
        [int]$Port,
        [switch]$ClearProxy
    )

    if (Test-LocalPort -Port $Port) {
        Write-Host "$Name is already listening on port $Port."
        return
    }

    $scriptPath = Join-Path $WorkingDirectory $ScriptName
    if (-not (Test-Path -LiteralPath $scriptPath)) {
        Write-Warning "$Name script not found: $scriptPath"
        return
    }

    $stdoutPath = Join-Path $logDirectory ("{0}.out.log" -f $Name)
    $stderrPath = Join-Path $logDirectory ("{0}.err.log" -f $Name)
    $proxyKeys = @('HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'ALL_PROXY', 'all_proxy', 'NODE_USE_ENV_PROXY')
    $savedProxy = @{}
    if ($ClearProxy) {
        foreach ($k in $proxyKeys) {
            $savedProxy[$k] = [Environment]::GetEnvironmentVariable($k, 'Process')
            [Environment]::SetEnvironmentVariable($k, $null, 'Process')
        }
        [Environment]::SetEnvironmentVariable('NODE_USE_ENV_PROXY', '0', 'Process')
    }
    try {
        $process = Start-Process `
            -FilePath $nodeExe `
            -ArgumentList @($ScriptName) `
            -WorkingDirectory $WorkingDirectory `
            -WindowStyle Hidden `
            -RedirectStandardOutput $stdoutPath `
            -RedirectStandardError $stderrPath `
            -PassThru
        Start-Sleep -Milliseconds 300
        if ($process.HasExited) {
            Write-Warning "$Name exited with code $($process.ExitCode). See $stderrPath"
        }
        else {
            Write-Host "$Name started on port $Port (PID $($process.Id))."
        }
    }
    catch {
        Write-Warning "Could not start ${Name}: $($_.Exception.Message)"
    }
    finally {
        if ($ClearProxy) {
            foreach ($k in $proxyKeys) {
                [Environment]::SetEnvironmentVariable($k, $savedProxy[$k], 'Process')
            }
        }
    }
}

$geminiBridgeDirectory = Join-Path $repoRoot 'services\gemini-web-bridge'
$museGuardDirectory = Join-Path $repoRoot 'services\muse-quota-guard'
Ensure-NodeModules -ServiceDirectory $geminiBridgeDirectory
Ensure-NodeModules -ServiceDirectory $museGuardDirectory

Start-NodeService `
    -Name 'hub' `
    -WorkingDirectory (Join-Path $repoRoot 'hub') `
    -ScriptName 'server.mjs' `
    -Port 47880
Start-NodeService `
    -Name 'gemini-bridge' `
    -WorkingDirectory $geminiBridgeDirectory `
    -ScriptName 'bridge-daemon.mjs' `
    -Port 8085 `
    -ClearProxy
Start-NodeService `
    -Name 'muse-guard' `
    -WorkingDirectory $museGuardDirectory `
    -ScriptName 'guard-proxy.mjs' `
    -Port 47822 `
    -ClearProxy

if (-not (Test-LocalPort -Port 8787)) {
    $gbTask = Get-ScheduledTask -TaskName 'LAGK-Task-Gateway' -ErrorAction SilentlyContinue
    if ($null -ne $gbTask) {
        try {
            Start-ScheduledTask -TaskName 'LAGK-Task-Gateway' -ErrorAction SilentlyContinue
            Write-Host 'Started GemBridge scheduled task (LAGK-Task-Gateway).'
        }
        catch {
        }
        for ($i = 0; $i -lt 6; $i++) {
            Start-Sleep -Milliseconds 250
            if (Test-LocalPort -Port 8787) { break }
        }
    }
    if (-not (Test-LocalPort -Port 8787)) {
        $gbExePath = $null
        $gbCmd = Get-Command gembridge -ErrorAction SilentlyContinue
        if ($null -ne $gbCmd) {
            $gbExePath = $gbCmd.Source
        }
        else {
            foreach ($cand in @(
                (Join-Path $env:USERPROFILE '.local\bin\gembridge.exe'),
                (Join-Path $env:APPDATA 'npm\gembridge.cmd')
            )) {
                if (Test-Path -LiteralPath $cand) {
                    $gbExePath = $cand
                    break
                }
            }
        }
        if (-not [string]::IsNullOrWhiteSpace($gbExePath)) {
            try {
                Start-Process -FilePath $gbExePath -ArgumentList @('restart') -WindowStyle Hidden
                Write-Host 'Starting GemBridge on port 8787 via CLI fallback...'
            }
            catch {
            }
        }
    }
}

$hubServer = Join-Path $repoRoot 'hub\server.mjs'
if (Test-Path -LiteralPath $hubServer) {
    $deadline = (Get-Date).AddSeconds(6)
    $healthy = $false
    while ((Get-Date) -lt $deadline) {
        try {
            $response = Invoke-WebRequest `
                -UseBasicParsing `
                -Uri 'http://127.0.0.1:47880/api/health' `
                -TimeoutSec 1
            if ($response.StatusCode -ge 200 -and $response.StatusCode -lt 400) {
                $healthy = $true
                break
            }
        }
        catch {
        }
        Start-Sleep -Milliseconds 250
    }
    if (-not $healthy) {
        Write-Warning 'The hub health endpoint did not respond within 6 seconds; launching the shell anyway.'
    }
}
else {
    Write-Warning "Hub server not found: $hubServer"
}

# Keep startup clean: only hidden loopback daemons + single AgentHubShell window.
# Desktop hosts (Happy / Muse4AI / Gemini) are awakened/docked on demand inside the shell
# so they never spam extra taskbar windows on startup.

$shellExe = Join-Path $repoRoot 'shell-win\bin\AgentHubShell.exe'
$webViewLoader = Join-Path $repoRoot 'shell-win\bin\WebView2Loader.dll'
if (-not (Test-Path -LiteralPath $shellExe) -or -not (Test-Path -LiteralPath $webViewLoader)) {
    Write-Host 'Building AgentHubShell.exe...'
    & (Join-Path $repoRoot 'shell-win\build-shell.ps1')
    if ($LASTEXITCODE -ne 0) {
        throw 'AgentHubShell build failed.'
    }
}

Start-Process -FilePath $shellExe -WorkingDirectory (Split-Path $shellExe -Parent)
Write-Host 'AgentHub Mesh shell launched.'
