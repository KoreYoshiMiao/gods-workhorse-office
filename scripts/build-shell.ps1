[CmdletBinding()]
param(
    [switch]$RefreshWebView2
)

$ErrorActionPreference = 'Stop'
$buildScript = Join-Path $PSScriptRoot '..\shell-win\build-shell.ps1'
if (-not (Test-Path -LiteralPath $buildScript)) {
    Write-Host "Shell build script is missing: $buildScript" -ForegroundColor Red
    exit 1
}

try {
    & $buildScript -RefreshWebView2:$RefreshWebView2
    if (-not $?) {
        exit 1
    }
}
catch {
    Write-Host $_.Exception.Message -ForegroundColor Red
    exit 1
}

exit 0
