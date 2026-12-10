param(
    [string]$AnimationLab = 'E:/AnimationLab',
    [string]$ProjectRoot = (Split-Path -Parent $PSScriptRoot),
    [switch]$SkipContainers,
    [switch]$WithVoice,
    [int]$TimeoutSec = 90
)
# 常规启动：按依赖顺序拉起主机构建台容器，再启动 Windows 渲染进程。
# 已存在的容器只用 docker start，不重建（避免覆盖其他并行工作树正在使用的实例）。
$ErrorActionPreference = 'Stop'
$runtime = Join-Path $ProjectRoot '.studio-runtime'
$null = New-Item -ItemType Directory -Force -Path $runtime
$workerKey = Join-Path $runtime 'worker.key'
if (!(Test-Path -LiteralPath $workerKey)) {
    $secret = [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32)).ToLowerInvariant()
    Set-Content -LiteralPath $workerKey -Value $secret -Encoding utf8NoBOM -NoNewline
}

function Get-ContainerState([string]$Name) {
    $state = & docker inspect --format '{{.State.Status}}' $Name 2>$null
    if ($LASTEXITCODE -ne 0) { return $null }
    return ($state | Select-Object -First 1).Trim()
}

function Start-ExistingContainer([string]$Name) {
    if ((Get-ContainerState $Name) -eq 'running') { return }
    & docker start $Name | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "容器 $Name 启动失败" }
}

function Get-StudioHealth {
    try {
        $response = Invoke-WebRequest -Uri 'http://127.0.0.1:8787/api/health' -Headers @{ 'x-studio-request' = '1' } -TimeoutSec 3 -SkipHttpErrorCheck
        return ($response.Content | ConvertFrom-Json)
    } catch { return $null }
}

# 0. 前置条件：Docker 引擎、n8n 网络、外部数据服务。只启动，不创建、不重建。
& docker info *> $null
if ($LASTEXITCODE -ne 0) { throw 'Docker 引擎未就绪，请先启动 Docker Desktop。' }
& docker network inspect n8n-net *> $null
if ($LASTEXITCODE -ne 0) { throw '缺少外部网络 n8n-net（由 n8n 环境提供）。' }
# legacy video-service 已由 T1-0 计划内停用，宿主 8102 已改由 studio-video 发布（见 compose.yaml）。
# 这里不再启动它，否则会与 studio-video 的 127.0.0.1:8102 冲突。容器与镜像仍保留，需要回滚时手工 docker start。
foreach ($name in @('asset-service', 'n8n')) {
    if ($null -eq (Get-ContainerState $name)) { throw "外部依赖容器 $name 不存在：请按 04_数据位置 说明准备后再启动制作台。" }
    Start-ExistingContainer $name
}

# 1. 制作台容器：按依赖顺序，已存在则 docker start。
if (-not $SkipContainers) {
    $services = @('studio-video', 'studio-portrait')
    if ($WithVoice) { $services += 'studio-tts' }
    $services += 'studio'
    Push-Location -LiteralPath $ProjectRoot
    try {
        foreach ($service in $services) {
            $composeArgs = @('compose')
            if ($WithVoice -and $service -eq 'studio-tts') { $composeArgs += @('--profile', 'voice') }
            $id = & docker @composeArgs ps -q $service 2>$null
            if ($LASTEXITCODE -ne 0) { throw "docker compose ps 失败：$service" }
            $id = ($id | Select-Object -First 1)
            if ([string]::IsNullOrWhiteSpace($id)) {
                & docker @composeArgs up -d --no-recreate $service
                if ($LASTEXITCODE -ne 0) { throw "制作台服务创建失败：$service" }
            } else {
                & docker start $id | Out-Null
                if ($LASTEXITCODE -ne 0) { throw "制作台服务启动失败：$service" }
            }
            Write-Output "容器就绪：$service"
        }
    } finally { Pop-Location }
}

# 2. 等制作台后端可用，再同步资产、启动渲染进程。
$deadline = (Get-Date).AddSeconds($TimeoutSec)
do {
    Start-Sleep -Milliseconds 500
    $health = Get-StudioHealth
} while ($null -eq $health -and (Get-Date) -lt $deadline)
if ($null -eq $health) { throw "制作台后端在 $TimeoutSec 秒内未响应 http://127.0.0.1:8787/api/health" }
Write-Output "制作台后端在线：$($health | ConvertTo-Json -Compress)"

try {
    & (Join-Path $PSScriptRoot 'Sync-ProductionAssets.ps1') -AnimationLab $AnimationLab -ProjectRoot $ProjectRoot
} catch {
    Write-Warning "生产资产同步失败（不阻断连通性验收）：$($_.Exception.Message)"
}
& (Join-Path $PSScriptRoot 'Start-Renderer.ps1') -AnimationLab $AnimationLab -ProjectRoot $ProjectRoot -TimeoutSec $TimeoutSec
Write-Output 'http://127.0.0.1:8787'
