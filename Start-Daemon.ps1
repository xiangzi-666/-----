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
$launcher = Join-Path $LauncherDirectory ($Name + '.ps1')
$launcherErr = Join-Path $LauncherDirectory ($Name + '.launcher.err.log')
# launcher 自身没有可观测输出，失败时静默等待超时；这里把异常落盘，便于定位。
$lines = @(
    '$ErrorActionPreference = ''Stop'''
    ('$__launcherErrorLog = ' + (Quote $launcherErr))
    'try {'
) + $body + @(
    '} catch {'
    '  ($_ | Out-String) | Out-File -LiteralPath $__launcherErrorLog -Encoding utf8 -Append'
    '  exit 1'
    '}'
)
# 必须带 BOM：Windows PowerShell 5.1 会把无 BOM 的 UTF-8 脚本按 ANSI 解码，
# 导致中文路径（E:\抖音流水线\...）乱码并让 Set-Location 失败。
[System.IO.File]::WriteAllText($launcher, ($lines -join "`r`n"), [System.Text.UTF8Encoding]::new($true))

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
$commandLine = '"' + $launcherExe + '" -NoProfile -NonInteractive -File "' + $launcher + '"'
$result = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $commandLine }
if ($result.ReturnValue -ne 0) {
    throw "WMI 进程创建失败（$Name，ReturnValue=$($result.ReturnValue)，shell=$launcherExe）"
}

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
