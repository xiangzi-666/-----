param(
    [Parameter(Mandatory)][string]$Name,
    [Parameter(Mandatory)][string]$FilePath,
    [string[]]$Arguments = @(),
    [Parameter(Mandatory)][string]$WorkingDirectory,
    [hashtable]$Environment = @{},
    [Parameter(Mandatory)][string]$Stdout,
    [Parameter(Mandatory)][string]$Stderr,
    [Parameter(Mandatory)][string]$PidFile,
    [string]$LauncherDirectory,
    [int]$WaitSeconds = 15,
    [string]$PowerShellPath
)
# 以脱离当前控制台/进程树的方式启动宿主常驻进程（WMI Win32_Process）。
# 用途：Start-Stack / Start-Renderer / 启动调度适配器 / host\HostServices.ps1。
# 普通终端直接 Start-Process 时，关闭窗口或自动化会话回收进程树会带走子进程；
# WMI 启动的进程挂到 WmiPrvSE 下，不随调用方退出。
#
# 2026-12-09 修复（计划外重启复盘）：
#   1) WMI 不能直接激活 MSIX 版 powershell 的「应用执行别名」（ReturnValue=8），
#      改为 cmd.exe 包装后由 WMI 拉起，已验证 ReturnValue=0；不再出现 WMI 8。
#   2) PID 文件只存整数会与外部「Get-Process 存在即存活」的判定一起造成 PID 复用误判，
#      因此额外写同名 .pid.json 指纹（PID + 映像名 + 进程创建时间 + 命令行），供健康检查核对。
$ErrorActionPreference = 'Stop'
if (-not $LauncherDirectory) {
    $runtimeLike = Split-Path -Parent $PidFile
    $LauncherDirectory = Join-Path $runtimeLike 'launchers'
}
$null = New-Item -ItemType Directory -Force -Path $LauncherDirectory
$null = New-Item -ItemType Directory -Force -Path (Split-Path -Parent $PidFile)

function Quote([string]$Value) { return "'" + $Value.Replace("'", "''") + "'" }

function ConvertTo-ProcessStartTime($Value) {
    # Get-CimInstance 在 PowerShell 7 下已把 CreationDate 转成 DateTime；旧版/CIM 原始值才是 DMTF 字符串。
    if ($null -eq $Value) { return $null }
    if ($Value -is [datetime]) { return $Value }
    try { return [Management.ManagementDateTimeConverter]::ToDateTime([string]$Value) } catch { return $null }
}

function Resolve-HostPowerShell([string]$Explicit) {
    if ($Explicit -and (Test-Path -LiteralPath $Explicit)) { return $Explicit }
    if ($env:HOST_PWSH_EXE -and (Test-Path -LiteralPath $env:HOST_PWSH_EXE)) { return $env:HOST_PWSH_EXE }
    # MSIX 应用执行别名：交给 cmd.exe 解析（WMI 直启会 ReturnValue=8），路径稳定，不受调用方 PATH 影响。
    $alias = Join-Path $env:LOCALAPPDATA 'Microsoft\WindowsApps\pwsh.exe'
    if (Test-Path -LiteralPath $alias) { return $alias }
    $command = Get-Command pwsh.exe -ErrorAction SilentlyContinue
    if ($command) { return $command.Source }
    throw '找不到 PowerShell 7（pwsh.exe）：请安装 Microsoft.PowerShell 或通过 -PowerShellPath 指定。'
}

$lines = @('$ErrorActionPreference = ''Stop''')
foreach ($key in $Environment.Keys) {
    $lines += ('$env:' + $key + ' = ' + (Quote ([string]$Environment[$key])))
}
$lines += ('Set-Location -LiteralPath ' + (Quote $WorkingDirectory))
$argList = if ($Arguments.Count -gt 0) { '@(' + (($Arguments | ForEach-Object { Quote ([string]$_) }) -join ', ') + ')' } else { '@()' }
$lines += ('$p = Start-Process -FilePath ' + (Quote $FilePath) + ' -ArgumentList ' + $argList + ' -WorkingDirectory ' + (Quote $WorkingDirectory) +
    ' -WindowStyle Hidden -PassThru -RedirectStandardOutput ' + (Quote $Stdout) + ' -RedirectStandardError ' + (Quote $Stderr))
$lines += ('Set-Content -LiteralPath ' + (Quote $PidFile) + ' -Value $p.Id')
$lines += 'Start-Sleep -Milliseconds 200'
$launcher = Join-Path $LauncherDirectory ($Name + '.ps1')
Set-Content -LiteralPath $launcher -Value ($lines -join "`r`n") -Encoding utf8NoBOM

$pwsh = Resolve-HostPowerShell $PowerShellPath
# cmd.exe /c ""<pwsh>" -NoProfile ... -File "<launcher>""：外层双引号供 cmd 解析带空格路径。
$inner = '""' + $pwsh + '" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $launcher + '""'
$commandLine = 'cmd.exe /c ' + $inner
# 旧 PID 记录不能当作本次启动的证据：重启后旧 PID 可能被 conhost.exe 等复用，
# 若保留旧文件，轮询会把它误读成本次启动的进程（历史 renderer.pid=27764 就是这样误判的）。
foreach ($stalePath in @($PidFile, ($PidFile + '.json'))) {
    if (Test-Path -LiteralPath $stalePath) { Remove-Item -LiteralPath $stalePath -Force }
}
$result = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $commandLine }
if ($result.ReturnValue -ne 0) {
    throw "WMI 进程创建失败（$Name，ReturnValue=$($result.ReturnValue)）。启动命令：$commandLine"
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
                    $argumentMatches = $commandLineActual.Contains([string]$Arguments[0])
                }
                if ($imageMatches -and $argumentMatches) {
                    $fingerprint = [ordered]@{
                        name         = $Name
                        pid          = $pidValue
                        image        = $process.Name
                        created_at   = if (ConvertTo-ProcessStartTime $process.CreationDate) { (ConvertTo-ProcessStartTime $process.CreationDate).ToString('o') } else { $null }
                        command_line = $commandLineActual
                        launcher     = $launcher
                        recorded_at  = (Get-Date).ToString('o')
                        recorded_by  = 'Start-Daemon.ps1'
                    }
                    Set-Content -LiteralPath ($PidFile + '.json') -Value ($fingerprint | ConvertTo-Json -Depth 4) -Encoding utf8NoBOM
                    Write-Output $pidValue
                    return
                }
                $lastMismatch = "PID $pidValue 映像=$($process.Name) 命令行=$($commandLineActual)"
            }
        }
    }
} while ((Get-Date) -lt $deadline)
throw "启动后 $WaitSeconds 秒内未取得匹配的进程 PID（$Name）。启动脚本：$launcher；命令：$commandLine；最后观察：$lastMismatch"
