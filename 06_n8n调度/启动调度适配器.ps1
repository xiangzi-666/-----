# 启动 AI-3 调度适配器（Windows 宿主机进程，不新增容器）。
# 默认后台运行：写 data\ops.pid，日志 data\ops.out.log / data\ops.err.log，并等待 /health 就绪。
# 前台调试：pwsh -File 06_n8n调度\启动调度适配器.ps1 -Foreground
param(
    [switch]$Foreground,
    [string]$ProjectRoot = (Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)),
    [int]$TimeoutSec = 30
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$dataDir = if ($env:OPS_DATA) { $env:OPS_DATA } else { Join-Path $ProjectRoot '06_n8n调度\data' }
$pidFile = Join-Path $dataDir 'ops.pid'
if (-not $env:OPS_PORT) { $env:OPS_PORT = '8788' }
if (-not $env:OPS_BIND) { $env:OPS_BIND = '127.0.0.1' }
$port = [int]$env:OPS_PORT
# 允许从独立工作树加载代码、把数据落到正在运行的项目根。
if ((Resolve-Path -LiteralPath $ProjectRoot).Path -ne (Resolve-Path -LiteralPath (Split-Path -Parent $root)).Path) {
    $env:OPS_PROJECT_ROOT = (Resolve-Path -LiteralPath $ProjectRoot).Path
}
$null = New-Item -ItemType Directory -Force -Path $dataDir
Set-Location -LiteralPath $root

function Get-OpsHealth {
    try {
        $response = Invoke-WebRequest -Uri "http://127.0.0.1:$port/health" -TimeoutSec 3 -SkipHttpErrorCheck
        if ($response.StatusCode -ne 200) { return $null }
        return ($response.Content | ConvertFrom-Json)
    } catch { return $null }
}

$health = Get-OpsHealth
if ($health) {
    Write-Output "调度适配器已在运行：http://127.0.0.1:$port/health（ready=$($health.ready)）"
    return
}

if (Test-Path -LiteralPath $pidFile) {
    $existing = 0
    try { $existing = [int](Get-Content -LiteralPath $pidFile -Raw).Trim() } catch { $existing = 0 }
    # 「ProcessName = node」不足以证明是本服务：重启后旧 PID 可能被别的进程复用。
    # 这里核对 node + 入口命令行 + 进程创建时间指纹，命中才认为是在启动中。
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
        $isTarget = ($existingProcess -and $existingProcess.Name -eq 'node.exe' -and ([string]$existingProcess.CommandLine).Contains('orchestrator/server.mjs') -and $startTimeMatch)
        if ($isTarget) {
            Write-Output "调度适配器进程已在启动中（PID $existing），等待就绪。"
        } elseif ($existingProcess) {
            Write-Warning "ops PID 文件指向的进程（PID $existing，$($existingProcess.Name)）不是 orchestrator/server.mjs，判定为 PID 复用/陈旧记录，继续启动。"
        }
    }
}

if ($Foreground) {
    & node orchestrator/server.mjs
    exit $LASTEXITCODE
}

$stdout = Join-Path $dataDir 'ops.out.log'
$stderr = Join-Path $dataDir 'ops.err.log'
$helper = Join-Path (Split-Path -Parent $root) 'Start-Daemon.ps1'
if (!(Test-Path -LiteralPath $helper)) { throw "缺少后台启动助手：$helper" }
$envMap = @{
    'OPS_PORT' = "$port"
    'OPS_BIND' = $env:OPS_BIND
}
if ($env:OPS_PROJECT_ROOT) { $envMap['OPS_PROJECT_ROOT'] = $env:OPS_PROJECT_ROOT }
if ($env:OPS_DATA) { $envMap['OPS_DATA'] = $env:OPS_DATA }
$startedPid = [int](& $helper -Name 'ops' -FilePath (Get-Command node.exe -ErrorAction Stop).Source `
    -Arguments @('orchestrator/server.mjs') -WorkingDirectory $root -Environment $envMap `
    -Stdout $stdout -Stderr $stderr -PidFile $pidFile -LauncherDirectory (Join-Path $dataDir 'launchers'))

$deadline = (Get-Date).AddSeconds($TimeoutSec)
do {
    Start-Sleep -Milliseconds 500
    $health = Get-OpsHealth
} while ($null -eq $health -and (Get-Date) -lt $deadline)
if ($null -eq $health) {
    $tail = (Get-Content -LiteralPath $stderr -Tail 10 -ErrorAction SilentlyContinue) -join '; '
    throw "调度适配器在 $TimeoutSec 秒内未就绪（PID $startedPid，端口 $port）。err: $tail"
}
Write-Output "调度适配器已就绪：http://127.0.0.1:$port/health（ready=$($health.ready)，PID $startedPid）"
