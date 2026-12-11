# 豆包 CLI 宿主桥接：启动脚本（Sprint-4）
#
# 用法（在仓库根目录执行）：
#   pwsh -File studio/doubao/start-bridge.ps1
#   pwsh -File studio/doubao/start-bridge.ps1 -Port 8793 -RuntimeDir E:\抖音流水线\.studio-runtime
#
# 只启动一个固定 Node 进程，日志与 PID 落在 .studio-runtime 下；不修改系统服务、
# 不写注册表、不安装任何东西。停止用 stop-bridge.ps1。
[CmdletBinding()]
param(
    [int]$Port = 8793,
    [string]$Bind = '127.0.0.1',
    [string]$RuntimeDir = '',
    [string]$CliPath = '',
    [int]$Concurrency = 2
)

$ErrorActionPreference = 'Stop'
$CodeRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
if (-not $RuntimeDir) {
    $RuntimeDir = Join-Path $CodeRoot '.studio-runtime'
}
$RuntimeDir = [System.IO.Path]::GetFullPath($RuntimeDir)
New-Item -ItemType Directory -Force -Path $RuntimeDir | Out-Null

$bridge = Join-Path $CodeRoot 'studio\doubao\bridge.mjs'
if (-not (Test-Path -LiteralPath $bridge)) { throw "找不到桥接脚本：$bridge" }

$pidFile = Join-Path $RuntimeDir 'doubao-bridge.pid'
$outLog = Join-Path $RuntimeDir 'doubao-bridge-stdout.log'
$errLog = Join-Path $RuntimeDir 'doubao-bridge-stderr.log'

if (Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue) {
    Write-Output "端口 $Port 已在监听，视为桥接已启动"
    exit 0
}

$env:STUDIO_RUNTIME = $RuntimeDir
$env:DOUBAO_BRIDGE_PORT = [string]$Port
$env:DOUBAO_BRIDGE_HOST = $Bind
$env:DOUBAO_BRIDGE_CONCURRENCY = [string]$Concurrency
if ($CliPath) { $env:DOUBAO_CLI_PATH = $CliPath }

$process = Start-Process -FilePath 'node' -ArgumentList @($bridge) -WorkingDirectory $CodeRoot `
    -RedirectStandardOutput $outLog -RedirectStandardError $errLog -WindowStyle Hidden -PassThru
$process.Id | Set-Content -LiteralPath $pidFile -Encoding utf8
Write-Output "豆包桥接已启动：PID $($process.Id)，端口 $Port，日志 $outLog"

$deadline = (Get-Date).AddSeconds(15)
while ((Get-Date) -lt $deadline) {
    if (Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue) {
        Write-Output '健康检查：端口已就绪'
        exit 0
    }
    Start-Sleep -Milliseconds 300
}
Write-Warning "15 秒内端口 $Port 未就绪，请查看 $errLog"
exit 1
