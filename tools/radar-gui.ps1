param(
    [switch]$SelfTest
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$CliPath = Join-Path $ScriptDir "cli.js"
$ConfigPath = Join-Path $ScriptDir "gui-config.json"
$IrProfileConfigPath = Join-Path $ScriptDir ".ir-profile-config.json"
$BmzAppDataDir = Join-Path $env:APPDATA "BMZ Player"
$BmzConfigPath = Join-Path $BmzAppDataDir "config.toml"
$DefaultBmzDbPath = Join-Path $BmzAppDataDir "library.db"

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
    param([string]$Engine, [string]$SongDbPath = "")
    if ($Engine -eq "beatoraja") {
        $bRoot = if (-not [string]::IsNullOrWhiteSpace($SongDbPath)) { Split-Path -Parent $SongDbPath } else { $DetectedBeatorajaRoot }
        if (-not [string]::IsNullOrWhiteSpace($bRoot)) {
            $found = Find-SkinDirInRoot (Join-Path $bRoot "skin")
            if ($found -ne "") { return $found }
            return (Join-Path $bRoot "skin\m_select")
        }
        return ""
    }
    $bmzFound = Find-SkinDirInRoot (Join-Path $BmzAppDataDir "skins")
    if ($bmzFound -ne "") { return $bmzFound }
    return (Join-Path $BmzAppDataDir "skins\mz-select")
}

function Get-DataDirFromSkinDir {
    param([string]$SkinDir)
    if (-not [string]::IsNullOrWhiteSpace($SkinDir)) {
        return (Join-Path $SkinDir "customize\advanced\bms-radar\data")
    }
    return (Join-Path (Split-Path -Parent $ScriptDir) "data")
}

function Get-EnableTxtFromSkinDir {
    param([string]$SkinDir)
    if (-not [string]::IsNullOrWhiteSpace($SkinDir)) {
        return (Join-Path $SkinDir "customize\advanced\enable.txt")
    }
    return ""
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
    $best = ""
    $bestTime = [DateTime]::MinValue
    try {
        $dirs = Get-ChildItem -LiteralPath $SearchRoot -Directory -ErrorAction SilentlyContinue
        foreach ($d in $dirs) {
            $cand = Join-Path $d.FullName "score.db"
            if (Test-Path -LiteralPath $cand -PathType Leaf) {
                $t = (Get-Item -LiteralPath $cand).LastWriteTimeUtc
                if ($t -gt $bestTime) {
                    $bestTime = $t
                    $best = $cand
                }
            }
        }
    } catch {}
    return $best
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
    Find-LatestScoreDb (Join-Path $BmzAppDataDir "profiles")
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
        estSource = "komasan"
    }
    if (Test-Path -LiteralPath $ConfigPath -PathType Leaf) {
        try {
            $raw = Get-Content -LiteralPath $ConfigPath -Raw -Encoding UTF8
            $obj = $raw | ConvertFrom-Json
            if ($obj.PSObject.Properties.Match("engine").Count -gt 0 -and $obj.engine) {
                $en = ([string]$obj.engine).Trim().ToLower()
                if ($en -in @("bmz", "beatoraja")) { $cfg.engine = $en }
            }
            if ($obj.PSObject.Properties.Match("skinDir").Count -gt 0 -and $obj.skinDir) {
                $cfg.skinDir = Normalize-FolderPath ([string]$obj.skinDir)
            }
            if ($obj.PSObject.Properties.Match("songDbPath").Count -gt 0 -and $obj.songDbPath) {
                $cfg.songDbPath = [string]$obj.songDbPath
            }
            if ($obj.PSObject.Properties.Match("scoreDbPath").Count -gt 0 -and $obj.scoreDbPath) {
                $cfg.scoreDbPath = [string]$obj.scoreDbPath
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
        [string]$EstSource = "komasan"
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
        }
        $json = $obj | ConvertTo-Json -Depth 3
        [System.IO.File]::WriteAllText($ConfigPath, $json, [System.Text.UTF8Encoding]::new($false))
    } catch {
        # Ignore config save error
    }
}

function Load-IrProfileConfig {
    $cfg = @{
        rianirUserId = ""
        rianirBody = "LR2oraja"
        rianirBaseUrl = "https://rianir.halfmoon.jp"
        bokutachiUsername = ""
        bokutachiGame = "bms-7k"
        bokutachiBaseUrl = "https://boku.tachi.ac"
        bmsirUserName = ""
        bmsirDan = ""
        bmsirHeaderUrl = ""
        bmsirHeaderUrlSt = ""
        bmsirHeaderUrlSl = ""
    }
    if (Test-Path -LiteralPath $IrProfileConfigPath -PathType Leaf) {
        try {
            $obj = (Get-Content -LiteralPath $IrProfileConfigPath -Raw -Encoding UTF8) | ConvertFrom-Json
            if ($obj.PSObject.Properties.Match("rianir").Count -gt 0 -and $obj.rianir) {
                if ($null -ne $obj.rianir.userId) { $cfg.rianirUserId = [string]$obj.rianir.userId }
                if ($obj.rianir.body) { $cfg.rianirBody = [string]$obj.rianir.body }
                if ($obj.rianir.baseUrl) { $cfg.rianirBaseUrl = [string]$obj.rianir.baseUrl }
            }
            if ($obj.PSObject.Properties.Match("bokutachi").Count -gt 0 -and $obj.bokutachi) {
                if ($null -ne $obj.bokutachi.username) { $cfg.bokutachiUsername = [string]$obj.bokutachi.username }
                if ($obj.bokutachi.game) { $cfg.bokutachiGame = [string]$obj.bokutachi.game }
                if ($obj.bokutachi.baseUrl) { $cfg.bokutachiBaseUrl = [string]$obj.bokutachi.baseUrl }
            }
            if ($obj.PSObject.Properties.Match("bmsir").Count -gt 0 -and $obj.bmsir) {
                if ($null -ne $obj.bmsir.userName) { $cfg.bmsirUserName = [string]$obj.bmsir.userName }
                if ($null -ne $obj.bmsir.dan) { $cfg.bmsirDan = [string]$obj.bmsir.dan }
                if ($null -ne $obj.bmsir.headerUrl) { $cfg.bmsirHeaderUrl = [string]$obj.bmsir.headerUrl }
                if ($null -ne $obj.bmsir.headerUrlSt) { $cfg.bmsirHeaderUrlSt = [string]$obj.bmsir.headerUrlSt }
                if ($null -ne $obj.bmsir.headerUrlSl) { $cfg.bmsirHeaderUrlSl = [string]$obj.bmsir.headerUrlSl }
            }
        } catch {
            # Ignore invalid config and keep defaults
        }
    }
    return $cfg
}

function Save-IrProfileConfig {
    param(
        [hashtable]$IrCfg
    )
    try {
        $obj = [ordered]@{
            rianir = [ordered]@{
                userId = [string]$IrCfg.rianirUserId
                body = if ([string]::IsNullOrWhiteSpace([string]$IrCfg.rianirBody)) { "LR2oraja" } else { [string]$IrCfg.rianirBody }
                baseUrl = if ([string]::IsNullOrWhiteSpace([string]$IrCfg.rianirBaseUrl)) { "https://rianir.halfmoon.jp" } else { [string]$IrCfg.rianirBaseUrl }
            }
            bokutachi = [ordered]@{
                username = [string]$IrCfg.bokutachiUsername
                game = if ([string]::IsNullOrWhiteSpace([string]$IrCfg.bokutachiGame)) { "bms-7k" } else { [string]$IrCfg.bokutachiGame }
                baseUrl = if ([string]::IsNullOrWhiteSpace([string]$IrCfg.bokutachiBaseUrl)) { "https://boku.tachi.ac" } else { [string]$IrCfg.bokutachiBaseUrl }
            }
            bmsir = [ordered]@{
                headerUrl = [string]$IrCfg.bmsirHeaderUrl
                headerUrlSt = [string]$IrCfg.bmsirHeaderUrlSt
                headerUrlSl = [string]$IrCfg.bmsirHeaderUrlSl
                userName = [string]$IrCfg.bmsirUserName
                dan = [string]$IrCfg.bmsirDan
            }
        }
        $json = $obj | ConvertTo-Json -Depth 4
        [System.IO.File]::WriteAllText($IrProfileConfigPath, $json + "`n", [System.Text.UTF8Encoding]::new($false))
    } catch {
        # Ignore save error
    }
}

function Get-IrPartsEnabled {
    param([string]$EnablePath)
    if ([string]::IsNullOrWhiteSpace($EnablePath) -or -not (Test-Path -LiteralPath $EnablePath -PathType Leaf)) {
        return $false
    }
    try {
        $lines = [System.IO.File]::ReadAllLines($EnablePath, [System.Text.Encoding]::UTF8)
        foreach ($raw in $lines) {
            $t = $raw.Trim().Replace('\', '/')
            if ($t -ieq "bms-radar/parts.lua") {
                return $true
            }
        }
    } catch {}
    return $false
}

function Set-IrPartsEnabled {
    param([string]$EnablePath, [bool]$Enabled)
    if ([string]::IsNullOrWhiteSpace($EnablePath) -or -not (Test-Path -LiteralPath $EnablePath -PathType Leaf)) {
        return
    }
    try {
        $rawText = [System.IO.File]::ReadAllText($EnablePath, [System.Text.Encoding]::UTF8)
        $eol = if ($rawText.Contains("`r`n")) { "`r`n" } else { "`n" }
        $lines = [System.Collections.Generic.List[string]]::new()
        foreach ($line in ($rawText -split "`r?`n")) {
            $t = $line.Trim().Replace('\', '/')
            if ($t -ieq "bms-radar/parts.lua") { continue }
            $lines.Add($line)
        }
        # Trim trailing empty lines before optional append
        while ($lines.Count -gt 0 -and [string]::IsNullOrWhiteSpace($lines[$lines.Count - 1])) {
            $lines.RemoveAt($lines.Count - 1)
        }
        if ($Enabled) {
            $insertIdx = -1
            for ($i = 0; $i -lt $lines.Count; $i++) {
                $t = $lines[$i].Trim().Replace('\', '/')
                if ($t -ieq "default_chart/parts.lua") {
                    $insertIdx = $i + 1
                    break
                }
            }
            if ($insertIdx -lt 0) {
                for ($i = 0; $i -lt $lines.Count; $i++) {
                    $t = $lines[$i].Trim().Replace('\', '/')
                    if ($t -imatch "^default_optionpanel") {
                        $insertIdx = $i
                        break
                    }
                }
            }
            if ($insertIdx -ge 0) {
                $lines.Insert($insertIdx, "bms-radar/parts.lua")
            } else {
                $lines.Add("bms-radar/parts.lua")
            }
        }
        $outText = [string]::Join($eol, $lines)
        if ($rawText.EndsWith("`n")) { $outText += $eol }
        [System.IO.File]::WriteAllText($EnablePath, $outText, [System.Text.UTF8Encoding]::new($false))
    } catch {
        # Ignore write error
    }
}

# --- Build Form ---
$form = New-Object System.Windows.Forms.Form
$form.Text = "bms-radar"
$form.ClientSize = New-Object System.Drawing.Size(694, 676)
$form.MinimumSize = New-Object System.Drawing.Size(656, 640)
$form.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen
$form.Font = New-Object System.Drawing.Font("Meiryo UI", 9)

$tabControl = New-Object System.Windows.Forms.TabControl
$tabControl.Location = New-Object System.Drawing.Point(6, 6)
$tabControl.Size = New-Object System.Drawing.Size(682, 664)
$tabControl.Anchor = "Top,Bottom,Left,Right"
$form.Controls.Add($tabControl)

$tabMain = New-Object System.Windows.Forms.TabPage
$tabMain.Text = "レーダー更新"
$tabMain.Size = New-Object System.Drawing.Size(674, 636)
$tabMain.UseVisualStyleBackColor = $true
$tabMain.SuspendLayout()
[void]$tabControl.TabPages.Add($tabMain)

$tabSettings = New-Object System.Windows.Forms.TabPage
$tabSettings.Text = "設定（本体・DB・IRプロフィール）"
$tabSettings.Size = New-Object System.Drawing.Size(674, 636)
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
$lblSkinDir.Size = New-Object System.Drawing.Size(86, 20)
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

# B. IR Profile Settings Group
$grpIrProf = New-Object System.Windows.Forms.GroupBox
$grpIrProf.Text = "2. IR プロフィール設定（.ir-profile-config.json）"
$grpIrProf.Location = New-Object System.Drawing.Point(10, 160)
$grpIrProf.Size = New-Object System.Drawing.Size(652, 352)
$grpIrProf.Anchor = "Top,Left,Right"
$tabSettings.Controls.Add($grpIrProf)

# rianIR
$lblRianHdr = New-Object System.Windows.Forms.Label
$lblRianHdr.Text = "[rianIR]"
$lblRianHdr.Font = New-Object System.Drawing.Font("Meiryo UI", 9, [System.Drawing.FontStyle]::Bold)
$lblRianHdr.Location = New-Object System.Drawing.Point(12, 24)
$lblRianHdr.Size = New-Object System.Drawing.Size(120, 20)
$grpIrProf.Controls.Add($lblRianHdr)

$lblRianUser = New-Object System.Windows.Forms.Label
$lblRianUser.Text = "ユーザーID:"
$lblRianUser.Location = New-Object System.Drawing.Point(24, 48)
$lblRianUser.Size = New-Object System.Drawing.Size(84, 20)
$grpIrProf.Controls.Add($lblRianUser)

$txtRianUserId = New-Object System.Windows.Forms.TextBox
$txtRianUserId.Location = New-Object System.Drawing.Point(114, 45)
$txtRianUserId.Size = New-Object System.Drawing.Size(180, 23)
$grpIrProf.Controls.Add($txtRianUserId)

$lblRianBody = New-Object System.Windows.Forms.Label
$lblRianBody.Text = "対象本体:"
$lblRianBody.Location = New-Object System.Drawing.Point(320, 48)
$lblRianBody.Size = New-Object System.Drawing.Size(72, 20)
$grpIrProf.Controls.Add($lblRianBody)

$cmbRianBody = New-Object System.Windows.Forms.ComboBox
$cmbRianBody.DropDownStyle = [System.Windows.Forms.ComboBoxStyle]::DropDown
$cmbRianBody.Location = New-Object System.Drawing.Point(398, 45)
$cmbRianBody.Size = New-Object System.Drawing.Size(170, 23)
[void]$cmbRianBody.Items.Add("LR2oraja")
[void]$cmbRianBody.Items.Add("beatoraja")
[void]$cmbRianBody.Items.Add("BMZ Player")
[void]$cmbRianBody.Items.Add("LR2")
$grpIrProf.Controls.Add($cmbRianBody)

# Bokutachi IR
$lblBokuHdr = New-Object System.Windows.Forms.Label
$lblBokuHdr.Text = "[Bokutachi IR]"
$lblBokuHdr.Font = New-Object System.Drawing.Font("Meiryo UI", 9, [System.Drawing.FontStyle]::Bold)
$lblBokuHdr.Location = New-Object System.Drawing.Point(12, 82)
$lblBokuHdr.Size = New-Object System.Drawing.Size(140, 20)
$grpIrProf.Controls.Add($lblBokuHdr)

$lblBokuUser = New-Object System.Windows.Forms.Label
$lblBokuUser.Text = "ユーザー名:"
$lblBokuUser.Location = New-Object System.Drawing.Point(24, 106)
$lblBokuUser.Size = New-Object System.Drawing.Size(84, 20)
$grpIrProf.Controls.Add($lblBokuUser)

$txtBokuUser = New-Object System.Windows.Forms.TextBox
$txtBokuUser.Location = New-Object System.Drawing.Point(114, 103)
$txtBokuUser.Size = New-Object System.Drawing.Size(180, 23)
$grpIrProf.Controls.Add($txtBokuUser)

$lblBokuGame = New-Object System.Windows.Forms.Label
$lblBokuGame.Text = "ゲーム種別:"
$lblBokuGame.Location = New-Object System.Drawing.Point(320, 106)
$lblBokuGame.Size = New-Object System.Drawing.Size(72, 20)
$grpIrProf.Controls.Add($lblBokuGame)

$txtBokuGame = New-Object System.Windows.Forms.TextBox
$txtBokuGame.Location = New-Object System.Drawing.Point(398, 103)
$txtBokuGame.Size = New-Object System.Drawing.Size(170, 23)
$grpIrProf.Controls.Add($txtBokuGame)

# BMS-IR
$lblBmsirHdr = New-Object System.Windows.Forms.Label
$lblBmsirHdr.Text = "[BMS-IR]"
$lblBmsirHdr.Font = New-Object System.Drawing.Font("Meiryo UI", 9, [System.Drawing.FontStyle]::Bold)
$lblBmsirHdr.Location = New-Object System.Drawing.Point(12, 140)
$lblBmsirHdr.Size = New-Object System.Drawing.Size(140, 20)
$grpIrProf.Controls.Add($lblBmsirHdr)

$lblBmsirUser = New-Object System.Windows.Forms.Label
$lblBmsirUser.Text = "表示名:"
$lblBmsirUser.Location = New-Object System.Drawing.Point(24, 164)
$lblBmsirUser.Size = New-Object System.Drawing.Size(84, 20)
$grpIrProf.Controls.Add($lblBmsirUser)

$txtBmsirUser = New-Object System.Windows.Forms.TextBox
$txtBmsirUser.Location = New-Object System.Drawing.Point(114, 161)
$txtBmsirUser.Size = New-Object System.Drawing.Size(180, 23)
$grpIrProf.Controls.Add($txtBmsirUser)

$lblBmsirDan = New-Object System.Windows.Forms.Label
$lblBmsirDan.Text = "段位表示:"
$lblBmsirDan.Location = New-Object System.Drawing.Point(320, 164)
$lblBmsirDan.Size = New-Object System.Drawing.Size(72, 20)
$grpIrProf.Controls.Add($lblBmsirDan)

$txtBmsirDan = New-Object System.Windows.Forms.TextBox
$txtBmsirDan.Location = New-Object System.Drawing.Point(398, 161)
$txtBmsirDan.Size = New-Object System.Drawing.Size(238, 23)
$txtBmsirDan.Anchor = "Top,Left,Right"
$grpIrProf.Controls.Add($txtBmsirDan)

$lblBmsirUrl = New-Object System.Windows.Forms.Label
$lblBmsirUrl.Text = "★ header URL:"
$lblBmsirUrl.Location = New-Object System.Drawing.Point(24, 195)
$lblBmsirUrl.Size = New-Object System.Drawing.Size(100, 20)
$grpIrProf.Controls.Add($lblBmsirUrl)

$txtBmsirUrl = New-Object System.Windows.Forms.TextBox
$txtBmsirUrl.Location = New-Object System.Drawing.Point(128, 192)
$txtBmsirUrl.Size = New-Object System.Drawing.Size(508, 23)
$txtBmsirUrl.Anchor = "Top,Left,Right"
$grpIrProf.Controls.Add($txtBmsirUrl)

$lblBmsirUrlSt = New-Object System.Windows.Forms.Label
$lblBmsirUrlSt.Text = "st header URL:"
$lblBmsirUrlSt.Location = New-Object System.Drawing.Point(24, 224)
$lblBmsirUrlSt.Size = New-Object System.Drawing.Size(100, 20)
$grpIrProf.Controls.Add($lblBmsirUrlSt)

$txtBmsirUrlSt = New-Object System.Windows.Forms.TextBox
$txtBmsirUrlSt.Location = New-Object System.Drawing.Point(128, 221)
$txtBmsirUrlSt.Size = New-Object System.Drawing.Size(508, 23)
$txtBmsirUrlSt.Anchor = "Top,Left,Right"
$grpIrProf.Controls.Add($txtBmsirUrlSt)

$lblBmsirUrlSl = New-Object System.Windows.Forms.Label
$lblBmsirUrlSl.Text = "sl header URL:"
$lblBmsirUrlSl.Location = New-Object System.Drawing.Point(24, 253)
$lblBmsirUrlSl.Size = New-Object System.Drawing.Size(100, 20)
$grpIrProf.Controls.Add($lblBmsirUrlSl)

$txtBmsirUrlSl = New-Object System.Windows.Forms.TextBox
$txtBmsirUrlSl.Location = New-Object System.Drawing.Point(128, 250)
$txtBmsirUrlSl.Size = New-Object System.Drawing.Size(508, 23)
$txtBmsirUrlSl.Anchor = "Top,Left,Right"
$grpIrProf.Controls.Add($txtBmsirUrlSl)

$lblBmsirNote = New-Object System.Windows.Forms.Label
$lblBmsirNote.Text = "※ BMS-IR の各 header.json URL は空欄でも、本体 DB / 難易度表にリコメンド表があれば自動取得します。"
$lblBmsirNote.ForeColor = [System.Drawing.Color]::DimGray
$lblBmsirNote.Location = New-Object System.Drawing.Point(24, 282)
$lblBmsirNote.Size = New-Object System.Drawing.Size(612, 30)
$lblBmsirNote.Anchor = "Top,Left,Right"
$grpIrProf.Controls.Add($lblBmsirNote)

$chkEnableIrParts = New-Object System.Windows.Forms.CheckBox
$chkEnableIrParts.Text = "選曲スキンで IR プロフィール表示パーツを有効化（enable.txt に bms-radar/parts.lua を登録）"
$chkEnableIrParts.Location = New-Object System.Drawing.Point(24, 320)
$chkEnableIrParts.Size = New-Object System.Drawing.Size(612, 24)
$chkEnableIrParts.Anchor = "Top,Left,Right"
$grpIrProf.Controls.Add($chkEnableIrParts)

# Settings Action Buttons
$btnSaveSettings = New-Object System.Windows.Forms.Button
$btnSaveSettings.Text = "設定を保存"
$btnSaveSettings.Location = New-Object System.Drawing.Point(10, 522)
$btnSaveSettings.Size = New-Object System.Drawing.Size(140, 34)
$btnSaveSettings.Font = New-Object System.Drawing.Font("Meiryo UI", 9.5, [System.Drawing.FontStyle]::Bold)
$tabSettings.Controls.Add($btnSaveSettings)

$btnSaveAndUpdateIr = New-Object System.Windows.Forms.Button
$btnSaveAndUpdateIr.Text = "保存してIRプロフィール更新"
$btnSaveAndUpdateIr.Location = New-Object System.Drawing.Point(160, 522)
$btnSaveAndUpdateIr.Size = New-Object System.Drawing.Size(220, 34)
$btnSaveAndUpdateIr.Font = New-Object System.Drawing.Font("Meiryo UI", 9.5, [System.Drawing.FontStyle]::Bold)
$tabSettings.Controls.Add($btnSaveAndUpdateIr)

$lblSettingsHint = New-Object System.Windows.Forms.Label
$lblSettingsHint.Text = "※ 画面を閉じるときや更新実行時にも設定は自動保存されます。"
$lblSettingsHint.ForeColor = [System.Drawing.Color]::DimGray
$lblSettingsHint.Location = New-Object System.Drawing.Point(10, 564)
$lblSettingsHint.Size = New-Object System.Drawing.Size(652, 20)
$tabSettings.Controls.Add($lblSettingsHint)

# === Tab 1: Main Radar Update ===
# 1. Target Folders Group
$grpFolders = New-Object System.Windows.Forms.GroupBox
$grpFolders.Text = "1. 解析対象フォルダ（複数指定・エクスプローラーからのドラッグ＆ドロップ可）"
$grpFolders.Location = New-Object System.Drawing.Point(10, 8)
$grpFolders.Size = New-Object System.Drawing.Size(652, 175)
$grpFolders.Anchor = "Top,Left,Right"
$tabMain.Controls.Add($grpFolders)

$lstFolders = New-Object System.Windows.Forms.ListBox
$lstFolders.Location = New-Object System.Drawing.Point(12, 22)
$lstFolders.Size = New-Object System.Drawing.Size(492, 140)
$lstFolders.Anchor = "Top,Bottom,Left,Right"
$lstFolders.HorizontalScrollbar = $true
$lstFolders.SelectionMode = [System.Windows.Forms.SelectionMode]::MultiExtended
$lstFolders.AllowDrop = $true
$grpFolders.Controls.Add($lstFolders)

$btnAddFolder = New-Object System.Windows.Forms.Button
$btnAddFolder.Text = "フォルダ追加..."
$btnAddFolder.Location = New-Object System.Drawing.Point(514, 22)
$btnAddFolder.Size = New-Object System.Drawing.Size(130, 30)
$btnAddFolder.Anchor = "Top,Right"
$grpFolders.Controls.Add($btnAddFolder)

$btnRemoveFolder = New-Object System.Windows.Forms.Button
$btnRemoveFolder.Text = "選択削除"
$btnRemoveFolder.Location = New-Object System.Drawing.Point(514, 58)
$btnRemoveFolder.Size = New-Object System.Drawing.Size(130, 30)
$btnRemoveFolder.Anchor = "Top,Right"
$grpFolders.Controls.Add($btnRemoveFolder)

$btnClearFolders = New-Object System.Windows.Forms.Button
$btnClearFolders.Text = "全クリア"
$btnClearFolders.Location = New-Object System.Drawing.Point(514, 94)
$btnClearFolders.Size = New-Object System.Drawing.Size(130, 30)
$btnClearFolders.Anchor = "Top,Right"
$grpFolders.Controls.Add($btnClearFolders)

$btnLoadBmz = New-Object System.Windows.Forms.Button
$btnLoadBmz.Text = "BMZ設定から読込"
$btnLoadBmz.Location = New-Object System.Drawing.Point(514, 132)
$btnLoadBmz.Size = New-Object System.Drawing.Size(130, 30)
$btnLoadBmz.Anchor = "Top,Right"
$grpFolders.Controls.Add($btnLoadBmz)

# 2. Output CSV Group
$grpCsv = New-Object System.Windows.Forms.GroupBox
$grpCsv.Text = "2. 出力・更新する CSV ファイル"
$grpCsv.Location = New-Object System.Drawing.Point(10, 191)
$grpCsv.Size = New-Object System.Drawing.Size(652, 62)
$grpCsv.Anchor = "Top,Left,Right"
$tabMain.Controls.Add($grpCsv)

$txtCsvPath = New-Object System.Windows.Forms.TextBox
$txtCsvPath.Location = New-Object System.Drawing.Point(12, 24)
$txtCsvPath.Size = New-Object System.Drawing.Size(528, 24)
$txtCsvPath.Anchor = "Top,Left,Right"
$grpCsv.Controls.Add($txtCsvPath)

$btnBrowseCsv = New-Object System.Windows.Forms.Button
$btnBrowseCsv.Text = "参照..."
$btnBrowseCsv.Location = New-Object System.Drawing.Point(550, 22)
$btnBrowseCsv.Size = New-Object System.Drawing.Size(90, 26)
$btnBrowseCsv.Anchor = "Top,Right"
$grpCsv.Controls.Add($btnBrowseCsv)

# 3. Mode Group
$grpMode = New-Object System.Windows.Forms.GroupBox
$grpMode.Text = "3. 更新モード"
$grpMode.Location = New-Object System.Drawing.Point(10, 261)
$grpMode.Size = New-Object System.Drawing.Size(652, 130)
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

$lblEstSource = New-Object System.Windows.Forms.Label
$lblEstSource.Text = "推定難易度:"
$lblEstSource.Location = New-Object System.Drawing.Point(14, 98)
$lblEstSource.Size = New-Object System.Drawing.Size(78, 20)
$grpMode.Controls.Add($lblEstSource)

$cmbEstSource = New-Object System.Windows.Forms.ComboBox
$cmbEstSource.DropDownStyle = [System.Windows.Forms.ComboBoxStyle]::DropDownList
$cmbEstSource.Location = New-Object System.Drawing.Point(94, 95)
$cmbEstSource.Size = New-Object System.Drawing.Size(356, 24)
[void]$cmbEstSource.Items.Add("komasan (est_komasan.csv) [推奨・高速]")
[void]$cmbEstSource.Items.Add("walkure (est_walkure.csv) [高速]")
[void]$cmbEstSource.Items.Add("keiz_BMS Difficulty (est_keiz.csv) [オプション・初回重め]")
[void]$cmbEstSource.Items.Add("全ソース一括 (komasan / walkure / keiz) [初回重め]")
[void]$cmbEstSource.Items.Add("推定値なし / 既存保持")
$grpMode.Controls.Add($cmbEstSource)

$btnApplyEstOnly = New-Object System.Windows.Forms.Button
$btnApplyEstOnly.Text = "推定値のみCSV反映"
$btnApplyEstOnly.Location = New-Object System.Drawing.Point(470, 94)
$btnApplyEstOnly.Size = New-Object System.Drawing.Size(168, 26)
$btnApplyEstOnly.Anchor = "Top,Right"
$grpMode.Controls.Add($btnApplyEstOnly)

# 4. Run / Progress / Log Area
$btnStart = New-Object System.Windows.Forms.Button
$btnStart.Text = "全フォルダ更新"
$btnStart.Location = New-Object System.Drawing.Point(10, 401)
$btnStart.Size = New-Object System.Drawing.Size(145, 34)
$btnStart.Font = New-Object System.Drawing.Font("Meiryo UI", 9.5, [System.Drawing.FontStyle]::Bold)
$tabMain.Controls.Add($btnStart)

$btnStartSelected = New-Object System.Windows.Forms.Button
$btnStartSelected.Text = "選択フォルダのみ更新"
$btnStartSelected.Location = New-Object System.Drawing.Point(163, 401)
$btnStartSelected.Size = New-Object System.Drawing.Size(195, 34)
$btnStartSelected.Font = New-Object System.Drawing.Font("Meiryo UI", 9.5, [System.Drawing.FontStyle]::Bold)
$tabMain.Controls.Add($btnStartSelected)

$btnCancel = New-Object System.Windows.Forms.Button
$btnCancel.Text = "中止"
$btnCancel.Location = New-Object System.Drawing.Point(366, 401)
$btnCancel.Size = New-Object System.Drawing.Size(84, 34)
$btnCancel.Enabled = $false
$tabMain.Controls.Add($btnCancel)

$btnUpdateIrProfile = New-Object System.Windows.Forms.Button
$btnUpdateIrProfile.Text = "IRプロフィール更新"
$btnUpdateIrProfile.Location = New-Object System.Drawing.Point(482, 401)
$btnUpdateIrProfile.Size = New-Object System.Drawing.Size(180, 34)
$btnUpdateIrProfile.Anchor = "Top,Right"
$tabMain.Controls.Add($btnUpdateIrProfile)

$lblStatus = New-Object System.Windows.Forms.Label
$lblStatus.Text = "待機中"
$lblStatus.Location = New-Object System.Drawing.Point(10, 442)
$lblStatus.Size = New-Object System.Drawing.Size(652, 20)
$lblStatus.Anchor = "Top,Left,Right"
$tabMain.Controls.Add($lblStatus)

$prgBar = New-Object System.Windows.Forms.ProgressBar
$prgBar.Location = New-Object System.Drawing.Point(10, 466)
$prgBar.Size = New-Object System.Drawing.Size(652, 20)
$prgBar.Minimum = 0
$prgBar.Maximum = 1000
$prgBar.Anchor = "Top,Left,Right"
$tabMain.Controls.Add($prgBar)

$txtLog = New-Object System.Windows.Forms.TextBox
$txtLog.Location = New-Object System.Drawing.Point(10, 494)
$txtLog.Size = New-Object System.Drawing.Size(652, 134)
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
    $btnUpdateIrProfile.Enabled = -not $Running
    $btnSaveSettings.Enabled = -not $Running
    $btnSaveAndUpdateIr.Enabled = -not $Running
    $curEnPath = Get-EnableTxtFromSkinDir ($txtSkinDir.Text.Trim())
    $chkEnableIrParts.Enabled = (-not $Running) -and ($curEnPath -ne "") -and (Test-Path -LiteralPath $curEnPath -PathType Leaf)
}

$getEstSourceCode = {
    if ($cmbEstSource.SelectedIndex -eq 0) { return "komasan" }
    if ($cmbEstSource.SelectedIndex -eq 1) { return "walkure" }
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
    $enPath = Get-EnableTxtFromSkinDir $sd
    $enExists = ($enPath -ne "") -and (Test-Path -LiteralPath $enPath -PathType Leaf)
    $chkEnableIrParts.Checked = if ($enExists) { Get-IrPartsEnabled -EnablePath $enPath } else { $false }
    $chkEnableIrParts.Enabled = $enExists
    if ($UpdateCsvIfDefault) {
        $curCsv = $txtCsvPath.Text.Trim()
        if ($curCsv -eq "" -or $curCsv -match 'customize[\\/]advanced[\\/]bms-radar[\\/]data[\\/]radar(_(komasan|walkure|keiz))?\.csv$') {
            $txtCsvPath.Text = Join-Path $newDataDir "radar.csv"
        }
    }
}

# Load initial config
$initCfg = Load-GuiConfig
$script:InitIrCfg = Load-IrProfileConfig
if ($initCfg.engine -eq "beatoraja") {
    $rdoEngineBeatoraja.Checked = $true
} else {
    $rdoEngineBmz.Checked = $true
}
$txtSkinDir.Text = $initCfg.skinDir
$txtSongDbPath.Text = $initCfg.songDbPath
$txtScoreDbPath.Text = $initCfg.scoreDbPath
$txtRianUserId.Text = $script:InitIrCfg.rianirUserId
$cmbRianBody.Text = $script:InitIrCfg.rianirBody
$txtBokuUser.Text = $script:InitIrCfg.bokutachiUsername
$txtBokuGame.Text = $script:InitIrCfg.bokutachiGame
$txtBmsirUser.Text = $script:InitIrCfg.bmsirUserName
$txtBmsirDan.Text = $script:InitIrCfg.bmsirDan
$txtBmsirUrl.Text = $script:InitIrCfg.bmsirHeaderUrl
$txtBmsirUrlSt.Text = $script:InitIrCfg.bmsirHeaderUrlSt
$txtBmsirUrlSl.Text = $script:InitIrCfg.bmsirHeaderUrlSl
& $syncEngineLabels
[void](& $addFolders $initCfg.folders)
$txtCsvPath.Text = $initCfg.csvPath
& $syncSkinDerivedPaths $false

$saveAllSettings = {
    $folders = @()
    foreach ($item in $lstFolders.Items) { $folders += [string]$item }
    $curSkinDir = Normalize-FolderPath ($txtSkinDir.Text.Trim())
    Save-GuiConfig -Engine (& $getSelectedEngine) -SkinDir $curSkinDir -SongDbPath $txtSongDbPath.Text.Trim() -ScoreDbPath $txtScoreDbPath.Text.Trim() -Folders $folders -CsvPath $txtCsvPath.Text.Trim() -MergeMode $rdoMerge.Checked -UseBmzDb $chkUseBmzDb.Checked -EstSource (& $getEstSourceCode)
    $irObj = @{
        rianirUserId = $txtRianUserId.Text.Trim()
        rianirBody = $cmbRianBody.Text.Trim()
        rianirBaseUrl = $script:InitIrCfg.rianirBaseUrl
        bokutachiUsername = $txtBokuUser.Text.Trim()
        bokutachiGame = $txtBokuGame.Text.Trim()
        bokutachiBaseUrl = $script:InitIrCfg.bokutachiBaseUrl
        bmsirUserName = $txtBmsirUser.Text.Trim()
        bmsirDan = $txtBmsirDan.Text.Trim()
        bmsirHeaderUrl = $txtBmsirUrl.Text.Trim()
        bmsirHeaderUrlSt = $txtBmsirUrlSt.Text.Trim()
        bmsirHeaderUrlSl = $txtBmsirUrlSl.Text.Trim()
    }
    Save-IrProfileConfig -IrCfg $irObj
    $enPath = Get-EnableTxtFromSkinDir $curSkinDir
    if ($enPath -ne "" -and (Test-Path -LiteralPath $enPath -PathType Leaf)) {
        Set-IrPartsEnabled -EnablePath $enPath -Enabled $chkEnableIrParts.Checked
    }
}
if ($initCfg.mergeMode) {
    $rdoMerge.Checked = $true
} else {
    $rdoRebuild.Checked = $true
}
$chkUseBmzDb.Checked = [bool]$initCfg.useBmzDb
if ($initCfg.estSource -eq "walkure") {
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
        $txtSkinDir.Text = Normalize-FolderPath $dlg.SelectedPath
        & $syncSkinDerivedPaths $true
    }
    $dlg.Dispose()
})

$txtSkinDir.Add_Leave({
    & $syncSkinDerivedPaths $true
})

$rdoEngineBmz.Add_CheckedChanged({
    if (-not $rdoEngineBmz.Checked) { return }
    & $syncEngineLabels
    $curSong = $txtSongDbPath.Text.Trim()
    if ($curSong -eq "" -or $curSong -like "*songdata.db") {
        $txtSongDbPath.Text = $DefaultBmzDbPath
    }
    $curScore = $txtScoreDbPath.Text.Trim()
    if ($curScore -eq "" -or $curScore -like "*\player\*\score.db") {
        $cand = Find-LatestScoreDb (Join-Path $BmzAppDataDir "profiles")
        if ($cand -ne "") { $txtScoreDbPath.Text = $cand }
    }
    $newSkin = Resolve-SkinDirForEngine -Engine "bmz" -SongDbPath $txtSongDbPath.Text.Trim()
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
    } elseif (Test-Path -LiteralPath (Join-Path $BmzAppDataDir "profiles") -PathType Container) {
        $dlg.InitialDirectory = Join-Path $BmzAppDataDir "profiles"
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
    if (-not (Test-Path -LiteralPath $BmzConfigPath -PathType Leaf)) {
        [System.Windows.Forms.MessageBox]::Show(
            "BMZ Player の設定ファイルが見つかりませんでした:`n$BmzConfigPath",
            "情報",
            [System.Windows.Forms.MessageBoxButtons]::OK,
            [System.Windows.Forms.MessageBoxIcon]::Information
        ) | Out-Null
        return
    }
    $roots = @(Get-BmzSongRoots $BmzConfigPath)
    $added = if ($roots.Count -gt 0) { & $addFolders ([string[]]$roots) } else { 0 }
    & $appendLog "BMZ Player 設定から $added 件のフォルダを追加しました（有効ルート合計: $($roots.Count) 件）。"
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
        $argList.Add("keiz")
        $keizOut = & $resolveVariantCsvPath $csvPath "keiz"
        $komasanOut = & $resolveVariantCsvPath $csvPath "komasan"
        $walkureOut = & $resolveVariantCsvPath $csvPath "walkure"
        $argList.Add("--also-est-csv")
        $argList.Add((Format-ProcessArg ("keiz:" + $keizOut)))
        $argList.Add("--also-est-csv")
        $argList.Add((Format-ProcessArg ("komasan:" + $komasanOut)))
        $argList.Add("--also-est-csv")
        $argList.Add((Format-ProcessArg ("walkure:" + $walkureOut)))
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

    $scanTag = if ($useDb) { "DB高速+新規検出" } elseif ($chkUseBmzDb.Checked) { "直接走査 ※曲DB未検出" } else { "直接走査" }
    & $appendLog "開始 ($modeLabel / $scanTag / 推定:$estSourceCode): 対象フォルダ $($targetFolders.Count) 件 -> $csvPath"

    $proc = New-Object System.Diagnostics.Process
    $proc.StartInfo = $psi
    [void]$proc.Start()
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
            "推定難易度ソースが「推定値なし / 既存保持」になっています。`nBMS-IR / komasan / 両方作成 を選択してください。",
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
        $argList.Add("keiz")
        $keizOut = & $resolveVariantCsvPath $destCsv "keiz"
        $komasanOut = & $resolveVariantCsvPath $destCsv "komasan"
        $walkureOut = & $resolveVariantCsvPath $destCsv "walkure"
        $argList.Add("--also-est-csv")
        $argList.Add((Format-ProcessArg ("keiz:" + $keizOut)))
        $argList.Add("--also-est-csv")
        $argList.Add((Format-ProcessArg ("komasan:" + $komasanOut)))
        $argList.Add("--also-est-csv")
        $argList.Add((Format-ProcessArg ("walkure:" + $walkureOut)))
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

    & $appendLog "推定値のみ反映開始 (ソース:$estSourceCode) -> $destCsv"
    $proc = New-Object System.Diagnostics.Process
    $proc.StartInfo = $psi
    [void]$proc.Start()
    $script:ActiveProcess = $proc

    & $setRunningState $true
    $prgBar.Style = [System.Windows.Forms.ProgressBarStyle]::Marquee
    $lblStatus.Text = "推定値を反映中..."
    $pollTimer.Start()
})

$runIrProfileUpdate = {
    & $saveAllSettings
    $irScript = Join-Path $ScriptDir "ir-profile.js"
    if (-not (Test-Path -LiteralPath $irScript -PathType Leaf)) {
        [System.Windows.Forms.MessageBox]::Show("ir-profile.js が見つかりませんでした: $irScript", "エラー", [System.Windows.Forms.MessageBoxButtons]::OK, [System.Windows.Forms.MessageBoxIcon]::Error) | Out-Null
        return
    }
    $nodeExe = Find-NodeExe
    if (-not $nodeExe) {
        [System.Windows.Forms.MessageBox]::Show("Node.js (node.exe) が見つかりませんでした。", "エラー", [System.Windows.Forms.MessageBoxButtons]::OK, [System.Windows.Forms.MessageBoxIcon]::Error) | Out-Null
        return
    }

    $tabControl.SelectedTab = $tabMain
    & $setRunningState $true
    $btnCancel.Enabled = $false
    $lblStatus.Text = "IRプロフィールを取得中..."
    $txtLog.Clear()
    & $appendLog "IRプロフィール更新開始 (rianIR / Bokutachi IR / BMS-IR)..."
    [System.Windows.Forms.Application]::DoEvents()

    try {
        $psi = New-Object System.Diagnostics.ProcessStartInfo
        $psi.FileName = $nodeExe
        $psi.Arguments = "--no-warnings " + (Format-ProcessArg $irScript)
        $psi.WorkingDirectory = $ScriptDir
        $psi.UseShellExecute = $false
        $psi.CreateNoWindow = $true
        $psi.RedirectStandardOutput = $true
        $psi.RedirectStandardError = $true
        $psi.StandardOutputEncoding = [System.Text.Encoding]::UTF8
        $psi.StandardErrorEncoding = [System.Text.Encoding]::UTF8

        $p = New-Object System.Diagnostics.Process
        $p.StartInfo = $psi
        [void]$p.Start()
        $outText = $p.StandardOutput.ReadToEnd()
        $errText = $p.StandardError.ReadToEnd()
        $p.WaitForExit()

        foreach ($line in ($outText -split "`r?`n")) {
            if (-not [string]::IsNullOrWhiteSpace($line)) { & $appendLog $line }
        }
        foreach ($line in ($errText -split "`r?`n")) {
            if (-not [string]::IsNullOrWhiteSpace($line)) { & $appendLog $line }
        }

        if ($p.ExitCode -eq 0) {
            $lblStatus.Text = "IRプロフィール更新完了"
        } else {
            $lblStatus.Text = "IRプロフィール更新に失敗しました (ExitCode: $($p.ExitCode))"
        }
    } catch {
        & $appendLog ("[ERROR] " + $_.Exception.Message)
        $lblStatus.Text = "IRプロフィール更新エラー"
    } finally {
        & $setRunningState $false
    }
}

$btnUpdateIrProfile.Add_Click($runIrProfileUpdate)

$btnSaveSettings.Add_Click({
    & $saveAllSettings
    [System.Windows.Forms.MessageBox]::Show(
        "本体・DB設定 (gui-config.json) および IR プロフィール設定 (.ir-profile-config.json) を保存しました。",
        "保存完了",
        [System.Windows.Forms.MessageBoxButtons]::OK,
        [System.Windows.Forms.MessageBoxIcon]::Information
    ) | Out-Null
})

$btnSaveAndUpdateIr.Add_Click($runIrProfileUpdate)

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

if ($SelfTest) {
    $eng = & $getSelectedEngine
    $roots = if ($eng -eq "beatoraja") {
        $bRoot = if ($txtSongDbPath.Text.Trim() -ne "") { Split-Path -Parent $txtSongDbPath.Text.Trim() } else { $DetectedBeatorajaRoot }
        Get-BeatorajaSongRoots $bRoot
    } else {
        Get-BmzSongRoots $BmzConfigPath
    }
    $nodeFound = Find-NodeExe
    $curSongDb = $txtSongDbPath.Text.Trim()
    $dbExists = ($curSongDb -ne "") -and (Test-Path -LiteralPath $curSongDb -PathType Leaf)
    $curScoreDb = $txtScoreDbPath.Text.Trim()
    $scoreExists = ($curScoreDb -ne "") -and (Test-Path -LiteralPath $curScoreDb -PathType Leaf)
    Write-Output ("SELFTEST_OK: Engine={0}, SkinDir={1}, Controls={2}, Roots={3}, Node={4}, SongDbExists={5}, ScoreDbExists={6}, EstSource={7}" -f $eng, $txtSkinDir.Text.Trim(), $form.Controls.Count, $roots.Count, $nodeFound, $dbExists, $scoreExists, (& $getEstSourceCode))
    $form.Dispose()
    exit 0
}

[void]$form.ShowDialog()
$form.Dispose()
