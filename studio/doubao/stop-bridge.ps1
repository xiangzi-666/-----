# 豆包 CLI 宿主桥接：停止脚本（Sprint-4）
#
# 只结束 start-bridge.ps1 记录的那一个 PID，并校验命令行里确实包含 bridge.mjs，
# 避免误杀同端口的其他进程。
[CmdletBinding()]
param(
    [int]$Port = 8793,
    [string]$RuntimeDir = ''
)

$ErrorActionPreference = 'Stop'
$CodeRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
if (-not $RuntimeDir) { $RuntimeDir = Join-Path $CodeRoot '.studio-runtime' }
$pidFile = Join-Path ([System.IO.Path]::GetFullPath($RuntimeDir)) 'doubao-bridge.pid'

$targets = @()
if (Test-Path -LiteralPath $pidFile) {
    $recorded = (Get-Content -LiteralPath $pidFile -Raw).Trim()
    if ($recorded -match '^\d+$') { $targets += [int]$recorded }
}
$listener = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
if ($listener) { $targets += [int]$listener.OwningProcess }
$targets = $targets | Select-Object -Unique

if (-not $targets) {
    Write-Output '没有找到运行中的豆包桥接进程'
    if (Test-Path -LiteralPath $pidFile) { Remove-Item -LiteralPath $pidFile -Force }
    exit 0
}

foreach ($procId in $targets) {
    $process = Get-Process -Id $procId -ErrorAction SilentlyContinue
    if (-not $process) { continue }
    $commandLine = (Get-CimInstance Win32_Process -Filter "ProcessId=$procId" -ErrorAction SilentlyContinue).CommandLine
    if ($commandLine -and $commandLine -notmatch 'doubao[\\/]bridge\.mjs') {
        Write-Warning "PID $procId 不是豆包桥接（$commandLine），跳过结束"
        continue
    }
    Stop-Process -Id $procId -Force
    Write-Output "已停止豆包桥接 PID $procId"
}
if (Test-Path -LiteralPath $pidFile) { Remove-Item -LiteralPath $pidFile -Force }

