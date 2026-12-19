param(
    [switch]$NoOpen,
    [Parameter(ValueFromRemainingArguments = $true)]
    [string[]]$ExtraArgs = @()
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$AnalyzerPath = Join-Path $ScriptDir "play-analyzer.js"
$ReportPath = Join-Path $ScriptDir "play-report.html"
$LogPath = Join-Path $ScriptDir "last-play-report.log"

function Find-NodeExe {
    $cmd = Get-Command "node" -ErrorAction SilentlyContinue
    if ($cmd -and (Test-Path -LiteralPath $cmd.Source)) {
        return $cmd.Source
    }
    $candidates = @(
        "C:\Program Files\nodejs\node.exe",
        (Join-Path $env:LOCALAPPDATA "Programs\nodejs\node.exe")
    )
    foreach ($c in $candidates) {
        if ($c -and (Test-Path -LiteralPath $c)) { return $c }
    }
    return $null
}

function Format-ProcessArg {
    param([string]$Value)
    $v = [string]$Value
    if ($v.Length -gt 3 -and $v.EndsWith('\')) {
        $v = $v.TrimEnd('\')
    } elseif ($v -match '^[A-Za-z]:\\$') {
        $v = $v + "\"
    }
    $v = $v.Replace('"', '\"')
    return '"' + $v + '"'
}

$nodeExe = Find-NodeExe
if (-not $nodeExe) {
    Add-Type -AssemblyName System.Windows.Forms
    [System.Windows.Forms.MessageBox]::Show(
        "Node.js (node.exe) が見つかりませんでした。",
        "bms-radar Analytics エラー",
        [System.Windows.Forms.MessageBoxButtons]::OK,
        [System.Windows.Forms.MessageBoxIcon]::Error
    ) | Out-Null
    exit 1
}

if (-not (Test-Path -LiteralPath $AnalyzerPath -PathType Leaf)) {
    Add-Type -AssemblyName System.Windows.Forms
    [System.Windows.Forms.MessageBox]::Show(
        "play-analyzer.js が見つかりませんでした: $AnalyzerPath",
        "bms-radar Analytics エラー",
        [System.Windows.Forms.MessageBoxButtons]::OK,
        [System.Windows.Forms.MessageBoxIcon]::Error
    ) | Out-Null
    exit 1
}

$argList = New-Object System.Collections.Generic.List[string]
$argList.Add("--no-warnings")
$argList.Add((Format-ProcessArg $AnalyzerPath))
foreach ($a in $ExtraArgs) {
    if (-not [string]::IsNullOrWhiteSpace($a)) {
        $argList.Add((Format-ProcessArg $a))
    }
}

$psi = New-Object System.Diagnostics.ProcessStartInfo
$psi.FileName = $nodeExe
$psi.Arguments = [string]::Join(" ", $argList)
$psi.WorkingDirectory = $ScriptDir
$psi.UseShellExecute = $false
$psi.CreateNoWindow = $true
$psi.RedirectStandardOutput = $true
$psi.RedirectStandardError = $true
$psi.StandardOutputEncoding = [System.Text.Encoding]::UTF8
$psi.StandardErrorEncoding = [System.Text.Encoding]::UTF8

$proc = New-Object System.Diagnostics.Process
$proc.StartInfo = $psi
[void]$proc.Start()
$stdout = $proc.StandardOutput.ReadToEnd()
$stderr = $proc.StandardError.ReadToEnd()
$proc.WaitForExit()
$rc = $proc.ExitCode
$proc.Dispose()

$ts = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss")
$logText = "[$ts] ExitCode=$rc`r`n$stdout`r`n$stderr"
Set-Content -LiteralPath $LogPath -Value $logText -Encoding UTF8

if ($rc -ne 0) {
    if (-not $NoOpen) {
        Add-Type -AssemblyName System.Windows.Forms
        [System.Windows.Forms.MessageBox]::Show(
            "プレイ解析に失敗しました (ExitCode: $rc)`nログ: $LogPath`n`n$stderr",
            "bms-radar Analytics エラー",
            [System.Windows.Forms.MessageBoxButtons]::OK,
            [System.Windows.Forms.MessageBoxIcon]::Error
        ) | Out-Null
    }
    exit $rc
}

if (-not $NoOpen -and (Test-Path -LiteralPath $ReportPath -PathType Leaf)) {
    Start-Process -FilePath $ReportPath
}
exit 0
