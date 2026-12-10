param(
    [string]$AnimationLab = 'E:/AnimationLab',
    [string]$ProjectRoot = (Split-Path -Parent $PSScriptRoot),
    [int]$TimeoutSec = 60
)
$ErrorActionPreference = 'Stop'
$runtime = Join-Path $ProjectRoot '.studio-runtime'
$healthUrl = 'http://127.0.0.1:18767/health'

function Get-RendererHealth {
    try {
        $response = Invoke-WebRequest -Uri $healthUrl -TimeoutSec 3 -SkipHttpErrorCheck
        return ($response.Content | ConvertFrom-Json)
    } catch { return $null }
}

if (!(Test-Path -LiteralPath (Join-Path $runtime 'worker.key'))) { throw '请先启动 Docker 制作台以生成项目执行密钥（.studio-runtime/worker.key）。' }

$health = Get-RendererHealth
if ($health -and $health.ready) { Write-Output 'Windows 渲染进程已就绪。'; return }
if ($health -and -not $health.ready) {
    throw '渲染进程在线但未就绪：缺少 python / asset-index / 渲染脚本，检查 E:\AnimationLab 下的 .venv-contracts、dsl-compiler\build\asset-index.i2.json、tools\ir-runtime\Invoke-IRRender.ps1。'
}

$pidFile = Join-Path $runtime 'renderer.pid'
if (Test-Path -LiteralPath $pidFile) {
    $existing = 0
    try { $existing = [int](Get-Content -LiteralPath $pidFile -Raw).Trim() } catch { $existing = 0 }
    # 只看「ProcessName = node」会被 PID 复用误判（重启后旧 PID 可能被 conhost.exe 等占用），
    # 必须核对命令行入口与进程创建时间指纹。
    if ($existing -gt 0) {
        $existingProcess = Get-CimInstance Win32_Process -Filter "ProcessId=$existing" -ErrorAction SilentlyContinue
        $sidecar = $pidFile + '.json'
        $fingerprint = $null
        if (Test-Path -LiteralPath $sidecar) { try { $fingerprint = Get-Content -LiteralPath $sidecar -Raw -Encoding UTF8 | ConvertFrom-Json } catch { $fingerprint = $null } }
        $startTimeMatch = $true
        if ($existingProcess -and $fingerprint -and $fingerprint.created_at) {
            try {
                $recorded = [datetime]::Parse([string]$fingerprint.created_at)
                $actual = [Management.ManagementDateTimeConverter]::ToDateTime($existingProcess.CreationDate)
                $startTimeMatch = ([Math]::Abs(($actual - $recorded).TotalSeconds) -le 5)
            } catch { $startTimeMatch = $false }
        }
        $isTarget = ($existingProcess -and $existingProcess.Name -eq 'node.exe' -and ([string]$existingProcess.CommandLine).Contains('studio/renderer.mjs') -and $startTimeMatch)
        if ($isTarget) {
            Write-Output "渲染进程已在启动中（PID $existing），等待就绪。"
        } elseif ($existingProcess) {
            Write-Warning "渲染 PID 文件指向的进程（PID $existing，$($existingProcess.Name)）不是 studio/renderer.mjs，判定为 PID 复用/陈旧记录，继续启动。"
        }
    }
}

$stdout = Join-Path $runtime 'renderer-stdout.log'
$stderr = Join-Path $runtime 'renderer-stderr.log'
$pidFile = Join-Path $runtime 'renderer.pid'
$helper = Join-Path (Split-Path -Parent $PSScriptRoot) 'Start-Daemon.ps1'
if (!(Test-Path -LiteralPath $helper)) { throw "缺少后台启动助手：$helper" }
$envMap = @{
    'ANIMATION_LAB' = $AnimationLab
    'STUDIO_RENDER_BIND' = '0.0.0.0'
    'STUDIO_RUNTIME' = $runtime
    # 优先用统一管理器解析出的系统 PowerShell 7 别名；否则退回 PATH 解析。
    'STUDIO_PWSH' = $(if ($env:HOST_PWSH_EXE) { $env:HOST_PWSH_EXE } else { (Get-Command pwsh.exe -ErrorAction Stop).Source })
}
$startedPid = [int](& $helper -Name 'renderer' -FilePath (Get-Command node.exe -ErrorAction Stop).Source `
    -Arguments @('studio/renderer.mjs') -WorkingDirectory $ProjectRoot -Environment $envMap `
    -Stdout $stdout -Stderr $stderr -PidFile $pidFile -LauncherDirectory (Join-Path $runtime 'launchers'))

$deadline = (Get-Date).AddSeconds($TimeoutSec)
do {
    Start-Sleep -Milliseconds 500
    $health = Get-RendererHealth
    if ($health -and $health.ready) {
        Write-Output "Windows 渲染进程 PID $startedPid 已就绪（busy=$($health.busy)）。"
        return
    }
} while ((Get-Date) -lt $deadline)

$tail = ''
if (Test-Path -LiteralPath $stderr) { $tail = (Get-Content -LiteralPath $stderr -Tail 8 -ErrorAction SilentlyContinue) -join '; ' }
throw "渲染进程在 $TimeoutSec 秒内未就绪（PID $startedPid）。stderr: $tail。请确认当前 Windows 图形会话可启动 Godot，并检查 AnimationLab 路径。"
