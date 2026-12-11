param(
    [string]$WorkDir = 'E:\抖音流水线\.studio-runtime\test\p1-wave1-negative',
    [string]$OutFile
)
# stack.ps1 down / up 的负向测试。全部在受控临时目录 + docker 替身中执行，
# 不停止真实生产服务、不做真实故障注入、不接触真实 Docker。
$ErrorActionPreference = 'Stop'
$RepoRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$StackScript = Join-Path $RepoRoot 'stack.ps1'
$FakeDocker = Join-Path $PSScriptRoot 'fake-docker.cmd'
$PwshExe = (Get-Process -Id $PID).Path
$NodeExe = 'C:\Program Files\nodejs\node.exe'
$versionsPath = Join-Path $RepoRoot 'stack\versions.json'
if (Test-Path -LiteralPath $versionsPath) {
    $versions = Get-Content -LiteralPath $versionsPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($versions.host_node -and $versions.host_node.path -and (Test-Path -LiteralPath $versions.host_node.path)) { $NodeExe = $versions.host_node.path }
}
if (-not (Test-Path -LiteralPath $WorkDir)) { $null = New-Item -ItemType Directory -Force -Path $WorkDir }

$results = New-Object System.Collections.Generic.List[object]
function Add-Result([string]$Name, [bool]$Ok, [string]$Detail) {
    $results.Add([pscustomobject]@{ name = $Name; ok = $Ok; detail = $Detail })
    $label = if ($Ok) { 'PASS' } else { 'FAIL' }
    Write-Output ("{0} {1} :: {2}" -f $label, $Name, $Detail)
}

function New-FreePort {
    $listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Parse('127.0.0.1'), 0)
    $listener.Start()
    $port = ([System.Net.IPEndPoint]$listener.LocalEndpoint).Port
    $listener.Stop()
    return $port
}

function Write-TestPorts([string]$Dir, [int]$WatchPort, [int]$RunnerPort) {
    $services = [ordered]@{
        'studio' = [ordered]@{ kind = 'compose-container'; managed = $true; group = 'production'; container = 'douyin-studio-studio-1'; compose_service = 'studio'; host_port = 8787; health_layer = 'process'; health = 'http://127.0.0.1:8787/api/health' }
        'studio-video' = [ordered]@{ kind = 'compose-container'; managed = $true; group = 'production'; container = 'douyin-studio-studio-video-1'; compose_service = 'studio-video'; internal_port = 8102; host_port = 8102; host_bind = '127.0.0.1'; docker_port = '8102/tcp' }
        'studio-portrait' = [ordered]@{ kind = 'compose-container'; managed = $true; group = 'production-dependency'; container = 'douyin-studio-studio-portrait-1'; compose_service = 'studio-portrait'; internal_port = 8110 }
        'watch' = [ordered]@{ kind = 'host-process'; managed = $true; group = 'production'; port = $WatchPort; pid_file = (Join-Path $Dir 'watch.pid'); stdout = (Join-Path $Dir 'watch.out.log'); stderr = (Join-Path $Dir 'watch.err.log'); working_directory = $Dir; identity_contains = @('watch-target.mjs') }
        'review-runner-8791' = [ordered]@{ kind = 'host-process'; managed = $true; group = 'production'; port = $RunnerPort; pid_file = (Join-Path $Dir 'runner.pid'); stdout = (Join-Path $Dir 'runner.out.log'); stderr = (Join-Path $Dir 'runner.err.log'); working_directory = $Dir; identity_contains = @('studio/review/runner.mjs'); environment = [ordered]@{ REVIEW_RUNNER_TOKEN = 'from:E:/抖音流水线/studio/.env#REVIEW_RUNNER_TOKEN' } }
        'n8n' = [ordered]@{ kind = 'container'; managed = $false; group = 'external-dependency'; container = 'n8n'; host_port = 5678 }
        'asset-service' = [ordered]@{ kind = 'container'; managed = $false; group = 'external-dependency'; container = 'asset-service'; host_port = 8101 }
        'pg' = [ordered]@{ kind = 'container'; managed = $false; group = 'external-dependency'; container = 'pg-local' }
        'video-service' = [ordered]@{ kind = 'container'; managed = $false; group = 'legacy-external'; container = 'video-service'; host_port = 8102 }
        'studio-integ-20261209' = [ordered]@{ kind = 'container'; managed = $false; group = 'legacy-validation-instance'; container = 'studio-integ-20261209'; host_port = 8790 }
    }
    $ports = [ordered]@{
        schema = 'stack-ports/1'
        generated_at = (Get-Date -Format 'o')
        description = 'STACK_TEST_PORTS_FILE：负向测试专用，不是生产配置'
        runtime_root = $Dir
        runtime_dir = $Dir
        official_compose_file = (Join-Path $Dir 'compose.yaml')
        animation_lab_root = 'E:/AnimationLab'
        production_services = @('studio-video', 'studio', 'review-runner-8791')
        up_order = @('studio-video', 'studio', 'review-runner-8791')
        down_order = @('watch')
        profiles = [ordered]@{ voice = @('studio-tts') }
        services = $services
        forbidden_production_tokens = @('8790', 'studio-integ-20261209', 'video-service')
    }
    $json = $ports | ConvertTo-Json -Depth 10
    [System.IO.File]::WriteAllText((Join-Path $Dir 'ports.json'), $json, [System.Text.UTF8Encoding]::new($false))
    if (-not (Test-Path -LiteralPath (Join-Path $Dir 'compose.yaml'))) {
        [System.IO.File]::WriteAllText((Join-Path $Dir 'compose.yaml'), "name: test`nservices: {}`n")
    }
}

function Invoke-Stack([string]$Dir, [string[]]$Arguments, [hashtable]$FakeEnv) {
    $env:STACK_TEST_PORTS_FILE = Join-Path $Dir 'ports.json'
    $env:STACK_TEST_DOCKER = $FakeDocker
    $env:FAKE_DOCKER_LOG = Join-Path $Dir 'fake-docker.log'
    foreach ($key in $FakeEnv.Keys) { Set-Item -Path ("env:" + $key) -Value ([string]$FakeEnv[$key]) }
    $output = & $PwshExe -NoProfile -File $StackScript @Arguments 2>&1 | Out-String
    $code = $LASTEXITCODE
    foreach ($key in $FakeEnv.Keys) { Remove-Item -Path ("env:" + $key) -ErrorAction SilentlyContinue }
    Remove-Item -Path env:STACK_TEST_PORTS_FILE -ErrorAction SilentlyContinue
    Remove-Item -Path env:STACK_TEST_DOCKER -ErrorAction SilentlyContinue
    Remove-Item -Path env:FAKE_DOCKER_LOG -ErrorAction SilentlyContinue
    return [pscustomobject]@{ exit = $code; output = $output }
}

$listenPort = New-FreePort
$runnerPort = New-FreePort

# --- 场景 A：docker compose stop 返回非零 ---
$dirA = Join-Path $WorkDir 'A-docker-stop-nonzero'
$null = New-Item -ItemType Directory -Force -Path $dirA
Write-TestPorts $dirA $listenPort $runnerPort
$r = Invoke-Stack $dirA @('down') @{ FAKE_COMPOSE_STOP_EXIT = '1'; FAKE_STATE = 'exited' }
Add-Result 'down-docker-stop-nonzero' ($r.exit -ne 0 -and $r.output -match '非零退出码') "exit=$($r.exit)"

# --- 场景 B：PID 文件过期（进程不存在）且端口仍被占用 ---
$dirB = Join-Path $WorkDir 'B-stale-pid-port-busy'
$null = New-Item -ItemType Directory -Force -Path $dirB
Write-TestPorts $dirB $listenPort $runnerPort
[System.IO.File]::WriteAllText((Join-Path $dirB 'watch.pid'), '999999')
$listenerB = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Parse('127.0.0.1'), $listenPort)
$listenerB.Start()
try {
    $r = Invoke-Stack $dirB @('down') @{ FAKE_COMPOSE_STOP_EXIT = '0'; FAKE_STATE = 'exited' }
    Add-Result 'down-stale-pid-port-busy' ($r.exit -ne 0 -and $r.output -match '仍在监听') "exit=$($r.exit)"
} finally { $listenerB.Stop() }

# --- 场景 C：PID 指向错误进程（身份不匹配）且端口仍被占用 ---
$dirC = Join-Path $WorkDir 'C-wrong-pid-identity'
$null = New-Item -ItemType Directory -Force -Path $dirC
Write-TestPorts $dirC $listenPort $runnerPort
$dummy = Start-Process -FilePath $NodeExe -ArgumentList @('-e', 'setTimeout(function(){},600000)') -PassThru -WindowStyle Hidden
Start-Sleep -Milliseconds 800
[System.IO.File]::WriteAllText((Join-Path $dirC 'watch.pid'), [string]$dummy.Id)
$listenerC = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Parse('127.0.0.1'), $listenPort)
$listenerC.Start()
try {
    $r = Invoke-Stack $dirC @('down') @{ FAKE_COMPOSE_STOP_EXIT = '0'; FAKE_STATE = 'exited' }
    Add-Result 'down-wrong-pid-identity' ($r.exit -ne 0 -and $r.output -match '身份不匹配') "exit=$($r.exit)"
    Add-Result 'down-wrong-pid-no-kill' ([bool](Get-Process -Id $dummy.Id -ErrorAction SilentlyContinue)) '错误身份进程未被结束'
} finally {
    $listenerC.Stop()
    Stop-Process -Id $dummy.Id -Force -ErrorAction SilentlyContinue
}

# --- 场景 C2：命令行匹配但启动时间指纹不匹配（PID 复用）必须判 stale ---
$dirC2 = Join-Path $WorkDir 'C2-pid-reuse-fingerprint'
$null = New-Item -ItemType Directory -Force -Path $dirC2
Write-TestPorts $dirC2 $listenPort $runnerPort
# 让命令行包含 watch-target.mjs，模拟“同名同参数”的复用 PID；指纹写下 10 分钟前的创建时间。
$dummy2 = Start-Process -FilePath $NodeExe -ArgumentList @('-e', 'setTimeout(function(){},600000)', 'watch-target.mjs') -PassThru -WindowStyle Hidden
Start-Sleep -Milliseconds 800
[System.IO.File]::WriteAllText((Join-Path $dirC2 'watch.pid'), [string]$dummy2.Id)
$staleStart = (Get-Date).AddMinutes(-10).ToString('o')
$fingerprint = [ordered]@{ name = 'watch'; pid = $dummy2.Id; image = 'node.exe'; created_at = $staleStart; command_line = 'node -e ... watch-target.mjs'; recorded_at = (Get-Date).ToString('o'); recorded_by = 'test' }
[System.IO.File]::WriteAllText((Join-Path $dirC2 'watch.pid.json'), ($fingerprint | ConvertTo-Json -Depth 4), [System.Text.UTF8Encoding]::new($false))
$listenerC2 = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Parse('127.0.0.1'), $listenPort)
$listenerC2.Start()
try {
    $r = Invoke-Stack $dirC2 @('down') @{ FAKE_COMPOSE_STOP_EXIT = '0'; FAKE_STATE = 'exited' }
    Add-Result 'down-pid-reuse-fingerprint' ($r.exit -ne 0 -and $r.output -match 'pid-reuse:start-time') "exit=$($r.exit)"
    Add-Result 'down-pid-reuse-no-kill' ([bool](Get-Process -Id $dummy2.Id -ErrorAction SilentlyContinue)) '被复用 PID 未被结束'
} finally {
    $listenerC2.Stop()
    Stop-Process -Id $dummy2.Id -Force -ErrorAction SilentlyContinue
}

# --- 场景 D：无 PID 文件但目标端口仍被占用 ---
$dirD = Join-Path $WorkDir 'D-port-still-busy'
$null = New-Item -ItemType Directory -Force -Path $dirD
Write-TestPorts $dirD $listenPort $runnerPort
$listenerD = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Parse('127.0.0.1'), $listenPort)
$listenerD.Start()
try {
    $r = Invoke-Stack $dirD @('down') @{ FAKE_COMPOSE_STOP_EXIT = '0'; FAKE_STATE = 'exited' }
    Add-Result 'down-port-still-busy' ($r.exit -ne 0 -and $r.output -match '仍在监听') "exit=$($r.exit)"
} finally { $listenerD.Stop() }

# --- 场景 E：启动过程依赖失败（运行时缺少 REVIEW_RUNNER_TOKEN 配置）---
$dirE = Join-Path $WorkDir 'E-up-dependency-fail'
$null = New-Item -ItemType Directory -Force -Path $dirE
$null = New-Item -ItemType Directory -Force -Path (Join-Path $dirE 'studio')
Write-TestPorts $dirE $listenPort $runnerPort
[System.IO.File]::WriteAllText((Join-Path $dirE 'studio\.env'), "OTHER_KEY=1`n")
$r = Invoke-Stack $dirE @('up', '--only', 'review-runner-8791') @{ FAKE_STATE = 'exited' }
Add-Result 'up-dependency-fail' ($r.exit -ne 0 -and $r.output -match 'REVIEW_RUNNER_TOKEN') "exit=$($r.exit)"

# --- 场景 F：外部依赖停止失败不得输出"已停止" ---
$dirF = Join-Path $WorkDir 'F-external-stop-fail'
$null = New-Item -ItemType Directory -Force -Path $dirF
Write-TestPorts $dirF $listenPort $runnerPort
$r = Invoke-Stack $dirF @('down', '--include-external') @{ FAKE_STOP_EXIT = '0'; FAKE_STATE = 'exited'; FAKE_STATE_RUNNING_CONTAINERS = 'n8n,asset-service,pg-local' }
Add-Result 'down-external-stop-fail' ($r.exit -ne 0 -and $r.output -notmatch '外部依赖已停止') "exit=$($r.exit)"

# --- 场景 G：全部正常停止（正向对照）---
$dirG = Join-Path $WorkDir 'G-down-success'
$null = New-Item -ItemType Directory -Force -Path $dirG
Write-TestPorts $dirG $listenPort $runnerPort
$r = Invoke-Stack $dirG @('down') @{ FAKE_COMPOSE_STOP_EXIT = '0'; FAKE_STATE = 'exited' }
Add-Result 'down-success-control' ($r.exit -eq 0 -and $r.output -match 'down 完成') "exit=$($r.exit)"

# --- 场景 H：restart 目标容器失败必须非零 ---
$dirH = Join-Path $WorkDir 'H-restart-fail'
$null = New-Item -ItemType Directory -Force -Path $dirH
Write-TestPorts $dirH $listenPort $runnerPort
$r = Invoke-Stack $dirH @('restart', 'studio') @{ FAKE_COMPOSE_RESTART_EXIT = '1'; FAKE_STATE = 'exited' }
Add-Result 'restart-fail-nonzero' ($r.exit -ne 0) "exit=$($r.exit)"

$failed = @($results | Where-Object { -not $_.ok })
$summary = [ordered]@{
    at = (Get-Date -Format 'o')
    work_dir = $WorkDir
    total = $results.Count
    failed = $failed.Count
    results = $results
}
$json = $summary | ConvertTo-Json -Depth 6
if ($OutFile) {
    $dir = Split-Path -Parent $OutFile
    if ($dir -and -not (Test-Path -LiteralPath $dir)) { $null = New-Item -ItemType Directory -Force -Path $dir }
    [System.IO.File]::WriteAllText($OutFile, $json + "`n", [System.Text.UTF8Encoding]::new($false))
}
Write-Output ''
Write-Output ("负向测试合计 {0} 项，失败 {1} 项" -f $results.Count, $failed.Count)
if ($failed.Count -gt 0) { exit 1 }
