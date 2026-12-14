param(
  [string]$TaskName = "AgentHub-Muse-Quota-Guard"
)

$ErrorActionPreference = "Stop"

$scriptDir = $PSScriptRoot
if (-not $scriptDir) {
  $scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
}
$daemonPath = Join-Path $scriptDir "guard-proxy.mjs"
$vbsPath = Join-Path $scriptDir "launch-silent.vbs"

if (-not (Test-Path -LiteralPath $daemonPath)) {
  throw "guard-proxy.mjs not found at: $daemonPath"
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
  -Description "AgentHub Mesh Muse 95% weekly quota guard (127.0.0.1:47822 -> 127.0.0.1:47821)" `
  -Force | Out-Null

Write-Host "Registered scheduled task '$TaskName' -> wscript.exe `"$vbsPath`" ($nodePath)"
