param(
    [switch]$SelfTest,
    [switch]$Setup,
    [switch]$SkipSetup
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$CliPath = Join-Path $ScriptDir "cli.js"
$ConfigPath = Join-Path $ScriptDir "gui-config.json"
$BmzAppDataDir = Join-Path $env:APPDATA "BMZ Player"

$WizardScriptPath = Join-Path $ScriptDir "setup-wizard.ps1"
$script:WizardLoaded = $false
if (Test-Path -LiteralPath $WizardScriptPath -PathType Leaf) {
    . $WizardScriptPath
    $script:WizardLoaded = $true
}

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
    # If AppData config.toml does not exist, try detecting a running bmz-player.exe portable instance
    if (-not (Test-Path -LiteralPath (Join-Path $BmzAppDataDir "config.toml") -PathType Leaf)) {
        try {
            $procs = Get-Process -Name "bmz-player" -ErrorAction SilentlyContinue
            foreach ($proc in $procs) {
                $exePath = $proc.Path
                if (-not [string]::IsNullOrWhiteSpace($exePath)) {
                    $exeDir = Split-Path -Parent $exePath
                    $pData = Join-Path $exeDir "data"
                    if (Test-BmzDataDir $pData) {
                        return $pData
                    }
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
        if (Test-BmzDataDir $cur) {
            return $cur
        }
        $parent = Split-Path -Parent $cur
        if ($parent -eq $cur) { break }
        $cur = $parent
    }
    return ""
}

function Resolve-BmzDataDir {
    param(
        [string]$SongDbPath = "",
        [string]$SkinDir = "",
        [string]$ScoreDbPath = ""
    )
    if (-not [string]::IsNullOrWhiteSpace($SongDbPath)) {
        $cand = Split-Path -Parent $SongDbPath
        if (Test-BmzDataDir $cand) { return $cand }
    }
    if (-not [string]::IsNullOrWhiteSpace($SkinDir)) {
        $cand = Find-BmzDataDirFromAncestor -StartPath $SkinDir -MaxDepth 3
        if ($cand -ne "") { return $cand }
    }
    if (-not [string]::IsNullOrWhiteSpace($ScoreDbPath)) {
        $cand = Find-BmzDataDirFromAncestor -StartPath $ScoreDbPath -MaxDepth 3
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

function Find-SkinDirInRoot {
    param([string]$SkinsBase)
    if ([string]::IsNullOrWhiteSpace($SkinsBase) -or -not (Test-Path -LiteralPath $SkinsBase -PathType Container)) {
        return ""
    }
    # Priority 1: folder already containing customize\advanced\bms-radar
    foreach ($name in @("mz-select", "m_select", "m-select")) {
        $cand = Join-Path $SkinsBase $name
        if (Test-Path -LiteralPath (Join-Path $cand "customize\advanced\bms-radar") -PathType Container) {
            return $cand
        }
    }
    # Priority 2: any subfolder containing customize\advanced\bms-radar
    try {
        foreach ($d in (Get-ChildItem -LiteralPath $SkinsBase -Directory -ErrorAction SilentlyContinue)) {
            if (Test-Path -LiteralPath (Join-Path $d.FullName "customize\advanced\bms-radar") -PathType Container) {
                return $d.FullName
            }
        }
    } catch {}
    # Priority 3: standard folder names
    foreach ($name in @("mz-select", "m_select", "m-select")) {
        $cand = Join-Path $SkinsBase $name
        if (Test-Path -LiteralPath $cand -PathType Container) {
            return $cand
        }
    }
    return ""
}

function Detect-SkinDirFromScript {
    # Legacy layout: <skinDir>\customize\advanced\bms-radar\tools
    $p1 = Split-Path -Parent $ScriptDir
    if ($p1 -and (Split-Path -Leaf $p1) -ieq "bms-radar") {
        $p2 = Split-Path -Parent $p1
        if ($p2 -and (Split-Path -Leaf $p2) -ieq "advanced") {
            $p3 = Split-Path -Parent $p2
            if ($p3 -and (Split-Path -Leaf $p3) -ieq "customize") {
                return (Split-Path -Parent $p3)
            }
        }
    }
    return ""
}

function Resolve-SkinDirForEngine {
    param(
        [string]$Engine,
        [string]$SongDbPath = "",
        [string]$ScoreDbPath = ""
    )
    if ($Engine -eq "beatoraja") {
        $bRoot = if (-not [string]::IsNullOrWhiteSpace($SongDbPath)) { Split-Path -Parent $SongDbPath } else { $DetectedBeatorajaRoot }
        if (-not [string]::IsNullOrWhiteSpace($bRoot)) {
            $found = Find-SkinDirInRoot (Join-Path $bRoot "skin")
            if ($found -ne "") { return $found }
            return (Join-Path $bRoot "skin\m_select")
        }
        return ""
    }
    $bmzData = Resolve-BmzDataDir -SongDbPath $SongDbPath -ScoreDbPath $ScoreDbPath
    $bmzFound = Find-SkinDirInRoot (Join-Path $bmzData "skins")
    if ($bmzFound -ne "") { return $bmzFound }
    if ($bmzData -ne $BmzAppDataDir) {
        $appFound = Find-SkinDirInRoot (Join-Path $BmzAppDataDir "skins")
        if ($appFound -ne "") { return $appFound }
    }
    return (Join-Path $bmzData "skins\mz-select")
}

function Get-DataDirFromSkinDir {
    param([string]$SkinDir)
    if (-not [string]::IsNullOrWhiteSpace($SkinDir)) {
        return (Join-Path $SkinDir "customize\advanced\bms-radar\data")
    }
    return (Join-Path (Split-Path -Parent $ScriptDir) "data")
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

function Find-LatestScoreDb {
    param([string]$SearchRoot)
    if ([string]::IsNullOrWhiteSpace($SearchRoot) -or -not (Test-Path -LiteralPath $SearchRoot -PathType Container)) {
        return ""
    }
    $cands = New-Object System.Collections.Generic.List[object]
    try {
        $dirs = Get-ChildItem -LiteralPath $SearchRoot -Directory -ErrorAction SilentlyContinue
        foreach ($d in $dirs) {
            $cand = Join-Path $d.FullName "score.db"
            if (Test-Path -LiteralPath $cand -PathType Leaf) {
                $fi = Get-Item -LiteralPath $cand
                $cands.Add([PSCustomObject]@{
                    Name = $d.Name
                    Path = $cand
                    Length = [int64]$fi.Length
                    LastWriteUtc = $fi.LastWriteTimeUtc
                    IsDefault = ($d.Name -ieq "default")
                })
            }
        }
    } catch {}
    if ($cands.Count -eq 0) { return "" }
    if ($cands.Count -eq 1) { return [string]$cands[0].Path }

    $maxLen = [int64]0
    foreach ($c in $cands) {
        if ($c.Length -gt $maxLen) { $maxLen = $c.Length }
    }
    $filtered = New-Object System.Collections.Generic.List[object]
    # Skip nearly-empty initial DBs (< 320 KB) when at least one populated DB (>= 512 KB) exists
    if ($maxLen -ge 524288) {
        foreach ($c in $cands) {
            if ($c.Length -ge 327680) { $filtered.Add($c) }
        }
    }
    if ($filtered.Count -eq 0) {
        foreach ($c in $cands) { $filtered.Add($c) }
    }

    # Prefer non-default profiles of comparable size (>= 25% of max), then largest size, then newest mtime
    $nonDefaultMajor = New-Object System.Collections.Generic.List[object]
    foreach ($c in $filtered) {
        if (-not $c.IsDefault -and $c.Length -ge ($maxLen * 0.25)) {
            $nonDefaultMajor.Add($c)
        }
    }
    if ($nonDefaultMajor.Count -gt 0) {
        $pool = $nonDefaultMajor
    } else {
        $pool = $filtered
    }
    $best = $pool[0]
    for ($i = 1; $i -lt $pool.Count; $i++) {
        $cur = $pool[$i]
        if ($cur.Length -gt $best.Length -or ($cur.Length -eq $best.Length -and $cur.LastWriteUtc -gt $best.LastWriteUtc)) {
            $best = $cur
        }
    }
    return [string]$best.Path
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

$DetectedBeatorajaRoot = Find-BeatorajaRootFromScript
$DefaultEngine = if ($DetectedBeatorajaRoot -ne "") { "beatoraja" } else { "bmz" }
$DefaultSongDbPath = if ($DefaultEngine -eq "beatoraja") {
    Join-Path $DetectedBeatorajaRoot "songdata.db"
} else {
    $DefaultBmzDbPath
}
$DefaultScoreDbPath = if ($DefaultEngine -eq "beatoraja") {
    Find-LatestScoreDb (Join-Path $DetectedBeatorajaRoot "player")
} else {
    Find-LatestScoreDb (Join-Path $DefaultBmzDataDir "profiles")
}
$ScriptSkinDir = Detect-SkinDirFromScript
$DefaultSkinDir = if ($ScriptSkinDir -ne "") { $ScriptSkinDir } else { Resolve-SkinDirForEngine -Engine $DefaultEngine -SongDbPath $DefaultSongDbPath }
$DataDir = Get-DataDirFromSkinDir $DefaultSkinDir
$DefaultCsvPath = Join-Path $DataDir "radar.csv"
$DefaultKomasanCsvPath = Join-Path $DataDir "radar_komasan.csv"
$DefaultWalkureCsvPath = Join-Path $DataDir "radar_walkure.csv"
$DefaultKeizCsvPath = Join-Path $DataDir "radar_keiz.csv"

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
    if ($script:WizardLoaded -and (Get-Command "Find-NodeExeSafe" -ErrorAction SilentlyContinue)) {
        return (Find-NodeExeSafe)
    }
    $cmd = Get-Command "node" -ErrorAction SilentlyContinue
    if ($cmd -and (Test-Path -LiteralPath $cmd.Source)) {
        return $cmd.Source
    }
    foreach ($fb in @("C:\Program Files\nodejs\node.exe", (Join-Path $env:LOCALAPPDATA "Programs\nodejs\node.exe"))) {
        if (Test-Path -LiteralPath $fb) { return $fb }
    }
    return $null
}

function Load-GuiConfig {
    $cfg = @{
        engine = $DefaultEngine
        skinDir = $DefaultSkinDir
        songDbPath = $DefaultSongDbPath
        scoreDbPath = $DefaultScoreDbPath
        folders = @()
        csvPath = $DefaultCsvPath
        mergeMode = $true
        useBmzDb = $true
        estSource = "walkure"
        setupCompleted = $false
    }
    if (Test-Path -LiteralPath $ConfigPath -PathType Leaf) {
        try {
            $raw = Get-Content -LiteralPath $ConfigPath -Raw -Encoding UTF8
            $obj = $raw | ConvertFrom-Json
            if ($obj.PSObject.Properties.Match("engine").Count -gt 0 -and $obj.engine) {
                $en = ([string]$obj.engine).Trim().ToLower()
                if ($en -in @("bmz", "beatoraja")) { $cfg.engine = $en }
            }
            $hasSongDb = ($obj.PSObject.Properties.Match("songDbPath").Count -gt 0 -and -not [string]::IsNullOrWhiteSpace([string]$obj.songDbPath))
            $hasScoreDb = ($obj.PSObject.Properties.Match("scoreDbPath").Count -gt 0 -and -not [string]::IsNullOrWhiteSpace([string]$obj.scoreDbPath))
            $hasSkinDir = ($obj.PSObject.Properties.Match("skinDir").Count -gt 0 -and -not [string]::IsNullOrWhiteSpace([string]$obj.skinDir))
            if ($hasSkinDir) {
                $cfg.skinDir = Normalize-FolderPath ([string]$obj.skinDir)
            }
            if ($hasSongDb) {
                $cfg.songDbPath = [string]$obj.songDbPath
            }
            if ($hasScoreDb) {
                $cfg.scoreDbPath = [string]$obj.scoreDbPath
            }
            if ($cfg.engine -eq "bmz" -and $hasSkinDir -and (-not $hasSongDb -or -not $hasScoreDb)) {
                $bmzFromSkin = Find-BmzDataDirFromAncestor -StartPath $cfg.skinDir -MaxDepth 3
                if ($bmzFromSkin -ne "") {
                    if (-not $hasSongDb) {
                        $candSong = Join-Path $bmzFromSkin "library.db"
                        if (Test-Path -LiteralPath $candSong -PathType Leaf) { $cfg.songDbPath = $candSong }
                    }
                    if (-not $hasScoreDb) {
                        $candScore = Find-LatestScoreDb (Join-Path $bmzFromSkin "profiles")
                        if ($candScore -ne "") { $cfg.scoreDbPath = $candScore }
                    }
                }
            }
            if ($obj.csvPath) { $cfg.csvPath = [string]$obj.csvPath }
            if ($null -ne $obj.mergeMode) { $cfg.mergeMode = [bool]$obj.mergeMode }
            if ($obj.PSObject.Properties.Match("useBmzDb").Count -gt 0 -and $null -ne $obj.useBmzDb) {
                $cfg.useBmzDb = [bool]$obj.useBmzDb
            }
            if ($obj.PSObject.Properties.Match("estSource").Count -gt 0 -and $obj.estSource) {
                $es = ([string]$obj.estSource).Trim().ToLower()
                if ($es -eq "both" -or $es -eq "bmsir") { $es = "all" }
                if ($es -in @("all", "komasan", "walkure", "keiz", "none")) { $cfg.estSource = $es }
            }
            if ($obj.PSObject.Properties.Match("setupCompleted").Count -gt 0 -and $null -ne $obj.setupCompleted) {
                $cfg.setupCompleted = [bool]$obj.setupCompleted
            }
            if ($obj.folders) {
                $list = @()
                foreach ($f in $obj.folders) {
                    $nf = Normalize-FolderPath ([string]$f)
                    if ($nf -ne "") { $list += $nf }
                }
                $cfg.folders = $list
            }
        } catch {
            # Ignore corrupted config and fall back to defaults
        }
    }
    return $cfg
}

function Save-GuiConfig {
    param(
        [string]$Engine = "bmz",
        [string]$SkinDir = "",
        [string]$SongDbPath = "",
        [string]$ScoreDbPath = "",
        [string[]]$Folders,
        [string]$CsvPath,
        [bool]$MergeMode,
        [bool]$UseBmzDb = $true,
        [string]$EstSource = "walkure",
        [bool]$SetupCompleted = $false
    )
    try {
        $obj = [ordered]@{
            engine = $Engine
            skinDir = $SkinDir
            songDbPath = $SongDbPath
            scoreDbPath = $ScoreDbPath
            folders = @($Folders)
            csvPath = $CsvPath
            mergeMode = $MergeMode
            useBmzDb = $UseBmzDb
            estSource = $EstSource
            setupCompleted = $SetupCompleted
        }
        $json = $obj | ConvertTo-Json -Depth 3
        [System.IO.File]::WriteAllText($ConfigPath, $json, [System.Text.UTF8Encoding]::new($false))
    } catch {
        # Ignore config save error
    }
}

# --- Build Form ---
$form = New-Object System.Windows.Forms.Form
$form.Text = "bms-radar"
$form.ClientSize = New-Object System.Drawing.Size(694, 804)
$form.MinimumSize = New-Object System.Drawing.Size(656, 760)
$form.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen
$form.Font = New-Object System.Drawing.Font("Meiryo UI", 9)

$tabControl = New-Object System.Windows.Forms.TabControl
$tabControl.Location = New-Object System.Drawing.Point(6, 6)
$tabControl.Size = New-Object System.Drawing.Size(682, 792)
$tabControl.Anchor = "Top,Bottom,Left,Right"
$form.Controls.Add($tabControl)

$tabMain = New-Object System.Windows.Forms.TabPage
$tabMain.Text = "レーダー更新"
$tabMain.Size = New-Object System.Drawing.Size(674, 764)
$tabMain.UseVisualStyleBackColor = $true
$tabMain.SuspendLayout()
[void]$tabControl.TabPages.Add($tabMain)

$tabSettings = New-Object System.Windows.Forms.TabPage
$tabSettings.Text = "設定（本体・DB）"
$tabSettings.Size = New-Object System.Drawing.Size(674, 764)
$tabSettings.UseVisualStyleBackColor = $true
$tabSettings.SuspendLayout()
[void]$tabControl.TabPages.Add($tabSettings)

# === Tab 2: Settings ===
# A. Engine & DB Settings Group
$grpEngine = New-Object System.Windows.Forms.GroupBox
$grpEngine.Text = "1. 使用本体・スキン・DB設定（BMZ Player / beatoraja・LR2oraja 共通）"
$grpEngine.Location = New-Object System.Drawing.Point(10, 10)
$grpEngine.Size = New-Object System.Drawing.Size(652, 142)
$grpEngine.Anchor = "Top,Left,Right"
$tabSettings.Controls.Add($grpEngine)

$lblEngine = New-Object System.Windows.Forms.Label
$lblEngine.Text = "使用本体:"
$lblEngine.Location = New-Object System.Drawing.Point(12, 26)
$lblEngine.Size = New-Object System.Drawing.Size(82, 20)
$grpEngine.Controls.Add($lblEngine)

$rdoEngineBmz = New-Object System.Windows.Forms.RadioButton
$rdoEngineBmz.Text = "BMZ Player"
$rdoEngineBmz.Location = New-Object System.Drawing.Point(100, 24)
$rdoEngineBmz.Size = New-Object System.Drawing.Size(110, 22)
$grpEngine.Controls.Add($rdoEngineBmz)

$rdoEngineBeatoraja = New-Object System.Windows.Forms.RadioButton
$rdoEngineBeatoraja.Text = "beatoraja / LR2oraja"
$rdoEngineBeatoraja.Location = New-Object System.Drawing.Point(218, 24)
$rdoEngineBeatoraja.Size = New-Object System.Drawing.Size(170, 22)
$grpEngine.Controls.Add($rdoEngineBeatoraja)

$lblSkinDir = New-Object System.Windows.Forms.Label
$lblSkinDir.Text = "スキンフォルダ:"
$lblSkinDir.Location = New-Object System.Drawing.Point(12, 54)
$lblSkinDir.Size = New-Object System.Drawing.Size(88, 20)
$grpEngine.Controls.Add($lblSkinDir)

$txtSkinDir = New-Object System.Windows.Forms.TextBox
$txtSkinDir.Location = New-Object System.Drawing.Point(100, 51)
$txtSkinDir.Size = New-Object System.Drawing.Size(440, 23)
$txtSkinDir.Anchor = "Top,Left,Right"
$grpEngine.Controls.Add($txtSkinDir)

$btnBrowseSkinDir = New-Object System.Windows.Forms.Button
$btnBrowseSkinDir.Text = "参照..."
$btnBrowseSkinDir.Location = New-Object System.Drawing.Point(550, 50)
$btnBrowseSkinDir.Size = New-Object System.Drawing.Size(90, 25)
$btnBrowseSkinDir.Anchor = "Top,Right"
$grpEngine.Controls.Add($btnBrowseSkinDir)

$lblSongDb = New-Object System.Windows.Forms.Label
$lblSongDb.Text = "曲DB:"
$lblSongDb.Location = New-Object System.Drawing.Point(12, 83)
$lblSongDb.Size = New-Object System.Drawing.Size(82, 20)
$grpEngine.Controls.Add($lblSongDb)

$txtSongDbPath = New-Object System.Windows.Forms.TextBox
$txtSongDbPath.Location = New-Object System.Drawing.Point(100, 80)
$txtSongDbPath.Size = New-Object System.Drawing.Size(440, 23)
$txtSongDbPath.Anchor = "Top,Left,Right"
$grpEngine.Controls.Add($txtSongDbPath)

$btnBrowseSongDb = New-Object System.Windows.Forms.Button
$btnBrowseSongDb.Text = "参照..."
$btnBrowseSongDb.Location = New-Object System.Drawing.Point(550, 79)
$btnBrowseSongDb.Size = New-Object System.Drawing.Size(90, 25)
$btnBrowseSongDb.Anchor = "Top,Right"
$grpEngine.Controls.Add($btnBrowseSongDb)

$lblScoreDb = New-Object System.Windows.Forms.Label
$lblScoreDb.Text = "スコアDB:"
$lblScoreDb.Location = New-Object System.Drawing.Point(12, 112)
$lblScoreDb.Size = New-Object System.Drawing.Size(82, 20)
$grpEngine.Controls.Add($lblScoreDb)

$txtScoreDbPath = New-Object System.Windows.Forms.TextBox
$txtScoreDbPath.Location = New-Object System.Drawing.Point(100, 109)
$txtScoreDbPath.Size = New-Object System.Drawing.Size(440, 23)
$txtScoreDbPath.Anchor = "Top,Left,Right"
$grpEngine.Controls.Add($txtScoreDbPath)

$btnBrowseScoreDb = New-Object System.Windows.Forms.Button
$btnBrowseScoreDb.Text = "参照..."
$btnBrowseScoreDb.Location = New-Object System.Drawing.Point(550, 108)
$btnBrowseScoreDb.Size = New-Object System.Drawing.Size(90, 25)
$btnBrowseScoreDb.Anchor = "Top,Right"
$grpEngine.Controls.Add($btnBrowseScoreDb)

# Settings Action Buttons
$btnSaveSettings = New-Object System.Windows.Forms.Button
$btnSaveSettings.Text = "設定を保存"
$btnSaveSettings.Location = New-Object System.Drawing.Point(10, 168)
$btnSaveSettings.Size = New-Object System.Drawing.Size(140, 34)
$btnSaveSettings.Font = New-Object System.Drawing.Font("Meiryo UI", 9.5, [System.Drawing.FontStyle]::Bold)
$tabSettings.Controls.Add($btnSaveSettings)

$lblSettingsHint = New-Object System.Windows.Forms.Label
$lblSettingsHint.Text = "※ 画面を閉じるときや更新実行時にも設定は自動保存されます。"
$lblSettingsHint.ForeColor = [System.Drawing.Color]::DimGray
$lblSettingsHint.Location = New-Object System.Drawing.Point(10, 210)
$lblSettingsHint.Size = New-Object System.Drawing.Size(652, 20)
$tabSettings.Controls.Add($lblSettingsHint)

$grpSetupTools = New-Object System.Windows.Forms.GroupBox
$grpSetupTools.Text = "2. 初期セットアップ・環境チェック"
$grpSetupTools.Location = New-Object System.Drawing.Point(10, 244)
$grpSetupTools.Size = New-Object System.Drawing.Size(652, 92)
$grpSetupTools.Anchor = "Top,Left,Right"
$tabSettings.Controls.Add($grpSetupTools)

$lblSettingsNode = New-Object System.Windows.Forms.Label
$lblSettingsNode.Text = "Node.js: 確認中..."
$lblSettingsNode.Location = New-Object System.Drawing.Point(12, 24)
$lblSettingsNode.Size = New-Object System.Drawing.Size(628, 22)
$lblSettingsNode.Anchor = "Top,Left,Right"
$grpSetupTools.Controls.Add($lblSettingsNode)

$btnOpenWizardFromSettings = New-Object System.Windows.Forms.Button
$btnOpenWizardFromSettings.Text = "導入ウィザードを開く"
$btnOpenWizardFromSettings.Location = New-Object System.Drawing.Point(12, 52)
$btnOpenWizardFromSettings.Size = New-Object System.Drawing.Size(230, 28)
$grpSetupTools.Controls.Add($btnOpenWizardFromSettings)

$btnReinstallSkin = New-Object System.Windows.Forms.Button
$btnReinstallSkin.Text = "スキンパーツを再配置"
$btnReinstallSkin.Location = New-Object System.Drawing.Point(252, 52)
$btnReinstallSkin.Size = New-Object System.Drawing.Size(180, 28)
$grpSetupTools.Controls.Add($btnReinstallSkin)

# === Tab 1: Main Radar Update ===
# 0. Quick Action Bar
$grpQuick = New-Object System.Windows.Forms.GroupBox
$grpQuick.Text = "クイック操作（普段使い）"
$grpQuick.Location = New-Object System.Drawing.Point(10, 6)
$grpQuick.Size = New-Object System.Drawing.Size(652, 60)
$grpQuick.Anchor = "Top,Left,Right"
$tabMain.Controls.Add($grpQuick)

$btnQuickUpdate = New-Object System.Windows.Forms.Button
$btnQuickUpdate.Text = "レーダーを更新する（差分更新）"
$btnQuickUpdate.Location = New-Object System.Drawing.Point(12, 19)
$btnQuickUpdate.Size = New-Object System.Drawing.Size(248, 33)
$btnQuickUpdate.Font = New-Object System.Drawing.Font("Meiryo UI", 9.5, [System.Drawing.FontStyle]::Bold)
$btnQuickUpdate.BackColor = [System.Drawing.Color]::FromArgb(220, 238, 255)
$grpQuick.Controls.Add($btnQuickUpdate)

$btnQuickAnalytics = New-Object System.Windows.Forms.Button
$btnQuickAnalytics.Text = "プレイ解析レポートを開く"
$btnQuickAnalytics.Location = New-Object System.Drawing.Point(268, 19)
$btnQuickAnalytics.Size = New-Object System.Drawing.Size(194, 33)
$btnQuickAnalytics.Font = New-Object System.Drawing.Font("Meiryo UI", 9, [System.Drawing.FontStyle]::Bold)
$grpQuick.Controls.Add($btnQuickAnalytics)

$btnQuickWizard = New-Object System.Windows.Forms.Button
$btnQuickWizard.Text = "導入ウィザード"
$btnQuickWizard.Location = New-Object System.Drawing.Point(470, 19)
$btnQuickWizard.Size = New-Object System.Drawing.Size(146, 33)
$grpQuick.Controls.Add($btnQuickWizard)

# 1. Target Folders Group
$grpFolders = New-Object System.Windows.Forms.GroupBox
$grpFolders.Text = "1. 解析対象フォルダ（複数指定・エクスプローラーからのドラッグ＆ドロップ可）"
$grpFolders.Location = New-Object System.Drawing.Point(10, 74)
$grpFolders.Size = New-Object System.Drawing.Size(652, 152)
$grpFolders.Anchor = "Top,Left,Right"
$tabMain.Controls.Add($grpFolders)

$lstFolders = New-Object System.Windows.Forms.ListBox
$lstFolders.Location = New-Object System.Drawing.Point(12, 20)
$lstFolders.Size = New-Object System.Drawing.Size(470, 120)
$lstFolders.Anchor = "Top,Bottom,Left,Right"
$lstFolders.HorizontalScrollbar = $true
$lstFolders.SelectionMode = [System.Windows.Forms.SelectionMode]::MultiExtended
$lstFolders.AllowDrop = $true
$grpFolders.Controls.Add($lstFolders)

$btnAddFolder = New-Object System.Windows.Forms.Button
$btnAddFolder.Text = "フォルダ追加..."
$btnAddFolder.Location = New-Object System.Drawing.Point(492, 20)
$btnAddFolder.Size = New-Object System.Drawing.Size(152, 27)
$btnAddFolder.Anchor = "Top,Right"
$grpFolders.Controls.Add($btnAddFolder)

$btnRemoveFolder = New-Object System.Windows.Forms.Button
$btnRemoveFolder.Text = "選択削除"
$btnRemoveFolder.Location = New-Object System.Drawing.Point(492, 51)
$btnRemoveFolder.Size = New-Object System.Drawing.Size(152, 27)
$btnRemoveFolder.Anchor = "Top,Right"
$grpFolders.Controls.Add($btnRemoveFolder)

$btnClearFolders = New-Object System.Windows.Forms.Button
$btnClearFolders.Text = "全クリア"
$btnClearFolders.Location = New-Object System.Drawing.Point(492, 82)
$btnClearFolders.Size = New-Object System.Drawing.Size(152, 27)
$btnClearFolders.Anchor = "Top,Right"
$grpFolders.Controls.Add($btnClearFolders)

$btnLoadBmz = New-Object System.Windows.Forms.Button
$btnLoadBmz.Text = "BMZ設定から読込"
$btnLoadBmz.Location = New-Object System.Drawing.Point(492, 113)
$btnLoadBmz.Size = New-Object System.Drawing.Size(152, 27)
$btnLoadBmz.Anchor = "Top,Right"
$grpFolders.Controls.Add($btnLoadBmz)

# 2. Output CSV Group
$grpCsv = New-Object System.Windows.Forms.GroupBox
$grpCsv.Text = "2. 出力・更新するレーダー CSV ファイル（radar.csv）"
$grpCsv.Location = New-Object System.Drawing.Point(10, 232)
$grpCsv.Size = New-Object System.Drawing.Size(652, 56)
$grpCsv.Anchor = "Top,Left,Right"
$tabMain.Controls.Add($grpCsv)

$txtCsvPath = New-Object System.Windows.Forms.TextBox
$txtCsvPath.Location = New-Object System.Drawing.Point(12, 22)
$txtCsvPath.Size = New-Object System.Drawing.Size(528, 24)
$txtCsvPath.Anchor = "Top,Left,Right"
$grpCsv.Controls.Add($txtCsvPath)

$btnBrowseCsv = New-Object System.Windows.Forms.Button
$btnBrowseCsv.Text = "参照..."
$btnBrowseCsv.Location = New-Object System.Drawing.Point(550, 20)
$btnBrowseCsv.Size = New-Object System.Drawing.Size(90, 26)
$btnBrowseCsv.Anchor = "Top,Right"
$grpCsv.Controls.Add($btnBrowseCsv)

# 3. Radar Estimation Group
$grpMode = New-Object System.Windows.Forms.GroupBox
$grpMode.Text = "3. レーダー推定（更新モード・走査方式・実行）"
$grpMode.Location = New-Object System.Drawing.Point(10, 294)
$grpMode.Size = New-Object System.Drawing.Size(652, 136)
$grpMode.Anchor = "Top,Left,Right"
$tabMain.Controls.Add($grpMode)

$rdoMerge = New-Object System.Windows.Forms.RadioButton
$rdoMerge.Text = "差分更新（おすすめ：未登録の譜面のみ解析して既存CSVに追記・別フォルダ分も保持）"
$rdoMerge.Location = New-Object System.Drawing.Point(14, 21)
$rdoMerge.Size = New-Object System.Drawing.Size(624, 22)
$rdoMerge.Anchor = "Top,Left,Right"
$grpMode.Controls.Add($rdoMerge)

$rdoRebuild = New-Object System.Windows.Forms.RadioButton
$rdoRebuild.Text = "再計算（既存譜面も解析し直す ※「選択フォルダのみ更新」時は他フォルダ分を保持）"
$rdoRebuild.Location = New-Object System.Drawing.Point(14, 44)
$rdoRebuild.Size = New-Object System.Drawing.Size(624, 22)
$rdoRebuild.Anchor = "Top,Left,Right"
$grpMode.Controls.Add($rdoRebuild)

$chkUseBmzDb = New-Object System.Windows.Forms.CheckBox
$chkUseBmzDb.Text = "曲DB (library.db / songdata.db) で高速走査（既存曲はスキップ・新規導入のみ実ファイル走査）"
$chkUseBmzDb.Location = New-Object System.Drawing.Point(14, 68)
$chkUseBmzDb.Size = New-Object System.Drawing.Size(624, 22)
$chkUseBmzDb.Anchor = "Top,Left,Right"
$grpMode.Controls.Add($chkUseBmzDb)

$btnStart = New-Object System.Windows.Forms.Button
$btnStart.Text = "全フォルダ更新"
$btnStart.Location = New-Object System.Drawing.Point(14, 96)
$btnStart.Size = New-Object System.Drawing.Size(150, 32)
$btnStart.Font = New-Object System.Drawing.Font("Meiryo UI", 9.5, [System.Drawing.FontStyle]::Bold)
$grpMode.Controls.Add($btnStart)

$btnStartSelected = New-Object System.Windows.Forms.Button
$btnStartSelected.Text = "選択フォルダのみ更新"
$btnStartSelected.Location = New-Object System.Drawing.Point(172, 96)
$btnStartSelected.Size = New-Object System.Drawing.Size(232, 32)
$btnStartSelected.Font = New-Object System.Drawing.Font("Meiryo UI", 9.5, [System.Drawing.FontStyle]::Bold)
$grpMode.Controls.Add($btnStartSelected)

$btnCancel = New-Object System.Windows.Forms.Button
$btnCancel.Text = "中止"
$btnCancel.Location = New-Object System.Drawing.Point(412, 96)
$btnCancel.Size = New-Object System.Drawing.Size(90, 32)
$btnCancel.Enabled = $false
$grpMode.Controls.Add($btnCancel)

# 4. Difficulty Estimation Group
$grpEst = New-Object System.Windows.Forms.GroupBox
$grpEst.Text = "4. 難易度推定（推定ソース選択・推定値のみ個別反映）"
$grpEst.Location = New-Object System.Drawing.Point(10, 438)
$grpEst.Size = New-Object System.Drawing.Size(652, 84)
$grpEst.Anchor = "Top,Left,Right"
$tabMain.Controls.Add($grpEst)

$lblEstSource = New-Object System.Windows.Forms.Label
$lblEstSource.Text = "推定ソース:"
$lblEstSource.Location = New-Object System.Drawing.Point(14, 26)
$lblEstSource.Size = New-Object System.Drawing.Size(78, 20)
$grpEst.Controls.Add($lblEstSource)

$cmbEstSource = New-Object System.Windows.Forms.ComboBox
$cmbEstSource.DropDownStyle = [System.Windows.Forms.ComboBoxStyle]::DropDownList
$cmbEstSource.Location = New-Object System.Drawing.Point(94, 23)
$cmbEstSource.Size = New-Object System.Drawing.Size(366, 24)
$cmbEstSource.Anchor = "Top,Left,Right"
[void]$cmbEstSource.Items.Add("walkure (est_walkure.csv) [推奨・最速]")
[void]$cmbEstSource.Items.Add("komasan (est_komasan.csv) [高速]")
[void]$cmbEstSource.Items.Add("keiz_BMS Difficulty (est_keiz.csv) [オプション・初回重め]")
[void]$cmbEstSource.Items.Add("全ソース一括 (walkure / komasan / keiz) [初回重め]")
[void]$cmbEstSource.Items.Add("推定値なし / 既存保持")
$grpEst.Controls.Add($cmbEstSource)

$btnApplyEstOnly = New-Object System.Windows.Forms.Button
$btnApplyEstOnly.Text = "推定値のみ反映"
$btnApplyEstOnly.Location = New-Object System.Drawing.Point(470, 21)
$btnApplyEstOnly.Size = New-Object System.Drawing.Size(168, 28)
$btnApplyEstOnly.Font = New-Object System.Drawing.Font("Meiryo UI", 9, [System.Drawing.FontStyle]::Bold)
$btnApplyEstOnly.Anchor = "Top,Right"
$grpEst.Controls.Add($btnApplyEstOnly)

$lblEstNote = New-Object System.Windows.Forms.Label
$lblEstNote.Text = "※ レーダー更新時にも同時出力。「推定値のみ反映」は radar.csv を再解析せず est_*.csv/.lua のみ更新します。"
$lblEstNote.ForeColor = [System.Drawing.Color]::DimGray
$lblEstNote.Location = New-Object System.Drawing.Point(14, 54)
$lblEstNote.Size = New-Object System.Drawing.Size(624, 24)
$lblEstNote.Anchor = "Top,Left,Right"
$grpEst.Controls.Add($lblEstNote)

# 5. Progress / Log Area
$lblStatus = New-Object System.Windows.Forms.Label
$lblStatus.Text = "待機中"
$lblStatus.Location = New-Object System.Drawing.Point(10, 530)
$lblStatus.Size = New-Object System.Drawing.Size(652, 20)
$lblStatus.Anchor = "Top,Left,Right"
$tabMain.Controls.Add($lblStatus)

$prgBar = New-Object System.Windows.Forms.ProgressBar
$prgBar.Location = New-Object System.Drawing.Point(10, 554)
$prgBar.Size = New-Object System.Drawing.Size(652, 20)
$prgBar.Minimum = 0
$prgBar.Maximum = 1000
$prgBar.Anchor = "Top,Left,Right"
$tabMain.Controls.Add($prgBar)

$txtLog = New-Object System.Windows.Forms.TextBox
$txtLog.Location = New-Object System.Drawing.Point(10, 582)
$txtLog.Size = New-Object System.Drawing.Size(652, 174)
$txtLog.Multiline = $true
$txtLog.ReadOnly = $true
$txtLog.ScrollBars = [System.Windows.Forms.ScrollBars]::Vertical
$txtLog.Anchor = "Top,Bottom,Left,Right"
$txtLog.BackColor = [System.Drawing.Color]::White
$tabMain.Controls.Add($txtLog)

$tabMain.ResumeLayout($false)
$tabSettings.ResumeLayout($false)

# --- Helpers & State ---
$script:ActiveProcess = $null
$script:StderrTask = $null
$script:ProgressTmpFile = $null
$script:LogTmpFile = $null
$script:LogLinesRead = 0
$script:LogLastLength = -1
$script:UserCancelled = $false

$appendLog = {
    param([string]$Msg)
    if ($txtLog.TextLength -gt 0) {
        $txtLog.AppendText("`r`n" + $Msg)
    } else {
        $txtLog.AppendText($Msg)
    }
}

$addFolders = {
    param([string[]]$Paths)
    $added = 0
    foreach ($raw in $Paths) {
        $p = Normalize-FolderPath $raw
        if ($p -ne "" -and (Test-Path -LiteralPath $p -PathType Container)) {
            if (-not $lstFolders.Items.Contains($p)) {
                [void]$lstFolders.Items.Add($p)
                $added++
            }
        }
    }
    return $added
}

$updateSelectedButtonText = {
    $selCnt = $lstFolders.SelectedItems.Count
    if ($selCnt -gt 0) {
        $btnStartSelected.Text = "選択フォルダのみ更新 ($selCnt" + "件)"
    } else {
        $btnStartSelected.Text = "選択フォルダのみ更新"
    }
}

$setRunningState = {
    param([bool]$Running)
    $rdoEngineBmz.Enabled = -not $Running
    $rdoEngineBeatoraja.Enabled = -not $Running
    $txtSkinDir.ReadOnly = $Running
    $btnBrowseSkinDir.Enabled = -not $Running
    $txtSongDbPath.ReadOnly = $Running
    $btnBrowseSongDb.Enabled = -not $Running
    $txtScoreDbPath.ReadOnly = $Running
    $btnBrowseScoreDb.Enabled = -not $Running
    $btnStart.Enabled = -not $Running
    $btnStartSelected.Enabled = -not $Running
    $btnQuickUpdate.Enabled = -not $Running
    $btnQuickAnalytics.Enabled = -not $Running
    $btnQuickWizard.Enabled = -not $Running
    $btnOpenWizardFromSettings.Enabled = -not $Running
    $btnReinstallSkin.Enabled = -not $Running
    $btnCancel.Enabled = $Running
    $lstFolders.Enabled = -not $Running
    $btnAddFolder.Enabled = -not $Running
    $btnRemoveFolder.Enabled = -not $Running
    $btnClearFolders.Enabled = -not $Running
    $btnLoadBmz.Enabled = -not $Running
    $btnBrowseCsv.Enabled = -not $Running
    $txtCsvPath.ReadOnly = $Running
    $rdoMerge.Enabled = -not $Running
    $rdoRebuild.Enabled = -not $Running
    $chkUseBmzDb.Enabled = -not $Running
    $cmbEstSource.Enabled = -not $Running
    $btnApplyEstOnly.Enabled = -not $Running
    $btnSaveSettings.Enabled = -not $Running
}

$getEstSourceCode = {
    if ($cmbEstSource.SelectedIndex -eq 0) { return "walkure" }
    if ($cmbEstSource.SelectedIndex -eq 1) { return "komasan" }
    if ($cmbEstSource.SelectedIndex -eq 2) { return "keiz" }
    if ($cmbEstSource.SelectedIndex -eq 3) { return "all" }
    return "none"
}

$resolveVariantCsvPath = {
    param([string]$BaseCsv, [string]$Suffix)
    $dir = Split-Path -Parent $BaseCsv
    $ext = [System.IO.Path]::GetExtension($BaseCsv)
    if ([string]::IsNullOrWhiteSpace($ext)) { $ext = ".csv" }
    return (Join-Path $dir ("est_" + $Suffix + $ext))
}

$cleanupTempFiles = {
    if ($script:ProgressTmpFile -and (Test-Path -LiteralPath $script:ProgressTmpFile)) {
        Remove-Item -LiteralPath $script:ProgressTmpFile -Force -ErrorAction SilentlyContinue
    }
    if ($script:LogTmpFile -and (Test-Path -LiteralPath $script:LogTmpFile)) {
        Remove-Item -LiteralPath $script:LogTmpFile -Force -ErrorAction SilentlyContinue
    }
    $script:ProgressTmpFile = $null
    $script:LogTmpFile = $null
}

$syncLogFile = {
    if ($script:LogTmpFile -and (Test-Path -LiteralPath $script:LogTmpFile)) {
        try {
            $len = ([System.IO.FileInfo]::new($script:LogTmpFile)).Length
            if ($len -eq $script:LogLastLength) { return }
            $script:LogLastLength = $len
            $lines = [System.IO.File]::ReadAllLines($script:LogTmpFile, [System.Text.Encoding]::UTF8)
            while ($script:LogLinesRead -lt $lines.Length) {
                & $appendLog $lines[$script:LogLinesRead]
                $script:LogLinesRead++
            }
        } catch {
            # Ignore transient read sharing error
        }
    }
}

$getSelectedEngine = {
    if ($rdoEngineBeatoraja.Checked) { return "beatoraja" }
    return "bmz"
}

$syncEngineLabels = {
    $eng = & $getSelectedEngine
    if ($eng -eq "beatoraja") {
        $btnLoadBmz.Text = "beatoraja設定読込"
        $lblSongDb.Text = "曲DB:"
    } else {
        $btnLoadBmz.Text = "BMZ設定から読込"
        $lblSongDb.Text = "曲DB:"
    }
}

$syncSkinDerivedPaths = {
    param([bool]$UpdateCsvIfDefault = $true)
    $sd = Normalize-FolderPath ($txtSkinDir.Text.Trim())
    $newDataDir = Get-DataDirFromSkinDir $sd
    $script:ActiveDataDir = $newDataDir
    if ($UpdateCsvIfDefault) {
        $curCsv = $txtCsvPath.Text.Trim()
        if ($curCsv -eq "" -or $curCsv -match 'customize[\\/]advanced[\\/]bms-radar[\\/]data[\\/]radar(_(komasan|walkure|keiz))?\.csv$') {
            $txtCsvPath.Text = Join-Path $newDataDir "radar.csv"
        }
    }
}

# Load initial config
$initCfg = Load-GuiConfig
if ($initCfg.engine -eq "beatoraja") {
    $rdoEngineBeatoraja.Checked = $true
} else {
    $rdoEngineBmz.Checked = $true
}
$txtSkinDir.Text = $initCfg.skinDir
$txtSongDbPath.Text = $initCfg.songDbPath
$txtScoreDbPath.Text = $initCfg.scoreDbPath
& $syncEngineLabels
[void](& $addFolders $initCfg.folders)
$txtCsvPath.Text = $initCfg.csvPath
& $syncSkinDerivedPaths $false

$script:SetupCompleted = [bool]$initCfg.setupCompleted
$saveAllSettings = {
    $folders = @()
    foreach ($item in $lstFolders.Items) { $folders += [string]$item }
    $curSkinDir = Normalize-FolderPath ($txtSkinDir.Text.Trim())
    Save-GuiConfig -Engine (& $getSelectedEngine) -SkinDir $curSkinDir -SongDbPath $txtSongDbPath.Text.Trim() -ScoreDbPath $txtScoreDbPath.Text.Trim() -Folders $folders -CsvPath $txtCsvPath.Text.Trim() -MergeMode $rdoMerge.Checked -UseBmzDb $chkUseBmzDb.Checked -EstSource (& $getEstSourceCode) -SetupCompleted $script:SetupCompleted
}

$updateSettingsNodeLabel = {
    if ($script:WizardLoaded -and (Get-Command "Get-NodeStatus" -ErrorAction SilentlyContinue)) {
        $ns = Get-NodeStatus
        $lblSettingsNode.Text = "Node.js: $($ns.Message)"
        $lblSettingsNode.ForeColor = if ($ns.Ok) { [System.Drawing.Color]::FromArgb(18, 125, 58) } else { [System.Drawing.Color]::FromArgb(185, 38, 38) }
    } else {
        $ne = Find-NodeExe
        $lblSettingsNode.Text = if ($ne) { "Node.js: $ne" } else { "Node.js: 未検出" }
    }
}
& $updateSettingsNodeLabel
if ($initCfg.mergeMode) {
    $rdoMerge.Checked = $true
} else {
    $rdoRebuild.Checked = $true
}
$chkUseBmzDb.Checked = [bool]$initCfg.useBmzDb
if ($initCfg.estSource -eq "komasan") {
    $cmbEstSource.SelectedIndex = 1
} elseif ($initCfg.estSource -eq "keiz") {
    $cmbEstSource.SelectedIndex = 2
} elseif ($initCfg.estSource -eq "all") {
    $cmbEstSource.SelectedIndex = 3
} elseif ($initCfg.estSource -eq "none") {
    $cmbEstSource.SelectedIndex = 4
} else {
    $cmbEstSource.SelectedIndex = 0
}

$cmbEstSource.Add_SelectedIndexChanged({
    $cur = $txtCsvPath.Text.Trim()
    $isDefPath = ($cur -eq "") -or ($cur -match 'customize[\\/]advanced[\\/]bms-radar[\\/]data[\\/]radar(_(komasan|walkure|keiz))?\.csv$')
    if (-not $isDefPath) { return }
    $baseDataDir = Get-DataDirFromSkinDir (Normalize-FolderPath ($txtSkinDir.Text.Trim()))
    $txtCsvPath.Text = Join-Path $baseDataDir "radar.csv"
})

# --- Events ---
$btnBrowseSkinDir.Add_Click({
    $dlg = New-Object System.Windows.Forms.FolderBrowserDialog
    $dlg.Description = "選曲スキンフォルダ（mz-select または m_select）を選択してください"
    $dlg.ShowNewFolderButton = $false
    $cur = $txtSkinDir.Text.Trim()
    if ($cur -ne "" -and (Test-Path -LiteralPath $cur -PathType Container)) {
        $dlg.SelectedPath = $cur
    }
    if ($dlg.ShowDialog($form) -eq [System.Windows.Forms.DialogResult]::OK) {
        $newSkinDir = Normalize-FolderPath $dlg.SelectedPath
        $txtSkinDir.Text = $newSkinDir
        & $syncSkinDerivedPaths $true
        if ((& $getSelectedEngine) -eq "bmz") {
            $bmzDir = Find-BmzDataDirFromAncestor -StartPath $newSkinDir -MaxDepth 3
            if ($bmzDir -ne "") {
                $candSong = Join-Path $bmzDir "library.db"
                if (Test-Path -LiteralPath $candSong -PathType Leaf) {
                    $txtSongDbPath.Text = $candSong
                }
                $candScore = Find-LatestScoreDb (Join-Path $bmzDir "profiles")
                if ($candScore -ne "") {
                    $txtScoreDbPath.Text = $candScore
                }
            }
        }
    }
    $dlg.Dispose()
})

$txtSkinDir.Add_Leave({
    & $syncSkinDerivedPaths $true
})

$rdoEngineBmz.Add_CheckedChanged({
    if (-not $rdoEngineBmz.Checked) { return }
    & $syncEngineLabels
    $bmzData = Resolve-BmzDataDir -SongDbPath $txtSongDbPath.Text.Trim() -SkinDir $txtSkinDir.Text.Trim() -ScoreDbPath $txtScoreDbPath.Text.Trim()
    $curSong = $txtSongDbPath.Text.Trim()
    if ($curSong -eq "" -or $curSong -like "*songdata.db") {
        $txtSongDbPath.Text = Join-Path $bmzData "library.db"
    }
    $curScore = $txtScoreDbPath.Text.Trim()
    if ($curScore -eq "" -or $curScore -like "*\player\*\score.db") {
        $cand = Find-LatestScoreDb (Join-Path $bmzData "profiles")
        if ($cand -ne "") { $txtScoreDbPath.Text = $cand }
    }
    $newSkin = Resolve-SkinDirForEngine -Engine "bmz" -SongDbPath $txtSongDbPath.Text.Trim() -ScoreDbPath $txtScoreDbPath.Text.Trim()
    if ($newSkin -ne "") {
        $txtSkinDir.Text = $newSkin
        & $syncSkinDerivedPaths $true
    }
})

$rdoEngineBeatoraja.Add_CheckedChanged({
    if (-not $rdoEngineBeatoraja.Checked) { return }
    & $syncEngineLabels
    $curSong = $txtSongDbPath.Text.Trim()
    if ($curSong -eq "" -or $curSong -like "*library.db") {
        if ($DetectedBeatorajaRoot -ne "") {
            $txtSongDbPath.Text = Join-Path $DetectedBeatorajaRoot "songdata.db"
        }
    }
    $curScore = $txtScoreDbPath.Text.Trim()
    if ($curScore -eq "" -or $curScore -like "*\BMZ Player\profiles\*\score.db") {
        if ($DetectedBeatorajaRoot -ne "") {
            $cand = Find-LatestScoreDb (Join-Path $DetectedBeatorajaRoot "player")
            if ($cand -ne "") { $txtScoreDbPath.Text = $cand }
        }
    }
    $newSkin = Resolve-SkinDirForEngine -Engine "beatoraja" -SongDbPath $txtSongDbPath.Text.Trim()
    if ($newSkin -ne "") {
        $txtSkinDir.Text = $newSkin
        & $syncSkinDerivedPaths $true
    }
})

$btnBrowseSongDb.Add_Click({
    $dlg = New-Object System.Windows.Forms.OpenFileDialog
    $eng = & $getSelectedEngine
    if ($eng -eq "beatoraja") {
        $dlg.Title = "beatoraja / LR2oraja の曲DB (songdata.db) を選択"
        $dlg.Filter = "songdata.db|songdata.db|SQLite DB (*.db)|*.db|すべてのファイル (*.*)|*.*"
    } else {
        $dlg.Title = "BMZ Player の曲DB (library.db) を選択"
        $dlg.Filter = "library.db|library.db|SQLite DB (*.db)|*.db|すべてのファイル (*.*)|*.*"
    }
    $cur = $txtSongDbPath.Text.Trim()
    if ($cur -ne "") {
        $parent = Split-Path -Parent $cur
        if ($parent -and (Test-Path -LiteralPath $parent -PathType Container)) {
            $dlg.InitialDirectory = $parent
        }
    }
    if ($dlg.ShowDialog($form) -eq [System.Windows.Forms.DialogResult]::OK) {
        $txtSongDbPath.Text = $dlg.FileName
        if ($eng -eq "beatoraja") {
            $bRoot = Split-Path -Parent $dlg.FileName
            if ([string]::IsNullOrWhiteSpace($txtScoreDbPath.Text.Trim()) -or $txtScoreDbPath.Text.Trim() -like "*\BMZ Player\*") {
                $cand = Find-LatestScoreDb (Join-Path $bRoot "player")
                if ($cand -ne "") { $txtScoreDbPath.Text = $cand }
            }
            $candSkin = Resolve-SkinDirForEngine -Engine "beatoraja" -SongDbPath $dlg.FileName
            if ($candSkin -ne "") {
                $txtSkinDir.Text = $candSkin
                & $syncSkinDerivedPaths $true
            }
        } else {
            $bmzDir = Split-Path -Parent $dlg.FileName
            $candScore = Find-LatestScoreDb (Join-Path $bmzDir "profiles")
            if ($candScore -ne "") {
                $txtScoreDbPath.Text = $candScore
            }
            $candSkin = Find-SkinDirInRoot (Join-Path $bmzDir "skins")
            if ($candSkin -ne "") {
                $txtSkinDir.Text = $candSkin
                & $syncSkinDerivedPaths $true
            }
        }
    }
    $dlg.Dispose()
})

$btnBrowseScoreDb.Add_Click({
    $dlg = New-Object System.Windows.Forms.OpenFileDialog
    $dlg.Title = "プレイヤーのスコアDB (score.db) を選択"
    $dlg.Filter = "score.db|score.db|SQLite DB (*.db)|*.db|すべてのファイル (*.*)|*.*"
    $cur = $txtScoreDbPath.Text.Trim()
    if ($cur -ne "") {
        $parent = Split-Path -Parent $cur
        if ($parent -and (Test-Path -LiteralPath $parent -PathType Container)) {
            $dlg.InitialDirectory = $parent
        }
    } elseif ((& $getSelectedEngine) -eq "beatoraja") {
        $songDir = Split-Path -Parent $txtSongDbPath.Text.Trim()
        if ($songDir -and (Test-Path -LiteralPath (Join-Path $songDir "player") -PathType Container)) {
            $dlg.InitialDirectory = Join-Path $songDir "player"
        }
    } else {
        $bmzProfilesDir = Join-Path (Resolve-BmzDataDir -SongDbPath $txtSongDbPath.Text.Trim() -SkinDir $txtSkinDir.Text.Trim() -ScoreDbPath $txtScoreDbPath.Text.Trim()) "profiles"
        if (Test-Path -LiteralPath $bmzProfilesDir -PathType Container) {
            $dlg.InitialDirectory = $bmzProfilesDir
        }
    }
    if ($dlg.ShowDialog($form) -eq [System.Windows.Forms.DialogResult]::OK) {
        $txtScoreDbPath.Text = $dlg.FileName
    }
    $dlg.Dispose()
})

$lstFolders.Add_DragEnter({
    param($s, $e)
    if ($e.Data.GetDataPresent([System.Windows.Forms.DataFormats]::FileDrop)) {
        $e.Effect = [System.Windows.Forms.DragDropEffects]::Copy
    } else {
        $e.Effect = [System.Windows.Forms.DragDropEffects]::None
    }
})

$lstFolders.Add_DragDrop({
    param($s, $e)
    $dropped = $e.Data.GetData([System.Windows.Forms.DataFormats]::FileDrop)
    if ($dropped) {
        $added = & $addFolders $dropped
        if ($added -gt 0) {
            & $appendLog "フォルダを $added 件追加しました。"
        }
    }
})

$btnAddFolder.Add_Click({
    $dlg = New-Object System.Windows.Forms.FolderBrowserDialog
    $dlg.Description = "解析対象の BMS フォルダを選択してください"
    $dlg.ShowNewFolderButton = $false
    if ($lstFolders.Items.Count -gt 0) {
        $last = [string]$lstFolders.Items[$lstFolders.Items.Count - 1]
        if (Test-Path -LiteralPath $last -PathType Container) {
            $dlg.SelectedPath = $last
        }
    }
    if ($dlg.ShowDialog($form) -eq [System.Windows.Forms.DialogResult]::OK) {
        $added = & $addFolders @($dlg.SelectedPath)
        if ($added -eq 0) {
            & $appendLog "既に追加済みのフォルダです: $($dlg.SelectedPath)"
        }
    }
    $dlg.Dispose()
})

$lstFolders.Add_SelectedIndexChanged({
    & $updateSelectedButtonText
})

$btnRemoveFolder.Add_Click({
    $indices = @()
    foreach ($idx in $lstFolders.SelectedIndices) { $indices += [int]$idx }
    [array]::Sort($indices)
    [array]::Reverse($indices)
    foreach ($idx in $indices) {
        $lstFolders.Items.RemoveAt($idx)
    }
    & $updateSelectedButtonText
})

$btnClearFolders.Add_Click({
    $lstFolders.Items.Clear()
    & $updateSelectedButtonText
})

$btnLoadBmz.Add_Click({
    $eng = & $getSelectedEngine
    if ($eng -eq "beatoraja") {
        $songDb = $txtSongDbPath.Text.Trim()
        $bRoot = if ($songDb -ne "") { Split-Path -Parent $songDb } else { $DetectedBeatorajaRoot }
        $cfgSys = if ($bRoot -ne "") { Join-Path $bRoot "config_sys.json" } else { "" }
        if ($cfgSys -eq "" -or -not (Test-Path -LiteralPath $cfgSys -PathType Leaf)) {
            [System.Windows.Forms.MessageBox]::Show(
                "beatoraja / LR2oraja の config_sys.json が見つかりませんでした。`n上の「曲DB」に songdata.db を指定してください:`n$cfgSys",
                "情報",
                [System.Windows.Forms.MessageBoxButtons]::OK,
                [System.Windows.Forms.MessageBoxIcon]::Information
            ) | Out-Null
            return
        }
        $roots = @(Get-BeatorajaSongRoots $bRoot)
        $added = if ($roots.Count -gt 0) { & $addFolders ([string[]]$roots) } else { 0 }
        & $appendLog "beatoraja 設定 (config_sys.json) から $added 件のフォルダを追加しました（有効ルート合計: $($roots.Count) 件）。"
        return
    }
    $bmzDataDir = Resolve-BmzDataDir -SongDbPath $txtSongDbPath.Text.Trim() -SkinDir $txtSkinDir.Text.Trim() -ScoreDbPath $txtScoreDbPath.Text.Trim()
    $activeBmzConfig = Join-Path $bmzDataDir "config.toml"
    if (-not (Test-Path -LiteralPath $activeBmzConfig -PathType Leaf)) {
        [System.Windows.Forms.MessageBox]::Show(
            "BMZ Player の設定ファイルが見つかりませんでした:`n$activeBmzConfig`n`nポータブル版の場合は「設定（本体・DB）」タブで『曲DB (library.db)』または『スキンフォルダ』を指定してください。",
            "情報",
            [System.Windows.Forms.MessageBoxButtons]::OK,
            [System.Windows.Forms.MessageBoxIcon]::Information
        ) | Out-Null
        return
    }
    $roots = @(Get-BmzSongRoots $activeBmzConfig)
    $added = if ($roots.Count -gt 0) { & $addFolders ([string[]]$roots) } else { 0 }
    & $appendLog "BMZ Player 設定 ($activeBmzConfig) から $added 件のフォルダを追加しました（有効ルート合計: $($roots.Count) 件）。"
})

$btnBrowseCsv.Add_Click({
    $dlg = New-Object System.Windows.Forms.SaveFileDialog
    $dlg.Title = "出力・更新する CSV ファイルを選択"
    $dlg.Filter = "CSV ファイル (*.csv)|*.csv|すべてのファイル (*.*)|*.*"
    $dlg.OverwritePrompt = $false
    $cur = $txtCsvPath.Text.Trim()
    if ($cur -ne "") {
        $parent = Split-Path -Parent $cur
        if ($parent -and (Test-Path -LiteralPath $parent -PathType Container)) {
            $dlg.InitialDirectory = $parent
        }
        $dlg.FileName = Split-Path -Leaf $cur
    }
    if ($dlg.ShowDialog($form) -eq [System.Windows.Forms.DialogResult]::OK) {
        $txtCsvPath.Text = $dlg.FileName
    }
    $dlg.Dispose()
})

# Polling timer
$pollTimer = New-Object System.Windows.Forms.Timer
$pollTimer.Interval = 150

$pollTimer.Add_Tick({
    & $syncLogFile

    $lastProg = $null
    if ($script:ProgressTmpFile -and (Test-Path -LiteralPath $script:ProgressTmpFile)) {
        try {
            $rawJson = [System.IO.File]::ReadAllText($script:ProgressTmpFile, [System.Text.Encoding]::UTF8)
            if (-not [string]::IsNullOrWhiteSpace($rawJson)) {
                $lastProg = $rawJson | ConvertFrom-Json
                if ($lastProg.phase -eq "scanning") {
                    if ($prgBar.Style -ne [System.Windows.Forms.ProgressBarStyle]::Marquee) {
                        $prgBar.Style = [System.Windows.Forms.ProgressBarStyle]::Marquee
                    }
                    $lblStatus.Text = "フォルダ走査中... ($($lastProg.done) 譜面発見)"
                } elseif ($lastProg.phase -eq "analyzing") {
                    if ($prgBar.Style -ne [System.Windows.Forms.ProgressBarStyle]::Continuous) {
                        $prgBar.Style = [System.Windows.Forms.ProgressBarStyle]::Continuous
                    }
                    $tot = [Math]::Max(1, [int]$lastProg.total)
                    $pct = [Math]::Min(1000, [Math]::Max(0, [int][Math]::Round(([double]$lastProg.done / $tot) * 1000)))
                    $prgBar.Value = $pct
                    $updCnt = 0
                    if ($lastProg.PSObject.Properties.Match("updated").Count -gt 0) {
                        $updCnt = [int]$lastProg.updated
                    }
                    if ($updCnt -gt 0) {
                        $newCnt = [Math]::Max(0, [int]$lastProg.analyzed - $updCnt)
                        $lblStatus.Text = "解析中: $($lastProg.done) / $($lastProg.total) (解析: $($lastProg.analyzed) [更新: $updCnt, 新規: $newCnt], スキップ: $($lastProg.skipped), エラー: $($lastProg.errors))"
                    } else {
                        $lblStatus.Text = "解析中: $($lastProg.done) / $($lastProg.total) (新規: $($lastProg.analyzed), スキップ: $($lastProg.skipped), エラー: $($lastProg.errors))"
                    }
                } elseif ($lastProg.phase -eq "extracting") {
                    if ($prgBar.Style -ne [System.Windows.Forms.ProgressBarStyle]::Marquee) {
                        $prgBar.Style = [System.Windows.Forms.ProgressBarStyle]::Marquee
                    }
                    $lblStatus.Text = "アーカイブを展開中... ($($lastProg.done) / $($lastProg.total))"
                } elseif ($lastProg.phase -eq "writing") {
                    $prgBar.Style = [System.Windows.Forms.ProgressBarStyle]::Continuous
                    $prgBar.Value = 1000
                    $lblStatus.Text = "CSV 書き込み中... (合計 $($lastProg.totalOutputRows) 行)"
                } elseif ($lastProg.phase -eq "done") {
                    $prgBar.Style = [System.Windows.Forms.ProgressBarStyle]::Continuous
                    $prgBar.Value = 1000
                }
            }
        } catch {
            # Ignore transient JSON read collision
        }
    }

    if ($script:ActiveProcess -and $script:ActiveProcess.HasExited) {
        $pollTimer.Stop()
        $exitCode = $script:ActiveProcess.ExitCode
        $stderrText = ""
        if ($script:StderrTask) {
            try {
                if ($script:StderrTask.Wait(1500)) {
                    $stderrText = [string]$script:StderrTask.Result
                }
            } catch {}
            $script:StderrTask = $null
        }
        $script:ActiveProcess.Dispose()
        $script:ActiveProcess = $null
        & $syncLogFile
        & $setRunningState $false

        $prgBar.Style = [System.Windows.Forms.ProgressBarStyle]::Continuous

        if ($script:UserCancelled) {
            $lblStatus.Text = "中止しました"
            $prgBar.Value = 0
            & $appendLog "ユーザーにより処理を中止しました。"
        } elseif ($exitCode -eq 0) {
            $prgBar.Value = 1000
            if ($lastProg) {
                $updCnt = 0
                if ($lastProg.PSObject.Properties.Match("updated").Count -gt 0) {
                    $updCnt = [int]$lastProg.updated
                }
                if ($updCnt -gt 0) {
                    $newCnt = [Math]::Max(0, [int]$lastProg.analyzed - $updCnt)
                    $msg = "完了: 合計 $($lastProg.totalOutputRows) 行を出力しました（解析: $($lastProg.analyzed) [更新: $updCnt, 新規: $newCnt], スキップ: $($lastProg.skipped), エラー: $($lastProg.errors)）。"
                } else {
                    $msg = "完了: 合計 $($lastProg.totalOutputRows) 行を出力しました（新規: $($lastProg.analyzed), スキップ: $($lastProg.skipped), エラー: $($lastProg.errors)）。"
                }
                $lblStatus.Text = "完了 ($($lastProg.totalOutputRows) 行)"
            } else {
                $msg = "CSV 更新が完了しました。"
                $lblStatus.Text = "完了"
            }
            & $appendLog $msg
            [System.Windows.Forms.MessageBox]::Show(
                $msg,
                "完了",
                [System.Windows.Forms.MessageBoxButtons]::OK,
                [System.Windows.Forms.MessageBoxIcon]::Information
            ) | Out-Null
        } else {
            if (-not [string]::IsNullOrWhiteSpace($stderrText)) {
                $trimmedErr = $stderrText.Trim()
                if ($txtLog.TextLength -eq 0 -or -not $txtLog.Text.Contains($trimmedErr.Substring(0, [Math]::Min(60, $trimmedErr.Length)))) {
                    & $appendLog "[STDERR]`r`n$trimmedErr"
                }
            }
            $lblStatus.Text = "エラーで終了しました (コード: $exitCode)"
            [System.Windows.Forms.MessageBox]::Show(
                "CSV 更新がエラーで終了しました (終了コード: $exitCode)。`nログを確認してください。",
                "エラー",
                [System.Windows.Forms.MessageBoxButtons]::OK,
                [System.Windows.Forms.MessageBoxIcon]::Error
            ) | Out-Null
        }

        & $cleanupTempFiles
    }
})

$startUpdate = {
    param([bool]$SelectedOnly)

    if ($lstFolders.Items.Count -eq 0) {
        [System.Windows.Forms.MessageBox]::Show(
            "解析対象のフォルダを1つ以上追加してください。",
            "確認",
            [System.Windows.Forms.MessageBoxButtons]::OK,
            [System.Windows.Forms.MessageBoxIcon]::Warning
        ) | Out-Null
        return
    }

    $allFolders = @()
    foreach ($item in $lstFolders.Items) { $allFolders += [string]$item }

    if ($SelectedOnly) {
        $targetFolders = @()
        foreach ($item in $lstFolders.SelectedItems) { $targetFolders += [string]$item }
        if ($targetFolders.Count -eq 0) {
            [System.Windows.Forms.MessageBox]::Show(
                "リストから更新したいフォルダを選択してください（Ctrl / Shift キーで複数選択できます）。",
                "確認",
                [System.Windows.Forms.MessageBoxButtons]::OK,
                [System.Windows.Forms.MessageBoxIcon]::Warning
            ) | Out-Null
            return
        }
    } else {
        $targetFolders = $allFolders
    }

    $csvPath = $txtCsvPath.Text.Trim()
    if ($csvPath -eq "") {
        [System.Windows.Forms.MessageBox]::Show(
            "出力する CSV ファイルのパスを指定してください。",
            "確認",
            [System.Windows.Forms.MessageBoxButtons]::OK,
            [System.Windows.Forms.MessageBoxIcon]::Warning
        ) | Out-Null
        return
    }
    if (-not (Test-Path -LiteralPath $CliPath -PathType Leaf)) {
        [System.Windows.Forms.MessageBox]::Show(
            "cli.js が見つかりません:`n$CliPath",
            "エラー",
            [System.Windows.Forms.MessageBoxButtons]::OK,
            [System.Windows.Forms.MessageBoxIcon]::Error
        ) | Out-Null
        return
    }
    $nodeExe = Find-NodeExe
    if (-not $nodeExe) {
        [System.Windows.Forms.MessageBox]::Show(
            "Node.js (node.exe) が見つかりませんでした。",
            "エラー",
            [System.Windows.Forms.MessageBoxButtons]::OK,
            [System.Windows.Forms.MessageBoxIcon]::Error
        ) | Out-Null
        return
    }

    $estSourceCode = & $getEstSourceCode
    $selEngine = & $getSelectedEngine
    $selSkinDir = Normalize-FolderPath ($txtSkinDir.Text.Trim())
    $selSongDb = $txtSongDbPath.Text.Trim()
    $selScoreDb = $txtScoreDbPath.Text.Trim()
    Save-GuiConfig -Engine $selEngine -SkinDir $selSkinDir -SongDbPath $selSongDb -ScoreDbPath $selScoreDb -Folders $allFolders -CsvPath $csvPath -MergeMode $rdoMerge.Checked -UseBmzDb $chkUseBmzDb.Checked -EstSource $estSourceCode

    $txtLog.Clear()
    $script:LogLinesRead = 0
    $script:LogLastLength = -1
    $script:UserCancelled = $false

    $uid = "$PID`_$([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())"
    $script:ProgressTmpFile = Join-Path $env:TEMP "bms_radar_progress_$uid.json"
    $script:LogTmpFile = Join-Path $env:TEMP "bms_radar_log_$uid.txt"

    $activeSongDb = if ($selSongDb -ne "") { $selSongDb } else { $DefaultSongDbPath }
    $useDb = $chkUseBmzDb.Checked -and ($activeSongDb -ne "") -and (Test-Path -LiteralPath $activeSongDb -PathType Leaf)

    $argList = New-Object System.Collections.Generic.List[string]
    $argList.Add("--no-warnings")
    $argList.Add("--max-old-space-size=4096")
    $argList.Add((Format-ProcessArg $CliPath))
    if ($useDb) {
        $argList.Add("--from-song-db")
        $argList.Add((Format-ProcessArg $activeSongDb))
    }
    foreach ($f in $targetFolders) {
        $argList.Add((Format-ProcessArg $f))
    }
    $argList.Add("--out")
    $argList.Add((Format-ProcessArg $csvPath))
    if ($estSourceCode -eq "all") {
        $argList.Add("--est-source")
        $argList.Add("walkure")
        $walkureOut = & $resolveVariantCsvPath $csvPath "walkure"
        $komasanOut = & $resolveVariantCsvPath $csvPath "komasan"
        $keizOut = & $resolveVariantCsvPath $csvPath "keiz"
        $argList.Add("--also-est-csv")
        $argList.Add((Format-ProcessArg ("walkure:" + $walkureOut)))
        $argList.Add("--also-est-csv")
        $argList.Add((Format-ProcessArg ("komasan:" + $komasanOut)))
        $argList.Add("--also-est-csv")
        $argList.Add((Format-ProcessArg ("keiz:" + $keizOut)))
    } else {
        $argList.Add("--est-source")
        $argList.Add($estSourceCode)
    }
    if ($rdoMerge.Checked) {
        $argList.Add("--merge")
        $modeLabel = if ($SelectedOnly) { "選択フォルダのみ・差分更新" } else { "全フォルダ・差分更新" }
    } elseif ($SelectedOnly) {
        $argList.Add("--update-merge")
        $modeLabel = "選択フォルダのみ・再計算上書き（他フォルダ保持）"
    } else {
        $modeLabel = "全フォルダ・全件再計算"
    }
    $argList.Add("--progress-file")
    $argList.Add((Format-ProcessArg $script:ProgressTmpFile))
    $argList.Add("--log-file")
    $argList.Add((Format-ProcessArg $script:LogTmpFile))

    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $nodeExe
    $psi.Arguments = [string]::Join(" ", $argList)
    $psi.WorkingDirectory = $ScriptDir
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardError = $true
    $psi.StandardErrorEncoding = [System.Text.Encoding]::UTF8

    $scanTag = if ($useDb) { "DB高速+新規検出" } elseif ($chkUseBmzDb.Checked) { "直接走査 ※曲DB未検出" } else { "直接走査" }
    & $appendLog "開始 ($modeLabel / $scanTag / 推定:$estSourceCode): 対象フォルダ $($targetFolders.Count) 件 -> $csvPath"

    $proc = New-Object System.Diagnostics.Process
    $proc.StartInfo = $psi
    [void]$proc.Start()
    $script:StderrTask = $proc.StandardError.ReadToEndAsync()
    $script:ActiveProcess = $proc

    & $setRunningState $true
    $prgBar.Style = [System.Windows.Forms.ProgressBarStyle]::Marquee
    $lblStatus.Text = "起動中..."
    $pollTimer.Start()
}

$btnStart.Add_Click({
    & $startUpdate $false
})

$btnStartSelected.Add_Click({
    & $startUpdate $true
})

$btnApplyEstOnly.Add_Click({
    $estSourceCode = & $getEstSourceCode
    if ($estSourceCode -eq "none") {
        [System.Windows.Forms.MessageBox]::Show(
            "推定難易度ソースが「推定値なし / 既存保持」になっています。`nwalkure / komasan / keiz / 全ソース一括 を選択してください。",
            "確認",
            [System.Windows.Forms.MessageBoxButtons]::OK,
            [System.Windows.Forms.MessageBoxIcon]::Information
        ) | Out-Null
        return
    }
    $csvPath = $txtCsvPath.Text.Trim()
    $srcCsv = $csvPath
    $destCsv = $csvPath
    if (($estSourceCode -eq "komasan" -or $estSourceCode -eq "walkure" -or $estSourceCode -eq "keiz") -and (Test-Path -LiteralPath $DefaultCsvPath -PathType Leaf)) {
        if (-not (Test-Path -LiteralPath $csvPath -PathType Leaf)) {
            $srcCsv = $DefaultCsvPath
        } elseif ($csvPath.Equals($DefaultKomasanCsvPath, [System.StringComparison]::OrdinalIgnoreCase) -or $csvPath.Equals($DefaultWalkureCsvPath, [System.StringComparison]::OrdinalIgnoreCase) -or $csvPath.Equals($DefaultKeizCsvPath, [System.StringComparison]::OrdinalIgnoreCase)) {
            $baseTime = (Get-Item -LiteralPath $DefaultCsvPath).LastWriteTimeUtc
            $varTime = (Get-Item -LiteralPath $csvPath).LastWriteTimeUtc
            if ($baseTime -gt $varTime) {
                $srcCsv = $DefaultCsvPath
            }
        }
    }
    if ($srcCsv -eq "" -or -not (Test-Path -LiteralPath $srcCsv -PathType Leaf)) {
        [System.Windows.Forms.MessageBox]::Show(
            "反映対象の既存 CSV ファイルが見つかりません:`n$srcCsv",
            "確認",
            [System.Windows.Forms.MessageBoxButtons]::OK,
            [System.Windows.Forms.MessageBoxIcon]::Warning
        ) | Out-Null
        return
    }
    $nodeExe = Find-NodeExe
    if (-not $nodeExe) {
        [System.Windows.Forms.MessageBox]::Show("Node.js (node.exe) が見つかりませんでした。", "エラー", [System.Windows.Forms.MessageBoxButtons]::OK, [System.Windows.Forms.MessageBoxIcon]::Error) | Out-Null
        return
    }

    $allFolders = @()
    foreach ($item in $lstFolders.Items) { $allFolders += [string]$item }
    $selEngine = & $getSelectedEngine
    $selSkinDir = Normalize-FolderPath ($txtSkinDir.Text.Trim())
    $selSongDb = $txtSongDbPath.Text.Trim()
    $selScoreDb = $txtScoreDbPath.Text.Trim()
    Save-GuiConfig -Engine $selEngine -SkinDir $selSkinDir -SongDbPath $selSongDb -ScoreDbPath $selScoreDb -Folders $allFolders -CsvPath $csvPath -MergeMode $rdoMerge.Checked -UseBmzDb $chkUseBmzDb.Checked -EstSource $estSourceCode

    $txtLog.Clear()
    $script:LogLinesRead = 0
    $script:LogLastLength = -1
    $script:UserCancelled = $false

    $uid = "$PID`_$([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())"
    $script:ProgressTmpFile = $null
    $script:LogTmpFile = Join-Path $env:TEMP "bms_radar_log_$uid.txt"

    $argList = New-Object System.Collections.Generic.List[string]
    $argList.Add("--no-warnings")
    $argList.Add("--max-old-space-size=4096")
    $argList.Add((Format-ProcessArg $CliPath))
    if ($selSongDb -ne "" -and (Test-Path -LiteralPath $selSongDb -PathType Leaf)) {
        $argList.Add("--from-song-db")
        $argList.Add((Format-ProcessArg $selSongDb))
    }
    $argList.Add("--enrich-bmsir-csv")
    $argList.Add((Format-ProcessArg $srcCsv))
    if ($destCsv -ne $srcCsv) {
        $argList.Add("--out")
        $argList.Add((Format-ProcessArg $destCsv))
    }
    if ($estSourceCode -eq "all") {
        $argList.Add("--est-source")
        $argList.Add("walkure")
        $walkureOut = & $resolveVariantCsvPath $destCsv "walkure"
        $komasanOut = & $resolveVariantCsvPath $destCsv "komasan"
        $keizOut = & $resolveVariantCsvPath $destCsv "keiz"
        $argList.Add("--also-est-csv")
        $argList.Add((Format-ProcessArg ("walkure:" + $walkureOut)))
        $argList.Add("--also-est-csv")
        $argList.Add((Format-ProcessArg ("komasan:" + $komasanOut)))
        $argList.Add("--also-est-csv")
        $argList.Add((Format-ProcessArg ("keiz:" + $keizOut)))
    } else {
        $argList.Add("--est-source")
        $argList.Add($estSourceCode)
    }
    $argList.Add("--log-file")
    $argList.Add((Format-ProcessArg $script:LogTmpFile))

    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $nodeExe
    $psi.Arguments = [string]::Join(" ", $argList)
    $psi.WorkingDirectory = $ScriptDir
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardError = $true
    $psi.StandardErrorEncoding = [System.Text.Encoding]::UTF8

    & $appendLog "推定値のみ反映開始 (ソース:$estSourceCode) -> $destCsv"
    $proc = New-Object System.Diagnostics.Process
    $proc.StartInfo = $psi
    [void]$proc.Start()
    $script:StderrTask = $proc.StandardError.ReadToEndAsync()
    $script:ActiveProcess = $proc

    & $setRunningState $true
    $prgBar.Style = [System.Windows.Forms.ProgressBarStyle]::Marquee
    $lblStatus.Text = "推定値を反映中..."
    $pollTimer.Start()
})

$btnSaveSettings.Add_Click({
    & $saveAllSettings
    [System.Windows.Forms.MessageBox]::Show(
        "本体・DB設定 (gui-config.json) を保存しました。",
        "保存完了",
        [System.Windows.Forms.MessageBoxButtons]::OK,
        [System.Windows.Forms.MessageBoxIcon]::Information
    ) | Out-Null
})

$btnCancel.Add_Click({
    if ($script:ActiveProcess -and -not $script:ActiveProcess.HasExited) {
        $script:UserCancelled = $true
        try {
            $script:ActiveProcess.Kill()
        } catch {
            # ignore kill race
        }
    }
})

$form.Add_FormClosing({
    param($s, $e)
    & $saveAllSettings

    if ($script:ActiveProcess -and -not $script:ActiveProcess.HasExited) {
        $res = [System.Windows.Forms.MessageBox]::Show(
            "CSV 更新が実行中です。中止して閉じますか？",
            "確認",
            [System.Windows.Forms.MessageBoxButtons]::YesNo,
            [System.Windows.Forms.MessageBoxIcon]::Question
        )
        if ($res -ne [System.Windows.Forms.DialogResult]::Yes) {
            $e.Cancel = $true
            return
        }
        $script:UserCancelled = $true
        try { $script:ActiveProcess.Kill() } catch {}
    }
    $pollTimer.Stop()
    & $cleanupTempFiles
})

$applyWizardResult = {
    param($WzRes)
    if (-not $WzRes -or -not $WzRes.Applied) { return }
    if ($WzRes.engine -eq "beatoraja") {
        $rdoEngineBeatoraja.Checked = $true
    } else {
        $rdoEngineBmz.Checked = $true
    }
    $txtSkinDir.Text = [string]$WzRes.skinDir
    $txtSongDbPath.Text = [string]$WzRes.songDbPath
    $txtScoreDbPath.Text = [string]$WzRes.scoreDbPath
    if (-not [string]::IsNullOrWhiteSpace([string]$WzRes.csvPath)) {
        $txtCsvPath.Text = [string]$WzRes.csvPath
    }
    if ($WzRes.folders -and @($WzRes.folders).Count -gt 0) {
        [void](& $addFolders ([string[]]@($WzRes.folders)))
    }
    if ($WzRes.setupCompleted) {
        $script:SetupCompleted = $true
    }
    & $syncEngineLabels
    & $syncSkinDerivedPaths $false
    & $updateSettingsNodeLabel
    & $saveAllSettings
}

$openSetupWizard = {
    if (-not $script:WizardLoaded) {
        [System.Windows.Forms.MessageBox]::Show("setup-wizard.ps1 が見つかりませんでした。", "情報", [System.Windows.Forms.MessageBoxButtons]::OK, [System.Windows.Forms.MessageBoxIcon]::Information) | Out-Null
        return
    }
    $curFolders = @()
    foreach ($item in $lstFolders.Items) { $curFolders += [string]$item }
    $curCfg = @{
        engine = (& $getSelectedEngine)
        skinDir = $txtSkinDir.Text.Trim()
        songDbPath = $txtSongDbPath.Text.Trim()
        scoreDbPath = $txtScoreDbPath.Text.Trim()
        csvPath = $txtCsvPath.Text.Trim()
        folders = $curFolders
        estSource = (& $getEstSourceCode)
        setupCompleted = $script:SetupCompleted
    }
    $wzRes = Show-SetupWizard -InitialConfig $curCfg
    & $applyWizardResult $wzRes
}

$btnQuickWizard.Add_Click({ & $openSetupWizard })
$btnOpenWizardFromSettings.Add_Click({ & $openSetupWizard })

$btnReinstallSkin.Add_Click({
    if (-not $script:WizardLoaded) { return }
    $eng = & $getSelectedEngine
    $bmzData = if ($eng -eq "bmz") {
        Resolve-BmzDataDir -SongDbPath $txtSongDbPath.Text.Trim() -SkinDir $txtSkinDir.Text.Trim() -ScoreDbPath $txtScoreDbPath.Text.Trim()
    } else { "" }
    $res = Install-RadarSkinAddon -Engine $eng -SkinDir $txtSkinDir.Text.Trim() -BmzDataDir $bmzData
    $icon = if ($res.Ok) { [System.Windows.Forms.MessageBoxIcon]::Information } else { [System.Windows.Forms.MessageBoxIcon]::Warning }
    [System.Windows.Forms.MessageBox]::Show($res.Message, "スキン導入", [System.Windows.Forms.MessageBoxButtons]::OK, $icon) | Out-Null
    & $appendLog $res.Message
})

$btnQuickAnalytics.Add_Click({
    & $saveAllSettings
    $runPs = Join-Path $ScriptDir "play-report-run.ps1"
    if (-not (Test-Path -LiteralPath $runPs -PathType Leaf)) {
        [System.Windows.Forms.MessageBox]::Show("play-report-run.ps1 が見つかりません:`n$runPs", "エラー", [System.Windows.Forms.MessageBoxButtons]::OK, [System.Windows.Forms.MessageBoxIcon]::Error) | Out-Null
        return
    }
    & $appendLog "プレイ解析レポート (bms-radar Analytics) を生成しています..."
    Start-Process -FilePath "powershell.exe" -ArgumentList @("-NoProfile", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File", (Format-ProcessArg $runPs)) -WindowStyle Hidden | Out-Null
})

$btnQuickUpdate.Add_Click({
    $rdoMerge.Checked = $true
    if ($lstFolders.Items.Count -eq 0) {
        $eng = & $getSelectedEngine
        $roots = if ($eng -eq "beatoraja") {
            $bRoot = if ($txtSongDbPath.Text.Trim() -ne "") { Split-Path -Parent $txtSongDbPath.Text.Trim() } else { $DetectedBeatorajaRoot }
            @(Get-BeatorajaSongRoots $bRoot)
        } else {
            $bmzCfg = Join-Path (Resolve-BmzDataDir -SongDbPath $txtSongDbPath.Text.Trim() -SkinDir $txtSkinDir.Text.Trim() -ScoreDbPath $txtScoreDbPath.Text.Trim()) "config.toml"
            @(Get-BmzSongRoots $bmzCfg)
        }
        if ($roots.Count -gt 0) {
            [void](& $addFolders ([string[]]$roots))
            & $appendLog "曲フォルダを自動で $($roots.Count) 件読み込みました。"
        }
    }
    & $startUpdate $false
})

if ($SelfTest) {
    $eng = & $getSelectedEngine
    $bmzCfgInfo = ""
    $roots = if ($eng -eq "beatoraja") {
        $bRoot = if ($txtSongDbPath.Text.Trim() -ne "") { Split-Path -Parent $txtSongDbPath.Text.Trim() } else { $DetectedBeatorajaRoot }
        Get-BeatorajaSongRoots $bRoot
    } else {
        $bmzCfgInfo = Join-Path (Resolve-BmzDataDir -SongDbPath $txtSongDbPath.Text.Trim() -SkinDir $txtSkinDir.Text.Trim() -ScoreDbPath $txtScoreDbPath.Text.Trim()) "config.toml"
        Get-BmzSongRoots $bmzCfgInfo
    }
    $nodeFound = Find-NodeExe
    $nodeOk = if ($script:WizardLoaded) { (Get-NodeStatus).Ok } else { [bool]$nodeFound }
    $curSongDb = $txtSongDbPath.Text.Trim()
    $dbExists = ($curSongDb -ne "") -and (Test-Path -LiteralPath $curSongDb -PathType Leaf)
    $curScoreDb = $txtScoreDbPath.Text.Trim()
    $scoreExists = ($curScoreDb -ne "") -and (Test-Path -LiteralPath $curScoreDb -PathType Leaf)
    Write-Output ("SELFTEST_OK: Engine={0}, SkinDir={1}, BmzConfig={2}, Controls={3}, Roots={4}, Node={5}, NodeOk={6}, WizardLoaded={7}, SongDbExists={8}, ScoreDbExists={9}, EstSource={10}" -f $eng, $txtSkinDir.Text.Trim(), $bmzCfgInfo, $form.Controls.Count, $roots.Count, $nodeFound, $nodeOk, $script:WizardLoaded, $dbExists, $scoreExists, (& $getEstSourceCode))
    $form.Dispose()
    exit 0
}

# Auto-open Setup Wizard on first launch or when Node.js is missing/outdated
if ($script:WizardLoaded) {
    $nsInit = Get-NodeStatus
    $cfgExists = Test-Path -LiteralPath $ConfigPath -PathType Leaf
    $skinStInit = Get-RadarSkinInstallStatus -SkinDir $txtSkinDir.Text.Trim()
    $csvMissing = [string]::IsNullOrWhiteSpace($txtCsvPath.Text.Trim()) -or -not (Test-Path -LiteralPath $txtCsvPath.Text.Trim() -PathType Leaf)
    $shouldAutoWizard = $Setup -or (
        (-not $SkipSetup) -and (
            (-not $nsInit.Ok) -or
            ((-not $cfgExists) -and (-not $script:SetupCompleted) -and (($skinStInit -ne "Installed") -or $csvMissing))
        )
    )
    if ($shouldAutoWizard) {
        & $openSetupWizard
    }
}

[void]$form.ShowDialog()
$form.Dispose()
