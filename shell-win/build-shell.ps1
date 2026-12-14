[CmdletBinding()]
param(
    [switch]$RefreshWebView2
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$startedAt = Get-Date

$shellRoot = $PSScriptRoot
$repoRoot = [System.IO.Path]::GetFullPath((Join-Path $shellRoot '..'))
$binDirectory = Join-Path $shellRoot 'bin'
$packageDirectory = Join-Path $shellRoot 'packages'
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$frameworkDirectory = Split-Path $compiler -Parent
$outputExe = Join-Path $binDirectory 'AgentHubShell.exe'
$configPath = Join-Path $binDirectory 'AgentHubShell.exe.config'
$manifestPath = Join-Path $shellRoot 'app.manifest'
$iconPath = Join-Path $repoRoot 'assets\icon.ico'

if (-not (Test-Path -LiteralPath $compiler)) {
    throw "The built-in .NET Framework x64 compiler was not found at $compiler."
}
if (-not (Test-Path -LiteralPath $manifestPath)) {
    throw "The application manifest is missing: $manifestPath"
}

New-Item -ItemType Directory -Force -Path $binDirectory, $packageDirectory | Out-Null

function Get-CachedWebView2Package {
    param([string]$Directory)

    $versioned = @(
        Get-ChildItem -LiteralPath $Directory -Filter 'Microsoft.Web.WebView2.*.nupkg' -File |
            Where-Object { $_.Name -match '^Microsoft\.Web\.WebView2\.\d+\.\d+\.\d+(?:\.\d+)?\.nupkg$' }
    )
    if ($versioned.Count -gt 0) {
        return $versioned |
            Sort-Object { [version](($_.BaseName -replace '^Microsoft\.Web\.WebView2\.', '')) } -Descending |
            Select-Object -First 1
    }

    $fallback = Get-ChildItem -LiteralPath $Directory -Filter 'Microsoft.Web.WebView2.latest.nupkg' -File -ErrorAction SilentlyContinue |
        Select-Object -First 1
    return $fallback
}

function Resolve-LatestWebView2Version {
    try {
        $index = Invoke-RestMethod -UseBasicParsing -Uri 'https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/index.json' -TimeoutSec 20
        $versions = @($index.versions | Where-Object { $_ -match '^1\.0\.\d+(?:\.\d+)?$' })
        if ($versions.Count -gt 0) {
            return ($versions | Sort-Object { [version]$_ } -Descending | Select-Object -First 1)
        }
    }
    catch {
        Write-Warning "Could not query the WebView2 package index: $($_.Exception.Message)"
    }
    return $null
}

$package = Get-CachedWebView2Package -Directory $packageDirectory
$packageVersion = 'cached'
if ($null -eq $package -or $RefreshWebView2) {
    $latestVersion = Resolve-LatestWebView2Version
    if ($null -ne $latestVersion) {
        $packageVersion = $latestVersion
        $packagePath = Join-Path $packageDirectory ("Microsoft.Web.WebView2.{0}.nupkg" -f $latestVersion)
        if (-not (Test-Path -LiteralPath $packagePath)) {
            $downloadUri = "https://www.nuget.org/api/v2/package/Microsoft.Web.WebView2/$latestVersion"
            Write-Host "Downloading Microsoft.Web.WebView2 $latestVersion..."
            Invoke-WebRequest -UseBasicParsing -Uri $downloadUri -OutFile $packagePath -TimeoutSec 120
        }
        $package = Get-Item -LiteralPath $packagePath
    }
    elseif ($null -ne $package) {
        Write-Warning 'Using the cached WebView2 package because the package index is unreachable.'
    }
    else {
        $packageVersion = 'latest'
        $packagePath = Join-Path $packageDirectory 'Microsoft.Web.WebView2.latest.nupkg'
        Write-Host 'Downloading the latest Microsoft.Web.WebView2 package (fallback endpoint)...'
        Invoke-WebRequest -UseBasicParsing -Uri 'https://www.nuget.org/api/v2/package/Microsoft.Web.WebView2' -OutFile $packagePath -TimeoutSec 120
        $package = Get-Item -LiteralPath $packagePath
    }
}

if ($null -eq $package) {
    throw 'WebView2 NuGet package resolution failed.'
}

Write-Host "WebView2 package: $($package.Name)"

Add-Type -AssemblyName System.IO.Compression.FileSystem
$mappings = @(
    @{
        Entries = @(
            'lib/net45/Microsoft.Web.WebView2.Core.dll',
            'lib/net462/Microsoft.Web.WebView2.Core.dll'
        )
        Destination = Join-Path $binDirectory 'Microsoft.Web.WebView2.Core.dll'
    },
    @{
        Entries = @(
            'lib/net45/Microsoft.Web.WebView2.WinForms.dll',
            'lib/net462/Microsoft.Web.WebView2.WinForms.dll'
        )
        Destination = Join-Path $binDirectory 'Microsoft.Web.WebView2.WinForms.dll'
    },
    @{
        Entries = @(
            'runtimes/win-x64/native/WebView2Loader.dll',
            'build/native/x64/WebView2Loader.dll'
        )
        Destination = Join-Path $binDirectory 'WebView2Loader.dll'
    }
)

$archive = [System.IO.Compression.ZipFile]::OpenRead($package.FullName)
try {
    foreach ($mapping in $mappings) {
        $entry = $null
        foreach ($candidate in $mapping.Entries) {
            $entry = $archive.GetEntry($candidate)
            if ($null -eq $entry) {
                $entry = $archive.Entries |
                    Where-Object { $_.FullName -ieq $candidate } |
                    Select-Object -First 1
            }
            if ($null -ne $entry) {
                break
            }
        }
        if ($null -eq $entry) {
            throw "The WebView2 package does not contain any of: $($mapping.Entries -join ', ')."
        }
        [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $mapping.Destination, $true)
    }
}
finally {
    $archive.Dispose()
}

$sourceFiles = @(
    (Join-Path $shellRoot 'Program.cs'),
    (Join-Path $shellRoot 'MainForm.cs'),
    (Join-Path $shellRoot 'WindowDocker.cs'),
    (Join-Path $shellRoot 'AppLauncher.cs')
)
foreach ($sourceFile in $sourceFiles) {
    if (-not (Test-Path -LiteralPath $sourceFile)) {
        throw "Source file is missing: $sourceFile"
    }
}

$references = @(
    (Join-Path $frameworkDirectory 'System.dll'),
    (Join-Path $frameworkDirectory 'System.Core.dll'),
    (Join-Path $frameworkDirectory 'System.Windows.Forms.dll'),
    (Join-Path $frameworkDirectory 'System.Drawing.dll'),
    (Join-Path $frameworkDirectory 'System.Web.Extensions.dll'),
    (Join-Path $frameworkDirectory 'System.Management.dll'),
    (Join-Path $binDirectory 'Microsoft.Web.WebView2.Core.dll'),
    (Join-Path $binDirectory 'Microsoft.Web.WebView2.WinForms.dll')
)
foreach ($reference in $references) {
    if (-not (Test-Path -LiteralPath $reference)) {
        throw "Compiler reference is missing: $reference"
    }
}

$compilerArguments = @(
    '/nologo',
    '/target:winexe',
    '/platform:x64',
    '/optimize+',
    '/warn:4',
    '/warnaserror+',
    '/debug-',
    '/utf8output',
    ('/win32manifest:"{0}"' -f $manifestPath),
    ('/out:"{0}"' -f $outputExe)
)
if (Test-Path -LiteralPath $iconPath) {
    $compilerArguments += ('/win32icon:"{0}"' -f $iconPath)
}
foreach ($reference in $references) {
    $compilerArguments += ('/reference:"{0}"' -f $reference)
}
foreach ($sourceFile in $sourceFiles) {
    $compilerArguments += ('"{0}"' -f $sourceFile)
}

$compileOutput = @(& $compiler $compilerArguments 2>&1)
$compileExitCode = $LASTEXITCODE
if ($compileOutput.Count -gt 0) {
    foreach ($line in $compileOutput) {
        Write-Host "$line"
    }
}
if ($compileExitCode -ne 0) {
    throw "The C# compiler exited with code $compileExitCode."
}

$configXml = @"
<?xml version="1.0" encoding="utf-8"?>
<configuration>
  <startup>
    <supportedRuntime version="v4.0" sku=".NETFramework,Version=v4.8" />
  </startup>
  <System.Windows.Forms.ApplicationConfigurationSection>
    <add key="DpiAwareness" value="PerMonitorV2" />
  </System.Windows.Forms.ApplicationConfigurationSection>
</configuration>
"@
$utf8NoBom = New-Object System.Text.UTF8Encoding -ArgumentList $false
[System.IO.File]::WriteAllText($configPath, $configXml, $utf8NoBom)

$exeItem = Get-Item -LiteralPath $outputExe
if ($exeItem.Length -ge 2MB) {
    throw "AgentHubShell.exe is unexpectedly large: $($exeItem.Length) bytes."
}

$elapsed = ((Get-Date) - $startedAt).TotalSeconds
Write-Host ''
Write-Host "Built: $outputExe"
Write-Host ("Size: {0:N0} bytes ({1:N1} KiB)" -f $exeItem.Length, ($exeItem.Length / 1KB))
Write-Host "Config: $configPath"
Write-Host ("Compiler: {0} errors, 0 warnings" -f $compileExitCode)
Write-Host ("Elapsed: {0:N2}s" -f $elapsed)
