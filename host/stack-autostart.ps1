param(
    [string]$Root = 'E:\抖音流水线',
    [int]$MaxAttempts = 6,
    [int]$RetryDelaySeconds = 15,
    [string]$LogDir,
    [switch]$DryRun
)
# R1：登录自启唯一入口的薄封装。只调用 stack.ps1 up，不启动任何服务、不维护第二套服务清单。
# 触发条件由 Windows 计划任务提供（登录 + 延迟），本脚本只负责：单实例互斥、Docker 未就绪的受限重试、日志。
$ErrorActionPreference = 'Stop'
if (-not $LogDir) {
    $LogDir = Join-Path $env:LOCALAPPDATA 'DouyinStudio\logs'
}
try { $null = New-Item -ItemType Directory -Force -Path $LogDir } catch { $LogDir = $env:TEMP }

function Write-Log([string]$Message) {
    $line = '{0} {1}' -f (Get-Date -Format 'o'), $Message
    try { Add-Content -LiteralPath (Join-Path $LogDir 'autostart.log') -Value $line -Encoding UTF8 } catch { }
    Write-Output $line
}

function Test-DockerReady {
    try {
        $docker = Get-Command docker.exe -ErrorAction SilentlyContinue
        if (-not $docker) { return $false }
        & $docker.Source info --format '{{.ServerVersion}}' *> $null
        return ($LASTEXITCODE -eq 0)
    } catch { return $false }
}

$stack = Join-Path $Root 'stack.ps1'
$marker = '.worktrees'
if ($Root -match [regex]::Escape($marker)) {
    Write-Log "REFUSED root-is-worktree：$Root 是临时工作树，登录自启不得指向临时代码"
    exit 4
}
if (-not (Test-Path -LiteralPath $stack -PathType Leaf)) {
    Write-Log "BLOCKED official-root-not-switched：$Root 缺少 stack.ps1（正式生产根尚未切到统一启动器）"
    exit 3
}
function Resolve-StablePwsh {
    $candidates = @(
        (Join-Path $env:LOCALAPPDATA 'Microsoft\WindowsApps\pwsh.exe'),
        (Join-Path $env:ProgramFiles 'PowerShell\7\pwsh.exe')
    )
    foreach ($candidate in $candidates) {
        if (Test-Path -LiteralPath $candidate -PathType Leaf) { return $candidate }
    }
    return (Get-Command pwsh.exe -ErrorAction Stop).Source
}
$pwsh = Resolve-StablePwsh

if ($DryRun) {
    Write-Log ("DRY-RUN root={0} stack={1} docker_ready={2} attempts={3} delay={4}s log={5}" -f $Root, $stack, (Test-DockerReady), $MaxAttempts, $RetryDelaySeconds, $LogDir)
    exit 0
}

# 单实例：计划任务重复触发、用户手动同时执行都只会有一个启动流程。
$mutex = [System.Threading.Mutex]::new($false, 'Local\DouyinStudioStackAutostart')
$acquired = $false
try {
    $acquired = $mutex.WaitOne(0)
} catch [System.Threading.AbandonedMutexException] {
    $acquired = $true
}
if (-not $acquired) {
    Write-Log 'SKIP duplicate-start：已有另一个登录自启流程持有互斥锁'
    exit 0
}

try {
    for ($attempt = 1; $attempt -le $MaxAttempts; $attempt++) {
        if (-not (Test-DockerReady)) {
            Write-Log ("WAIT docker-not-ready attempt={0}/{1} sleep={2}s" -f $attempt, $MaxAttempts, $RetryDelaySeconds)
            if ($attempt -lt $MaxAttempts) { Start-Sleep -Seconds $RetryDelaySeconds }
            continue
        }
        Write-Log ("UP attempt={0}/{1} via stack.ps1" -f $attempt, $MaxAttempts)
        try {
            & $pwsh -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $stack up 2>&1 | ForEach-Object { Write-Log ("[stack] " + $_) }
            $exit = $LASTEXITCODE
        } catch {
            Write-Log ("ERROR stack.ps1 up：{0}" -f $_.Exception.Message)
            $exit = 1
        }
        if ($exit -eq 0) {
            Write-Log 'OK stack-up-complete'
            exit 0
        }
        Write-Log ("FAIL stack-up exit={0} attempt={1}/{2}" -f $exit, $attempt, $MaxAttempts)
        if ($attempt -lt $MaxAttempts) { Start-Sleep -Seconds $RetryDelaySeconds }
    }
    Write-Log 'FAIL stack-up-retry-exhausted'
    exit 1
} finally {
    try { $mutex.ReleaseMutex() } catch { }
    $mutex.Dispose()
}
