param(
    [string[]]$Folders = @(),
    [string]$CsvPath = "",
    [string]$LogPath = "",
    [string]$BmzDbPath = "",
    [switch]$SkipIrProfile
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$PluginRoot = Split-Path -Parent $ScriptDir
$DataDir = Join-Path $PluginRoot "data"
if (-not (Test-Path -LiteralPath $DataDir)) { New-Item -ItemType Directory -Path $DataDir -Force | Out-Null }
$SkinsRoot = $PluginRoot
$CliPath = Join-Path $ScriptDir "cli.js"
$IrProfilePath = Join-Path $ScriptDir "ir-profile.js"
$ConfigPath = Join-Path $ScriptDir "gui-config.json"
$DefaultCsvPath = Join-Path $DataDir "radar.csv"
$DefaultLogPath = Join-Path $ScriptDir "last-diff-update.log"
$BmzAppDataDir = Join-Path $env:APPDATA "BMZ Player"
$BmzConfigPath = Join-Path $BmzAppDataDir "config.toml"
$DefaultBmzDbPath = Join-Path $BmzAppDataDir "library.db"

if ([string]::IsNullOrWhiteSpace($LogPath)) {
    $LogPath = $DefaultLogPath
}

function Write-UpdateLog {
    param([string]$Message)
    $ts = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss")
    $line = "[$ts] $Message"
    try {
        $dir = Split-Path -Parent $LogPath
        if ($dir -and -not (Test-Path -LiteralPath $dir)) {
            New-Item -ItemType Directory -Path $dir -Force | Out-Null
        }
        Add-Content -LiteralPath $LogPath -Value $line -Encoding UTF8
    } catch {
        # ignore log write failure
    }
}

function Normalize-FolderPath {
    param([string]$PathText)
    if ([string]::IsNullOrWhiteSpace($PathText)) { return "" }
    $p = $PathText.Trim().Replace('/', '\')
    if ($p.Length -gt 3 -and $p.EndsWith('\')) {
        $p = $p.TrimEnd('\')
    }
    return $p
}

function Format-ProcessArg {
    param([string]$Value)
    $v = [string]$Value
    # Strip trailing backslash so closing quote is never escaped in Windows CRT argv parsing
    if ($v.Length -gt 3 -and $v.EndsWith('\')) {
        $v = $v.TrimEnd('\')
    } elseif ($v -match '^[A-Za-z]:\\$') {
        $v = $v + "\"
    }
    $v = $v.Replace('"', '\"')
    return '"' + $v + '"'
}

function Get-BmzSongRoots {
    param([string]$TomlPath)
    $result = New-Object System.Collections.Generic.List[string]
    if (-not (Test-Path -LiteralPath $TomlPath -PathType Leaf)) {
        return $result
    }
    $lines = Get-Content -LiteralPath $TomlPath -Encoding UTF8
    $inSongsRoot = $false
    $curPath = $null
    $curEnabled = $true

    $flush = {
        if ($inSongsRoot -and $curEnabled -and -not [string]::IsNullOrWhiteSpace($curPath)) {
            $norm = Normalize-FolderPath $curPath
            if (Test-Path -LiteralPath $norm -PathType Container) {
                if (-not $result.Contains($norm)) {
                    $result.Add($norm)
                }
            }
        }
        $curPath = $null
        $curEnabled = $true
    }

    foreach ($raw in $lines) {
        $line = $raw.Trim()
        if ($line -eq "" -or $line.StartsWith("#")) { continue }
        if ($line -match '^\[\[(.+)\]\]$') {
            & $flush
            $inSongsRoot = ($Matches[1].Trim() -eq "songs.roots")
            continue
        }
        if ($line -match '^\[([^\[\]]+)\]$') {
            & $flush
            $inSongsRoot = $false
            continue
        }
        if ($inSongsRoot) {
            if ($line -match '^path\s*=\s*"(.*)"\s*$') {
                $curPath = $Matches[1].Replace('\\', '\')
            } elseif ($line -match '^enabled\s*=\s*(true|false)\s*$') {
                $curEnabled = ($Matches[1] -eq "true")
            }
        }
    }
    & $flush
    return $result
}

function Find-NodeExe {
    $cmd = Get-Command "node" -ErrorAction SilentlyContinue
    if ($cmd -and (Test-Path -LiteralPath $cmd.Source)) {
        return $cmd.Source
    }
    $fallback = "C:\Program Files\nodejs\node.exe"
    if (Test-Path -LiteralPath $fallback) {
        return $fallback
    }
    return $null
}

function Find-BeatorajaRootFromScript {
    $cur = $ScriptDir
    for ($i = 0; $i -lt 8; $i++) {
        if ([string]::IsNullOrWhiteSpace($cur)) { break }
        $cfgSys = Join-Path $cur "config_sys.json"
        $songDb = Join-Path $cur "songdata.db"
        if ((Test-Path -LiteralPath $cfgSys -PathType Leaf) -or (Test-Path -LiteralPath $songDb -PathType Leaf)) {
            return $cur
        }
        $parent = Split-Path -Parent $cur
        if ($parent -eq $cur) { break }
        $cur = $parent
    }
    return ""
}

function Get-BeatorajaSongRoots {
    param([string]$BeatorajaRoot)
    $result = New-Object System.Collections.Generic.List[string]
    if ([string]::IsNullOrWhiteSpace($BeatorajaRoot)) { return $result }
    $cfgPath = Join-Path $BeatorajaRoot "config_sys.json"
    if (-not (Test-Path -LiteralPath $cfgPath -PathType Leaf)) { return $result }
    try {
        $obj = (Get-Content -LiteralPath $cfgPath -Raw -Encoding UTF8) | ConvertFrom-Json
        if ($obj.bmsroot) {
            foreach ($raw in $obj.bmsroot) {
                $s = [string]$raw
                if ([string]::IsNullOrWhiteSpace($s)) { continue }
                if (-not [System.IO.Path]::IsPathRooted($s)) {
                    $s = Join-Path $BeatorajaRoot $s
                }
                $norm = Normalize-FolderPath $s
                if (Test-Path -LiteralPath $norm -PathType Container) {
                    if (-not $result.Contains($norm)) {
                        $result.Add($norm)
                    }
                }
            }
        }
    } catch {}
    return $result
}

# Load gui-config.json if available
$DetectedBeatorajaRoot = Find-BeatorajaRootFromScript
$cfgEngine = if ($DetectedBeatorajaRoot -ne "") { "beatoraja" } else { "bmz" }
$cfgSongDbPath = ""
$cfgFolders = @()
$cfgCsvPath = ""
if (Test-Path -LiteralPath $ConfigPath -PathType Leaf) {
    try {
        $obj = (Get-Content -LiteralPath $ConfigPath -Raw -Encoding UTF8) | ConvertFrom-Json
        if ($obj.PSObject.Properties.Match("engine").Count -gt 0 -and $obj.engine) {
            $en = ([string]$obj.engine).Trim().ToLower()
            if ($en -in @("bmz", "beatoraja")) { $cfgEngine = $en }
        }
        if ($obj.PSObject.Properties.Match("songDbPath").Count -gt 0 -and $obj.songDbPath) {
            $cfgSongDbPath = [string]$obj.songDbPath
        }
        if ($obj.csvPath) { $cfgCsvPath = [string]$obj.csvPath }
        if ($obj.folders) {
            foreach ($f in $obj.folders) {
                $nf = Normalize-FolderPath ([string]$f)
                if ($nf -ne "") { $cfgFolders += $nf }
            }
        }
    } catch {
        # Ignore invalid gui-config.json and fall back
    }
}

if ([string]::IsNullOrWhiteSpace($CsvPath)) {
    if (-not [string]::IsNullOrWhiteSpace($cfgCsvPath)) {
        $CsvPath = $cfgCsvPath
    } else {
        $CsvPath = $DefaultCsvPath
    }
}

if (-not [string]::IsNullOrWhiteSpace($BmzDbPath)) {
    $targetDb = $BmzDbPath
} elseif (-not [string]::IsNullOrWhiteSpace($cfgSongDbPath)) {
    $targetDb = $cfgSongDbPath
} elseif ($cfgEngine -eq "beatoraja" -and $DetectedBeatorajaRoot -ne "") {
    $targetDb = Join-Path $DetectedBeatorajaRoot "songdata.db"
} else {
    $targetDb = $DefaultBmzDbPath
}
$useBmzDb = ($Folders.Count -eq 0) -and (-not [string]::IsNullOrWhiteSpace($targetDb)) -and (Test-Path -LiteralPath $targetDb -PathType Leaf)

$validFolders = New-Object System.Collections.Generic.List[string]
if (-not $useBmzDb) {
    if ($Folders.Count -eq 0) {
        if ($cfgFolders.Count -gt 0) {
            $Folders = $cfgFolders
        } elseif ($cfgEngine -eq "beatoraja" -and $DetectedBeatorajaRoot -ne "") {
            $Folders = @(Get-BeatorajaSongRoots -BeatorajaRoot $DetectedBeatorajaRoot)
        } else {
            $Folders = @(Get-BmzSongRoots -TomlPath $BmzConfigPath)
        }
    }

    # Filter to existing unique folders
    foreach ($f in $Folders) {
        $nf = Normalize-FolderPath ([string]$f)
        if ($nf -ne "" -and (Test-Path -LiteralPath $nf -PathType Container)) {
            if (-not $validFolders.Contains($nf)) {
                $validFolders.Add($nf)
            }
        }
    }

    if ($validFolders.Count -eq 0) {
        Write-UpdateLog "ERROR: No valid BMS folders found to scan."
        exit 1
    }
}

$nodeExe = Find-NodeExe
if (-not $nodeExe) {
    Write-UpdateLog "ERROR: node.exe was not found."
    exit 1
}

if (-not (Test-Path -LiteralPath $CliPath -PathType Leaf)) {
    Write-UpdateLog "ERROR: cli.js not found at $CliPath"
    exit 1
}

# Acquire mutex to avoid concurrent updates when launched repeatedly
$mutex = New-Object System.Threading.Mutex($false, "Local\BMZ_Radar_DiffUpdate")
$acquired = $false
try {
    try {
        $acquired = $mutex.WaitOne(0, $false)
    } catch [System.Threading.AbandonedMutexException] {
        $acquired = $true
    }
    if (-not $acquired) {
        Write-UpdateLog "INFO: Another diff update process is already running; skipping."
        exit 0
    }

    $argList = New-Object System.Collections.Generic.List[string]
    $argList.Add("--no-warnings")
    $argList.Add((Format-ProcessArg $CliPath))
    if ($useBmzDb) {
        $argList.Add("--from-song-db")
        $argList.Add((Format-ProcessArg $targetDb))
    } else {
        foreach ($folder in $validFolders) {
            $argList.Add((Format-ProcessArg $folder))
        }
    }
    $argList.Add("--out")
    $argList.Add((Format-ProcessArg $CsvPath))
    $argList.Add("--est-source")
    $argList.Add("keiz")
    $varCsvDir = Split-Path -Parent $CsvPath
    $varCsvBase = ([System.IO.Path]::GetFileNameWithoutExtension($CsvPath)) -replace '_(komasan|walkure|keiz)$', ''
    $varCsvExt = [System.IO.Path]::GetExtension($CsvPath)
    if ([string]::IsNullOrWhiteSpace($varCsvExt)) { $varCsvExt = ".csv" }
    $keizCsvPath = Join-Path $varCsvDir ($varCsvBase + "_keiz" + $varCsvExt)
    $komasanCsvPath = Join-Path $varCsvDir ($varCsvBase + "_komasan" + $varCsvExt)
    $walkureCsvPath = Join-Path $varCsvDir ($varCsvBase + "_walkure" + $varCsvExt)
    $argList.Add("--also-est-csv")
    $argList.Add((Format-ProcessArg ("keiz:" + $keizCsvPath)))
    $argList.Add("--also-est-csv")
    $argList.Add((Format-ProcessArg ("komasan:" + $komasanCsvPath)))
    $argList.Add("--also-est-csv")
    $argList.Add((Format-ProcessArg ("walkure:" + $walkureCsvPath)))
    $argList.Add("--merge")
    $argList.Add("--log-file")
    $argList.Add((Format-ProcessArg $LogPath))

    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $nodeExe
    $psi.Arguments = [string]::Join(" ", $argList)
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.WorkingDirectory = $SkinsRoot

    # Run IR profile updater concurrently with radar diff update
    $irProc = $null
    if (-not $SkipIrProfile -and (Test-Path -LiteralPath $IrProfilePath -PathType Leaf)) {
        try {
            $irPsi = New-Object System.Diagnostics.ProcessStartInfo
            $irPsi.FileName = $nodeExe
            $irPsi.Arguments = "--no-warnings " + (Format-ProcessArg $IrProfilePath)
            $irPsi.UseShellExecute = $false
            $irPsi.CreateNoWindow = $true
            $irPsi.RedirectStandardOutput = $true
            $irPsi.RedirectStandardError = $true
            $irPsi.StandardOutputEncoding = [System.Text.Encoding]::UTF8
            $irPsi.StandardErrorEncoding = [System.Text.Encoding]::UTF8
            $irPsi.WorkingDirectory = $ScriptDir
            $irProc = [System.Diagnostics.Process]::Start($irPsi)
        } catch {
            Write-UpdateLog ("WARN: Failed to start ir-profile.js: " + $_.Exception.Message)
            $irProc = $null
        }
    }

    Write-UpdateLog ("START: engine=" + $cfgEngine + " useDb=" + $useBmzDb + " db=" + $targetDb + " csv=" + $CsvPath)
    $proc = [System.Diagnostics.Process]::Start($psi)
    $proc.WaitForExit()
    $radarExitCode = $proc.ExitCode

    if ($irProc) {
        try {
            $irOut = $irProc.StandardOutput.ReadToEnd()
            $irErr = $irProc.StandardError.ReadToEnd()
            $irProc.WaitForExit(15000) | Out-Null
            foreach ($line in ($irOut -split "`r?`n")) {
                if (-not [string]::IsNullOrWhiteSpace($line)) { Write-UpdateLog $line }
            }
            foreach ($line in ($irErr -split "`r?`n")) {
                if (-not [string]::IsNullOrWhiteSpace($line)) { Write-UpdateLog $line }
            }
        } catch {
            Write-UpdateLog ("WARN: IR profile update wait error: " + $_.Exception.Message)
        } finally {
            $irProc.Dispose()
        }
    }

    exit $radarExitCode
} finally {
    if ($acquired) {
        try { $mutex.ReleaseMutex() } catch {}
    }
    $mutex.Dispose()
}
