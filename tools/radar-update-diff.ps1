param(
    [string[]]$Folders = @(),
    [string]$CsvPath = "",
    [string]$LogPath = "",
    [string]$BmzDbPath = "",
    [switch]$NoGui
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$PluginRoot = Split-Path -Parent $ScriptDir
$SkinsRoot = $ScriptDir
$CliPath = Join-Path $ScriptDir "cli.js"
$ConfigPath = Join-Path $ScriptDir "gui-config.json"
$DefaultLogPath = Join-Path $ScriptDir "last-diff-update.log"
$BmzAppDataDir = Join-Path $env:APPDATA "BMZ Player"

function Test-BmzDataDir {
    param([string]$DirPath)
    if ([string]::IsNullOrWhiteSpace($DirPath) -or -not (Test-Path -LiteralPath $DirPath -PathType Container)) {
        return $false
    }
    return (
        (Test-Path -LiteralPath (Join-Path $DirPath "config.toml") -PathType Leaf) -or
        (Test-Path -LiteralPath (Join-Path $DirPath "library.db") -PathType Leaf)
    )
}

function Find-BmzDataDirFromScript {
    $cur = $ScriptDir
    for ($i = 0; $i -lt 8; $i++) {
        if ([string]::IsNullOrWhiteSpace($cur)) { break }
        if (Test-BmzDataDir $cur) {
            return $cur
        }
        $dataSub = Join-Path $cur "data"
        if (Test-BmzDataDir $dataSub) {
            return $dataSub
        }
        if ((Test-Path -LiteralPath (Join-Path $cur "bmz-player.exe") -PathType Leaf) -and (Test-Path -LiteralPath $dataSub -PathType Container)) {
            return $dataSub
        }
        $parent = Split-Path -Parent $cur
        if ($parent -eq $cur) { break }
        $cur = $parent
    }
    if (-not (Test-Path -LiteralPath (Join-Path $BmzAppDataDir "config.toml") -PathType Leaf)) {
        try {
            $procs = Get-Process -Name "bmz-player" -ErrorAction SilentlyContinue
            foreach ($proc in $procs) {
                $exePath = $proc.Path
                if (-not [string]::IsNullOrWhiteSpace($exePath)) {
                    $pData = Join-Path (Split-Path -Parent $exePath) "data"
                    if (Test-BmzDataDir $pData) { return $pData }
                }
            }
        } catch {}
    }
    return ""
}

function Find-BmzDataDirFromAncestor {
    param([string]$StartPath, [int]$MaxDepth = 3)
    if ([string]::IsNullOrWhiteSpace($StartPath)) { return "" }
    $cur = $StartPath
    if (Test-Path -LiteralPath $cur -PathType Leaf) {
        $cur = Split-Path -Parent $cur
    }
    for ($i = 0; $i -le $MaxDepth; $i++) {
        if ([string]::IsNullOrWhiteSpace($cur)) { break }
        if (Test-BmzDataDir $cur) { return $cur }
        $parent = Split-Path -Parent $cur
        if ($parent -eq $cur) { break }
        $cur = $parent
    }
    return ""
}

function Resolve-BmzDataDir {
    param(
        [string]$SongDbPath = "",
        [string]$SkinDir = ""
    )
    if (-not [string]::IsNullOrWhiteSpace($SongDbPath)) {
        $cand = Split-Path -Parent $SongDbPath
        if (Test-BmzDataDir $cand) { return $cand }
    }
    if (-not [string]::IsNullOrWhiteSpace($SkinDir)) {
        $cand = Find-BmzDataDirFromAncestor -StartPath $SkinDir -MaxDepth 3
        if ($cand -ne "") { return $cand }
    }
    if (-not [string]::IsNullOrWhiteSpace($DetectedBmzDataDir)) {
        return $DetectedBmzDataDir
    }
    return $BmzAppDataDir
}

$DetectedBmzDataDir = Find-BmzDataDirFromScript
$DefaultBmzDataDir = if ($DetectedBmzDataDir -ne "") { $DetectedBmzDataDir } else { $BmzAppDataDir }
$BmzConfigPath = Join-Path $DefaultBmzDataDir "config.toml"
$DefaultBmzDbPath = Join-Path $DefaultBmzDataDir "library.db"
$DefaultCsvPath = if ((Split-Path -Leaf $PluginRoot) -ieq "bms-radar") {
    Join-Path (Join-Path $PluginRoot "data") "radar.csv"
} else {
    Join-Path (Join-Path $DefaultBmzDataDir "skins\mz-select\customize\advanced\bms-radar\data") "radar.csv"
}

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
    $tomlDir = Split-Path -Parent $TomlPath
    $tomlParentDir = if ($tomlDir) { Split-Path -Parent $tomlDir } else { "" }
    $lines = Get-Content -LiteralPath $TomlPath -Encoding UTF8
    $inSongsRoot = $false
    $curPath = $null
    $curEnabled = $true

    $flush = {
        if ($inSongsRoot -and $curEnabled -and -not [string]::IsNullOrWhiteSpace($curPath)) {
            $resolved = $curPath
            if (-not [System.IO.Path]::IsPathRooted($resolved)) {
                $cand1 = if ($tomlDir) { Join-Path $tomlDir $resolved } else { $resolved }
                $cand2 = if ($tomlParentDir) { Join-Path $tomlParentDir $resolved } else { "" }
                if (Test-Path -LiteralPath $cand1 -PathType Container) {
                    $resolved = $cand1
                } elseif ($cand2 -ne "" -and (Test-Path -LiteralPath $cand2 -PathType Container)) {
                    $resolved = $cand2
                } else {
                    $resolved = $cand1
                }
            }
            $norm = Normalize-FolderPath $resolved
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
            } elseif ($line -match "^path\s*=\s*'(.*)'\s*$") {
                $curPath = $Matches[1]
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
$cfgSkinDir = ""
$cfgSongDbPath = ""
$cfgFolders = @()
$cfgCsvPath = ""
$guiCfg = $null
if (Test-Path -LiteralPath $ConfigPath -PathType Leaf) {
    try {
        $obj = (Get-Content -LiteralPath $ConfigPath -Raw -Encoding UTF8) | ConvertFrom-Json
        $guiCfg = $obj
        if ($obj.PSObject.Properties.Match("engine").Count -gt 0 -and $obj.engine) {
            $en = ([string]$obj.engine).Trim().ToLower()
            if ($en -in @("bmz", "beatoraja")) { $cfgEngine = $en }
        }
        if ($obj.PSObject.Properties.Match("skinDir").Count -gt 0 -and $obj.skinDir) {
            $cfgSkinDir = Normalize-FolderPath ([string]$obj.skinDir)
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
    } elseif (-not [string]::IsNullOrWhiteSpace($cfgSkinDir)) {
        $CsvPath = Join-Path $cfgSkinDir "customize\advanced\bms-radar\data\radar.csv"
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
            $activeBmzConfig = Join-Path (Resolve-BmzDataDir -SongDbPath $targetDb -SkinDir $cfgSkinDir) "config.toml"
            $Folders = @(Get-BmzSongRoots -TomlPath $activeBmzConfig)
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
    $argList.Add("--max-old-space-size=4096")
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
    $estSourceCode = "walkure"
    if ($guiCfg -and $guiCfg.PSObject.Properties.Match("estSource").Count -gt 0 -and -not [string]::IsNullOrWhiteSpace([string]$guiCfg.estSource)) {
        $es = ([string]$guiCfg.estSource).Trim().ToLower()
        if ($es -in @("all", "komasan", "walkure", "keiz", "none")) { $estSourceCode = $es }
    }
    $varCsvDir = Split-Path -Parent $CsvPath
    $varCsvExt = [System.IO.Path]::GetExtension($CsvPath)
    if ([string]::IsNullOrWhiteSpace($varCsvExt)) { $varCsvExt = ".csv" }
    if ($estSourceCode -eq "all") {
        $argList.Add("--est-source")
        $argList.Add("none")
        $walkureCsvPath = Join-Path $varCsvDir ("est_walkure" + $varCsvExt)
        $komasanCsvPath = Join-Path $varCsvDir ("est_komasan" + $varCsvExt)
        $keizCsvPath = Join-Path $varCsvDir ("est_keiz" + $varCsvExt)
        $argList.Add("--also-est-csv")
        $argList.Add((Format-ProcessArg ("walkure:" + $walkureCsvPath)))
        $argList.Add("--also-est-csv")
        $argList.Add((Format-ProcessArg ("komasan:" + $komasanCsvPath)))
        $argList.Add("--also-est-csv")
        $argList.Add((Format-ProcessArg ("keiz:" + $keizCsvPath)))
    } else {
        $argList.Add("--est-source")
        $argList.Add($estSourceCode)
    }
    $uid = "$PID`_$([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())"
    $progressTmpFile = Join-Path $env:TEMP "bms_radar_diff_progress_$uid.json"
    $argList.Add("--merge")
    $argList.Add("--progress-file")
    $argList.Add((Format-ProcessArg $progressTmpFile))
    $argList.Add("--log-file")
    $argList.Add((Format-ProcessArg $LogPath))

    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $nodeExe
    $psi.Arguments = [string]::Join(" ", $argList)
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardError = $true
    $psi.StandardErrorEncoding = [System.Text.Encoding]::UTF8
    $psi.WorkingDirectory = $SkinsRoot

    Write-UpdateLog ("START: engine=" + $cfgEngine + " useDb=" + $useBmzDb + " db=" + $targetDb + " csv=" + $CsvPath)
    $swAll = [System.Diagnostics.Stopwatch]::StartNew()
    $proc = [System.Diagnostics.Process]::Start($psi)
    $stderrTask = $proc.StandardError.ReadToEndAsync()
    $script:RadarExitCode = 0

    if ($NoGui) {
        $proc.WaitForExit()
        $script:RadarExitCode = $proc.ExitCode
        if ($script:RadarExitCode -ne 0) {
            try {
                if ($stderrTask.Wait(1500) -and -not [string]::IsNullOrWhiteSpace([string]$stderrTask.Result)) {
                    Write-UpdateLog ("[STDERR]`r`n" + ([string]$stderrTask.Result).Trim())
                }
            } catch {}
        }
    } else {
        Add-Type -AssemblyName System.Windows.Forms
        Add-Type -AssemblyName System.Drawing
        [System.Windows.Forms.Application]::EnableVisualStyles()

        $dlg = New-Object System.Windows.Forms.Form
        $dlg.Text = "bms-radar 差分更新"
        $dlg.ClientSize = New-Object System.Drawing.Size(480, 138)
        $dlg.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::FixedDialog
        $dlg.MaximizeBox = $false
        $dlg.MinimizeBox = $true
        $dlg.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen
        $dlg.Font = New-Object System.Drawing.Font("Meiryo UI", 9)

        $lblMain = New-Object System.Windows.Forms.Label
        $lblMain.Text = "差分更新を開始しています..."
        $lblMain.Font = New-Object System.Drawing.Font("Meiryo UI", 9.5, [System.Drawing.FontStyle]::Bold)
        $lblMain.Location = New-Object System.Drawing.Point(14, 14)
        $lblMain.Size = New-Object System.Drawing.Size(452, 22)
        $dlg.Controls.Add($lblMain)

        $lblSub = New-Object System.Windows.Forms.Label
        $engTag = if ($cfgEngine -eq "beatoraja") { "beatoraja / LR2oraja" } else { "BMZ Player" }
        $lblSub.Text = "対象: $engTag"
        $lblSub.ForeColor = [System.Drawing.Color]::DimGray
        $lblSub.Location = New-Object System.Drawing.Point(14, 38)
        $lblSub.Size = New-Object System.Drawing.Size(452, 20)
        $lblSub.AutoEllipsis = $true
        $dlg.Controls.Add($lblSub)

        $prg = New-Object System.Windows.Forms.ProgressBar
        $prg.Location = New-Object System.Drawing.Point(14, 66)
        $prg.Size = New-Object System.Drawing.Size(452, 20)
        $prg.Minimum = 0
        $prg.Maximum = 1000
        $prg.Style = [System.Windows.Forms.ProgressBarStyle]::Marquee
        $dlg.Controls.Add($prg)

        $btnAction = New-Object System.Windows.Forms.Button
        $btnAction.Text = "中止"
        $btnAction.Location = New-Object System.Drawing.Point(376, 98)
        $btnAction.Size = New-Object System.Drawing.Size(90, 28)
        $dlg.Controls.Add($btnAction)

        $script:DiffCancelled = $false
        $script:DiffFinished = $false
        $script:LastProg = $null
        $script:IrFlushed = $false
        $script:CloseAtUtc = $null

        $btnAction.Add_Click({
            if ($script:DiffFinished) {
                $dlg.Close()
                return
            }
            $script:DiffCancelled = $true
            $lblMain.Text = "中止しています..."
            $btnAction.Enabled = $false
            try { if ($proc -and -not $proc.HasExited) { $proc.Kill() } } catch {}
        })

        $dlg.Add_FormClosing({
            if (-not $script:DiffFinished) {
                $script:DiffCancelled = $true
                try { if ($proc -and -not $proc.HasExited) { $proc.Kill() } } catch {}
            }
        })

        $timer = New-Object System.Windows.Forms.Timer
        $timer.Interval = 150
        $timer.Add_Tick({
            if ($script:DiffFinished) {
                if ($script:CloseAtUtc -and ([DateTime]::UtcNow -ge $script:CloseAtUtc)) {
                    $timer.Stop()
                    $dlg.Close()
                }
                return
            }

            if (Test-Path -LiteralPath $progressTmpFile) {
                try {
                    $rawJson = [System.IO.File]::ReadAllText($progressTmpFile, [System.Text.Encoding]::UTF8)
                    if (-not [string]::IsNullOrWhiteSpace($rawJson)) {
                        $p = $rawJson | ConvertFrom-Json
                        $script:LastProg = $p
                        if ($p.phase -eq "scanning") {
                            if ($prg.Style -ne [System.Windows.Forms.ProgressBarStyle]::Marquee) {
                                $prg.Style = [System.Windows.Forms.ProgressBarStyle]::Marquee
                            }
                            $lblMain.Text = "曲DB / フォルダを走査中... ($($p.done) 件)"
                            if ($p.currentFile) { $lblSub.Text = [string]$p.currentFile }
                        } elseif ($p.phase -eq "analyzing") {
                            if ($prg.Style -ne [System.Windows.Forms.ProgressBarStyle]::Continuous) {
                                $prg.Style = [System.Windows.Forms.ProgressBarStyle]::Continuous
                            }
                            $tot = [Math]::Max(1, [int]$p.total)
                            $prg.Value = [Math]::Min(1000, [Math]::Max(0, [int][Math]::Round(([double]$p.done / $tot) * 1000)))
                            $lblMain.Text = "解析中: $($p.done) / $($p.total) (新規: $($p.analyzed), スキップ: $($p.skipped))"
                            if ($p.currentFile) { $lblSub.Text = [string]$p.currentFile }
                        } elseif ($p.phase -eq "extracting") {
                            if ($prg.Style -ne [System.Windows.Forms.ProgressBarStyle]::Marquee) {
                                $prg.Style = [System.Windows.Forms.ProgressBarStyle]::Marquee
                            }
                            $lblMain.Text = "アーカイブを展開中... ($($p.done) / $($p.total))"
                        } elseif ($p.phase -eq "writing") {
                            $prg.Style = [System.Windows.Forms.ProgressBarStyle]::Continuous
                            $prg.Value = 1000
                            $lblMain.Text = "CSV / Lua 書き込み中... (合計 $($p.totalOutputRows) 行)"
                            $lblSub.Text = if ($estSourceCode -eq "all") { "3ソース (walkure / komasan / keiz) を反映しています..." } else { "推定難易度データ ($estSourceCode) を反映しています..." }
                        }
                    }
                } catch {}
            }

            if ($proc.HasExited) {
                $script:DiffFinished = $true
                $swAll.Stop()
                $sec = [Math]::Round($swAll.Elapsed.TotalSeconds, 1)
                $prg.Style = [System.Windows.Forms.ProgressBarStyle]::Continuous
                $btnAction.Text = "閉じる"
                $btnAction.Enabled = $true

                if ($script:DiffCancelled) {
                    $script:RadarExitCode = 1
                    $prg.Value = 0
                    $lblMain.Text = "中止しました"
                    $lblSub.Text = "ユーザー操作により処理を中断しました。"
                    $script:CloseAtUtc = [DateTime]::UtcNow.AddMilliseconds(800)
                } elseif ($proc.ExitCode -eq 0) {
                    $script:RadarExitCode = 0
                    $prg.Value = 1000
                    if ($script:LastProg) {
                        $lblMain.Text = "差分更新が完了しました ($($sec)秒)"
                        $lblSub.Text = "合計 $($script:LastProg.totalOutputRows) 行 (新規: $($script:LastProg.analyzed), スキップ: $($script:LastProg.skipped), エラー: $($script:LastProg.errors))"
                    } else {
                        $lblMain.Text = "差分更新が完了しました ($($sec)秒)"
                        $lblSub.Text = "すべての更新が正常に完了しました。"
                    }
                    $script:CloseAtUtc = [DateTime]::UtcNow.AddMilliseconds(1200)
                } else {
                    $script:RadarExitCode = $proc.ExitCode
                    try {
                        if ($stderrTask.Wait(1500) -and -not [string]::IsNullOrWhiteSpace([string]$stderrTask.Result)) {
                            Write-UpdateLog ("[STDERR]`r`n" + ([string]$stderrTask.Result).Trim())
                        }
                    } catch {}
                    $lblMain.Text = "エラーで終了しました (コード: $($script:RadarExitCode))"
                    $lblSub.Text = "ログを確認してください: $LogPath"
                }
            }
        })

        $timer.Start()
        [void]$dlg.ShowDialog()
        $timer.Stop()
        $timer.Dispose()
        $dlg.Dispose()
    }

    try { $proc.Dispose() } catch {}
    if (Test-Path -LiteralPath $progressTmpFile) {
        Remove-Item -LiteralPath $progressTmpFile -Force -ErrorAction SilentlyContinue
    }

    exit $script:RadarExitCode
} finally {
    if ($acquired) {
        try { $mutex.ReleaseMutex() } catch {}
    }
    $mutex.Dispose()
}
