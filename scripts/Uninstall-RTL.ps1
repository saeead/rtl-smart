<#
.SYNOPSIS
    Removes RTL Smart wrappers and restores the original application executables.

.PARAMETER KeepRuntime
    Keep %LOCALAPPDATA%\RTL-Smart (logs/config/runtime) instead of deleting it.
#>
[CmdletBinding()]
param(
    [switch]$KeepRuntime,
    [switch]$NoElevate,
    [switch]$Pause
)

$ErrorActionPreference = 'Continue'
$Runtime = Join-Path $env:LOCALAPPDATA 'RTL-Smart'
$StateFile = Join-Path $Runtime 'install-state.json'

function Test-IsAdmin {
    $id = [Security.Principal.WindowsIdentity]::GetCurrent()
    $pr = New-Object Security.Principal.WindowsPrincipal($id)
    return $pr.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

if (-not (Test-IsAdmin) -and -not $NoElevate) {
    $argList = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ('"' + $PSCommandPath + '"'))
    if ($KeepRuntime) { $argList += '-KeepRuntime' }
    if ($Pause) { $argList += '-Pause' }
    Write-Host 'Requesting administrator rights...'
    Start-Process -FilePath 'powershell.exe' -Verb RunAs -ArgumentList $argList | Out-Null
    exit 0
}

function Test-IsWrapper([string]$exePath) {
    if (-not (Test-Path -LiteralPath $exePath)) { return $false }
    try {
        $vi = (Get-Item -LiteralPath $exePath).VersionInfo
        return ($vi.CompanyName -eq 'RTL Smart' -and $vi.ProductName -eq 'RTL Smart')
    } catch { return $false }
}

$targets = @()
if (Test-Path -LiteralPath $StateFile) {
    try {
        $st = Get-Content -LiteralPath $StateFile -Raw -Encoding UTF8 | ConvertFrom-Json
        foreach ($s in @($st)) {
            if ($s -and $s.Exe -is [string]) { $targets += [pscustomobject]@{ Name = $s.Name; Exe = $s.Exe } }
        }
    } catch { }
}

# discover any wrapped Pake apps even if the state file is missing
$dirs = @()
Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*', 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*', 'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*' -ErrorAction SilentlyContinue |
    Where-Object { $_.Publisher -eq 'pake' -and $_.InstallLocation } | ForEach-Object { $dirs += $_.InstallLocation.TrimEnd('\') }
foreach ($n in 'ChatGPT', 'DeepSeek', 'Excalidraw', 'Gemini', 'Grok', 'Qwerty', 'Twitter') {
    $d = Join-Path $env:ProgramFiles $n
    if (Test-Path -LiteralPath $d) { $dirs += $d }
}
foreach ($d in ($dirs | Select-Object -Unique)) {
    if (-not (Test-Path -LiteralPath $d)) { continue }
    Get-ChildItem -LiteralPath $d -Filter '*.rtl-orig.exe' -File -ErrorAction SilentlyContinue | ForEach-Object {
        $orig = $_.FullName
        $exe = $orig.Substring(0, $orig.Length - '.rtl-orig.exe'.Length) + '.exe'
        if (-not ($targets | Where-Object { $_.Exe -ieq $exe })) {
            $targets += [pscustomobject]@{ Name = [IO.Path]::GetFileNameWithoutExtension($exe); Exe = $exe }
        }
    }
}

$seen = @{}
foreach ($t in $targets) {
    $exe = $t.Exe
    $key = $exe.ToLower()
    if ($seen.ContainsKey($key)) { continue }
    $seen[$key] = $true
    $dir = Split-Path $exe -Parent
    $base = [IO.Path]::GetFileNameWithoutExtension($exe)
    $orig = Join-Path $dir ($base + '.rtl-orig.exe')

    if ((Test-Path -LiteralPath $exe) -and (Test-IsWrapper $exe)) {
        try { Remove-Item -LiteralPath $exe -Force } catch { Write-Warning "Could not remove wrapper ${exe}: $($_.Exception.Message)" }
    }
    if (Test-Path -LiteralPath $orig) {
        if (-not (Test-Path -LiteralPath $exe)) {
            try {
                Move-Item -LiteralPath $orig -Destination $exe -Force
                Write-Host ("  [restored] {0}" -f $t.Name)
            } catch { Write-Warning "Could not restore ${orig}: $($_.Exception.Message). Close the app and re-run." }
        } elseif ((Test-IsWrapper $exe) -eq $false) {
            # original exe is already in place (e.g. MSI repair); duplicate backup can be removed
            try {
                Remove-Item -LiteralPath $orig -Force
                Write-Host ("  [cleaned]  {0}" -f $t.Name)
            } catch { Write-Warning "Could not remove ${orig}: $($_.Exception.Message)" }
        }
    }
}

# stop stray hosts
Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -match 'RTL-Smart\\host\\host\.mjs' } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

if (-not $KeepRuntime -and (Test-Path -LiteralPath $Runtime)) {
    try {
        Remove-Item -LiteralPath $Runtime -Recurse -Force
        Write-Host 'Runtime folder removed.'
    } catch { Write-Warning "Could not remove ${Runtime}: $($_.Exception.Message)" }
}

Write-Host 'RTL Smart uninstalled. Original applications are back.'
if ($Pause) { Read-Host 'Press Enter to close' | Out-Null }
