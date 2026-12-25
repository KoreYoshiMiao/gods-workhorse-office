<#
.SYNOPSIS
    Pre-push privacy & artifact scanner for agenthub-mesh.
.DESCRIPTION
    Scans repository files for hardcoded Windows user paths, API keys, JWTs,
    private Tailscale domains / CGNAT IPs, forbidden binaries/logs/backups,
    and optional custom personal patterns. Exits with code 1 if any match is found.
#>
[CmdletBinding()]
param(
    [string]$RepoRoot = "",
    [string[]]$ExtraPatterns = @(),
    [switch]$IncludeHandoff
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

if ([string]::IsNullOrWhiteSpace($RepoRoot)) {
    $RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
}

$excludedDirSegments = @(
    ".git",
    "node_modules",
    "__pycache__",
    "profiles",
    "pictures",
    "shell-win\bin",
    "shell-win\packages",
    "shell-electron\dist",
    "shell-electron\out",
    "shell-electron\release",
    "shell-electron\.cache",
    "shell-electron\embedded",
    "hub\data"
)

$forbiddenExtensions = @(".log", ".asar", ".sqlite", ".sqlite3", ".db", ".zip", ".exe", ".msi", ".pyc", ".dmg")
$forbiddenNameRegex = '\.bak($|[-_.])'

$binarySkipExtensions = @(
    ".png", ".ico", ".jpg", ".jpeg", ".webp", ".gif", ".woff", ".woff2", ".ttf", ".eot", ".dll", ".nupkg"
)

$placeholderUsers = @(
    "<username>", "<user>", "yourname", "your_name", "username", "example", "demo", "user", "{{user_name}}"
)

$rules = @(
    @{
        Name    = "Hardcoded Windows user path"
        Pattern = '(?i)\b[A-Z]:\\Users\\([A-Za-z0-9._<>\{\}-]+)'
        Check   = {
            param($m, $rel, $line)
            if ($rel -eq "scripts/scan-privacy.ps1" -or $rel -eq "scripts/scan-privacy.sh" -or $rel -eq "hub/lib/plugins.mjs") { return $false }
            $userSeg = $m.Groups[1].Value.ToLowerInvariant()
            if ($placeholderUsers -contains $userSeg) { return $false }
            if ($userSeg.StartsWith("<") -or $userSeg.StartsWith("{")) { return $false }
            return $true
        }
    },
    @{
        Name    = "Hardcoded macOS user path"
        Pattern = '/Users/([A-Za-z0-9._<>\{\}-]+)'
        Check   = {
            param($m, $rel, $line)
            if ($rel -eq "scripts/scan-privacy.ps1" -or $rel -eq "scripts/scan-privacy.sh" -or $rel -eq "hub/lib/plugins.mjs") { return $false }
            $userSeg = $m.Groups[1].Value.ToLowerInvariant()
            if ($placeholderUsers -contains $userSeg -or $userSeg -eq "shared" -or $userSeg -eq "runner") { return $false }
            if ($userSeg.StartsWith("<") -or $userSeg.StartsWith("{")) { return $false }
            return $true
        }
    },
    @{
        Name    = "Legacy private workspace path"
        Pattern = '(?i)\bD:\\(AgentHub|digital-brain)\b'
        Check   = {
            param($m, $rel, $line)
            if ($rel -eq "scripts/scan-privacy.ps1" -or $rel -eq "hub/lib/plugins.mjs") { return $false }
            return $true
        }
    },
    @{
        Name    = "Potential API key / token"
        Pattern = '(sk-[A-Za-z0-9]{16,}|AIza[A-Za-z0-9_-]{20,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|eyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,})'
        Check   = {
            param($m, $rel, $line)
            if ($rel -eq "scripts/scan-privacy.ps1") { return $false }
            return $true
        }
    },
    @{
        Name    = "Private Tailscale domain"
        Pattern = '(?i)[A-Za-z0-9-]+\.ts\.net\b'
        Check   = {
            param($m, $rel, $line)
            if ($rel -eq "scripts/scan-privacy.ps1") { return $false }
            return $true
        }
    },
    @{
        Name    = "Tailscale / CGNAT IP"
        Pattern = '\b100\.(6[4-9]|[7-9]\d|1[0-1]\d|12[0-7])\.\d{1,3}\.\d{1,3}\b'
        Check   = {
            param($m, $rel, $line)
            if ($rel -eq "scripts/scan-privacy.ps1") { return $false }
            return $true
        }
    }
)

foreach ($pat in $ExtraPatterns) {
    if (-not [string]::IsNullOrWhiteSpace($pat)) {
        $escaped = $pat
        $rules += @{
            Name    = "Custom banned pattern ($escaped)"
            Pattern = $escaped
            Check   = {
                param($m, $rel, $line)
                return ($rel -ne "scripts/scan-privacy.ps1")
            }
        }
    }
}

function Test-ExcludedPath([string]$relPath) {
    $norm = $relPath.Replace("/", "\")
    foreach ($seg in $excludedDirSegments) {
        if ($norm.Equals($seg, [System.StringComparison]::OrdinalIgnoreCase) -or
            $norm.StartsWith($seg + "\", [System.StringComparison]::OrdinalIgnoreCase) -or
            $norm.IndexOf("\" + $seg + "\", [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
            return $true
        }
    }
    return $false
}

$findings = New-Object System.Collections.Generic.List[object]
$scannedFiles = 0

Get-ChildItem -Path $RepoRoot -Recurse -File -Force | ForEach-Object {
    $full = $_.FullName
    $relWin = $full.Substring($RepoRoot.Length).TrimStart("\", "/")
    if (Test-ExcludedPath $relWin) { return }

    $rel = $relWin.Replace("\", "/")
    if ($rel -eq "scripts/run-hub-hidden.vbs") { return }
    if (-not $IncludeHandoff -and $rel -eq "HANDOFF_NEXT_SESSION.md") {
        $findings.Add([PSCustomObject]@{
            File = $rel
            Line = 1
            Rule = "Temporary handoff file must be removed before public push"
            Snippet = "HANDOFF_NEXT_SESSION.md"
        })
        return
    }

    $ext = $_.Extension.ToLowerInvariant()
    if ($forbiddenExtensions -contains $ext -or $_.Name -match $forbiddenNameRegex) {
        $findings.Add([PSCustomObject]@{
            File = $rel
            Line = 1
            Rule = "Forbidden artifact/binary/backup file"
            Snippet = $_.Name
        })
        return
    }

    if ($binarySkipExtensions -contains $ext) { return }

    $scannedFiles += 1
    $lines = Get-Content -LiteralPath $full -Encoding UTF8 -ErrorAction SilentlyContinue
    if ($null -eq $lines) { return }

    $lineNo = 0
    foreach ($line in $lines) {
        $lineNo += 1
        foreach ($rule in $rules) {
            $matches = [regex]::Matches($line, $rule.Pattern)
            foreach ($m in $matches) {
                if (& $rule.Check $m $rel $line) {
                    $preview = $line.Trim()
                    if ($preview.Length -gt 120) { $preview = $preview.Substring(0, 120) + "..." }
                    $findings.Add([PSCustomObject]@{
                        File    = $rel
                        Line    = $lineNo
                        Rule    = $rule.Name
                        Snippet = $preview
                    })
                }
            }
        }
    }
}

Write-Host "[scan-privacy] Scanned $scannedFiles files in $RepoRoot"
if ($findings.Count -eq 0) {
    Write-Host "[scan-privacy] PASS: 0 privacy leaks or forbidden artifacts found." -ForegroundColor Green
    exit 0
}

Write-Host "[scan-privacy] FAIL: $($findings.Count) issue(s) found:" -ForegroundColor Red
foreach ($f in $findings) {
    Write-Host ("  {0}:{1} [{2}] {3}" -f $f.File, $f.Line, $f.Rule, $f.Snippet) -ForegroundColor Yellow
}
exit 1
