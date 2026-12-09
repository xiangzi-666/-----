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
    [int]$WaitSeconds = 15
)
# 以脱离当前控制台/进程树的方式启动宿主常驻进程（WMI Win32_Process）。
# 用途：Start-Stack / Start-Renderer / 启动调度适配器。普通终端直接 Start-Process 时，
# 关闭窗口或自动化会话回收进程树会带走子进程；WMI 启动的进程挂到 WmiPrvSE 下，不随调用方退出。
$ErrorActionPreference = 'Stop'
if (-not $LauncherDirectory) {
    $runtimeLike = Split-Path -Parent $PidFile
    $LauncherDirectory = Join-Path $runtimeLike 'launchers'
}
$null = New-Item -ItemType Directory -Force -Path $LauncherDirectory
$null = New-Item -ItemType Directory -Force -Path (Split-Path -Parent $PidFile)

function Quote([string]$Value) { return "'" + $Value.Replace("'", "''") + "'" }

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
[System.IO.File]::WriteAllText($launcher, ($lines -join "`r`n"), [System.Text.UTF8Encoding]::new($false))

$launcherExe = Get-Command pwsh.exe -ErrorAction SilentlyContinue
if (-not $launcherExe) { $launcherExe = Get-Command powershell.exe -ErrorAction Stop }
$commandLine = '"' + $launcherExe.Source + '" -NoProfile -NonInteractive -File "' + $launcher + '"'
$result = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $commandLine }
if ($result.ReturnValue -ne 0) { throw "WMI 进程创建失败（$Name，ReturnValue=$($result.ReturnValue)）" }

$deadline = (Get-Date).AddSeconds($WaitSeconds)
do {
    Start-Sleep -Milliseconds 300
    if (Test-Path -LiteralPath $PidFile) {
        $pidValue = 0
        try { $pidValue = [int](Get-Content -LiteralPath $PidFile -Raw).Trim() } catch { $pidValue = 0 }
        if ($pidValue -gt 0) {
            $process = Get-Process -Id $pidValue -ErrorAction SilentlyContinue
            if ($process) { Write-Output $pidValue; return }
        }
    }
} while ((Get-Date) -lt $deadline)
throw "启动后 $WaitSeconds 秒内未取得进程 PID（$Name）。启动脚本：$launcher"
