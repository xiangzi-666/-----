param(
    [Parameter(Mandatory)][string]$Name,
    [Parameter(Mandatory)][string]$FilePath,
    [string[]]$Arguments = @(),
    [Parameter(Mandatory)][string]$WorkingDirectory,
    [hashtable]$Environment = @{},
    [hashtable]$EnvironmentRefs = @{},
    [Parameter(Mandatory)][string]$Stdout,
    [Parameter(Mandatory)][string]$Stderr,
    [Parameter(Mandatory)][string]$PidFile,
    [string]$LauncherDirectory,
    [int]$WaitSeconds = 15
)
# 以脱离当前控制台/进程树的方式启动宿主常驻进程（WMI Win32_Process）。
# 用途：Start-Stack / Start-Renderer / 启动调度适配器。普通终端直接 Start-Process 时，
# 关闭窗口或自动化会话回收进程树会带走子进程；WMI 启动的进程挂到 WmiPrvSE 下，不随调用方退出。
#
# 环境变量分两类：
#   -Environment      普通值，直接写进 launcher（如 RUNNER_PORT、ANIMATION_LAB）。
#   -EnvironmentRefs  密钥引用，launcher 只写 <envfile:path#KEY> / <keyfile:path>，
#                     真实值由 launcher 在启动瞬间读取，绝不落盘、不进命令行与日志。
$ErrorActionPreference = 'Stop'
if (-not $LauncherDirectory) {
    $runtimeLike = Split-Path -Parent $PidFile
    $LauncherDirectory = Join-Path $runtimeLike 'launchers'
}
$null = New-Item -ItemType Directory -Force -Path $LauncherDirectory
$null = New-Item -ItemType Directory -Force -Path (Split-Path -Parent $PidFile)

function Quote([string]$Value) { return "'" + $Value.Replace("'", "''") + "'" }

function ConvertTo-ProcessStartTime($Value) {
    # Get-CimInstance 在 PowerShell 7 下已把 CreationDate 转成 DateTime；原始 CIM 值才是 DMTF 字符串。
    if ($null -eq $Value) { return $null }
    if ($Value -is [datetime]) { return $Value }
    try { return [Management.ManagementDateTimeConverter]::ToDateTime([string]$Value) } catch { return $null }
}

$launcher = Join-Path $LauncherDirectory ($Name + '.ps1')
$launcherErr = Join-Path $LauncherDirectory ($Name + '.launcher.err.log')

# 密钥类环境变量（REVIEW_RUNNER_TOKEN / DIRECTOR_API_TOKEN）不写进 launcher。
# launcher 只保存「配置文件引用」，真实值在进程启动瞬间由 Read-EnvRef 从原始配置读取，
# 因此 launcher 文件、命令行与日志里都不会出现明文密钥。
$readEnvRef = @'
$ErrorActionPreference = 'Stop'
function Read-EnvRef([string]$Spec) {
  if ($Spec.StartsWith('envfile:')) {
    $rest = $Spec.Substring(8)
    $hash = $rest.LastIndexOf('#')
    if ($hash -lt 1) { throw ('envfile 引用缺少 #KEY：' + $Spec) }
    $path = $rest.Substring(0, $hash)
    $key = $rest.Substring($hash + 1)
    $pattern = '^\s*' + [regex]::Escape($key) + '\s*=(.*)$'
    $line = Get-Content -LiteralPath $path -Encoding UTF8 -ErrorAction Stop | Where-Object { $_ -match $pattern } | Select-Object -First 1
    if (-not $line) { throw ('配置缺少键 ' + $key + '：' + $path) }
    $value = ($line -replace ('^\s*' + [regex]::Escape($key) + '\s*=\s*'), '').Trim()
    if ($value.Length -ge 2) {
      $first = $value[0]
      $last = $value[$value.Length - 1]
      if (($first -eq [char]34 -and $last -eq [char]34) -or ($first -eq [char]39 -and $last -eq [char]39)) {
        $value = $value.Substring(1, $value.Length - 2)
      }
    }
    return $value
  }
  if ($Spec.StartsWith('keyfile:')) {
    return (Get-Content -LiteralPath $Spec.Substring(8) -Raw -Encoding UTF8 -ErrorAction Stop).Trim()
  }
  throw ('未知环境引用：' + $Spec)
}
'@

$refLines = @()
foreach ($key in $EnvironmentRefs.Keys) {
    $spec = [string]$EnvironmentRefs[$key]
    $refLines += ('$__value = Read-EnvRef ' + (Quote $spec))
    $refLines += ('if (-not $__value) { throw ' + (Quote ('环境变量 ' + $key + ' 为空：检查 ' + $spec)) + ' }')
    $refLines += ('$env:' + $key + ' = $__value')
    $refLines += 'Remove-Variable -Name __value -ErrorAction SilentlyContinue'
}

$body = @()
foreach ($key in $Environment.Keys) {
    $body += ('$env:' + $key + ' = ' + (Quote ([string]$Environment[$key])))
}
$body += ('Set-Location -LiteralPath ' + (Quote $WorkingDirectory))
$argList = if ($Arguments.Count -gt 0) { '@(' + (($Arguments | ForEach-Object { Quote ([string]$_) }) -join ', ') + ')' } else { '@()' }
$body += ('$p = Start-Process -FilePath ' + (Quote $FilePath) + ' -ArgumentList ' + $argList + ' -WorkingDirectory ' + (Quote $WorkingDirectory) +
    ' -WindowStyle Hidden -PassThru -RedirectStandardOutput ' + (Quote $Stdout) + ' -RedirectStandardError ' + (Quote $Stderr))
$body += ('Set-Content -LiteralPath ' + (Quote $PidFile) + ' -Value $p.Id')
$body += 'Start-Sleep -Milliseconds 200'
# launcher 自身没有可观测输出，失败时静默等待超时；这里把异常落盘，便于定位。
$lines = @(
    '$ErrorActionPreference = ''Stop'''
    ('$__launcherErrorLog = ' + (Quote $launcherErr))
    $readEnvRef
    'try {'
) + $refLines + $body + @(
    '} catch {'
    '  ($_ | Out-String) | Out-File -LiteralPath $__launcherErrorLog -Encoding utf8 -Append'
    '  exit 1'
    '}'
)
# 必须带 BOM：Windows PowerShell 5.1 会把无 BOM 的 UTF-8 脚本按 ANSI 解码，
# 导致中文路径（E:\抖音流水线\...）乱码并让 Set-Location 失败。
[System.IO.File]::WriteAllText($launcher, ($lines -join "`r`n"), [System.Text.UTF8Encoding]::new($true))

# 写盘后自检：launcher 里不允许出现任何被引用密钥的真实值。
# 只做包含判断，不打印值；命中即失败，避免把明文留到磁盘。
function Read-RefValue([string]$Spec) {
    if ($Spec.StartsWith('envfile:')) {
        $rest = $Spec.Substring(8)
        $hash = $rest.LastIndexOf('#')
        if ($hash -lt 1) { return '' }
        $path = $rest.Substring(0, $hash)
        $key = $rest.Substring($hash + 1)
        $pattern = '^\s*' + [regex]::Escape($key) + '\s*=(.*)$'
        $line = Get-Content -LiteralPath $path -Encoding UTF8 | Where-Object { $_ -match $pattern } | Select-Object -First 1
        if (-not $line) { return '' }
        $value = ($line -replace ('^\s*' + [regex]::Escape($key) + '\s*=\s*'), '').Trim()
        if ($value.Length -ge 2) {
            $first = $value[0]; $last = $value[$value.Length - 1]
            if (($first -eq [char]34 -and $last -eq [char]34) -or ($first -eq [char]39 -and $last -eq [char]39)) {
                $value = $value.Substring(1, $value.Length - 2)
            }
        }
        return $value
    }
    if ($Spec.StartsWith('keyfile:')) {
        return (Get-Content -LiteralPath $Spec.Substring(8) -Raw -Encoding UTF8).Trim()
    }
    return ''
}

foreach ($key in $EnvironmentRefs.Keys) {
    $spec = [string]$EnvironmentRefs[$key]
    $secret = ''
    try { $secret = Read-RefValue $spec } catch { $secret = '' }
    if ($secret -and $secret.Length -ge 6) {
        $content = [System.IO.File]::ReadAllText($launcher, [System.Text.Encoding]::UTF8)
        if ($content.Contains($secret)) {
            Remove-Item -LiteralPath $launcher -Force -ErrorAction SilentlyContinue
            throw "launcher 含明文密钥（$key）：已删除 $launcher，请检查启动器实现"
        }
    }
}


function Resolve-LauncherExe {
    # WMI Win32_Process.Create 无法执行 App Execution Alias（WindowsApps 下 0 字节占位符），
    # 只会返回 ReturnValue=8；必须挑选真实可执行文件，否则宿主进程永远起不来。
    $candidates = New-Object System.Collections.Generic.List[string]
    foreach ($name in @('pwsh.exe', 'powershell.exe')) {
        foreach ($cmd in @(Get-Command $name -All -ErrorAction SilentlyContinue)) {
            if ($cmd.Source) { $candidates.Add([string]$cmd.Source) }
        }
    }
    $candidates.Add('C:\Program Files\PowerShell\7\pwsh.exe')
    $candidates.Add((Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'))
    foreach ($candidate in $candidates) {
        if (-not $candidate) { continue }
        try {
            if (-not (Test-Path -LiteralPath $candidate -PathType Leaf)) { continue }
            $item = Get-Item -LiteralPath $candidate -Force
            if ($item.Length -le 0) { continue }
            return $item.FullName
        } catch { }
    }
    return $null
}

$launcherExe = Resolve-LauncherExe
if (-not $launcherExe) { throw '找不到可用于 WMI 启动的真实 shell 可执行文件（App Execution Alias 不能被 WMI Create 执行）' }
# 旧 PID 记录不能当作本次启动的证据：重启后旧 PID 可能被其他进程复用。
# 先删除同名 pid 与指纹，避免轮询立刻把历史进程误读成本次启动。
foreach ($stalePath in @($PidFile, ($PidFile + '.json'))) {
    if (Test-Path -LiteralPath $stalePath) { Remove-Item -LiteralPath $stalePath -Force }
}
$commandLine = '"' + $launcherExe + '" -NoProfile -NonInteractive -File "' + $launcher + '"'
$result = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $commandLine }
if ($result.ReturnValue -ne 0) {
    throw "WMI 进程创建失败（$Name，ReturnValue=$($result.ReturnValue)，shell=$launcherExe）"
}

$deadline = (Get-Date).AddSeconds($WaitSeconds)
$lastMismatch = ''
do {
    Start-Sleep -Milliseconds 300
    if (Test-Path -LiteralPath $PidFile) {
        $pidValue = 0
        try { $pidValue = [int](Get-Content -LiteralPath $PidFile -Raw).Trim() } catch { $pidValue = 0 }
        if ($pidValue -gt 0) {
            $process = Get-CimInstance Win32_Process -Filter "ProcessId=$pidValue" -ErrorAction SilentlyContinue
            if ($process) {
                $expectedImage = Split-Path -Leaf $FilePath
                $commandLineActual = [string]$process.CommandLine
                $imageMatches = ($process.Name -eq $expectedImage)
                $argumentMatches = $true
                if ($Arguments.Count -gt 0 -and [string]$Arguments[0]) {
                    $needle = ([string]$Arguments[0]).Replace('\', '/')
                    $actual = $commandLineActual.Replace('\', '/')
                    $argumentMatches = $actual.Contains($needle)
                }
                if ($imageMatches -and $argumentMatches) {
                    # PID + 映像 + 创建时间 + 命令行四元指纹：供 stack.ps1 / HostServices 做 PID 复用校验。
                    $startedAt = ConvertTo-ProcessStartTime $process.CreationDate
                    $fingerprint = [ordered]@{
                        name         = $Name
                        pid          = $pidValue
                        image        = $process.Name
                        created_at   = if ($startedAt) { $startedAt.ToString('o') } else { $null }
                        command_line = $commandLineActual
                        launcher     = $launcher
                        recorded_at  = (Get-Date).ToString('o')
                        recorded_by  = 'Start-Daemon.ps1'
                    }
                    Set-Content -LiteralPath ($PidFile + '.json') -Value ($fingerprint | ConvertTo-Json -Depth 4) -Encoding utf8NoBOM
                    Write-Output $pidValue
                    return
                }
                $lastMismatch = "PID $pidValue 映像=$($process.Name) 命令行=$commandLineActual"
            }
        }
    }
} while ((Get-Date) -lt $deadline)
throw "启动后 $WaitSeconds 秒内未取得匹配的进程 PID（$Name）。启动脚本：$launcher；最后观察：$lastMismatch"
