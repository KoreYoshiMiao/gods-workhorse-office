param(
  [string]$TaskName = "AgentHub-GeminiWeb-Bridge"
)

$ErrorActionPreference = "Stop"

$scriptDir = $PSScriptRoot
if (-not $scriptDir) {
  $scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
}
$daemonPath = Join-Path $scriptDir "bridge-daemon.mjs"
$vbsPath = Join-Path $scriptDir "launch-silent.vbs"

if (-not (Test-Path -LiteralPath $daemonPath)) {
  throw "bridge-daemon.mjs not found at: $daemonPath"
}

$nodeCmd = Get-Command node.exe -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
  $nodeCmd = Get-Command node -ErrorAction SilentlyContinue
}
if (-not $nodeCmd) {
  throw "node.exe not found in PATH"
}
$nodePath = $nodeCmd.Source

$vbsContent = @"
Set shell = CreateObject("WScript.Shell")
shell.CurrentDirectory = "$scriptDir"
shell.Run """$nodePath"" ""$daemonPath""", 0, True
"@
Set-Content -LiteralPath $vbsPath -Value $vbsContent -Encoding ASCII

$action = New-ScheduledTaskAction `
  -Execute "wscript.exe" `
  -Argument "`"$vbsPath`"" `
  -WorkingDirectory $scriptDir

$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME

$settings = New-ScheduledTaskSettingsSet `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -StartWhenAvailable `
  -ExecutionTimeLimit (New-TimeSpan -Days 0) `
  -RestartCount 3 `
  -RestartInterval (New-TimeSpan -Minutes 1) `
  -MultipleInstances IgnoreNew

Register-ScheduledTask `
  -TaskName $TaskName `
  -Action $action `
  -Trigger $trigger `
  -Settings $settings `
  -Description "AgentHub Mesh Gemini Web bridge (WS 127.0.0.1:8085, MCP HTTP 127.0.0.1:8086)" `
  -Force | Out-Null

Write-Host "Registered scheduled task '$TaskName' -> wscript.exe `"$vbsPath`" ($nodePath)"
