[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$repoRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$desktop = [Environment]::GetFolderPath([Environment+SpecialFolder]::Desktop)
if ([string]::IsNullOrWhiteSpace($desktop)) {
    throw 'The current user Desktop folder could not be resolved.'
}

$startScript = Join-Path $repoRoot 'scripts\start-agenthub.ps1'
if (-not (Test-Path -LiteralPath $startScript)) {
    throw "Launcher script is missing: $startScript"
}

$powershellExe = Join-Path $PSHOME 'powershell.exe'
if (-not (Test-Path -LiteralPath $powershellExe)) {
    throw "PowerShell executable is missing: $powershellExe"
}

function Quote-ShortcutArgument {
    param([string]$Value)
    return '"' + $Value.Replace('"', '\"') + '"'
}

$shortcutPath = Join-Path $desktop 'AgentHub Mesh.lnk'
$arguments = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File ' `
    + (Quote-ShortcutArgument $startScript)

$shell = New-Object -ComObject WScript.Shell
$shortcut = $null
try {
    $shortcut = $shell.CreateShortcut($shortcutPath)
    $shortcut.TargetPath = $powershellExe
    $shortcut.Arguments = $arguments
    $shortcut.WorkingDirectory = $repoRoot
    $shortcut.WindowStyle = 7
    $shortcut.Description = 'AgentHub Mesh five-engine desktop shell'

    $iconPath = Join-Path $repoRoot 'assets\icon.ico'
    if (Test-Path -LiteralPath $iconPath) {
        $shortcut.IconLocation = "$iconPath,0"
    }
    else {
        $shortcut.IconLocation = "$powershellExe,0"
    }
    $shortcut.Save()
}
finally {
    if ($null -ne $shortcut) {
        [System.Runtime.InteropServices.Marshal]::ReleaseComObject($shortcut) | Out-Null
    }
    [System.Runtime.InteropServices.Marshal]::ReleaseComObject($shell) | Out-Null
}

Write-Host "Desktop shortcut created: $shortcutPath"
