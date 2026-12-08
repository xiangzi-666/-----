#Requires -Version 5.1
<#
.SYNOPSIS
    I3 IR 渲染执行器：production-ir/1 → Godot 2D → PNG 序列 → render-manifest/1。

.DESCRIPTION
    对一条 production-ir/1 执行两次完全相同的窗口渲染（run-a / run-b），
    逐帧算 SHA256、逐帧重建比对、按正式契约写 render-manifest/1 并用
    contracts/tools/validate_contracts.py 校验。

    复用 tools/render-harness 的能力：
      * 哈希：Get-Sha256Hex（lib/HarnessCommon.ps1）
      * PNG 尺寸：Get-PngDimensions
      * 进程调用/日志/退出码：Invoke-ProcessCapture
      * 双跑判定语义：可比较性 / 清单完整性 / 逐帧一致 三层

    与旧 harness 的区别：旧 harness 的 manifest 是它自己的格式，这里按
    contracts/render-manifest-1.schema.json 产出**正式** manifest，不再另立协议。

.PARAMETER IrPath
    production-ir/1 文件路径。

.PARAMETER RunRoot
    输出根目录，默认取 IR 的 render.output.root。

.PARAMETER GodotPath
    Godot 4.7.2 控制台可执行文件。

.PARAMETER SkipVerify
    跳过 verify_frames.py 的像素级验收（只做渲染与 manifest）。

.EXAMPLE
    pwsh -File .\Invoke-IRRender.ps1 -IrPath E:\AnimationLab\ir\pilot-scout-main.json
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$IrPath,
    [string]$RunRoot = '',
    [string]$GodotPath = 'E:\AnimationLab\tools\Godot\Godot_v4.7.2-stable_win64_console.exe',
    [string]$Python = 'E:\AnimationLab\.venv-contracts\Scripts\python.exe',
    [switch]$SkipSecondRun,
    [switch]$SkipVerify
)

$ErrorActionPreference = 'Stop'
$repoRoot = 'E:\AnimationLab'
$harnessLib = 'E:\AnimationLab\renders\i2-i3-integration-20261207-230310\ps51\HarnessCommon-ps51.ps1'
. $harnessLib

function Get-TextSha256 {
    param([Parameter(Mandatory)][AllowEmptyString()][string]$Text)
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($Text)
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        return ([System.BitConverter]::ToString($sha.ComputeHash($bytes)) -replace '-', '').ToLowerInvariant()
    }
    finally { $sha.Dispose() }
}

function Write-JsonFile {
    param([string]$Path, $Doc)
    $dir = Split-Path -Parent $Path
    if ($dir -and -not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
    $json = $Doc | ConvertTo-Json -Depth 32
    [System.IO.File]::WriteAllText($Path, $json + "`n", [System.Text.UTF8Encoding]::new($false))
}

# ---------------------------------------------------------------------------
# 0. 读取 + 校验 IR
# ---------------------------------------------------------------------------
$irFull = (Resolve-Path -LiteralPath $IrPath).Path
$ir = Get-Content -LiteralPath $irFull -Raw -Encoding utf8 | ConvertFrom-Json
$irSha = Get-Sha256Hex -LiteralPath $irFull
$projectId = $ir.project.id
$totalFrames = [int]$ir.project.frame_count
$fps = [int]$ir.project.fps
$width = [int]$ir.project.canvas.width
$height = [int]$ir.project.canvas.height
$projectPath = $ir.render.engine.project_path
$shotId = $ir.shots[0].id

if (-not $RunRoot) { $RunRoot = $ir.render.output.root }
$RunRoot = [System.IO.Path]::GetFullPath($RunRoot)

Write-Host "== IR 校验 =="
& $Python (Join-Path $repoRoot 'tools\ir-runtime\build_ir.py') --check $irFull
if ($LASTEXITCODE -ne 0) { throw "IR 校验未通过: $irFull" }

$renderTaskId = "$projectId-$shotId-$($irSha.Substring(0,12))"
if ($renderTaskId -notmatch '^[A-Za-z0-9][A-Za-z0-9._-]{7,127}$') {
    throw "render_task_id 不符合契约 pattern: $renderTaskId"
}

# ---------------------------------------------------------------------------
# 1. 单次渲染
# ---------------------------------------------------------------------------
function Invoke-IrRun {
    param([string]$RunId)

    $runDir = Join-Path $RunRoot $RunId
    $framesDir = Join-Path $runDir 'frames'
    if (Test-Path -LiteralPath $runDir) { Remove-Item -LiteralPath $runDir -Recurse -Force }
    New-Item -ItemType Directory -Path $framesDir -Force | Out-Null

    $logPath = Join-Path $runDir 'godot.log'
    $tracePath = Join-Path $runDir 'runtime_trace.jsonl'
    $stdoutPath = Join-Path $runDir 'stdout.log'
    $stderrPath = Join-Path $runDir 'stderr.log'

    $argv = @(
        '--path', $projectPath,
        'res://runtime/main_ir.tscn',
        '--write-movie', (Join-Path $framesDir 'frame.png'),
        '--fixed-fps', "$fps",
        '--disable-vsync',
        '--quit-after', "$totalFrames",
        '--log-file', $logPath,
        '--position', '6000,6000',
        '--',
        '--ir', $irFull,
        '--trace', $tracePath
    )

    $started = (Get-Date).ToUniversalTime()
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $capture = Invoke-ProcessCapture -FilePath $GodotPath -Arguments $argv -TimeoutSeconds 300
    $sw.Stop()
    $finished = (Get-Date).ToUniversalTime()

    $stdoutText = if ($capture.PSObject.Properties.Name -contains 'StandardOutput') { $capture.StandardOutput } else { '' }
    $stderrText = if ($capture.PSObject.Properties.Name -contains 'StandardError') { $capture.StandardError } else { '' }
    [System.IO.File]::WriteAllText($stdoutPath, [string]$stdoutText, [System.Text.UTF8Encoding]::new($false))
    [System.IO.File]::WriteAllText($stderrPath, [string]$stderrText, [System.Text.UTF8Encoding]::new($false))

    # MovieWriter 在 --write-movie x.png 时还会写一份 x.wav（空音轨），不属于帧序列，清掉保持目录纯净
    $wav = Join-Path $framesDir 'frame.wav'
    if (Test-Path -LiteralPath $wav) { Remove-Item -LiteralPath $wav -Force }

    return [pscustomobject]@{
        RunId       = $RunId
        RunDir      = $runDir
        FramesDir   = $framesDir
        TracePath   = $tracePath
        LogPath     = $logPath
        StdOutPath  = $stdoutPath
        StdErrPath  = $stderrPath
        Argv        = $argv
        ExitCode    = $capture.ExitCode
        TimedOut    = $capture.TimedOut
        StartedAt   = $started
        FinishedAt  = $finished
        DurationMs  = [int]$sw.ElapsedMilliseconds
    }
}

$runs = @()
$runIds = if ($SkipSecondRun) { @('run-a') } else { @('run-a', 'run-b') }
foreach ($rid in $runIds) {
    Write-Host "== 渲染 $rid =="
    $r = Invoke-IrRun -RunId $rid
    Write-Host ("   exit={0} timeout={1} elapsed={2}ms" -f $r.ExitCode, $r.TimedOut, $r.DurationMs)
    if ($r.ExitCode -ne 0 -or $r.TimedOut) {
        Get-Content -LiteralPath $r.StdOutPath -Tail 20 | ForEach-Object { Write-Host "   | $_" }
        throw "渲染失败: $rid (exit=$($r.ExitCode) timeout=$($r.TimedOut))"
    }
    $runs += $r
}

# ---------------------------------------------------------------------------
# 2. 逐帧清单 + 根哈希
# ---------------------------------------------------------------------------
function Get-FrameInventory {
    param([string]$FramesDir, [int]$Expected)

    $files = @()
    for ($i = 0; $i -lt $Expected; $i++) {
        $name = 'frame{0:D8}.png' -f $i
        $path = Join-Path $FramesDir $name
        if (-not (Test-Path -LiteralPath $path)) { throw "缺帧: $path" }
        $dim = Get-PngDimensions -LiteralPath $path
        if ($null -eq $dim) { throw "不是合法 PNG: $path" }
        if ($dim.Width -ne $width -or $dim.Height -ne $height) {
            throw "帧尺寸 $($dim.Width)x$($dim.Height) != ${width}x${height}: $path"
        }
        $files += [ordered]@{
            index  = $i
            name   = $name
            path   = $path
            bytes  = (Get-Item -LiteralPath $path).Length
            sha256 = (Get-Sha256Hex -LiteralPath $path)
        }
    }
    $sb = [System.Text.StringBuilder]::new()
    foreach ($f in $files) {
        [void]$sb.Append(("{0}:{1}:{2}`n" -f $f.index, $f.name, $f.sha256))
    }
    $root = Get-TextSha256 -Text $sb.ToString()
    return [pscustomobject]@{ Files = $files; Root = $root }
}

$inventories = @{}
foreach ($r in $runs) {
    Write-Host "== 帧清单 $($r.RunId) =="
    $inv = Get-FrameInventory -FramesDir $r.FramesDir -Expected $totalFrames
    $inventories[$r.RunId] = $inv
    Write-Host ("   {0} 帧  root={1}" -f $inv.Files.Count, $inv.Root)
    $r | Add-Member -NotePropertyName Inventory -NotePropertyValue $inv
}

# ---------------------------------------------------------------------------
# 3. 像素级验收
# ---------------------------------------------------------------------------
if (-not $SkipVerify) {
    foreach ($r in $runs) {
        Write-Host "== 像素验收 $($r.RunId) =="
        $verifyOut = Join-Path $r.RunDir 'verify.json'
        & $Python (Join-Path $repoRoot 'tools\ir-runtime\verify_frames.py') `
            --ir $irFull --frames $r.FramesDir --trace $r.TracePath --out $verifyOut
        $r | Add-Member -NotePropertyName VerifyPath -NotePropertyValue $verifyOut
        $r | Add-Member -NotePropertyName VerifyPassed -NotePropertyValue ($LASTEXITCODE -eq 0)
        if ($LASTEXITCODE -ne 0) { throw "像素验收未通过: $($r.RunId)" }
    }
}

# ---------------------------------------------------------------------------
# 4. 双跑比对（三层）
# ---------------------------------------------------------------------------
$compare = [ordered]@{
    schema               = 'ir-runtime-compare/1'
    ir_path              = $irFull
    ir_sha256            = $irSha
    total_frames         = $totalFrames
    comparability_errors = @()
    integrity_errors     = @()
    frame_diffs          = @()
    verdict              = 'identical'
    identical_frames     = 0
    method               = 'sha256'
}
if ($runs.Count -lt 2) {
    $compare.verdict = 'unverified'
    $compare.comparability_errors += '只跑了一次，无法比对'
}
else {
    $a = $runs[0]; $b = $runs[1]
    if ($inventories[$a.RunId].Files.Count -ne $inventories[$b.RunId].Files.Count) {
        $compare.comparability_errors += '两次帧数不同'
    }
    foreach ($r in $runs) {
        foreach ($f in $inventories[$r.RunId].Files) {
            $actual = Get-Sha256Hex -LiteralPath $f.path
            if ($actual -ne $f.sha256) {
                $compare.integrity_errors += "清单哈希与磁盘不一致: $($f.path)"
            }
        }
    }
    foreach ($fa in $inventories[$a.RunId].Files) {
        $fb = $inventories[$b.RunId].Files[$fa.index]
        if ($fa.sha256 -ne $fb.sha256) {
            $compare.frame_diffs += [ordered]@{ index = $fa.index; name = $fa.name; a = $fa.sha256; b = $fb.sha256 }
        }
    }
    if ($compare.comparability_errors.Count -gt 0) { $compare.verdict = 'invalid' }
    elseif ($compare.integrity_errors.Count -gt 0) { $compare.verdict = 'invalid' }
    elseif ($compare.frame_diffs.Count -gt 0) { $compare.verdict = 'different' }
    else { $compare.verdict = 'identical' }
    $compare.identical_frames = $inventories[$a.RunId].Files.Count - $compare.frame_diffs.Count
}
$comparePath = Join-Path $RunRoot 'compare_report.json'
Write-JsonFile -Path $comparePath -Doc $compare
Write-Host ("== 双跑比对: {0}  identical_frames={1}/{2} ==" -f $compare.verdict, $compare.identical_frames, $totalFrames)

# ---------------------------------------------------------------------------
# 5. render-manifest/1（每个 run 一份）
# ---------------------------------------------------------------------------
$assetRefs = @($ir.assets | ForEach-Object { $_.ref } | Select-Object -Unique)
$manifestPaths = @()

foreach ($r in $runs) {
    $inv = $inventories[$r.RunId]
    $roots = @($runs | ForEach-Object { $inventories[$_.RunId].Root })
    $allSameList = @($roots) + @([string]$inv.Root)
    $allSame = (@($allSameList | Select-Object -Unique)).Count -eq 1

    $manifest = [ordered]@{
        manifest            = 'render-manifest/1'
        manifest_version    = 1
        project_id          = $projectId
        render_task_id      = $renderTaskId
        created_at          = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffZ')
        ir                  = [ordered]@{
            path   = $irFull
            sha256 = $irSha
        }
        engine              = [ordered]@{
            name         = 'godot'
            version      = '4.7.2'
            binary       = $GodotPath
            project_path = $projectPath
            argv         = @($r.Argv)
        }
        resolution          = [ordered]@{ width = $width; height = $height }
        fps                 = $fps
        total_frames        = $totalFrames
        frame_range         = [ordered]@{ start = 0; end = $totalFrames }
        frames              = [ordered]@{
            dir         = $r.FramesDir
            pattern     = 'frame%08d.png'
            first_index = 0
            count       = $totalFrames
            files       = @($inv.Files)
        }
        frames_sha256_root  = $inv.Root
        determinism         = [ordered]@{
            runs      = @($runs | ForEach-Object {
                [ordered]@{
                    run_id             = $_.RunId
                    frames_sha256_root = $inventories[$_.RunId].Root
                    rendered_at        = $_.FinishedAt.ToString('yyyy-MM-ddTHH:mm:ss.fffZ')
                    host               = $env:COMPUTERNAME
                }
            })
            identical = $allSame
            method    = 'sha256'
        }
        status              = [ordered]@{
            state       = 'succeeded'
            started_at  = $r.StartedAt.ToString('yyyy-MM-ddTHH:mm:ss.fffZ')
            finished_at = $r.FinishedAt.ToString('yyyy-MM-ddTHH:mm:ss.fffZ')
            duration_ms = $r.DurationMs
            exit_code   = $r.ExitCode
        }
        outputs             = @()
        quality             = [ordered]@{
            profile        = 'quality-profile-pixel-animation-v1'
            report_path    = $null
            verdict        = 'not_run'
            checks_run     = 0
            checks_failed  = 0
        }
        asset_refs          = @($assetRefs)
    }
    $manifestPath = Join-Path $r.RunDir 'render-manifest.json'
    Write-JsonFile -Path $manifestPath -Doc $manifest
    $manifestPaths += $manifestPath

    Write-Host "== 校验 manifest $($r.RunId) =="
    & $Python (Join-Path $repoRoot 'tools\ir-runtime\validate_manifest.py') --manifest $manifestPath --ir $irFull
    if ($LASTEXITCODE -ne 0) { throw "manifest 校验未通过: $manifestPath" }
    $r | Add-Member -NotePropertyName ManifestPath -NotePropertyValue $manifestPath
}

# ---------------------------------------------------------------------------
# 6. 汇总
# ---------------------------------------------------------------------------
$summary = [ordered]@{
    ir                  = $irFull
    ir_sha256           = $irSha
    project_id          = $projectId
    render_task_id      = $renderTaskId
    run_root            = $RunRoot
    total_frames        = $totalFrames
    resolution          = @($width, $height)
    fps                 = $fps
    runs                = @($runs | ForEach-Object {
        [ordered]@{
            run_id       = $_.RunId
            frames_dir   = $_.FramesDir
            manifest     = $_.ManifestPath
            root_sha256  = $inventories[$_.RunId].Root
            verify       = $_.VerifyPath
            exit_code    = $_.ExitCode
            duration_ms  = $_.DurationMs
        }
    })
    compare_report      = $comparePath
    determinism_verdict = $compare.verdict
    identical_frames    = $compare.identical_frames
}
$summaryPath = Join-Path $RunRoot ('ir-render-summary-{0}.json' -f $projectId)
Write-JsonFile -Path $summaryPath -Doc $summary
Write-Host "IR_RENDER_SUMMARY $summaryPath"
Write-Host "IR_RENDER_OK $projectId frames=$totalFrames determinism=$($compare.verdict)"
