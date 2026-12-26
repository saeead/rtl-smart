<#
.SYNOPSIS
    RTL Smart installer - wraps WebView2/Pake applications so every text block is
    automatically shown in the right direction (Persian RTL, English LTR, smart mixed).

.DESCRIPTION
    For every detected Pake (Tauri/WebView2) application the original executable
    "pake-xxx.exe" is renamed to "pake-xxx.rtl-orig.exe" and replaced by a tiny
    RTL Smart wrapper. Whenever the app is started (shortcut, taskbar, installer,
    command line) the wrapper starts a hidden Node host which launches the real
    app with a private Chromium DevTools port and injects engine\rtl-engine.js
    into every page/frame/document.

.PARAMETER App
    Only wrap apps whose display name matches one of these names (e.g. DeepSeek, Twitter).

.PARAMETER ExtraExe
    Also wrap an arbitrary WebView2/Tauri application executable.

.PARAMETER DryRun
    Only show what would be wrapped.

.PARAMETER NoElevate
    Do not try to self-elevate (fail instead if not administrator).
#>
[CmdletBinding()]
param(
    [string[]]$App,
    [string]$ExtraExe,
    [switch]$DryRun,
    [switch]$NoElevate,
    [switch]$Pause
)

$ErrorActionPreference = 'Stop'
$RepoRoot = Split-Path -Parent $PSScriptRoot
$Runtime = Join-Path $env:LOCALAPPDATA 'RTL-Smart'
$StateFile = Join-Path $Runtime 'install-state.json'

function Test-IsAdmin {
    $id = [Security.Principal.WindowsIdentity]::GetCurrent()
    $pr = New-Object Security.Principal.WindowsPrincipal($id)
    return $pr.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

if (-not (Test-IsAdmin) -and -not $NoElevate -and -not $DryRun) {
    $argList = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ('"' + $PSCommandPath + '"'))
    if ($App) { $argList += @('-App', (($App | ForEach-Object { '"' + $_ + '"' }) -join ',')) }
    if ($ExtraExe) { $argList += @('-ExtraExe', ('"' + $ExtraExe + '"')) }
    if ($Pause) { $argList += '-Pause' }
    Write-Host 'Requesting administrator rights (needed to modify Program Files)...'
    Start-Process -FilePath 'powershell.exe' -Verb RunAs -ArgumentList $argList | Out-Null
    exit 0
}

function Get-Apps {
    $found = @{}
    $regPaths = @(
        'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*',
        'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*',
        'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*'
    )
    foreach ($rp in $regPaths) {
        Get-ItemProperty $rp -ErrorAction SilentlyContinue | Where-Object { $_.Publisher -eq 'pake' -and $_.DisplayName } | ForEach-Object {
            $loc = $_.InstallLocation
            if (-not $loc) { return }
            $loc = $loc.TrimEnd('\')
            if (-not (Test-Path -LiteralPath $loc)) { return }
            $exes = @(Get-ChildItem -LiteralPath $loc -Filter 'pake-*.exe' -File -ErrorAction SilentlyContinue | Where-Object { $_.Name -notlike '*.rtl-orig.exe' })
            if ($exes.Count -eq 0) {
                $exes = @(Get-ChildItem -LiteralPath $loc -Filter 'pake-*.rtl-orig.exe' -File -ErrorAction SilentlyContinue)
            }
            foreach ($e in $exes) {
                $exePath = $e.FullName
                if ($exePath -like '*.rtl-orig.exe') { $exePath = $exePath.Substring(0, $exePath.Length - '.rtl-orig.exe'.Length) + '.exe' }
                $key = $exePath.ToLower()
                if (-not $found.ContainsKey($key)) {
                    $found[$key] = [pscustomobject]@{ Name = $_.DisplayName; Exe = $exePath; Dir = $loc; Source = 'registry' }
                }
            }
        }
    }

    $defaults = [ordered]@{
        ChatGPT    = 'ChatGPT\pake-chatgpt.exe'
        DeepSeek   = 'DeepSeek\pake-deepseek.exe'
        Excalidraw = 'Excalidraw\pake-excalidraw.exe'
        Gemini     = 'Gemini\pake-gemini.exe'
        Grok       = 'Grok\pake-grok.exe'
        Qwerty     = 'Qwerty\pake-qwerty.exe'
        Twitter    = 'Twitter\pake-twitter.exe'
    }
    foreach ($k in $defaults.Keys) {
        $p = Join-Path $env:ProgramFiles $defaults[$k]
        $orig = Join-Path (Split-Path $p -Parent) ([IO.Path]::GetFileNameWithoutExtension($p) + '.rtl-orig.exe')
        if ((Test-Path -LiteralPath $p) -or (Test-Path -LiteralPath $orig)) {
            $key = $p.ToLower()
            if (-not $found.ContainsKey($key)) {
                $found[$key] = [pscustomobject]@{ Name = $k; Exe = $p; Dir = (Split-Path $p -Parent); Source = 'default-path' }
            }
        }
    }

    # previously wrapped apps recorded in state (covers ExtraExe and non-standard folders)
    if (Test-Path -LiteralPath $StateFile) {
        try {
            $st = Get-Content -LiteralPath $StateFile -Raw -Encoding UTF8 | ConvertFrom-Json
            foreach ($s in @($st)) {
                if ($s -and $s.Exe -is [string] -and ((Test-Path -LiteralPath $s.Exe) -or (Test-Path -LiteralPath $s.Orig))) {
                    $key = $s.Exe.ToLower()
                    if (-not $found.ContainsKey($key)) {
                        $found[$key] = [pscustomobject]@{ Name = $s.Name; Exe = $s.Exe; Dir = $s.Dir; Source = 'state' }
                    }
                }
            }
        } catch { }
    }

    return @($found.Values | Sort-Object Name)
}

function Test-IsWrapper([string]$exePath) {
    if (-not (Test-Path -LiteralPath $exePath)) { return $false }
    try {
        $vi = (Get-Item -LiteralPath $exePath).VersionInfo
        return ($vi.CompanyName -eq 'RTL Smart' -and $vi.ProductName -eq 'RTL Smart')
    } catch { return $false }
}

function Build-Wrapper([string]$key, [string]$appDir, [string]$iconPath) {
    $csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
    if (-not (Test-Path -LiteralPath $csc)) { $csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe' }
    if (-not (Test-Path -LiteralPath $csc)) { throw 'csc.exe (.NET Framework 4) not found' }
    $cacheDir = Join-Path $Runtime 'wrapper-cache'
    New-Item -ItemType Directory -Force -Path $cacheDir | Out-Null
    $out = Join-Path $cacheDir ($key + '.exe')
    $icon = $null
    $pngDir = Join-Path $appDir 'png'
    if (Test-Path -LiteralPath $pngDir) {
        $icon = Get-ChildItem -LiteralPath $pngDir -Filter '*.ico' -File -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty FullName
    }
    if (-not $icon -and $iconPath -and (Test-Path -LiteralPath $iconPath)) { $icon = $iconPath }
    $cargs = @('/nologo', '/target:winexe', '/optimize+', '/r:System.dll')
    if ($icon) { $cargs += '/win32icon:' + $icon }
    $cargs += '/out:' + $out
    $cargs += (Join-Path $RepoRoot 'wrapper\RTLWrapper.cs')
    & $csc @cargs | Out-Null
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $out)) { throw "csc failed while building wrapper for $key" }
    return $out
}

function Save-State($stateList) {
    New-Item -ItemType Directory -Force -Path $Runtime | Out-Null
    $arr = @($stateList | Where-Object { $_ -and $_.Exe })
    ConvertTo-Json -InputObject $arr -Depth 5 | Set-Content -LiteralPath $StateFile -Encoding UTF8
}

# ---------------------------------------------------------------- runtime copy
$nodeCmd = Get-Command node.exe -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
    $cand = Join-Path $env:ProgramFiles 'nodejs\node.exe'
    if (Test-Path -LiteralPath $cand) { $nodeCmd = Get-Item -LiteralPath $cand }
}
if (-not $nodeCmd) { throw 'Node.js (node.exe) was not found. Install Node.js 22+ first.' }
$nodePath = if ($nodeCmd.Source) { $nodeCmd.Source } else { $nodeCmd.FullName }

if (-not $DryRun) {
    New-Item -ItemType Directory -Force -Path (Join-Path $Runtime 'host'), (Join-Path $Runtime 'engine'), (Join-Path $Runtime 'logs') | Out-Null
    Copy-Item -LiteralPath (Join-Path $RepoRoot 'host\host.mjs') -Destination (Join-Path $Runtime 'host\host.mjs') -Force
    Copy-Item -LiteralPath (Join-Path $RepoRoot 'engine\rtl-engine.js') -Destination (Join-Path $Runtime 'engine\rtl-engine.js') -Force
    if (-not (Test-Path -LiteralPath (Join-Path $Runtime 'config.json'))) {
        Copy-Item -LiteralPath (Join-Path $RepoRoot 'config.json') -Destination (Join-Path $Runtime 'config.json') -Force
    }
    Set-Content -LiteralPath (Join-Path $Runtime 'node-path.txt') -Value $nodePath -Encoding ASCII
    Write-Host "Runtime installed at: $Runtime"
    Write-Host "Node.js: $nodePath"
}

# ---------------------------------------------------------------- targets
$apps = @(Get-Apps)
if ($App) {
    $apps = @($apps | Where-Object { $n = $_.Name; ($App | Where-Object { $n -like $_ -or $n -ieq $_ }).Count -gt 0 })
}
if ($ExtraExe) {
    $full = [IO.Path]::GetFullPath($ExtraExe)
    $apps += [pscustomobject]@{ Name = [IO.Path]::GetFileNameWithoutExtension($full); Exe = $full; Dir = (Split-Path $full -Parent); Source = 'extra' }
}

if (-not $apps -or $apps.Count -eq 0) {
    Write-Host 'No matching applications found.'
    if ($Pause) { Read-Host 'Press Enter to close' | Out-Null }
    exit 0
}

Write-Host ''
Write-Host 'Applications:'
foreach ($a in $apps) {
    $wrapped = Test-IsWrapper $a.Exe
    $status = if ($wrapped) { 'already wrapped (will refresh)' } elseif (Test-Path -LiteralPath $a.Exe) { 'installed' } else { 'needs restore' }
    Write-Host ("  - {0,-12} {1}  [{2}]" -f $a.Name, $a.Exe, $status)
}
if ($DryRun) {
    if ($Pause) { Read-Host 'Press Enter to close' | Out-Null }
    exit 0
}

# ---------------------------------------------------------------- wrap
$state = @()
if (Test-Path -LiteralPath $StateFile) {
    try {
        $parsed = Get-Content -LiteralPath $StateFile -Raw -Encoding UTF8 | ConvertFrom-Json
        $state = @($parsed | Where-Object { $_ -and $_.Exe -is [string] })
    } catch { $state = @() }
}

$summary = @()
foreach ($a in $apps) {
    $exe = $a.Exe
    $dir = Split-Path $exe -Parent
    $base = [IO.Path]::GetFileNameWithoutExtension($exe)
    $orig = Join-Path $dir ($base + '.rtl-orig.exe')
    $key = ($a.Name -replace '[^A-Za-z0-9_.-]', '_')

    try {
        if (-not (Test-Path -LiteralPath $dir)) { throw "directory missing: $dir" }
        $isWrapper = Test-IsWrapper $exe
        $iconHint = $null

        if (Test-Path -LiteralPath $exe) {
            if (-not $isWrapper) {
                # original executable is in place; demote any stale .rtl-orig.exe and keep the real one
                if (Test-Path -LiteralPath $orig) {
                    if (Test-IsWrapper $orig) { throw "unexpected wrapper at $orig" }
                    Remove-Item -LiteralPath $orig -Force
                }
                Move-Item -LiteralPath $exe -Destination $orig -Force
            }
        } elseif (-not (Test-Path -LiteralPath $orig)) {
            throw "executable not found: $exe"
        } else {
            # wrapper was removed (e.g. by MSI uninstall) but original backup exists
            if (-not (Test-Path -LiteralPath $orig)) { throw "original executable not found: $orig" }
        }

        if (-not $iconHint -and -not (Test-Path -LiteralPath (Join-Path $dir 'png'))) {
            try {
                Add-Type -AssemblyName System.Drawing -ErrorAction SilentlyContinue
                $icoPath = Join-Path (Join-Path $Runtime 'wrapper-cache') ($key + '.ico')
                $ic = [System.Drawing.Icon]::ExtractAssociatedIcon($orig)
                $fs = [System.IO.File]::Create($icoPath)
                $ic.Save($fs)
                $fs.Close()
                $iconHint = $icoPath
            } catch { }
        }

        $wrapper = Build-Wrapper -key $key -appDir $dir -iconPath $iconHint
        try {
            Copy-Item -LiteralPath $wrapper -Destination $exe -Force
        } catch {
            # rollback if we just renamed the original and could not place the wrapper
            if (-not (Test-Path -LiteralPath $exe) -and (Test-Path -LiteralPath $orig)) {
                Move-Item -LiteralPath $orig -Destination $exe -Force -ErrorAction SilentlyContinue
            }
            throw
        }

        $entry = [pscustomobject]@{
            Name      = $a.Name
            Exe       = $exe
            Orig      = $orig
            Dir       = $dir
            WrappedAt = (Get-Date).ToString('o')
        }
        $state = @($state | Where-Object { $_.Exe -is [string] -and ($_.Exe.ToLower() -ne $exe.ToLower()) })
        $state += $entry
        Save-State $state
        $summary += [pscustomobject]@{ App = $a.Name; Result = 'OK'; Exe = $exe }
        Write-Host ("  [OK]     {0} -> wrapped ({1})" -f $a.Name, $exe)
    } catch {
        $summary += [pscustomobject]@{ App = $a.Name; Result = 'FAILED: ' + $_.Exception.Message; Exe = $exe }
        Write-Warning ("  [FAILED] {0}: {1}`n{2}" -f $a.Name, $_.Exception.Message, $_.ScriptStackTrace)
    }
}

Write-Host ''
Write-Host 'Done. Start (or restart) the application from its normal shortcut.'
Write-Host "Host log: $(Join-Path $Runtime 'logs\host.log')"
if ($Pause) { Read-Host 'Press Enter to close' | Out-Null }
