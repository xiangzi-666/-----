param(
    [string]$ProjectRoot = $PSScriptRoot,
    [string]$AnimationLab = 'E:/AnimationLab',
    [switch]$WithVoice,
    [switch]$SkipContainers,
    [switch]$SkipModel,
    [switch]$SkipDirector,
    [switch]$CheckOnly,
    [int]$TimeoutSec = 120
)
# 常规启动顺序（ENG-01 / D-06）：
#   前置：Docker 引擎 + n8n-net + asset-service/video-service/n8n 容器
#   1) 制作台容器（studio-video → studio-portrait → [studio-tts] → studio），已存在只 start 不重建；随后起渲染 18767
#   2) 配音容器预热（存在时等 /health，避免与本地模型抢显存）
#   3) 本地模型 18080（导演 Agent 的 api 执行器依赖）
#   4) 导演 Agent 17861（需模型在线）
#   5) ops 调度适配器 8788（/health.ready 依赖 studio + renderer）
#   6) 分层健康矩阵
# 每一步都等就绪再进入下一步；任一步失败即停止并保留现场日志。
$ErrorActionPreference = 'Stop'
$runtime = Join-Path $ProjectRoot '.studio-runtime'
$null = New-Item -ItemType Directory -Force -Path $runtime
$healthScript = Join-Path $PSScriptRoot '06_n8n调度\verify\stack-health.mjs'

function Test-Url([string]$Url, [int]$Seconds = 3) {
    try {
        $response = Invoke-WebRequest -Uri $Url -TimeoutSec $Seconds -SkipHttpErrorCheck
        return [pscustomobject]@{ ok = ($response.StatusCode -eq 200); status = $response.StatusCode; body = $response.Content }
    } catch { return [pscustomobject]@{ ok = $false; status = $null; body = $_.Exception.Message } }
}

function Test-Port([int]$Port) {
    try {
        $client = [System.Net.Sockets.TcpClient]::new()
        $client.Connect('127.0.0.1', $Port)
        $client.Close()
        return $true
    } catch { return $false }
}

function Wait-Url([string]$Url, [int]$Seconds, [string]$Label) {
    $deadline = (Get-Date).AddSeconds($Seconds)
    do {
        Start-Sleep -Milliseconds 500
        $probe = Test-Url $Url
    } while (-not $probe.ok -and (Get-Date) -lt $deadline)
    if (-not $probe.ok) { throw "$Label 在 $Seconds 秒内未就绪：$Url（$($probe.body)）" }
    Write-Output "$Label 就绪：$Url"
}

function Start-Background([string]$Name, [string]$FilePath, [string[]]$Arguments, [string]$WorkingDirectory, [string]$LogPrefix) {
    $helper = Join-Path $PSScriptRoot 'Start-Daemon.ps1'
    if (!(Test-Path -LiteralPath $helper)) { throw "缺少后台启动助手：$helper" }
    $daemonPid = [int](& $helper -Name $Name -FilePath $FilePath -Arguments $Arguments -WorkingDirectory $WorkingDirectory `
        -Stdout "$LogPrefix-stdout.log" -Stderr "$LogPrefix-stderr.log" -PidFile "$LogPrefix.pid" `
        -LauncherDirectory (Join-Path $runtime 'launchers'))
    Write-Output "$Name 启动 PID $daemonPid（日志 $LogPrefix-*.log）"
}

if ($CheckOnly) {
    & node $healthScript --project $ProjectRoot
    $containerExit = $LASTEXITCODE
    # 宿主机进程不能只看 HTTP：PID 可能被复用（历史 renderer.pid=27764 重启后变成 conhost.exe）。
    # 这里追加 Host Service Manager 的四层校验：PID 存活 / 映像 / 命令行 / 端口 / HTTP / 依赖。
    $hostScript = Join-Path $PSScriptRoot 'host\HostServices.ps1'
    if (Test-Path -LiteralPath $hostScript) {
        $hostPwsh = if ($env:HOST_PWSH_EXE) { $env:HOST_PWSH_EXE } else { Join-Path $env:LOCALAPPDATA 'Microsoft\WindowsApps\pwsh.exe' }
        & $hostPwsh -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $hostScript health
        $hostExit = $LASTEXITCODE
    } else {
        Write-Warning "缺少宿主机服务管理器：$hostScript（跳过四层校验）"
        $hostExit = 0
    }
    if ($containerExit -ne 0 -or $hostExit -ne 0) { throw '健康矩阵存在失败项（CheckOnly，未启动任何服务）' }
    return
}

# 1) 制作台容器 + 渲染进程
$studioArgs = @{ AnimationLab = $AnimationLab; ProjectRoot = $ProjectRoot; TimeoutSec = $TimeoutSec }
if ($SkipContainers) { $studioArgs.SkipContainers = $true }
if ($WithVoice) { $studioArgs.WithVoice = $true }
& (Join-Path $PSScriptRoot 'studio\Start-Studio.ps1') @studioArgs
if ($LASTEXITCODE -ne 0) { throw '制作台或渲染进程启动失败' }

# 2) 配音容器预热：CosyVoice 首次/重启加载要数分钟且吃显存，等它就绪后再起本地模型，避免抢 GPU。
$ttsContainer = 'douyin-studio-studio-tts-1'
$ttsState = & docker inspect --format '{{.State.Status}}' $ttsContainer 2>$null
if ($LASTEXITCODE -eq 0 -and ($ttsState | Select-Object -First 1).Trim() -eq 'running') {
    $ttsDeadline = (Get-Date).AddSeconds([Math]::Max($TimeoutSec, 300))
    do {
        & docker exec douyin-studio-studio-1 node -e "fetch('http://studio-tts:5000/health',{signal:AbortSignal.timeout(4000)}).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" *> $null
        if ($LASTEXITCODE -eq 0) { break }
        Start-Sleep -Seconds 5
    } while ((Get-Date) -lt $ttsDeadline)
    if ($LASTEXITCODE -eq 0) { Write-Output '配音容器就绪：http://studio-tts:5000/health' }
    else { Write-Warning '配音容器尚未就绪（首次加载可能需要联网下载 WeText 模型）；继续启动其它服务，voice 阶段会失败并保留失败状态。' }
} else {
    Write-Warning '配音容器未运行：本轮不启动 voice profile，配音阶段不可用。'
}

# 3) 本地模型 18080：导演 Agent 的 OpenAI 兼容执行器依赖它；已在跑则跳过。
if (-not $SkipModel) {
    if (-not (Test-Url 'http://127.0.0.1:18080/v1/models').ok) {
        if (Test-Port 18080) {
            Write-Output '端口 18080 已有进程监听，等待其加载完成（可能是另一组正在启动的实例）。'
            Wait-Url 'http://127.0.0.1:18080/v1/models' 180 '本地模型'
        } else {
            $server = Join-Path $AnimationLab 'tools\llama.cpp\bin\llama-server.exe'
            $model = Join-Path $AnimationLab 'models\Qwen_Qwen3-4B-Instruct-2507-Q4_K_M.gguf'
            if (!(Test-Path -LiteralPath $server)) { throw "缺少本地模型服务：$server" }
            if (!(Test-Path -LiteralPath $model)) { throw "缺少本地模型权重：$model" }
            Start-Background 'model' $server @('-m', $model, '--alias', 'qwen3-4b-instruct', '-c', '24576',
                '--host', '127.0.0.1', '--port', '18080', '--jinja', '-ngl', '99',
                '--cache-type-k', 'q8_0', '--cache-type-v', 'q8_0', '--no-ui', '-t', '8') `
                $AnimationLab (Join-Path $runtime 'model')
            Wait-Url 'http://127.0.0.1:18080/v1/models' 180 '本地模型'
        }
    } else { Write-Output '本地模型已在运行：http://127.0.0.1:18080/v1' }
}

# 4) 导演 Agent 17861
if (-not $SkipDirector) {
    if (-not (Test-Url 'http://127.0.0.1:17861/healthz').ok) {
        if (Test-Port 17861) {
            Wait-Url 'http://127.0.0.1:17861/healthz' 60 '导演 Agent'
        } else {
            $directorRoot = Join-Path $AnimationLab 'director-agent'
            $serverJs = Join-Path $directorRoot 'dist\server.js'
            if (!(Test-Path -LiteralPath $serverJs)) { throw "缺少导演 Agent 构建产物：$serverJs（先在 director-agent 执行 npm run build）" }
            $keyFile = Join-Path $runtime 'director.key'
            if (Test-Path -LiteralPath $keyFile) { $env:DIRECTOR_API_TOKEN = (Get-Content -LiteralPath $keyFile -Raw).Trim() }
            Start-Background 'director' (Get-Command node.exe -ErrorAction Stop).Source @('dist/server.js') $directorRoot (Join-Path $runtime 'director')
            Wait-Url 'http://127.0.0.1:17861/healthz' 60 '导演 Agent'
            # Agent 首次运行会生成 config/local-keys.json；等它就绪后回写运行时密钥，保证工作台用同一令牌。
            $local = Join-Path $directorRoot 'config\local-keys.json'
            for ($i = 0; $i -lt 10; $i++) {
                if (Test-Path -LiteralPath $local) {
                    $apiKey = (Get-Content -LiteralPath $local -Raw | ConvertFrom-Json).apiKey
                    $currentKey = ''
                    if (Test-Path -LiteralPath $keyFile) { $currentKey = (Get-Content -LiteralPath $keyFile -Raw).Trim() }
                    if ($apiKey -and $apiKey -ne $currentKey) {
                        Set-Content -LiteralPath $keyFile -Value $apiKey -Encoding utf8NoBOM -NoNewline
                        Write-Output '已同步 .studio-runtime/director.key'
                    }
                    break
                }
                Start-Sleep -Seconds 1
            }
        }
    } else { Write-Output '导演 Agent 已在运行：http://127.0.0.1:17861' }
}

# 5) ops 调度适配器 8788（n8n 的恢复工作流与计划 claim 都指向这里）
& (Join-Path $PSScriptRoot '06_n8n调度\启动调度适配器.ps1') -ProjectRoot $ProjectRoot -TimeoutSec $TimeoutSec
if ($LASTEXITCODE -ne 0) { throw '调度适配器启动失败' }

# 6) 分层健康矩阵（进程端口 / 容器网络 / 容器状态）
$healthArgs = @('--project', $ProjectRoot)
if ($WithVoice) { $healthArgs += '--require-tts' }
& node $healthScript @healthArgs
$exit = $LASTEXITCODE

Write-Output ''
Write-Output '端口与数据归属：'
Write-Output '  8787 studio 工作台（容器 douyin-studio-studio-1，数据 .studio-runtime\studio.sqlite、jobs、video\videos）'
Write-Output '  18767 渲染进程（宿主 node studio/renderer.mjs，产物 .studio-runtime\renders）'
Write-Output '  17861 导演 Agent（宿主 E:\AnimationLab\director-agent，数据其 data\ 与 workspace\）'
Write-Output '  18080 本地模型（宿主 llama-server，权重 E:\AnimationLab\models）'
Write-Output '  8788 ops 调度（宿主 node 06_n8n调度\orchestrator\server.mjs，数据 06_n8n调度\data\ops.sqlite + -wal）'
Write-Output '  8101/8102/8110/5000 素材/视频/竖屏/配音（容器网内，宿主机仅 8101、8102 映射）'
Write-Output '  5678 n8n（共用容器；本轮不改配置、不重启）'
if ($exit -ne 0) { throw '健康矩阵存在失败项，见上方 FAIL 行' }
