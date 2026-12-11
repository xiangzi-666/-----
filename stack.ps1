param(
    [Parameter(Position = 0)][string]$Command,
    [Parameter(ValueFromRemainingArguments = $true)][string[]]$Rest
)

# 唯一整栈入口。code_root 是本脚本所在工作树；runtime_root 永远来自 stack/ports.json 的正式项目根。
$ErrorActionPreference = 'Stop'
$CodeRoot = $PSScriptRoot
# 测试钩子：仅在受控负向测试中使用（见 stack/test/）。生产运行不设置这两个环境变量。
$PortsPath = if ($env:STACK_TEST_PORTS_FILE) { $env:STACK_TEST_PORTS_FILE } else { Join-Path $CodeRoot 'stack\ports.json' }
$DockerExe = if ($env:STACK_TEST_DOCKER) { $env:STACK_TEST_DOCKER } else { 'docker' }
$VersionsPath = Join-Path $CodeRoot 'stack\versions.json'
$StartupTable = Get-Content -LiteralPath $PortsPath -Raw -Encoding UTF8 | ConvertFrom-Json
$RuntimeRoot = $StartupTable.runtime_root
$RuntimeDir = $StartupTable.runtime_dir
$ComposeFile = $StartupTable.official_compose_file
$AnimationLab = $StartupTable.animation_lab_root
$NodeExe = 'C:\Program Files\nodejs\node.exe'
if (Test-Path -LiteralPath $VersionsPath) {
    $Versions = Get-Content -LiteralPath $VersionsPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($Versions.host_node -and $Versions.host_node.path -and (Test-Path -LiteralPath $Versions.host_node.path)) {
        $NodeExe = $Versions.host_node.path
    }
}

$flags = @{}
$positionals = @()
for ($i = 0; $i -lt $Rest.Count; $i++) {
    $token = $Rest[$i]
    if ($token -match '^--([^=]+)=(.*)$') { $flags[$Matches[1]] = $Matches[2]; continue }
    if ($token.StartsWith('-')) {
        $key = $token.TrimStart('-')
        if ($key -in @('only', 'profile', 'out', 'target')) {
            if ($i + 1 -ge $Rest.Count) { throw "缺少参数值：$token" }
            $i++
            $flags[$key] = $Rest[$i]
        } else {
            $flags[$key] = $true
        }
    } else {
        $positionals += $token
    }
}

function Write-Json($Object) {
    $Object | ConvertTo-Json -Depth 12
}

function Get-PowerShellExe {
    $pwsh = Get-Command pwsh.exe -ErrorAction SilentlyContinue
    if ($pwsh) { return $pwsh.Source }
    $powershell = Get-Command powershell.exe -ErrorAction Stop
    return $powershell.Source
}

function Invoke-PsScript([string]$Script, [string[]]$ScriptArgs) {
    $ps = Get-PowerShellExe
    $all = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $Script) + $ScriptArgs
    & $ps @all
    if ($LASTEXITCODE -ne 0) { throw "脚本失败：$Script（exit $LASTEXITCODE）" }
}

function Get-EnvValue([string]$File, [string]$Key) {
    if (-not (Test-Path -LiteralPath $File)) { return $null }
    $pattern = '^\s*' + [regex]::Escape($Key) + '\s*=\s*(.*)$'
    foreach ($line in (Get-Content -LiteralPath $File)) {
        if ($line -match $pattern) {
            $value = $Matches[1].Trim()
            if ($value.Length -ge 2) {
                $first = $value.Substring(0, 1)
                $last = $value.Substring($value.Length - 1, 1)
                $doubleQuote = [char]34
                $singleQuote = [char]39
                if (($first -eq $doubleQuote -and $last -eq $doubleQuote) -or ($first -eq $singleQuote -and $last -eq $singleQuote)) {
                    $value = $value.Substring(1, $value.Length - 2)
                }
            }
            return $value
        }
    }
    return $null
}

function Test-Port([int]$Port) {
    try {
        $client = [System.Net.Sockets.TcpClient]::new()
        $client.Connect('127.0.0.1', $Port)
        $client.Close()
        return $true
    } catch { return $false }
}

function Get-PidFromFile([string]$PidFile) {
    if (-not (Test-Path -LiteralPath $PidFile)) { return $null }
    try {
        $value = [int](Get-Content -LiteralPath $PidFile -Raw).Trim()
        if ($value -gt 0) { return $value }
    } catch { }
    return $null
}

function ConvertTo-ComparableIdentityText([string]$Text) {
    if (-not $Text) { return '' }
    return ($Text -replace '/', '\').ToLowerInvariant()
}

function Test-PortOwnedBy([int]$Port, [int]$ProcessId) {
    try {
        foreach ($connection in @(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)) {
            if ($connection.OwningProcess -eq $ProcessId) { return $true }
        }
    } catch { }
    try {
        foreach ($row in @(& netstat.exe -ano -p TCP 2>$null | Select-String -Pattern 'LISTENING')) {
            $parts = ($row.ToString().Trim() -split '\s+')
            if ($parts.Count -lt 5) { continue }
            if ($parts[1] -notmatch ':(\d+)$') { continue }
            if ([int]$Matches[1] -ne $Port) { continue }
            if ([int]$parts[4] -eq $ProcessId) { return $true }
        }
    } catch { }
    return $false
}

function Get-ProcessStartTime($Process) {
    if (-not $Process) { return $null }
    $value = $Process.CreationDate
    if ($null -eq $value) { return $null }
    if ($value -is [datetime]) { return $value }
    try { return [Management.ManagementDateTimeConverter]::ToDateTime([string]$value) } catch { return $null }
}

function Read-PidFingerprint([string]$PidFile) {
    if (-not $PidFile) { return $null }
    $sidecar = $PidFile + '.json'
    if (-not (Test-Path -LiteralPath $sidecar)) { return $null }
    try { return (Get-Content -LiteralPath $sidecar -Raw -Encoding UTF8 | ConvertFrom-Json) } catch { return $null }
}

function Test-PidIdentity([int]$ProcessId, [object]$Definition) {
    $process = Get-CimInstance Win32_Process -Filter "ProcessId=$ProcessId" -ErrorAction SilentlyContinue
    if (-not $process) { return [pscustomobject]@{ ok = $false; reason = 'process-missing'; fingerprint = 'absent' } }
    # PID 复用防护：优先用启动器落盘的进程创建时间指纹；老记录没有 sidecar 时退回命令行匹配。
    $fingerprint = Read-PidFingerprint ([string]$Definition.pid_file)
    if ($fingerprint) {
        if ($fingerprint.pid -and [int]$fingerprint.pid -ne $ProcessId) {
            return [pscustomobject]@{ ok = $false; reason = 'pid-reuse:pid-mismatch'; fingerprint = 'mismatch' }
        }
        if ($fingerprint.created_at) {
            $recorded = $null
            try { $recorded = [datetime]::Parse([string]$fingerprint.created_at) } catch { $recorded = $null }
            $actual = Get-ProcessStartTime $process
            if (-not $recorded -or -not $actual -or [Math]::Abs(($actual - $recorded).TotalSeconds) -gt 5) {
                return [pscustomobject]@{ ok = $false; reason = 'pid-reuse:start-time'; fingerprint = 'mismatch' }
            }
        }
    } else {
        $fingerprintStatus = 'absent'
    }
    $fingerprintStatus = if ($fingerprint) { 'matched' } else { 'absent' }
    $line = [string]$process.CommandLine
    $lineCmp = ConvertTo-ComparableIdentityText $line
    $exeCmp = ConvertTo-ComparableIdentityText ([string]$process.ExecutablePath)
    $workCmp = ConvertTo-ComparableIdentityText ([string]$Definition.working_directory)
    $port = if ($Definition.port) { [int]$Definition.port } else { 0 }
    foreach ($needle in $Definition.identity_contains) {
        $needleCmp = ConvertTo-ComparableIdentityText ([string]$needle)
        if (-not $needleCmp) { continue }
        if ($lineCmp.Contains($needleCmp)) { continue }
        # 工作目录形态的标记无法出现在命令行里（服务以相对参数启动），
        # 此时改用「该 PID 确实持有配置端口」作为等价的所有权校验。
        if ($workCmp -and $needleCmp -eq $workCmp -and $port -gt 0 -and (Test-PortOwnedBy $port $ProcessId)) { continue }
        return [pscustomobject]@{ ok = $false; reason = "identity-mismatch:$needle"; fingerprint = $fingerprintStatus }
    }
    if ($Definition.executable) {
        $exeNeedle = ConvertTo-ComparableIdentityText ([string]$Definition.executable)
        if ($exeNeedle -and -not ($lineCmp.Contains($exeNeedle) -or $exeCmp.Contains($exeNeedle))) {
            return [pscustomobject]@{ ok = $false; reason = 'identity-mismatch:executable'; fingerprint = $fingerprintStatus }
        }
    }
    return [pscustomobject]@{ ok = $true; reason = 'ok'; command_line = $line; fingerprint = $fingerprintStatus }
}

function Stop-ManagedProcess([string]$Name) {
    $definition = $StartupTable.services.$Name
    $result = [ordered]@{
        name = $Name; action = 'skipped'; ok = $true; reason = ''; pid = $null
        port = if ($definition -and $definition.port) { [int]$definition.port } else { $null }
    }
    if (-not $definition -or $definition.managed -ne $true -or $definition.kind -ne 'host-process') {
        $result.reason = 'not-managed'
        $script:LastStopResult = [pscustomobject]$result
        return
    }
    $pidValue = Get-PidFromFile $definition.pid_file
    if (-not $pidValue) {
        $result.action = 'no-pid'
        $result.reason = 'pid-file-missing'
        Write-Output "$Name 无 PID 文件，跳过"
        $script:LastStopResult = [pscustomobject]$result
        return
    }
    $result.pid = $pidValue
    $identity = Test-PidIdentity $pidValue $definition
    if (-not $identity.ok) {
        if ($identity.reason -eq 'process-missing') {
            $result.action = 'already-stopped'
            $result.reason = 'process-missing'
            Write-Output "$Name 进程已不存在（PID $pidValue），视为已停止"
            $script:LastStopResult = [pscustomobject]$result
            return
        }
        $result.action = 'stale'
        $result.ok = $false
        $result.reason = $identity.reason
        Write-Warning "$Name PID $pidValue 身份不匹配（$($identity.reason)），标记为 stale，不结束进程"
        $script:LastStopResult = [pscustomobject]$result
        return
    }
    try {
        Stop-Process -Id $pidValue -Force -ErrorAction Stop
    } catch {
        $result.action = 'kill-failed'
        $result.ok = $false
        $result.reason = $_.Exception.Message
        Write-Warning "$Name 停止失败（PID $pidValue）：$($_.Exception.Message)"
        $script:LastStopResult = [pscustomobject]$result
        return
    }
    $deadline = (Get-Date).AddSeconds(8)
    while ((Get-Date) -lt $deadline) {
        if (-not (Get-Process -Id $pidValue -ErrorAction SilentlyContinue)) { break }
        Start-Sleep -Milliseconds 200
    }
    if (Get-Process -Id $pidValue -ErrorAction SilentlyContinue) {
        $result.action = 'kill-timeout'
        $result.ok = $false
        $result.reason = 'process-still-alive'
        Write-Warning "$Name 在 8 秒内未退出（PID $pidValue）"
        $script:LastStopResult = [pscustomobject]$result
        return
    }
    $result.action = 'stopped'
    Write-Output "$Name 已停止（PID $pidValue，身份校验通过）"
    $script:LastStopResult = [pscustomobject]$result
    return
}

function Get-RunningJobs {
    # 生产任务保护：down/restart 前先查 studio 的未结束任务，避免无提示中断正在跑的作品。
    $ids = @()
    try {
        $resp = Invoke-RestMethod -Uri 'http://127.0.0.1:8787/api/jobs' -Headers @{ 'x-studio-request' = '1' } -TimeoutSec 8 -ErrorAction Stop
        foreach ($job in @($resp)) {
            if ([string]$job.status -in @('queued', 'running')) { $ids += [string]$job.id }
        }
    } catch { return @() }
    return $ids
}

function Invoke-Down {
    $includeExternal = $flags.ContainsKey('include-external')
    $force = $flags.ContainsKey('force')
    $failures = New-Object System.Collections.Generic.List[string]
    $reportedPorts = @{}

    $running = Get-RunningJobs
    if ($running.Count -gt 0 -and -not $force) {
        Write-Warning "存在 $($running.Count) 个未结束的 studio 任务（$($running -join ',')）：已拒绝停止。确认后使用 down --force"
        Write-Output 'down 未完成：被未结束任务阻止'
        exit 1
    }
    if ($running.Count -gt 0) {
        Write-Warning "down --force：仍有 $($running.Count) 个未结束任务（$($running -join ',')），按参数强制停止"
    }

    $stopped = @()
    foreach ($name in @($StartupTable.down_order)) {
        $definition = $StartupTable.services.$name
        if ($definition -and $definition.kind -eq 'host-process' -and $definition.managed -eq $true) {
            Stop-ManagedProcess $name
            $record = $script:LastStopResult
            $stopped += $record
            if ($record.action -eq 'stale') {
                if ($record.port -and (Test-Port ([int]$record.port))) {
                    $failures.Add("$name PID 身份不匹配（$($record.reason)）且端口 $($record.port) 仍被占用")
                    $reportedPorts[[string]$record.port] = $true
                }
            } elseif (-not $record.ok -and $record.action -notin @('already-stopped', 'no-pid')) {
                $failures.Add("$name 停止失败：$($record.action) $($record.reason)")
            }
        }
    }

    $composeServices = @('studio', 'studio-video', 'studio-portrait')
    if ($flags.ContainsKey('profile') -and $flags['profile'] -eq 'voice') { $composeServices += 'studio-tts' }
    Push-Location -LiteralPath $RuntimeRoot
    try {
        & $DockerExe compose -f $ComposeFile stop @composeServices
        if ($LASTEXITCODE -ne 0) { $failures.Add("docker compose stop 返回非零退出码（exit $LASTEXITCODE）") }
    } catch {
        $failures.Add("docker compose stop 执行失败：$($_.Exception.Message)")
    } finally { Pop-Location }

    if ($includeExternal) {
        foreach ($name in @('n8n', 'asset-service', 'pg')) {
            $definition = $StartupTable.services.$name
            if (-not ($definition -and $definition.container)) { continue }
            & $DockerExe stop $definition.container 2>$null | Out-Null
            $stopCode = $LASTEXITCODE
            $state = (& $DockerExe inspect --format '{{.State.Status}}' $definition.container 2>$null | Select-Object -First 1)
            $stateText = ([string]$state).Trim()
            if ($stopCode -ne 0 -or $stateText -ne 'exited') {
                $failures.Add("外部依赖 $name 停止失败（exit $stopCode, state=$stateText）")
            } else {
                Write-Output "外部依赖已停止：$name"
            }
        }
    }

    # 停止后核对真实状态：受管容器不得 running，受管宿主端口不得仍在监听。
    foreach ($name in $composeServices) {
        $definition = $StartupTable.services.$name
        if (-not $definition.container) { continue }
        $state = (& $DockerExe inspect --format '{{.State.Status}}' $definition.container 2>$null | Select-Object -First 1)
        if (([string]$state).Trim() -eq 'running') { $failures.Add("容器 $name（$($definition.container)）仍为 running") }
    }
    foreach ($record in $stopped) {
        if (-not $record.port) { continue }
        if ($reportedPorts.ContainsKey([string]$record.port)) { continue }
        if (Test-Port ([int]$record.port)) {
            $failures.Add("$($record.name) 端口 $($record.port) 停止后仍在监听")
            $reportedPorts[[string]$record.port] = $true
        }
    }

    if ($failures.Count -gt 0) {
        foreach ($failure in $failures) { Write-Warning $failure }
        Write-Output 'down 未完成：存在失败项'
        exit 1
    }
    Write-Output 'down 完成；外部未列入 --include-external 的服务保持原状态。'
}

function Start-HostProcess([string]$Name, [hashtable]$ExtraEnvironment = @{}) {
    $definition = $StartupTable.services.$Name
    $port = [int]$definition.port
    if ((Test-Port $port)) { Write-Output "$Name 端口 $port 已监听，跳过启动"; return }

    $envMap = @{}
    $envRefs = @{}
    foreach ($key in $ExtraEnvironment.Keys) { $envMap[$key] = $ExtraEnvironment[$key] }
    if ($Name -eq 'review-runner-8791') {
        $envFile = Join-Path $RuntimeRoot 'studio\.env'
        if (-not (Test-Path -LiteralPath $envFile)) { throw '缺少官方 studio/.env，无法登记 review-runner 令牌引用' }
        if (-not (Get-EnvValue $envFile 'REVIEW_RUNNER_TOKEN')) { throw 'studio/.env 缺少 REVIEW_RUNNER_TOKEN；只检查存在性，不打印值' }
        # 只传引用：launcher 在启动瞬间从 studio/.env 读取真实值，launcher 文件内无明文。
        $envRefs['REVIEW_RUNNER_TOKEN'] = 'envfile:' + $envFile + '#REVIEW_RUNNER_TOKEN'
        foreach ($item in $definition.environment.PSObject.Properties) {
            if ($item.Name -eq 'REVIEW_RUNNER_TOKEN') { continue }
            $value = [string]$item.Value
            if ($value.StartsWith('from:')) { continue }
            $envMap[$item.Name] = $value
        }
    }
    if ($Name -eq 'director') {
        $keyFile = Join-Path $RuntimeDir 'director.key'
        if (Test-Path -LiteralPath $keyFile) { $envRefs['DIRECTOR_API_TOKEN'] = 'keyfile:' + $keyFile }
    }

    $filePath = $NodeExe
    $arguments = @($definition.arguments)
    if ($definition.executable) { $filePath = $definition.executable }
    $daemon = Join-Path $CodeRoot 'Start-Daemon.ps1'
    $startedPid = 0
    # 启动器是同进程 .ps1 调用，不能用 $LASTEXITCODE 判定成败：
    # 脚本成功并不会把 $LASTEXITCODE 置 0（未跑过外部命令时它是 $null，$null -ne 0 为真）。
    try {
        if ($envMap.Count -gt 0 -or $envRefs.Count -gt 0) {
            $startedPid = [int](& $daemon -Name $Name -FilePath $filePath -Arguments $arguments `
                -WorkingDirectory $definition.working_directory -Environment $envMap -EnvironmentRefs $envRefs `
                -Stdout $definition.stdout -Stderr $definition.stderr -PidFile $definition.pid_file `
                -LauncherDirectory (Join-Path $RuntimeDir 'launchers'))
        } else {
            $startedPid = [int](& $daemon -Name $Name -FilePath $filePath -Arguments $arguments `
                -WorkingDirectory $definition.working_directory `
                -Stdout $definition.stdout -Stderr $definition.stderr -PidFile $definition.pid_file `
                -LauncherDirectory (Join-Path $RuntimeDir 'launchers'))
        }
    } catch {
        throw "$Name 后台启动失败：$($_.Exception.Message)"
    }
    if ($startedPid -le 0) { throw "$Name 后台启动失败：未取得有效 PID" }
    Write-Output "$Name 已启动 PID $startedPid"
}

function Invoke-Up {
    $only = @()
    if ($flags.ContainsKey('only')) { $only = $flags['only'] -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ } }
    $order = @($StartupTable.up_order)
    if ($only.Count) { $order = @($order | Where-Object { $only -contains $_ }) }
    $voice = $flags.ContainsKey('profile') -and $flags['profile'] -eq 'voice'

    # BEGIN UP PATH
    if ($order -contains 'studio-video' -or $order -contains 'studio' -or $order -contains 'studio-renderer') {
        $studioArgs = @('-ProjectRoot', $RuntimeRoot, '-AnimationLab', $AnimationLab, '-TimeoutSec', '120')
        if ($flags.ContainsKey('skip-containers')) { $studioArgs += '-SkipContainers' }
        if ($voice) { $studioArgs += '-WithVoice' }
        if ($flags.ContainsKey('force-recreate')) { $studioArgs += '-ForceRecreate' }
        Invoke-PsScript (Join-Path $CodeRoot 'studio\Start-Studio.ps1') $studioArgs
    }

    if ($order -contains 'review-runner-8791' -and -not $flags.ContainsKey('skip-runner')) {
        Start-HostProcess 'review-runner-8791'
    }
    if ($order -contains 'model' -and -not $flags.ContainsKey('skip-model')) {
        Start-HostProcess 'model'
    }
    if ($order -contains 'director' -and -not $flags.ContainsKey('skip-director')) {
        Start-HostProcess 'director'
    }
    if ($order -contains 'ops') {
        $opsArgs = @('-ProjectRoot', $RuntimeRoot, '-TimeoutSec', '60')
        Invoke-PsScript (Join-Path $CodeRoot '06_n8n调度\启动调度适配器.ps1') $opsArgs
    }
    # END UP PATH

    $healthScript = Join-Path $CodeRoot '06_n8n调度\verify\stack-health.mjs'
    $healthArgs = @($healthScript, '--project', $CodeRoot)
    if ($voice) { $healthArgs += '--require-tts' }
    & $NodeExe @healthArgs
    if ($LASTEXITCODE -ne 0) { throw '健康矩阵存在失败项' }
}

function Invoke-Restart {
    $target = if ($positionals.Count) { $positionals[0] } elseif ($flags.ContainsKey('target')) { $flags['target'] } else { throw 'restart 需要指定组件名' }
    if (-not $StartupTable.services.PSObject.Properties.Name.Contains($target)) { throw "未知组件：$target" }
    $definition = $StartupTable.services.$target
    $force = $flags.ContainsKey('force')

    $running = Get-RunningJobs
    if ($running.Count -gt 0 -and -not $force) {
        throw "存在 $($running.Count) 个未结束任务（$($running -join ',')）：已拒绝 restart $target。确认后使用 restart $target --force"
    }

    if ($definition.kind -eq 'host-process') {
        $record = Stop-ManagedProcess $target
        if ($record.action -in @('stale', 'kill-failed', 'kill-timeout')) {
            throw "restart $target 失败：停止阶段 $($record.action)（$($record.reason)）"
        }
        if ($record.port -and (Test-Port ([int]$record.port))) {
            throw "restart $target 失败：停止后端口 $($record.port) 仍被占用"
        }
        $orderBackup = $StartupTable.up_order
        $StartupTable.up_order = @($target)
        try { Invoke-Up } finally { $StartupTable.up_order = $orderBackup }
        return
    }

    Push-Location -LiteralPath $RuntimeRoot
    try {
        & $DockerExe compose -f $ComposeFile restart $definition.compose_service
        if ($LASTEXITCODE -ne 0) { throw "compose restart $($definition.compose_service) 返回非零（exit $LASTEXITCODE）" }
    } finally { Pop-Location }
    $state = (& $DockerExe inspect --format '{{.State.Status}}' $definition.container 2>$null | Select-Object -First 1)
    $stateText = ([string]$state).Trim()
    if ($stateText -ne 'running') { throw "restart $target 后容器状态为 $stateText，不是 running" }
    Write-Output "restart $target 完成（容器 running）"
}

function Invoke-Status {
    $items = @()
    foreach ($entry in $StartupTable.services.PSObject.Properties) {
        $name = $entry.Name
        $definition = $entry.Value
        $item = [ordered]@{ name = $name; managed = $definition.managed; kind = $definition.kind; group = $definition.group }
        if ($definition.host_port) { $item['port'] = $definition.host_port }
        elseif ($definition.port) { $item['port'] = $definition.port }
        elseif ($definition.internal_port) { $item['port'] = $definition.internal_port }
        if ($definition.container) {
            $state = $null
            $oldPreference = $ErrorActionPreference
            try {
                $ErrorActionPreference = 'SilentlyContinue'
                $state = & $DockerExe inspect --format '{{.State.Status}}' $definition.container 2>$null
            } catch { $state = $null } finally { $ErrorActionPreference = $oldPreference }
            $item['state'] = if ($state) { ($state | Select-Object -First 1).Trim() } else { 'unavailable' }
        } elseif ($definition.kind -eq 'host-process') {
            $pidValue = Get-PidFromFile $definition.pid_file
            $item['pid'] = $pidValue
            if ($pidValue) {
                $identity = Test-PidIdentity $pidValue $definition
                $item['identity'] = if ($identity.ok) { 'ok' } else { $identity.reason }
            } else { $item['identity'] = 'no-pid' }
            $item['port_listening'] = if ($item.port) { Test-Port ([int]$item.port) } else { $null }
        }
        $items += [pscustomobject]$item
    }
    if ($flags.ContainsKey('json')) { Write-Json ([ordered]@{ runtime_root = $RuntimeRoot; services = $items }) }
    else { $items | Format-Table -AutoSize | Out-String -Width 200 }
}

function Invoke-Doctor {
    $checks = @()
    $planScripts = @(
        @{ name = 'task-plan'; path = 'docs\architecture-recovery\verify\validate-tasks.mjs'; args = @('--json') },
        @{ name = 'task-plan-strict'; path = 'docs\architecture-recovery\verify\validate-tasks.mjs'; args = @('--json', '--strict-docs') }
    )
    if ($flags.ContainsKey('plan')) {
        $scripts = $planScripts
    } else {
        $scripts = @(
            @{ name = 'startup-table'; path = '06_n8n调度\verify\verify-startup-table.mjs'; args = @('--json') }
        ) + $planScripts + @(
            @{ name = 'health'; path = '06_n8n调度\verify\stack-health.mjs'; args = @('--json', '--project', $CodeRoot) },
            @{ name = 'versions'; path = '06_n8n调度\verify\stack-versions.mjs'; args = @('--json') },
            @{ name = 'workflow-export'; path = '06_n8n调度\verify\verify-workflow-export.mjs'; args = @('--json') }
        )
        if ($flags.ContainsKey('webhook')) {
            $scripts += @{ name = 'w4-webhook'; path = '06_n8n调度\verify\verify-w4.mjs'; args = @() }
        }
    }
    foreach ($check in $scripts) {
        $full = Join-Path $CodeRoot $check.path
        if (-not (Test-Path -LiteralPath $full)) {
            $checks += [pscustomobject]@{ name = $check.name; ok = $false; detail = 'script-missing'; output = '' }
            continue
        }
        $output = & $NodeExe $full @($check.args) 2>&1 | Out-String
        $checks += [pscustomobject]@{ name = $check.name; ok = ($LASTEXITCODE -eq 0); detail = "exit=$LASTEXITCODE"; output = $output.Trim() }
    }
    $ok = ($checks | Where-Object { -not $_.ok }).Count -eq 0
    if ($flags.ContainsKey('json')) {
        Write-Json ([ordered]@{ ok = $ok; checks = $checks })
    } else {
        foreach ($check in $checks) { Write-Output ("{0} {1}: {2}" -f $(if ($check.ok) { 'PASS' } else { 'FAIL' }), $check.name, $check.detail) }
    }
    if (-not $ok) { exit 1 }
}

function Invoke-Logs {
    $target = if ($positionals.Count) { $positionals[0] } elseif ($flags.ContainsKey('target')) { $flags['target'] } else { throw 'logs 需要指定组件名' }
    if (-not $StartupTable.services.PSObject.Properties.Name.Contains($target)) { throw "未知组件：$target" }
    $definition = $StartupTable.services.$target
    $files = @()
    if ($definition.stdout) { $files += $definition.stdout }
    if ($definition.stderr) { $files += $definition.stderr }
    if ($definition.kind -eq 'compose-container') {
        Push-Location -LiteralPath $RuntimeRoot
        try { & $DockerExe compose -f $ComposeFile logs --tail 100 $definition.compose_service; return } finally { Pop-Location }
    }
    foreach ($file in $files) {
        if (-not (Test-Path -LiteralPath $file)) { Write-Warning "日志不存在：$file"; continue }
        if ($flags.ContainsKey('f')) { Get-Content -LiteralPath $file -Wait -Tail 20 }
        else { Get-Content -LiteralPath $file -Tail 20 }
    }
}

function Invoke-Ports {
    $rows = @()
    foreach ($entry in $StartupTable.services.PSObject.Properties) {
        $definition = $entry.Value
        $port = if ($definition.host_port) { $definition.host_port } elseif ($definition.port) { $definition.port } elseif ($definition.internal_port) { $definition.internal_port } else { $null }
        if ($null -eq $port) { continue }
        $owner = ''
        if ($flags.ContainsKey('check')) {
            try {
                $connection = Get-NetTCPConnection -LocalPort ([int]$port) -State Listen -ErrorAction Stop | Select-Object -First 1
                if ($connection) {
                    $proc = Get-Process -Id $connection.OwningProcess -ErrorAction SilentlyContinue
                    $owner = $proc.ProcessName
                }
            } catch { $owner = '' }
        }
        $rows += [pscustomobject]@{ service = $entry.Name; port = $port; scope = $definition.group; managed = $definition.managed; owner = $owner }
    }
    if ($flags.ContainsKey('json')) { Write-Json ([ordered]@{ runtime_root = $RuntimeRoot; ports = $rows }) }
    else { $rows | Format-Table -AutoSize | Out-String -Width 200 }
}

function Invoke-Test {
    # 回归只测当前工作树；当前根下的 .worktrees 是其他任务，递归扫描会共享 runtime 互相污染。
    $nodeTests = @(Get-ChildItem -LiteralPath $CodeRoot -Recurse -File -Filter '*.test.mjs' -ErrorAction SilentlyContinue | Where-Object {
        $relative = $_.FullName.Substring($CodeRoot.Length)
        $relative -notmatch '^[\\/]\.(git|worktrees)[\\/]' -and $relative -notmatch '^[\\/]node_modules[\\/]'
    } | Select-Object -ExpandProperty FullName)
    $pythonTests = @(Get-ChildItem -LiteralPath $CodeRoot -Recurse -File -Filter 'test_*.py' -ErrorAction SilentlyContinue | Where-Object {
        $relative = $_.FullName.Substring($CodeRoot.Length)
        $relative -notmatch '^[\\/]\.(git|worktrees)[\\/]' -and $relative -notmatch '^[\\/](node_modules|site-packages)[\\/]'
    } | Select-Object -ExpandProperty FullName)
    & $NodeExe --test @nodeTests
    $nodeExit = $LASTEXITCODE
    $pythonExe = 'E:/AnimationLab/.venv-contracts/Scripts/python.exe'
    if (Test-Path -LiteralPath $VersionsPath) {
        $versionData = Get-Content -LiteralPath $VersionsPath -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($versionData.python -and $versionData.python.path) { $pythonExe = $versionData.python.path }
    }
    if ($pythonTests.Count -and (Test-Path -LiteralPath $pythonExe)) {
        Push-Location -LiteralPath (Join-Path $CodeRoot 'studio')
        try {
            & $pythonExe -m unittest -v test_portrait_geometry
            $pythonExit = $LASTEXITCODE
        } finally { Pop-Location }
    } else { $pythonExit = 0 }
    Write-Json ([ordered]@{ node_exit = $nodeExit; python_exit = $pythonExit; node_files = $nodeTests.Count; python_files = $pythonTests.Count })
    if ($nodeExit -ne 0 -or $pythonExit -ne 0) { exit 1 }
}

# 统一出口：任何阶段抛出异常都必须返回非零退出码，不允许"报错后仍 exit 0"。
try {
    switch ($Command.ToLowerInvariant()) {
        'up' { Invoke-Up }
        'down' { Invoke-Down }
        'restart' { Invoke-Restart }
        'status' { Invoke-Status }
        'doctor' { Invoke-Doctor }
        'logs' { Invoke-Logs }
        'ports' { Invoke-Ports }
        'test' { Invoke-Test }
        default {
            Write-Output '用法：stack.ps1 up|down|restart|status|doctor|logs|ports|test [选项]'
            exit 2
        }
    }
} catch {
    [Console]::Error.WriteLine(("stack.ps1 {0} 失败：{1}" -f $Command, $_.Exception.Message))
    exit 1
}


