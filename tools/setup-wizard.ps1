# bms-radar Setup Wizard & Environment Helpers
# Dot-sourced by radar-gui.ps1 (requires UTF-8 with BOM for PowerShell 5.1).

function Refresh-ProcessPathFromRegistry {
    try {
        $machinePath = [Environment]::GetEnvironmentVariable("Path", "Machine")
        $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
        $parts = @()
        if (-not [string]::IsNullOrWhiteSpace($machinePath)) { $parts += $machinePath.TrimEnd(';') }
        if (-not [string]::IsNullOrWhiteSpace($userPath)) { $parts += $userPath.TrimEnd(';') }
        if ($parts.Count -gt 0) {
            $env:Path = ($parts -join ';')
        }
    } catch {}
}

function Find-NodeExeSafe {
    $cmd = Get-Command "node" -ErrorAction SilentlyContinue
    if ($cmd -and -not [string]::IsNullOrWhiteSpace($cmd.Source) -and (Test-Path -LiteralPath $cmd.Source -PathType Leaf)) {
        return $cmd.Source
    }
    $cands = @(
        "C:\Program Files\nodejs\node.exe",
        (Join-Path $env:LOCALAPPDATA "Programs\nodejs\node.exe"),
        "C:\Program Files (x86)\nodejs\node.exe"
    )
    foreach ($c in $cands) {
        if (-not [string]::IsNullOrWhiteSpace($c) -and (Test-Path -LiteralPath $c -PathType Leaf)) {
            return $c
        }
    }
    return $null
}

function Get-NodeStatus {
    $exe = Find-NodeExeSafe
    if (-not $exe) {
        return @{
            Found = $false
            Ok = $false
            Exe = ""
            Version = ""
            Major = 0
            Minor = 0
            Message = "Node.js が見つかりません（22.5 以上が必須です）"
        }
    }
    $verText = ""
    try {
        $verText = (& $exe -v 2>$null | Select-Object -First 1)
        if ($null -ne $verText) { $verText = ([string]$verText).Trim() } else { $verText = "" }
    } catch {
        $verText = ""
    }
    $maj = 0
    $min = 0
    if ($verText -match '^v?(\d+)\.(\d+)') {
        $maj = [int]$Matches[1]
        $min = [int]$Matches[2]
    }
    $ok = ($maj -gt 22) -or ($maj -eq 22 -and $min -ge 5)
    $msg = if ($ok) {
        "OK: Node.js $verText ($exe)"
    } else {
        "バージョン不足: Node.js $verText（22.5 以上が必要です）"
    }
    return @{
        Found = $true
        Ok = $ok
        Exe = $exe
        Version = $verText
        Major = $maj
        Minor = $min
        Message = $msg
    }
}

function Install-NodeViaWinget {
    $wg = Get-Command "winget" -ErrorAction SilentlyContinue
    if (-not $wg) {
        return @{
            Installed = $false
            NodeStatus = (Get-NodeStatus)
            Message = "winget が見つかりませんでした。「公式サイトを開く」から手動インストールしてください。"
        }
    }
    try {
        $proc = Start-Process -FilePath $wg.Source -ArgumentList @(
            "install", "--id", "OpenJS.NodeJS.LTS", "-e",
            "--accept-source-agreements", "--accept-package-agreements"
        ) -Wait -PassThru
        $rc = $proc.ExitCode
        Refresh-ProcessPathFromRegistry
        $ns = Get-NodeStatus
        if ($ns.Ok) {
            return @{
                Installed = $true
                NodeStatus = $ns
                Message = "Node.js LTS のインストールが完了しました: $($ns.Version)"
            }
        }
        return @{
            Installed = $false
            NodeStatus = $ns
            Message = "winget が終了しました (コード: $rc)。現在の状態: $($ns.Message)"
        }
    } catch {
        return @{
            Installed = $false
            NodeStatus = (Get-NodeStatus)
            Message = "winget 実行中にエラーが発生しました: $($_.Exception.Message)"
        }
    }
}

function Find-AddonSkinSourceDir {
    param([string]$ToolsDir = $ScriptDir)
    $parent = Split-Path -Parent $ToolsDir
    $cands = @(
        (Join-Path $parent "mz-select"),
        (Join-Path $ToolsDir "mz-select")
    )
    foreach ($c in $cands) {
        if ([string]::IsNullOrWhiteSpace($c)) { continue }
        $m = Join-Path $c "customize\advanced\bms-radar\radar_module.lua"
        $d = Join-Path $c "customize\advanced\default_chart\parts.lua"
        if ((Test-Path -LiteralPath $m -PathType Leaf) -and (Test-Path -LiteralPath $d -PathType Leaf)) {
            return $c
        }
    }
    return ""
}

function Find-BmzBaseMzSelectDir {
    param([string]$BmzDataDir = "")
    $cands = New-Object System.Collections.Generic.List[string]
    if (-not [string]::IsNullOrWhiteSpace($BmzDataDir)) {
        $parent = Split-Path -Parent $BmzDataDir
        if ($parent) {
            $cands.Add((Join-Path $parent "resources\skins\mz-select"))
        }
    }
    try {
        $procs = Get-Process -Name "bmz-player" -ErrorAction SilentlyContinue
        foreach ($proc in $procs) {
            $exePath = $proc.Path
            if (-not [string]::IsNullOrWhiteSpace($exePath)) {
                $exeDir = Split-Path -Parent $exePath
                $cands.Add((Join-Path $exeDir "resources\skins\mz-select"))
            }
        }
    } catch {}
    $cands.Add((Join-Path $env:LOCALAPPDATA "Programs\BMZ Player\resources\skins\mz-select"))
    $cands.Add((Join-Path $env:LOCALAPPDATA "BMZ Player\resources\skins\mz-select"))
    $cands.Add("C:\Program Files\BMZ Player\resources\skins\mz-select")
    $cands.Add("C:\Program Files (x86)\BMZ Player\resources\skins\mz-select")
    $cands.Add("D:\LR2_100201\BMZ Player\resources\skins\mz-select")

    foreach ($c in $cands) {
        if (-not [string]::IsNullOrWhiteSpace($c) -and (Test-Path -LiteralPath (Join-Path $c "music_select.luaskin") -PathType Leaf)) {
            return $c
        }
    }
    return ""
}

function Get-RadarSkinInstallStatus {
    param([string]$SkinDir)
    if ([string]::IsNullOrWhiteSpace($SkinDir) -or -not (Test-Path -LiteralPath $SkinDir -PathType Container)) {
        return "NeedBaseCopy"
    }
    $hasMain = Test-Path -LiteralPath (Join-Path $SkinDir "music_select.luaskin") -PathType Leaf
    if (-not $hasMain) {
        return "NeedBaseCopy"
    }
    $modPath = Join-Path $SkinDir "customize\advanced\bms-radar\radar_module.lua"
    $chartPath = Join-Path $SkinDir "customize\advanced\default_chart\parts.lua"
    if ((Test-Path -LiteralPath $modPath -PathType Leaf) -and (Test-Path -LiteralPath $chartPath -PathType Leaf)) {
        try {
            $txt = [System.IO.File]::ReadAllText($chartPath, [System.Text.Encoding]::UTF8)
            if ($txt.Contains("bms-radar")) {
                return "Installed"
            }
        } catch {}
    }
    if (Test-Path -LiteralPath $chartPath -PathType Leaf) {
        return "ReadyToPatch"
    }
    return "Missing"
}

function Copy-DirectoryRecursiveSafe {
    param(
        [string]$SourceDir,
        [string]$DestDir,
        [switch]$SkipExistingDataFiles
    )
    if (-not (Test-Path -LiteralPath $DestDir -PathType Container)) {
        New-Item -ItemType Directory -Path $DestDir -Force | Out-Null
    }
    $entries = Get-ChildItem -LiteralPath $SourceDir -Force
    foreach ($ent in $entries) {
        $dstPath = Join-Path $DestDir $ent.Name
        if ($ent.PSIsContainer) {
            Copy-DirectoryRecursiveSafe -SourceDir $ent.FullName -DestDir $dstPath -SkipExistingDataFiles:$SkipExistingDataFiles
        } else {
            if ($SkipExistingDataFiles) {
                $norm = $dstPath.Replace('/', '\')
                if ($norm -match '\\bms-radar\\data\\' -and (Test-Path -LiteralPath $dstPath -PathType Leaf)) {
                    if ($ent.Name -match '^(radar|est_).*\.(csv|lua)$' -or $ent.Name -eq '.radar-integrity.json') {
                        continue
                    }
                }
            }
            Copy-Item -LiteralPath $ent.FullName -Destination $dstPath -Force
        }
    }
}

function Install-RadarSkinAddon {
    param(
        [string]$Engine = "bmz",
        [string]$SkinDir,
        [string]$BmzDataDir = "",
        [string]$AddonSrcDir = "",
        [string]$BaseMzSelectDir = ""
    )
    if ([string]::IsNullOrWhiteSpace($SkinDir)) {
        return @{ Ok = $false; Message = "スキンフォルダが指定されていません。"; SkinDir = $SkinDir }
    }
    if ([string]::IsNullOrWhiteSpace($AddonSrcDir)) {
        $AddonSrcDir = Find-AddonSkinSourceDir -ToolsDir $ScriptDir
    }
    if ([string]::IsNullOrWhiteSpace($AddonSrcDir) -or -not (Test-Path -LiteralPath $AddonSrcDir -PathType Container)) {
        return @{ Ok = $false; Message = "アドオン元フォルダ (mz-select/) が見つかりませんでした。ZIP 全体を展開した状態で実行してください。"; SkinDir = $SkinDir }
    }

    try {
        $hasMain = (Test-Path -LiteralPath $SkinDir -PathType Container) -and (Test-Path -LiteralPath (Join-Path $SkinDir "music_select.luaskin") -PathType Leaf)
        $copiedBase = $false
        if (-not $hasMain) {
            if ($Engine -eq "bmz") {
                if ([string]::IsNullOrWhiteSpace($BaseMzSelectDir)) {
                    $BaseMzSelectDir = Find-BmzBaseMzSelectDir -BmzDataDir $BmzDataDir
                }
                if ([string]::IsNullOrWhiteSpace($BaseMzSelectDir) -or -not (Test-Path -LiteralPath $BaseMzSelectDir -PathType Container)) {
                    return @{ Ok = $false; Message = "BMZ Player 本体の resources\skins\mz-select が見つかりませんでした。手動で mz-select をコピーしてから再実行してください。"; SkinDir = $SkinDir }
                }
                Copy-DirectoryRecursiveSafe -SourceDir $BaseMzSelectDir -DestDir $SkinDir
                $copiedBase = $true
            } else {
                return @{ Ok = $false; Message = "m_select / m-select スキンが見つかりませんでした。先に m-select を導入してください。"; SkinDir = $SkinDir }
            }
        }

        # First-time backup of existing default_chart\parts.lua if it does not yet reference bms-radar
        $dstChartDir = Join-Path $SkinDir "customize\advanced\default_chart"
        $dstChartLua = Join-Path $dstChartDir "parts.lua"
        $bakChartLua = Join-Path $dstChartDir "parts.lua.orig.bak"
        $backedUp = $false
        if ((Test-Path -LiteralPath $dstChartLua -PathType Leaf) -and -not (Test-Path -LiteralPath $bakChartLua -PathType Leaf)) {
            $origTxt = [System.IO.File]::ReadAllText($dstChartLua, [System.Text.Encoding]::UTF8)
            if (-not $origTxt.Contains("bms-radar")) {
                Copy-Item -LiteralPath $dstChartLua -Destination $bakChartLua -Force
                $backedUp = $true
            }
        }

        # Copy default_chart\parts.lua
        $srcChartLua = Join-Path $AddonSrcDir "customize\advanced\default_chart\parts.lua"
        if (-not (Test-Path -LiteralPath $dstChartDir -PathType Container)) {
            New-Item -ItemType Directory -Path $dstChartDir -Force | Out-Null
        }
        Copy-Item -LiteralPath $srcChartLua -Destination $dstChartLua -Force

        # Copy bms-radar\ safely without overwriting existing generated CSV/Lua data
        $srcRadarDir = Join-Path $AddonSrcDir "customize\advanced\bms-radar"
        $dstRadarDir = Join-Path $SkinDir "customize\advanced\bms-radar"
        Copy-DirectoryRecursiveSafe -SourceDir $srcRadarDir -DestDir $dstRadarDir -SkipExistingDataFiles

        $notes = @()
        if ($copiedBase) { $notes += "元 mz-select をコピー作成" }
        if ($backedUp) { $notes += "元の parts.lua をバックアップ" }
        $notes += "既存データ保持で配置完了"
        return @{
            Ok = $true
            Message = "スキンパーツを導入しました（" + ($notes -join " / ") + "）"
            SkinDir = $SkinDir
        }
    } catch {
        return @{
            Ok = $false
            Message = "スキン導入中にエラーが発生しました: $($_.Exception.Message)"
            SkinDir = $SkinDir
        }
    }
}

function Resolve-EnginePathsFromRoot {
    param(
        [string]$Engine,
        [string]$PickedDir
    )
    $p = if (-not [string]::IsNullOrWhiteSpace($PickedDir)) { $PickedDir.Trim().Replace('/', '\').TrimEnd('\') } else { "" }
    if ($p -eq "") { return $null }

    if ($Engine -eq "beatoraja") {
        $bRoot = $p
        if (-not (Test-Path -LiteralPath (Join-Path $bRoot "songdata.db") -PathType Leaf) -and -not (Test-Path -LiteralPath (Join-Path $bRoot "config_sys.json") -PathType Leaf)) {
            $parent = Split-Path -Parent $bRoot
            if ($parent -and ((Test-Path -LiteralPath (Join-Path $parent "songdata.db") -PathType Leaf) -or (Test-Path -LiteralPath (Join-Path $parent "config_sys.json") -PathType Leaf))) {
                $bRoot = $parent
            }
        }
        $skinRoot = Join-Path $bRoot "skin"
        $skinDir = Find-SkinDirInRoot $skinRoot
        if ($skinDir -eq "") { $skinDir = Join-Path $skinRoot "m_select" }
        $songDb = Join-Path $bRoot "songdata.db"
        $scoreDb = Find-LatestScoreDb (Join-Path $bRoot "player")
        $csvPath = Join-Path $skinDir "customize\advanced\bms-radar\data\radar.csv"
        return @{
            Engine = "beatoraja"
            DataDir = $bRoot
            ConfigPath = (Join-Path $bRoot "config_sys.json")
            SkinDir = $skinDir
            SongDbPath = $songDb
            ScoreDbPath = $scoreDb
            CsvPath = $csvPath
        }
    }

    # BMZ Player (portable root, data folder, installer root fallback, or AppData)
    $baseMzSelect = ""
    $candBaseMz = Join-Path $p "resources\skins\mz-select"
    if (Test-Path -LiteralPath (Join-Path $candBaseMz "music_select.luaskin") -PathType Leaf) {
        $baseMzSelect = $candBaseMz
    }
    $dataDir = $p
    $usedInstallerFallback = $false
    $subData = Join-Path $p "data"
    if (Test-BmzDataDir $subData) {
        $dataDir = $subData
    } elseif (-not (Test-BmzDataDir $p) -and (Test-Path -LiteralPath (Join-Path $p "bmz-player.exe") -PathType Leaf) -and (Test-Path -LiteralPath $subData -PathType Container)) {
        $dataDir = $subData
    } elseif (-not (Test-BmzDataDir $p)) {
        $anc = Find-BmzDataDirFromAncestor -StartPath $p -MaxDepth 3
        if ($anc -ne "") {
            $dataDir = $anc
        } elseif ($BmzAppDataDir -and (Test-BmzDataDir $BmzAppDataDir)) {
            $dataDir = $BmzAppDataDir
            $usedInstallerFallback = $true
        }
    }
    $skinDir = Find-SkinDirInRoot (Join-Path $dataDir "skins")
    if ($skinDir -eq "") { $skinDir = Join-Path $dataDir "skins\mz-select" }
    $songDb = Join-Path $dataDir "library.db"
    $scoreDb = Find-LatestScoreDb (Join-Path $dataDir "profiles")
    $csvPath = Join-Path $skinDir "customize\advanced\bms-radar\data\radar.csv"
    return @{
        Engine = "bmz"
        DataDir = $dataDir
        ConfigPath = (Join-Path $dataDir "config.toml")
        SkinDir = $skinDir
        SongDbPath = $songDb
        ScoreDbPath = $scoreDb
        CsvPath = $csvPath
        BaseMzSelectDir = $baseMzSelect
        UsedInstallerFallback = $usedInstallerFallback
    }
}

function Get-ScoreDbCandidatesWithCounts {
    param(
        [string]$Engine = "bmz",
        [string]$SongDbPath = "",
        [string]$SkinDir = "",
        [string]$CurrentScoreDbPath = ""
    )
    $pathList = New-Object System.Collections.Generic.List[string]
    $seen = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)
    $addCand = {
        param([string]$FilePath)
        if ([string]::IsNullOrWhiteSpace($FilePath)) { return }
        $norm = $FilePath.Trim().Replace('/', '\')
        if ((Test-Path -LiteralPath $norm -PathType Leaf) -and $seen.Add($norm)) {
            $pathList.Add($norm)
        }
    }

    if ($Engine -eq "beatoraja") {
        $bRoot = if (-not [string]::IsNullOrWhiteSpace($SongDbPath)) { Split-Path -Parent $SongDbPath } elseif ($DetectedBeatorajaRoot) { $DetectedBeatorajaRoot } else { "" }
        if ($bRoot) {
            $playerRoot = Join-Path $bRoot "player"
            if (Test-Path -LiteralPath $playerRoot -PathType Container) {
                try {
                    foreach ($d in (Get-ChildItem -LiteralPath $playerRoot -Directory -ErrorAction SilentlyContinue)) {
                        & $addCand (Join-Path $d.FullName "score.db")
                    }
                } catch {}
            }
        }
    } else {
        $bmzData = Resolve-BmzDataDir -SongDbPath $SongDbPath -SkinDir $SkinDir -ScoreDbPath $CurrentScoreDbPath
        $profRoot = Join-Path $bmzData "profiles"
        if (Test-Path -LiteralPath $profRoot -PathType Container) {
            try {
                foreach ($d in (Get-ChildItem -LiteralPath $profRoot -Directory -ErrorAction SilentlyContinue)) {
                    & $addCand (Join-Path $d.FullName "score.db")
                }
            } catch {}
        }
    }
    if (-not [string]::IsNullOrWhiteSpace($CurrentScoreDbPath)) {
        & $addCand $CurrentScoreDbPath
    }

    if ($pathList.Count -eq 0) {
        return @()
    }

    $countsMap = @{}
    $ns = Get-NodeStatus
    if ($ns.Ok) {
        $tmpJs = Join-Path $env:TEMP ("bms_radar_scnt_{0}_{1}.js" -f $PID, [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())
        try {
            $jsCode = @'
"use strict";
const { DatabaseSync } = require("node:sqlite");
const paths = process.argv.slice(2);
const out = {};
for (const p of paths) {
  let db = null;
  try {
    db = new DatabaseSync(p, { readOnly: true, timeout: 1000 });
    const tbls = new Set(
      db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((t) => String(t.name).toLowerCase())
    );
    if (tbls.has("score_history")) {
      const r = db.prepare("SELECT COUNT(*) AS cnt FROM score_history WHERE autoplay = 0 AND assist_mask = 0 AND clear_type != 'NoPlay'").get();
      out[p] = Number(r && r.cnt) || 0;
    } else if (tbls.has("score")) {
      const r = db.prepare("SELECT COUNT(*) AS cnt FROM score WHERE playcount > 0").get();
      out[p] = Number(r && r.cnt) || 0;
    } else {
      out[p] = 0;
    }
  } catch {
    out[p] = -1;
  } finally {
    try { if (db) db.close(); } catch {}
  }
}
process.stdout.write(JSON.stringify(out));
'@
            [System.IO.File]::WriteAllText($tmpJs, $jsCode, (New-Object System.Text.UTF8Encoding($false)))
            $argList = New-Object System.Collections.Generic.List[string]
            $argList.Add("--no-warnings")
            $argList.Add((Format-ProcessArg $tmpJs))
            foreach ($p in $pathList) {
                $argList.Add((Format-ProcessArg $p))
            }
            $psi = New-Object System.Diagnostics.ProcessStartInfo
            $psi.FileName = $ns.Exe
            $psi.Arguments = [string]::Join(" ", $argList)
            $psi.UseShellExecute = $false
            $psi.CreateNoWindow = $true
            $psi.RedirectStandardOutput = $true
            $psi.RedirectStandardError = $true
            $psi.StandardOutputEncoding = [System.Text.Encoding]::UTF8
            $proc = New-Object System.Diagnostics.Process
            $proc.StartInfo = $psi
            [void]$proc.Start()
            $stdout = $proc.StandardOutput.ReadToEnd()
            [void]$proc.WaitForExit(8000)
            if (-not $proc.HasExited) {
                try { $proc.Kill() } catch {}
            } else {
                $parsed = $stdout | ConvertFrom-Json
                if ($parsed) {
                    foreach ($prop in $parsed.PSObject.Properties) {
                        $countsMap[$prop.Name.ToLowerInvariant()] = [int]$prop.Value
                    }
                }
            }
            $proc.Dispose()
        } catch {
            # Fallback to Plays = -1
        } finally {
            if (Test-Path -LiteralPath $tmpJs) {
                Remove-Item -LiteralPath $tmpJs -Force -ErrorAction SilentlyContinue
            }
        }
    }

    $results = New-Object System.Collections.Generic.List[object]
    foreach ($p in $pathList) {
        $fi = Get-Item -LiteralPath $p
        $parent = Split-Path -Parent $p
        $profName = if ($parent) { Split-Path -Leaf $parent } else { "unknown" }
        $key = $p.ToLowerInvariant()
        $plays = if ($countsMap.ContainsKey($key)) { [int]$countsMap[$key] } else { -1 }
        $results.Add([PSCustomObject]@{
            Profile = $profName
            Path = $p
            SizeBytes = [int64]$fi.Length
            Plays = $plays
            LastWrite = $fi.LastWriteTime
            LastWriteUtc = $fi.LastWriteTimeUtc
        })
    }
    $sorted = @($results | Sort-Object @{Expression = "Plays"; Descending = $true}, @{Expression = "SizeBytes"; Descending = $true}, @{Expression = "LastWriteUtc"; Descending = $true})
    return $sorted
}

function Show-SetupWizard {
    param(
        [hashtable]$InitialConfig,
        [switch]$SelfTestOnly
    )

    $wzState = @{
        Engine = if ($InitialConfig.engine -eq "beatoraja") { "beatoraja" } else { "bmz" }
        SkinDir = [string]$InitialConfig.skinDir
        SongDbPath = [string]$InitialConfig.songDbPath
        ScoreDbPath = [string]$InitialConfig.scoreDbPath
        CsvPath = [string]$InitialConfig.csvPath
        Folders = @($InitialConfig.folders)
        EstSource = if ($InitialConfig.estSource) { [string]$InitialConfig.estSource } else { "walkure" }
        SetupCompleted = [bool]$InitialConfig.setupCompleted
        BaseMzSelectDir = ""
        UsedInstallerFallback = $false
        Applied = $false
        CurrentStep = 1
        BuildProc = $null
        BuildStderrTask = $null
        BuildProgFile = $null
        BuildLogFile = $null
        BuildDone = $false
        BuildCancelled = $false
        AnalyticsProc = $null
        ScoreCandidates = @()
        SuppressScoreComboEvent = $false
    }

    $wzForm = New-Object System.Windows.Forms.Form
    $wzForm.Text = "bms-radar 導入ウィザード"
    $wzForm.ClientSize = New-Object System.Drawing.Size(640, 500)
    $wzForm.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::FixedDialog
    $wzForm.MaximizeBox = $false
    $wzForm.MinimizeBox = $false
    $wzForm.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen
    $wzForm.Font = New-Object System.Drawing.Font("Meiryo UI", 9)

    # Header
    $pnlHdr = New-Object System.Windows.Forms.Panel
    $pnlHdr.Location = New-Object System.Drawing.Point(0, 0)
    $pnlHdr.Size = New-Object System.Drawing.Size(640, 58)
    $pnlHdr.BackColor = [System.Drawing.Color]::FromArgb(28, 44, 72)
    $wzForm.Controls.Add($pnlHdr)

    $lblWzTitle = New-Object System.Windows.Forms.Label
    $lblWzTitle.Text = "Step 1 / 4  —  環境チェック & 本体選択"
    $lblWzTitle.UseMnemonic = $false
    $lblWzTitle.ForeColor = [System.Drawing.Color]::White
    $lblWzTitle.Font = New-Object System.Drawing.Font("Meiryo UI", 11.5, [System.Drawing.FontStyle]::Bold)
    $lblWzTitle.Location = New-Object System.Drawing.Point(16, 10)
    $lblWzTitle.Size = New-Object System.Drawing.Size(608, 24)
    $pnlHdr.Controls.Add($lblWzTitle)

    $lblWzSub = New-Object System.Windows.Forms.Label
    $lblWzSub.Text = "Node.js の確認と、使用するプレイヤー（BMZ Player / beatoraja）を設定します。"
    $lblWzSub.ForeColor = [System.Drawing.Color]::FromArgb(200, 218, 245)
    $lblWzSub.Location = New-Object System.Drawing.Point(18, 35)
    $lblWzSub.Size = New-Object System.Drawing.Size(604, 18)
    $pnlHdr.Controls.Add($lblWzSub)

    # Footer
    $pnlFoot = New-Object System.Windows.Forms.Panel
    $pnlFoot.Location = New-Object System.Drawing.Point(0, 446)
    $pnlFoot.Size = New-Object System.Drawing.Size(640, 54)
    $pnlFoot.BackColor = [System.Drawing.Color]::FromArgb(242, 244, 248)
    $wzForm.Controls.Add($pnlFoot)

    $btnWzSkip = New-Object System.Windows.Forms.Button
    $btnWzSkip.Text = "通常画面を開く"
    $btnWzSkip.Location = New-Object System.Drawing.Point(14, 12)
    $btnWzSkip.Size = New-Object System.Drawing.Size(130, 30)
    $pnlFoot.Controls.Add($btnWzSkip)

    $btnWzBack = New-Object System.Windows.Forms.Button
    $btnWzBack.Text = "< 戻る"
    $btnWzBack.Location = New-Object System.Drawing.Point(334, 12)
    $btnWzBack.Size = New-Object System.Drawing.Size(100, 30)
    $pnlFoot.Controls.Add($btnWzBack)

    $btnWzNext = New-Object System.Windows.Forms.Button
    $btnWzNext.Text = "次へ >"
    $btnWzNext.Font = New-Object System.Drawing.Font("Meiryo UI", 9, [System.Drawing.FontStyle]::Bold)
    $btnWzNext.Location = New-Object System.Drawing.Point(444, 12)
    $btnWzNext.Size = New-Object System.Drawing.Size(180, 30)
    $pnlFoot.Controls.Add($btnWzNext)

    # === Step 1 Panel ===
    $pnlStep1 = New-Object System.Windows.Forms.Panel
    $pnlStep1.Location = New-Object System.Drawing.Point(14, 68)
    $pnlStep1.Size = New-Object System.Drawing.Size(612, 368)
    $wzForm.Controls.Add($pnlStep1)

    $grpWzNode = New-Object System.Windows.Forms.GroupBox
    $grpWzNode.Text = "1. Node.js 必須チェック（22.5 以上）"
    $grpWzNode.Location = New-Object System.Drawing.Point(4, 4)
    $grpWzNode.Size = New-Object System.Drawing.Size(604, 108)
    $pnlStep1.Controls.Add($grpWzNode)

    $lblWzNodeStatus = New-Object System.Windows.Forms.Label
    $lblWzNodeStatus.Location = New-Object System.Drawing.Point(14, 26)
    $lblWzNodeStatus.Size = New-Object System.Drawing.Size(576, 26)
    $lblWzNodeStatus.Font = New-Object System.Drawing.Font("Meiryo UI", 9.5, [System.Drawing.FontStyle]::Bold)
    $grpWzNode.Controls.Add($lblWzNodeStatus)

    $btnWzInstallNode = New-Object System.Windows.Forms.Button
    $btnWzInstallNode.Text = "Node.js (LTS) を自動インストール (winget)"
    $btnWzInstallNode.Location = New-Object System.Drawing.Point(14, 60)
    $btnWzInstallNode.Size = New-Object System.Drawing.Size(310, 32)
    $grpWzNode.Controls.Add($btnWzInstallNode)

    $btnWzOpenNodeSite = New-Object System.Windows.Forms.Button
    $btnWzOpenNodeSite.Text = "公式サイトを開く"
    $btnWzOpenNodeSite.Location = New-Object System.Drawing.Point(334, 60)
    $btnWzOpenNodeSite.Size = New-Object System.Drawing.Size(136, 32)
    $grpWzNode.Controls.Add($btnWzOpenNodeSite)

    $btnWzRecheckNode = New-Object System.Windows.Forms.Button
    $btnWzRecheckNode.Text = "再チェック"
    $btnWzRecheckNode.Location = New-Object System.Drawing.Point(480, 60)
    $btnWzRecheckNode.Size = New-Object System.Drawing.Size(110, 32)
    $grpWzNode.Controls.Add($btnWzRecheckNode)

    $grpWzEng = New-Object System.Windows.Forms.GroupBox
    $grpWzEng.Text = "2. 使用するプレイヤー本体とフォルダ"
    $grpWzEng.Location = New-Object System.Drawing.Point(4, 126)
    $grpWzEng.Size = New-Object System.Drawing.Size(604, 224)
    $pnlStep1.Controls.Add($grpWzEng)

    $rdoWzBmz = New-Object System.Windows.Forms.RadioButton
    $rdoWzBmz.Text = "BMZ Player（通常版 / ポータブル版）"
    $rdoWzBmz.Location = New-Object System.Drawing.Point(14, 26)
    $rdoWzBmz.Size = New-Object System.Drawing.Size(270, 24)
    $grpWzEng.Controls.Add($rdoWzBmz)

    $rdoWzOraja = New-Object System.Windows.Forms.RadioButton
    $rdoWzOraja.Text = "beatoraja / LR2oraja"
    $rdoWzOraja.Location = New-Object System.Drawing.Point(300, 26)
    $rdoWzOraja.Size = New-Object System.Drawing.Size(250, 24)
    $grpWzEng.Controls.Add($rdoWzOraja)

    $lblWzRootHint = New-Object System.Windows.Forms.Label
    $lblWzRootHint.Text = "ポータブル版 BMZ Player や beatoraja の本体フォルダを選ぶと、DB・スキンパスを自動設定します。"
    $lblWzRootHint.ForeColor = [System.Drawing.Color]::DimGray
    $lblWzRootHint.Location = New-Object System.Drawing.Point(14, 58)
    $lblWzRootHint.Size = New-Object System.Drawing.Size(576, 20)
    $grpWzEng.Controls.Add($lblWzRootHint)

    $txtWzSkinPreview = New-Object System.Windows.Forms.TextBox
    $txtWzSkinPreview.Location = New-Object System.Drawing.Point(14, 84)
    $txtWzSkinPreview.Size = New-Object System.Drawing.Size(412, 24)
    $txtWzSkinPreview.ReadOnly = $true
    $grpWzEng.Controls.Add($txtWzSkinPreview)

    $btnWzBrowseRoot = New-Object System.Windows.Forms.Button
    $btnWzBrowseRoot.Text = "本体フォルダを選択..."
    $btnWzBrowseRoot.Location = New-Object System.Drawing.Point(434, 82)
    $btnWzBrowseRoot.Size = New-Object System.Drawing.Size(156, 28)
    $grpWzEng.Controls.Add($btnWzBrowseRoot)

    $lblWzPaths = New-Object System.Windows.Forms.Label
    $lblWzPaths.Location = New-Object System.Drawing.Point(14, 120)
    $lblWzPaths.Size = New-Object System.Drawing.Size(576, 92)
    $lblWzPaths.ForeColor = [System.Drawing.Color]::FromArgb(40, 50, 70)
    $grpWzEng.Controls.Add($lblWzPaths)

    # === Step 2 Panel ===
    $pnlStep2 = New-Object System.Windows.Forms.Panel
    $pnlStep2.Location = New-Object System.Drawing.Point(14, 68)
    $pnlStep2.Size = New-Object System.Drawing.Size(612, 368)
    $pnlStep2.Visible = $false
    $wzForm.Controls.Add($pnlStep2)

    $grpWzSkin = New-Object System.Windows.Forms.GroupBox
    $grpWzSkin.Text = "選曲スキンへのアドオン自動導入"
    $grpWzSkin.Location = New-Object System.Drawing.Point(4, 4)
    $grpWzSkin.Size = New-Object System.Drawing.Size(604, 248)
    $pnlStep2.Controls.Add($grpWzSkin)

    $lblWzSkinTarget = New-Object System.Windows.Forms.Label
    $lblWzSkinTarget.Location = New-Object System.Drawing.Point(14, 28)
    $lblWzSkinTarget.Size = New-Object System.Drawing.Size(576, 40)
    $grpWzSkin.Controls.Add($lblWzSkinTarget)

    $lblWzSkinStatus = New-Object System.Windows.Forms.Label
    $lblWzSkinStatus.Font = New-Object System.Drawing.Font("Meiryo UI", 9.5, [System.Drawing.FontStyle]::Bold)
    $lblWzSkinStatus.Location = New-Object System.Drawing.Point(14, 76)
    $lblWzSkinStatus.Size = New-Object System.Drawing.Size(576, 28)
    $grpWzSkin.Controls.Add($lblWzSkinStatus)

    $btnWzInstallSkin = New-Object System.Windows.Forms.Button
    $btnWzInstallSkin.Text = "スキンパーツを自動導入する"
    $btnWzInstallSkin.Font = New-Object System.Drawing.Font("Meiryo UI", 10, [System.Drawing.FontStyle]::Bold)
    $btnWzInstallSkin.Location = New-Object System.Drawing.Point(14, 118)
    $btnWzInstallSkin.Size = New-Object System.Drawing.Size(270, 42)
    $grpWzSkin.Controls.Add($btnWzInstallSkin)

    $btnWzOpenMSelect = New-Object System.Windows.Forms.Button
    $btnWzOpenMSelect.Text = "m-select 配布先を開く"
    $btnWzOpenMSelect.Location = New-Object System.Drawing.Point(296, 124)
    $btnWzOpenMSelect.Size = New-Object System.Drawing.Size(196, 32)
    $grpWzSkin.Controls.Add($btnWzOpenMSelect)

    $lblWzSkinNote = New-Object System.Windows.Forms.Label
    $lblWzSkinNote.Text = "・BMZ Player でユーザー側 mz-select が未作成の場合、本体から自動コピーして導入します。`r`n・元の default_chart\parts.lua は初回に .orig.bak としてバックアップします。`r`n・既存のレーダー CSV / Lua やスキンのフォント・音声は上書きしません。"
    $lblWzSkinNote.ForeColor = [System.Drawing.Color]::DimGray
    $lblWzSkinNote.Location = New-Object System.Drawing.Point(14, 174)
    $lblWzSkinNote.Size = New-Object System.Drawing.Size(576, 62)
    $grpWzSkin.Controls.Add($lblWzSkinNote)

    # === Step 3 Panel ===
    $pnlStep3 = New-Object System.Windows.Forms.Panel
    $pnlStep3.Location = New-Object System.Drawing.Point(14, 68)
    $pnlStep3.Size = New-Object System.Drawing.Size(612, 368)
    $pnlStep3.Visible = $false
    $wzForm.Controls.Add($pnlStep3)

    $grpWzBuild = New-Object System.Windows.Forms.GroupBox
    $grpWzBuild.Text = "初回レーダー DB 作成（既定: walkure・最速）"
    $grpWzBuild.Location = New-Object System.Drawing.Point(4, 4)
    $grpWzBuild.Size = New-Object System.Drawing.Size(604, 240)
    $pnlStep3.Controls.Add($grpWzBuild)

    $lblWzBuildInfo = New-Object System.Windows.Forms.Label
    $lblWzBuildInfo.Location = New-Object System.Drawing.Point(14, 26)
    $lblWzBuildInfo.Size = New-Object System.Drawing.Size(576, 42)
    $grpWzBuild.Controls.Add($lblWzBuildInfo)

    $btnWzBuild = New-Object System.Windows.Forms.Button
    $btnWzBuild.Text = "初回レーダーを作成する"
    $btnWzBuild.Font = New-Object System.Drawing.Font("Meiryo UI", 10, [System.Drawing.FontStyle]::Bold)
    $btnWzBuild.Location = New-Object System.Drawing.Point(14, 78)
    $btnWzBuild.Size = New-Object System.Drawing.Size(250, 42)
    $grpWzBuild.Controls.Add($btnWzBuild)

    $btnWzBuildCancel = New-Object System.Windows.Forms.Button
    $btnWzBuildCancel.Text = "中止"
    $btnWzBuildCancel.Location = New-Object System.Drawing.Point(276, 84)
    $btnWzBuildCancel.Size = New-Object System.Drawing.Size(90, 32)
    $btnWzBuildCancel.Enabled = $false
    $grpWzBuild.Controls.Add($btnWzBuildCancel)

    $lblWzBuildStatus = New-Object System.Windows.Forms.Label
    $lblWzBuildStatus.Text = "準備完了：ボタンを押すと曲フォルダを自動読込して作成を開始します。"
    $lblWzBuildStatus.Location = New-Object System.Drawing.Point(14, 134)
    $lblWzBuildStatus.Size = New-Object System.Drawing.Size(576, 22)
    $grpWzBuild.Controls.Add($lblWzBuildStatus)

    $prgWz = New-Object System.Windows.Forms.ProgressBar
    $prgWz.Location = New-Object System.Drawing.Point(14, 162)
    $prgWz.Size = New-Object System.Drawing.Size(576, 22)
    $prgWz.Minimum = 0
    $prgWz.Maximum = 1000
    $grpWzBuild.Controls.Add($prgWz)

    $lblWzDoneHint = New-Object System.Windows.Forms.Label
    $lblWzDoneHint.Text = "作成が完了したら「次へ >」でプレイ解析（score.db）の確認へ進めます。"
    $lblWzDoneHint.ForeColor = [System.Drawing.Color]::FromArgb(20, 100, 50)
    $lblWzDoneHint.Location = New-Object System.Drawing.Point(14, 198)
    $lblWzDoneHint.Size = New-Object System.Drawing.Size(576, 30)
    $grpWzBuild.Controls.Add($lblWzDoneHint)

    # === Step 4 Panel ===
    $pnlStep4 = New-Object System.Windows.Forms.Panel
    $pnlStep4.Location = New-Object System.Drawing.Point(14, 68)
    $pnlStep4.Size = New-Object System.Drawing.Size(612, 368)
    $pnlStep4.Visible = $false
    $wzForm.Controls.Add($pnlStep4)

    $grpWzScore = New-Object System.Windows.Forms.GroupBox
    $grpWzScore.Text = "1. スコア DB (score.db) の選択"
    $grpWzScore.Location = New-Object System.Drawing.Point(4, 4)
    $grpWzScore.Size = New-Object System.Drawing.Size(604, 152)
    $pnlStep4.Controls.Add($grpWzScore)

    $lblWzScoreGuide = New-Object System.Windows.Forms.Label
    $lblWzScoreGuide.Text = "BMZ Player で default 以外のプロファイルを使っている場合、正しい score.db を選んでください。"
    $lblWzScoreGuide.ForeColor = [System.Drawing.Color]::DimGray
    $lblWzScoreGuide.Location = New-Object System.Drawing.Point(14, 22)
    $lblWzScoreGuide.Size = New-Object System.Drawing.Size(576, 20)
    $grpWzScore.Controls.Add($lblWzScoreGuide)

    $lblWzScoreProf = New-Object System.Windows.Forms.Label
    $lblWzScoreProf.Text = "検出候補:"
    $lblWzScoreProf.Location = New-Object System.Drawing.Point(14, 50)
    $lblWzScoreProf.Size = New-Object System.Drawing.Size(70, 20)
    $grpWzScore.Controls.Add($lblWzScoreProf)

    $cmbWzScoreProfiles = New-Object System.Windows.Forms.ComboBox
    $cmbWzScoreProfiles.DropDownStyle = [System.Windows.Forms.ComboBoxStyle]::DropDownList
    $cmbWzScoreProfiles.Location = New-Object System.Drawing.Point(88, 47)
    $cmbWzScoreProfiles.Size = New-Object System.Drawing.Size(354, 24)
    $grpWzScore.Controls.Add($cmbWzScoreProfiles)

    $btnWzReloadScores = New-Object System.Windows.Forms.Button
    $btnWzReloadScores.Text = "再検出"
    $btnWzReloadScores.Location = New-Object System.Drawing.Point(450, 45)
    $btnWzReloadScores.Size = New-Object System.Drawing.Size(140, 28)
    $grpWzScore.Controls.Add($btnWzReloadScores)

    $txtWzScoreDb = New-Object System.Windows.Forms.TextBox
    $txtWzScoreDb.Location = New-Object System.Drawing.Point(14, 84)
    $txtWzScoreDb.Size = New-Object System.Drawing.Size(428, 24)
    $txtWzScoreDb.ReadOnly = $true
    $grpWzScore.Controls.Add($txtWzScoreDb)

    $btnWzBrowseScoreDb = New-Object System.Windows.Forms.Button
    $btnWzBrowseScoreDb.Text = "score.db 参照..."
    $btnWzBrowseScoreDb.Location = New-Object System.Drawing.Point(450, 82)
    $btnWzBrowseScoreDb.Size = New-Object System.Drawing.Size(140, 28)
    $grpWzScore.Controls.Add($btnWzBrowseScoreDb)

    $lblWzScoreStatus = New-Object System.Windows.Forms.Label
    $lblWzScoreStatus.Font = New-Object System.Drawing.Font("Meiryo UI", 9, [System.Drawing.FontStyle]::Bold)
    $lblWzScoreStatus.Location = New-Object System.Drawing.Point(14, 118)
    $lblWzScoreStatus.Size = New-Object System.Drawing.Size(576, 24)
    $grpWzScore.Controls.Add($lblWzScoreStatus)

    $grpWzAnalytics = New-Object System.Windows.Forms.GroupBox
    $grpWzAnalytics.Text = "2. プレイ解析レポートの動作確認"
    $grpWzAnalytics.Location = New-Object System.Drawing.Point(4, 166)
    $grpWzAnalytics.Size = New-Object System.Drawing.Size(604, 190)
    $pnlStep4.Controls.Add($grpWzAnalytics)

    $lblWzAnalyticsGuide = New-Object System.Windows.Forms.Label
    $lblWzAnalyticsGuide.Text = "現在の設定でプレイ解析（bms-radar Analytics）を実行し、ブラウザで内容を確認できます。"
    $lblWzAnalyticsGuide.ForeColor = [System.Drawing.Color]::DimGray
    $lblWzAnalyticsGuide.Location = New-Object System.Drawing.Point(14, 24)
    $lblWzAnalyticsGuide.Size = New-Object System.Drawing.Size(576, 20)
    $grpWzAnalytics.Controls.Add($lblWzAnalyticsGuide)

    $btnWzTestAnalytics = New-Object System.Windows.Forms.Button
    $btnWzTestAnalytics.Text = "プレイ解析を実行して確認"
    $btnWzTestAnalytics.Font = New-Object System.Drawing.Font("Meiryo UI", 10, [System.Drawing.FontStyle]::Bold)
    $btnWzTestAnalytics.Location = New-Object System.Drawing.Point(14, 54)
    $btnWzTestAnalytics.Size = New-Object System.Drawing.Size(260, 42)
    $grpWzAnalytics.Controls.Add($btnWzTestAnalytics)

    $lblWzAnalyticsStatus = New-Object System.Windows.Forms.Label
    $lblWzAnalyticsStatus.Text = "上のボタンを押すとレポートを生成し、ブラウザで開きます。"
    $lblWzAnalyticsStatus.Location = New-Object System.Drawing.Point(14, 106)
    $lblWzAnalyticsStatus.Size = New-Object System.Drawing.Size(576, 42)
    $grpWzAnalytics.Controls.Add($lblWzAnalyticsStatus)

    $lblWzAnalyticsHint = New-Object System.Windows.Forms.Label
    $lblWzAnalyticsHint.Text = "※ プレイ解析には初回レーダー CSV が必要です。Step 3 をスキップした場合は先にレーダーを作成してください。"
    $lblWzAnalyticsHint.ForeColor = [System.Drawing.Color]::DimGray
    $lblWzAnalyticsHint.Location = New-Object System.Drawing.Point(14, 154)
    $lblWzAnalyticsHint.Size = New-Object System.Drawing.Size(576, 26)
    $grpWzAnalytics.Controls.Add($lblWzAnalyticsHint)

    # --- Helpers ---
    $refreshNodeUi = {
        $ns = Get-NodeStatus
        $lblWzNodeStatus.Text = $ns.Message
        if ($ns.Ok) {
            $lblWzNodeStatus.ForeColor = [System.Drawing.Color]::FromArgb(18, 125, 58)
            $btnWzInstallNode.Enabled = $false
        } else {
            $lblWzNodeStatus.ForeColor = [System.Drawing.Color]::FromArgb(185, 38, 38)
            $btnWzInstallNode.Enabled = $true
        }
        return $ns
    }

    $refreshPathsUi = {
        $txtWzSkinPreview.Text = $wzState.SkinDir
        $bmzCfgTxt = ""
        if ($wzState.Engine -eq "bmz") {
            $d = Resolve-BmzDataDir -SongDbPath $wzState.SongDbPath -SkinDir $wzState.SkinDir -ScoreDbPath $wzState.ScoreDbPath
            $bmzCfgTxt = Join-Path $d "config.toml"
        } else {
            $bRoot = if ($wzState.SongDbPath) { Split-Path -Parent $wzState.SongDbPath } else { "" }
            if ($bRoot) { $bmzCfgTxt = Join-Path $bRoot "config_sys.json" }
        }
        $extraNote = if ($wzState.Engine -eq "bmz" -and $wzState.UsedInstallerFallback) {
            "`r`n（インストーラー版として AppData フォルダを自動検出しました）"
        } else { "" }
        $lblWzPaths.Text = "スキン: $($wzState.SkinDir)`r`n曲DB: $($wzState.SongDbPath)`r`nスコアDB: $($wzState.ScoreDbPath)`r`n設定ファイル: $bmzCfgTxt$extraNote"
    }

    $refreshSkinUi = {
        $st = Get-RadarSkinInstallStatus -SkinDir $wzState.SkinDir
        $lblWzSkinTarget.Text = "導入先スキンフォルダ:`r`n$($wzState.SkinDir)"
        if ($st -eq "Installed") {
            $lblWzSkinStatus.Text = "OK: 導入済みです（再実行すれば最新パーツへ更新できます）"
            $lblWzSkinStatus.ForeColor = [System.Drawing.Color]::FromArgb(18, 125, 58)
        } elseif ($st -eq "ReadyToPatch") {
            $lblWzSkinStatus.Text = "未導入：下のボタンを押してスキンパーツを導入してください。"
            $lblWzSkinStatus.ForeColor = [System.Drawing.Color]::FromArgb(180, 110, 0)
        } elseif ($st -eq "NeedBaseCopy") {
            if ($wzState.Engine -eq "bmz") {
                $lblWzSkinStatus.Text = "未作成：下のボタンで本体から mz-select をコピー＋導入します。"
                $lblWzSkinStatus.ForeColor = [System.Drawing.Color]::FromArgb(180, 110, 0)
            } else {
                $lblWzSkinStatus.Text = "m_select / m-select が見つかりません。先に導入してください。"
                $lblWzSkinStatus.ForeColor = [System.Drawing.Color]::FromArgb(185, 38, 38)
            }
        } else {
            $lblWzSkinStatus.Text = "状態を確認してください（default_chart\parts.lua が見つかりません）。"
            $lblWzSkinStatus.ForeColor = [System.Drawing.Color]::FromArgb(185, 38, 38)
        }
        $btnWzOpenMSelect.Visible = ($wzState.Engine -eq "beatoraja")
    }

    $refreshBuildUi = {
        $lblWzBuildInfo.Text = "出力先 CSV: $($wzState.CsvPath)`r`n推定難易度ソース: $($wzState.EstSource)（完了後、通常画面からいつでも変更できます）"
    }

    $updateScoreStatusLabel = {
        $curPath = $wzState.ScoreDbPath
        $txtWzScoreDb.Text = $curPath
        if ([string]::IsNullOrWhiteSpace($curPath) -or -not (Test-Path -LiteralPath $curPath -PathType Leaf)) {
            $lblWzScoreStatus.Text = "エラー: score.db が見つかりません。「score.db 参照...」から指定してください。"
            $lblWzScoreStatus.ForeColor = [System.Drawing.Color]::FromArgb(185, 38, 38)
            return
        }
        $match = @($wzState.ScoreCandidates | Where-Object { $_.Path -ieq $curPath }) | Select-Object -First 1
        if ($null -eq $match) {
            $fi = Get-Item -LiteralPath $curPath
            $mb = [Math]::Round($fi.Length / 1MB, 1)
            $lblWzScoreStatus.Text = "選択中: $(Split-Path -Leaf (Split-Path -Parent $curPath))（$mb MB）"
            $lblWzScoreStatus.ForeColor = [System.Drawing.Color]::FromArgb(40, 50, 70)
            return
        }
        $mb = [Math]::Round($match.SizeBytes / 1MB, 1)
        if ($match.Plays -gt 0) {
            $lblWzScoreStatus.Text = ("OK: {0}（有効プレイ {1:N0} 件 / {2} MB）" -f $match.Profile, $match.Plays, $mb)
            $lblWzScoreStatus.ForeColor = [System.Drawing.Color]::FromArgb(18, 125, 58)
        } elseif ($match.Plays -eq 0) {
            $lblWzScoreStatus.Text = ("注意: プレイ履歴が 0 件です（{0} / {1} MB）。別プロファイルを選んでください。" -f $match.Profile, $mb)
            $lblWzScoreStatus.ForeColor = [System.Drawing.Color]::FromArgb(185, 110, 0)
        } else {
            $lblWzScoreStatus.Text = ("選択中: {0}（件数取得不可 / {1} MB）" -f $match.Profile, $mb)
            $lblWzScoreStatus.ForeColor = [System.Drawing.Color]::FromArgb(40, 50, 70)
        }
    }

    $refreshScoreStepUi = {
        param([bool]$SkipQuery = $false)
        if (-not $SkipQuery) {
            $cands = @(Get-ScoreDbCandidatesWithCounts -Engine $wzState.Engine -SongDbPath $wzState.SongDbPath -SkinDir $wzState.SkinDir -CurrentScoreDbPath $wzState.ScoreDbPath)
            $wzState.ScoreCandidates = $cands
            # Auto-switch away from missing or 0-play DB if another populated candidate exists
            $curPath = $wzState.ScoreDbPath
            $curCand = if (-not [string]::IsNullOrWhiteSpace($curPath)) {
                @($cands | Where-Object { $_.Path -ieq $curPath }) | Select-Object -First 1
            } else { $null }
            $bestPopulated = @($cands | Where-Object { $_.Plays -gt 0 }) | Select-Object -First 1
            if ($null -ne $bestPopulated) {
                if (($null -eq $curCand) -or ($curCand.Plays -eq 0)) {
                    $wzState.ScoreDbPath = $bestPopulated.Path
                }
            } elseif (($null -eq $curCand) -and $cands.Count -gt 0) {
                $wzState.ScoreDbPath = $cands[0].Path
            }
        }
        $wzState.SuppressScoreComboEvent = $true
        try {
            $cmbWzScoreProfiles.Items.Clear()
            $selIdx = -1
            for ($i = 0; $i -lt @($wzState.ScoreCandidates).Count; $i++) {
                $c = $wzState.ScoreCandidates[$i]
                $mb = [Math]::Round($c.SizeBytes / 1MB, 1)
                $cntTxt = if ($c.Plays -ge 0) { ("{0:N0} プレイ" -f $c.Plays) } else { "件数不明" }
                [void]$cmbWzScoreProfiles.Items.Add(("{0}（{1} / {2} MB）" -f $c.Profile, $cntTxt, $mb))
                if ($c.Path -ieq $wzState.ScoreDbPath) { $selIdx = $i }
            }
            if ($selIdx -ge 0) { $cmbWzScoreProfiles.SelectedIndex = $selIdx }
        } finally {
            $wzState.SuppressScoreComboEvent = $false
        }
        & $updateScoreStatusLabel
    }

    $showStep = {
        param([int]$Step)
        $wzState.CurrentStep = $Step
        $pnlStep1.Visible = ($Step -eq 1)
        $pnlStep2.Visible = ($Step -eq 2)
        $pnlStep3.Visible = ($Step -eq 3)
        $pnlStep4.Visible = ($Step -eq 4)
        $btnWzBack.Enabled = ($Step -gt 1)
        if ($Step -eq 1) {
            $lblWzTitle.Text = "Step 1 / 4  —  環境チェック & 本体選択"
            $lblWzSub.Text = "Node.js の確認と、使用するプレイヤー（BMZ Player / beatoraja）を設定します。"
            $btnWzNext.Text = "次へ >"
            [void](& $refreshNodeUi)
            & $refreshPathsUi
        } elseif ($Step -eq 2) {
            $lblWzTitle.Text = "Step 2 / 4  —  スキンパーツの自動導入"
            $lblWzSub.Text = "選曲スキンに bms-radar を安全に配置します（既存データは上書きしません）。"
            $btnWzNext.Text = "次へ >"
            & $refreshSkinUi
        } elseif ($Step -eq 3) {
            $lblWzTitle.Text = "Step 3 / 4  —  初回レーダー作成"
            $lblWzSub.Text = "曲フォルダを自動読込して、10軸レーダー DB を作成します。"
            $btnWzNext.Text = "次へ >"
            & $refreshBuildUi
        } else {
            $lblWzTitle.Text = "Step 4 / 4  —  プレイ解析（score.db）の確認"
            $lblWzSub.Text = "使用するプロファイルの score.db を選び、プレイ解析が正しく出るか確認します。"
            $btnWzNext.Text = "完了して通常画面へ"
            & $refreshScoreStepUi -SkipQuery:$SelfTestOnly
        }
    }

    if ($wzState.Engine -eq "beatoraja") { $rdoWzOraja.Checked = $true } else { $rdoWzBmz.Checked = $true }
    & $showStep 1

    # --- Events ---
    $btnWzRecheckNode.Add_Click({ [void](& $refreshNodeUi) })
    $btnWzOpenNodeSite.Add_Click({
        try { Start-Process "https://nodejs.org/" } catch {}
    })
    $btnWzInstallNode.Add_Click({
        $btnWzInstallNode.Enabled = $false
        $lblWzNodeStatus.Text = "Node.js LTS を winget でインストール中です。しばらくお待ちください..."
        $lblWzNodeStatus.ForeColor = [System.Drawing.Color]::FromArgb(30, 75, 160)
        $wzForm.Cursor = [System.Windows.Forms.Cursors]::WaitCursor
        [System.Windows.Forms.Application]::DoEvents()
        $res = Install-NodeViaWinget
        $wzForm.Cursor = [System.Windows.Forms.Cursors]::Default
        [void](& $refreshNodeUi)
        [System.Windows.Forms.MessageBox]::Show($res.Message, "Node.js セットアップ", [System.Windows.Forms.MessageBoxButtons]::OK, [System.Windows.Forms.MessageBoxIcon]::Information) | Out-Null
    })

    $rdoWzBmz.Add_CheckedChanged({
        if (-not $rdoWzBmz.Checked) { return }
        $wzState.Engine = "bmz"
        $bmzData = Resolve-BmzDataDir -SongDbPath "" -SkinDir "" -ScoreDbPath ""
        $resolved = Resolve-EnginePathsFromRoot -Engine "bmz" -PickedDir $bmzData
        if ($resolved) {
            $wzState.SkinDir = $resolved.SkinDir
            $wzState.SongDbPath = $resolved.SongDbPath
            $wzState.ScoreDbPath = $resolved.ScoreDbPath
            $wzState.CsvPath = $resolved.CsvPath
            $wzState.BaseMzSelectDir = $resolved.BaseMzSelectDir
            $wzState.UsedInstallerFallback = [bool]$resolved.UsedInstallerFallback
        }
        & $refreshPathsUi
    })

    $rdoWzOraja.Add_CheckedChanged({
        if (-not $rdoWzOraja.Checked) { return }
        $wzState.Engine = "beatoraja"
        $wzState.UsedInstallerFallback = $false
        if ($DetectedBeatorajaRoot -ne "") {
            $resolved = Resolve-EnginePathsFromRoot -Engine "beatoraja" -PickedDir $DetectedBeatorajaRoot
            if ($resolved) {
                $wzState.SkinDir = $resolved.SkinDir
                $wzState.SongDbPath = $resolved.SongDbPath
                $wzState.ScoreDbPath = $resolved.ScoreDbPath
                $wzState.CsvPath = $resolved.CsvPath
                $wzState.BaseMzSelectDir = ""
            }
        }
        & $refreshPathsUi
    })

    $btnWzBrowseRoot.Add_Click({
        $dlg = New-Object System.Windows.Forms.FolderBrowserDialog
        $dlg.Description = if ($wzState.Engine -eq "beatoraja") {
            "beatoraja / LR2oraja のルートフォルダ（songdata.db がある場所）を選択してください"
        } else {
            "BMZ Player 本体フォルダ（ポータブル版 / インストーラー版 / data フォルダ）を選択してください"
        }
        $dlg.ShowNewFolderButton = $false
        if ($dlg.ShowDialog($wzForm) -eq [System.Windows.Forms.DialogResult]::OK) {
            $resolved = Resolve-EnginePathsFromRoot -Engine $wzState.Engine -PickedDir $dlg.SelectedPath
            if ($resolved) {
                $wzState.SkinDir = $resolved.SkinDir
                $wzState.SongDbPath = $resolved.SongDbPath
                $wzState.ScoreDbPath = $resolved.ScoreDbPath
                $wzState.CsvPath = $resolved.CsvPath
                $wzState.BaseMzSelectDir = if ($resolved.ContainsKey("BaseMzSelectDir")) { [string]$resolved.BaseMzSelectDir } else { "" }
                $wzState.UsedInstallerFallback = if ($resolved.ContainsKey("UsedInstallerFallback")) { [bool]$resolved.UsedInstallerFallback } else { $false }
                & $refreshPathsUi
            }
        }
        $dlg.Dispose()
    })

    $btnWzOpenMSelect.Add_Click({
        try { Start-Process "https://drive.google.com/drive/folders/1De-sSKu-B2et1h1Bab7XKsaHm-NJBtiD" } catch {}
    })

    $btnWzInstallSkin.Add_Click({
        $bmzData = if ($wzState.Engine -eq "bmz") {
            Resolve-BmzDataDir -SongDbPath $wzState.SongDbPath -SkinDir $wzState.SkinDir -ScoreDbPath $wzState.ScoreDbPath
        } else { "" }
        $res = Install-RadarSkinAddon -Engine $wzState.Engine -SkinDir $wzState.SkinDir -BmzDataDir $bmzData -BaseMzSelectDir $wzState.BaseMzSelectDir
        & $refreshSkinUi
        $icon = if ($res.Ok) { [System.Windows.Forms.MessageBoxIcon]::Information } else { [System.Windows.Forms.MessageBoxIcon]::Warning }
        [System.Windows.Forms.MessageBox]::Show($res.Message, "スキン導入", [System.Windows.Forms.MessageBoxButtons]::OK, $icon) | Out-Null
    })

    $wzTimer = New-Object System.Windows.Forms.Timer
    $wzTimer.Interval = 150
    $wzTimer.Add_Tick({
        if ($wzState.BuildProgFile -and (Test-Path -LiteralPath $wzState.BuildProgFile)) {
            try {
                $raw = [System.IO.File]::ReadAllText($wzState.BuildProgFile, [System.Text.Encoding]::UTF8)
                if (-not [string]::IsNullOrWhiteSpace($raw)) {
                    $p = $raw | ConvertFrom-Json
                    if ($p.phase -eq "scanning") {
                        $prgWz.Style = [System.Windows.Forms.ProgressBarStyle]::Marquee
                        $lblWzBuildStatus.Text = "曲フォルダを走査中... ($($p.done) 譜面発見)"
                    } elseif ($p.phase -eq "analyzing") {
                        $prgWz.Style = [System.Windows.Forms.ProgressBarStyle]::Continuous
                        $tot = [Math]::Max(1, [int]$p.total)
                        $prgWz.Value = [Math]::Min(1000, [Math]::Max(0, [int][Math]::Round(([double]$p.done / $tot) * 1000)))
                        $lblWzBuildStatus.Text = "解析中: $($p.done) / $($p.total) (新規: $($p.analyzed), スキップ: $($p.skipped))"
                    } elseif ($p.phase -eq "extracting") {
                        $prgWz.Style = [System.Windows.Forms.ProgressBarStyle]::Marquee
                        $lblWzBuildStatus.Text = "アーカイブを展開中... ($($p.done) / $($p.total))"
                    } elseif ($p.phase -eq "writing") {
                        $prgWz.Style = [System.Windows.Forms.ProgressBarStyle]::Continuous
                        $prgWz.Value = 1000
                        $lblWzBuildStatus.Text = "CSV / Lua 書き込み中... ($($p.totalOutputRows) 行)"
                    }
                }
            } catch {}
        }
        if ($wzState.BuildProc -and $wzState.BuildProc.HasExited) {
            $wzTimer.Stop()
            $rc = $wzState.BuildProc.ExitCode
            $wzErrText = ""
            if ($wzState.BuildStderrTask) {
                try {
                    if ($wzState.BuildStderrTask.Wait(1500)) {
                        $wzErrText = [string]$wzState.BuildStderrTask.Result
                    }
                } catch {}
                $wzState.BuildStderrTask = $null
            }
            $wzState.BuildProc.Dispose()
            $wzState.BuildProc = $null
            $wzState.BuildDone = $true
            $btnWzBuild.Enabled = $true
            $btnWzBuildCancel.Enabled = $false
            $btnWzBack.Enabled = $true
            $btnWzNext.Enabled = $true
            $prgWz.Style = [System.Windows.Forms.ProgressBarStyle]::Continuous
            if ($wzState.BuildCancelled) {
                $prgWz.Value = 0
                $lblWzBuildStatus.Text = "中止しました。"
            } elseif ($rc -eq 0) {
                $prgWz.Value = 1000
                $lblWzBuildStatus.Text = "初回レーダー作成が完了しました！「次へ >」でプレイ解析の確認へ進めます。"
                $wzState.SetupCompleted = $true
            } else {
                if (-not [string]::IsNullOrWhiteSpace($wzErrText) -and $wzState.BuildLogFile) {
                    try { [System.IO.File]::AppendAllText($wzState.BuildLogFile, "`r`n[STDERR]`r`n" + $wzErrText.Trim() + "`r`n", [System.Text.Encoding]::UTF8) } catch {}
                }
                $lblWzBuildStatus.Text = "エラーで終了しました (終了コード: $rc)。ログ: $($wzState.BuildLogFile)"
            }
            if ($wzState.BuildProgFile -and (Test-Path -LiteralPath $wzState.BuildProgFile)) {
                Remove-Item -LiteralPath $wzState.BuildProgFile -Force -ErrorAction SilentlyContinue
            }
            $wzState.BuildProgFile = $null
        }
        if ($wzState.AnalyticsProc -and $wzState.AnalyticsProc.HasExited) {
            $wzTimer.Stop()
            $arc = $wzState.AnalyticsProc.ExitCode
            $wzState.AnalyticsProc.Dispose()
            $wzState.AnalyticsProc = $null
            $btnWzTestAnalytics.Enabled = $true
            $btnWzBack.Enabled = $true
            $btnWzNext.Enabled = $true
            $reportHtml = Join-Path $ScriptDir "play-report.html"
            $reportLog = Join-Path $ScriptDir "last-play-report.log"
            if ($arc -eq 0 -and (Test-Path -LiteralPath $reportHtml -PathType Leaf)) {
                $summary = "プレイ解析レポートを生成しました。ブラウザで内容を確認してください。"
                try {
                    if (Test-Path -LiteralPath $reportLog -PathType Leaf) {
                        $lt = [System.IO.File]::ReadAllText($reportLog, [System.Text.Encoding]::UTF8)
                        if ($lt -match '\[SUMMARY:[^\]]+\][^\r\n]*|\[INFO\] Generated[^\r\n]*|Matched charts[^\r\n]*|照合済み[^\r\n]*') {
                            $summary = "OK: プレイ解析レポートを生成しました。`r`n" + $Matches[0].Trim()
                        }
                    }
                } catch {}
                $lblWzAnalyticsStatus.Text = $summary
                $lblWzAnalyticsStatus.ForeColor = [System.Drawing.Color]::FromArgb(18, 125, 58)
                try { Start-Process -FilePath $reportHtml } catch {}
            } else {
                $lblWzAnalyticsStatus.Text = "エラーで終了しました (終了コード: $arc)。`r`nログ: $reportLog"
                $lblWzAnalyticsStatus.ForeColor = [System.Drawing.Color]::FromArgb(185, 38, 38)
            }
        }
    })

    $btnWzBuild.Add_Click({
        $ns = Get-NodeStatus
        if (-not $ns.Ok) {
            [System.Windows.Forms.MessageBox]::Show($ns.Message, "Node.js 未対応", [System.Windows.Forms.MessageBoxButtons]::OK, [System.Windows.Forms.MessageBoxIcon]::Warning) | Out-Null
            & $showStep 1
            return
        }
        $cliPath = Join-Path $ScriptDir "cli.js"
        if (-not (Test-Path -LiteralPath $cliPath -PathType Leaf)) {
            [System.Windows.Forms.MessageBox]::Show("cli.js が見つかりません: $cliPath", "エラー", [System.Windows.Forms.MessageBoxButtons]::OK, [System.Windows.Forms.MessageBoxIcon]::Error) | Out-Null
            return
        }

        $roots = @()
        if ($wzState.Engine -eq "beatoraja") {
            $bRoot = if ($wzState.SongDbPath) { Split-Path -Parent $wzState.SongDbPath } else { $DetectedBeatorajaRoot }
            $roots = @(Get-BeatorajaSongRoots $bRoot)
        } else {
            $bmzCfg = Join-Path (Resolve-BmzDataDir -SongDbPath $wzState.SongDbPath -SkinDir $wzState.SkinDir -ScoreDbPath $wzState.ScoreDbPath) "config.toml"
            $roots = @(Get-BmzSongRoots $bmzCfg)
        }
        if ($roots.Count -eq 0) {
            [System.Windows.Forms.MessageBox]::Show("曲フォルダを自動取得できませんでした。`n通常画面から手動でフォルダを追加して更新してください。", "情報", [System.Windows.Forms.MessageBoxButtons]::OK, [System.Windows.Forms.MessageBoxIcon]::Information) | Out-Null
            return
        }
        $wzState.Folders = $roots

        $uid = "$PID`_wz_$([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())"
        $wzState.BuildProgFile = Join-Path $env:TEMP "bms_radar_wz_prog_$uid.json"
        $wzState.BuildLogFile = Join-Path $env:TEMP "bms_radar_wz_log_$uid.txt"
        $wzState.BuildCancelled = $false

        $argList = New-Object System.Collections.Generic.List[string]
        $argList.Add("--no-warnings")
        $argList.Add("--max-old-space-size=4096")
        $argList.Add((Format-ProcessArg $cliPath))
        if ($wzState.SongDbPath -and (Test-Path -LiteralPath $wzState.SongDbPath -PathType Leaf)) {
            $argList.Add("--from-song-db")
            $argList.Add((Format-ProcessArg $wzState.SongDbPath))
        }
        foreach ($r in $roots) {
            $argList.Add((Format-ProcessArg $r))
        }
        $argList.Add("--out")
        $argList.Add((Format-ProcessArg $wzState.CsvPath))
        $argList.Add("--est-source")
        $argList.Add($wzState.EstSource)
        $argList.Add("--merge")
        $argList.Add("--progress-file")
        $argList.Add((Format-ProcessArg $wzState.BuildProgFile))
        $argList.Add("--log-file")
        $argList.Add((Format-ProcessArg $wzState.BuildLogFile))

        $psi = New-Object System.Diagnostics.ProcessStartInfo
        $psi.FileName = $ns.Exe
        $psi.Arguments = [string]::Join(" ", $argList)
        $psi.WorkingDirectory = $ScriptDir
        $psi.UseShellExecute = $false
        $psi.CreateNoWindow = $true
        $psi.RedirectStandardError = $true
        $psi.StandardErrorEncoding = [System.Text.Encoding]::UTF8

        $proc = New-Object System.Diagnostics.Process
        $proc.StartInfo = $psi
        [void]$proc.Start()
        $wzState.BuildStderrTask = $proc.StandardError.ReadToEndAsync()
        $wzState.BuildProc = $proc
        $btnWzBuild.Enabled = $false
        $btnWzBuildCancel.Enabled = $true
        $btnWzBack.Enabled = $false
        $btnWzNext.Enabled = $false
        $prgWz.Style = [System.Windows.Forms.ProgressBarStyle]::Marquee
        $lblWzBuildStatus.Text = "曲フォルダ $($roots.Count) 件を走査中..."
        $wzTimer.Start()
    })

    $btnWzBuildCancel.Add_Click({
        if ($wzState.BuildProc -and -not $wzState.BuildProc.HasExited) {
            $wzState.BuildCancelled = $true
            try { $wzState.BuildProc.Kill() } catch {}
        }
    })

    $cmbWzScoreProfiles.Add_SelectedIndexChanged({
        if ($wzState.SuppressScoreComboEvent) { return }
        $idx = $cmbWzScoreProfiles.SelectedIndex
        if ($idx -ge 0 -and $idx -lt @($wzState.ScoreCandidates).Count) {
            $wzState.ScoreDbPath = [string]$wzState.ScoreCandidates[$idx].Path
            & $updateScoreStatusLabel
        }
    })

    $btnWzReloadScores.Add_Click({
        & $refreshScoreStepUi
    })

    $btnWzBrowseScoreDb.Add_Click({
        $dlg = New-Object System.Windows.Forms.OpenFileDialog
        $dlg.Title = "プレイヤーのスコア DB (score.db) を選択"
        $dlg.Filter = "score.db|score.db|SQLite DB (*.db)|*.db|すべてのファイル (*.*)|*.*"
        $cur = $wzState.ScoreDbPath
        if (-not [string]::IsNullOrWhiteSpace($cur)) {
            $parent = Split-Path -Parent $cur
            if ($parent -and (Test-Path -LiteralPath $parent -PathType Container)) {
                $dlg.InitialDirectory = $parent
            }
        }
        if ($dlg.ShowDialog($wzForm) -eq [System.Windows.Forms.DialogResult]::OK) {
            $wzState.ScoreDbPath = $dlg.FileName
            & $refreshScoreStepUi
        }
        $dlg.Dispose()
    })

    $btnWzTestAnalytics.Add_Click({
        $ns = Get-NodeStatus
        if (-not $ns.Ok) {
            [System.Windows.Forms.MessageBox]::Show($ns.Message, "Node.js 未対応", [System.Windows.Forms.MessageBoxButtons]::OK, [System.Windows.Forms.MessageBoxIcon]::Warning) | Out-Null
            return
        }
        $analyzerJs = Join-Path $ScriptDir "play-analyzer.js"
        if (-not (Test-Path -LiteralPath $analyzerJs -PathType Leaf)) {
            [System.Windows.Forms.MessageBox]::Show("play-analyzer.js が見つかりません: $analyzerJs", "エラー", [System.Windows.Forms.MessageBoxButtons]::OK, [System.Windows.Forms.MessageBoxIcon]::Error) | Out-Null
            return
        }
        if ([string]::IsNullOrWhiteSpace($wzState.ScoreDbPath) -or -not (Test-Path -LiteralPath $wzState.ScoreDbPath -PathType Leaf)) {
            [System.Windows.Forms.MessageBox]::Show("有効な score.db を選択してください。", "確認", [System.Windows.Forms.MessageBoxButtons]::OK, [System.Windows.Forms.MessageBoxIcon]::Warning) | Out-Null
            return
        }
        $radarDir = if (-not [string]::IsNullOrWhiteSpace($wzState.CsvPath)) { Split-Path -Parent $wzState.CsvPath } else { "" }
        $hasRadarCsv = ($radarDir -ne "") -and (
            (Test-Path -LiteralPath (Join-Path $radarDir "radar.csv") -PathType Leaf) -or
            (Test-Path -LiteralPath (Join-Path $radarDir "radar_keiz.csv") -PathType Leaf)
        )
        if (-not $hasRadarCsv) {
            [System.Windows.Forms.MessageBox]::Show("レーダー CSV (radar.csv) が見つかりませんでした。`n先に Step 3 で初回レーダーを作成してください。", "確認", [System.Windows.Forms.MessageBoxButtons]::OK, [System.Windows.Forms.MessageBoxIcon]::Warning) | Out-Null
            return
        }
        $reportOut = Join-Path $ScriptDir "play-report.html"
        $reportLog = Join-Path $ScriptDir "last-play-report.log"
        $argList = New-Object System.Collections.Generic.List[string]
        $argList.Add("--no-warnings")
        $argList.Add((Format-ProcessArg $analyzerJs))
        $argList.Add("--score-db")
        $argList.Add((Format-ProcessArg $wzState.ScoreDbPath))
        if (-not [string]::IsNullOrWhiteSpace($wzState.SongDbPath) -and (Test-Path -LiteralPath $wzState.SongDbPath -PathType Leaf)) {
            $argList.Add("--song-db")
            $argList.Add((Format-ProcessArg $wzState.SongDbPath))
        }
        $argList.Add("--radar-dir")
        $argList.Add((Format-ProcessArg $radarDir))
        $argList.Add("--out")
        $argList.Add((Format-ProcessArg $reportOut))
        $argList.Add("--log-file")
        $argList.Add((Format-ProcessArg $reportLog))

        $psi = New-Object System.Diagnostics.ProcessStartInfo
        $psi.FileName = $ns.Exe
        $psi.Arguments = [string]::Join(" ", $argList)
        $psi.WorkingDirectory = $ScriptDir
        $psi.UseShellExecute = $false
        $psi.CreateNoWindow = $true

        $proc = New-Object System.Diagnostics.Process
        $proc.StartInfo = $psi
        [void]$proc.Start()
        $wzState.AnalyticsProc = $proc
        $btnWzTestAnalytics.Enabled = $false
        $btnWzBack.Enabled = $false
        $btnWzNext.Enabled = $false
        $lblWzAnalyticsStatus.Text = "プレイ解析レポートを生成中です。しばらくお待ちください..."
        $lblWzAnalyticsStatus.ForeColor = [System.Drawing.Color]::FromArgb(30, 75, 160)
        $wzTimer.Start()
    })

    $btnWzBack.Add_Click({
        if ($wzState.CurrentStep -gt 1) {
            & $showStep ($wzState.CurrentStep - 1)
        }
    })

    $btnWzNext.Add_Click({
        if ($wzState.CurrentStep -eq 1) {
            $ns = & $refreshNodeUi
            if (-not $ns.Ok) {
                $ans = [System.Windows.Forms.MessageBox]::Show(
                    "$($ns.Message)`n`nNode.js 未導入のまま次へ進みますか？（初回レーダー作成には Node.js が必要です）",
                    "確認",
                    [System.Windows.Forms.MessageBoxButtons]::YesNo,
                    [System.Windows.Forms.MessageBoxIcon]::Warning
                )
                if ($ans -ne [System.Windows.Forms.DialogResult]::Yes) { return }
            }
            & $showStep 2
        } elseif ($wzState.CurrentStep -eq 2) {
            & $showStep 3
        } elseif ($wzState.CurrentStep -eq 3) {
            & $showStep 4
        } else {
            $wzState.SetupCompleted = $true
            $wzState.Applied = $true
            $wzForm.Close()
        }
    })

    $btnWzSkip.Add_Click({
        $wzState.Applied = $true
        $wzForm.Close()
    })

    $wzForm.Add_FormClosing({
        if ($wzState.BuildProc -and -not $wzState.BuildProc.HasExited) {
            $wzState.BuildCancelled = $true
            try { $wzState.BuildProc.Kill() } catch {}
        }
        if ($wzState.AnalyticsProc -and -not $wzState.AnalyticsProc.HasExited) {
            try { $wzState.AnalyticsProc.Kill() } catch {}
        }
        $wzTimer.Stop()
        $wzTimer.Dispose()
    })

    if ($SelfTestOnly) {
        & $showStep 2
        & $showStep 3
        & $showStep 4
        & $showStep 1
        $wzForm.Dispose()
        return @{ SelfTestOk = $true; Steps = 4 }
    }

    [void]$wzForm.ShowDialog()
    $wzForm.Dispose()
    return @{
        Applied = $wzState.Applied
        engine = $wzState.Engine
        skinDir = $wzState.SkinDir
        songDbPath = $wzState.SongDbPath
        scoreDbPath = $wzState.ScoreDbPath
        csvPath = $wzState.CsvPath
        folders = $wzState.Folders
        estSource = $wzState.EstSource
        setupCompleted = $wzState.SetupCompleted
    }
}
