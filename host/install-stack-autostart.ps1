param(
    [string]$Root = 'E:\抖音流水线',
    [string]$TaskName = 'DouyinStudio-HostServices',
    [switch]$Apply
)
# R1：把登录自启迁移到唯一入口 stack.ps1 up 的安装/回滚准备脚本。
# 默认 dry-run（只备份现有任务 XML 并打印方案）；-Apply 才修改计划任务。
# 安全闸门：正式生产根必须已经有 stack.ps1；禁止指向 .worktrees 临时工作树。
$ErrorActionPreference = 'Stop'

function Fail([string]$Code, [string]$Message) {
    Write-Output ("BLOCKED {0}：{1}" -f $Code, $Message)
    exit 3
}

if ($Root -match [regex]::Escape('.worktrees')) { Fail 'root-is-worktree' "$Root 是临时工作树，不能登记为登录自启目标" }
$stack = Join-Path $Root 'stack.ps1'
if (-not (Test-Path -LiteralPath $stack -PathType Leaf)) {
    Fail 'official-root-not-switched' "$Root 缺少 stack.ps1。先完成正式生产根切换（T1-1），再执行本迁移"
}
$wrapper = Join-Path $Root 'host\stack-autostart.ps1'
if (-not (Test-Path -LiteralPath $wrapper -PathType Leaf)) { Fail 'wrapper-missing' "$wrapper 不存在" }
function Resolve-StablePwsh {
    $candidates = @(
        (Join-Path $env:LOCALAPPDATA 'Microsoft\WindowsApps\pwsh.exe'),
        (Join-Path $env:ProgramFiles 'PowerShell\7\pwsh.exe')
    )
    foreach ($candidate in $candidates) {
        if (Test-Path -LiteralPath $candidate -PathType Leaf) { return $candidate }
    }
    $command = Get-Command pwsh.exe -ErrorAction Stop
    return $command.Source
}
$pwsh = Resolve-StablePwsh

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$backupDir = Join-Path $Root ('.studio-runtime\backups\autostart-' + $stamp)
$null = New-Item -ItemType Directory -Force -Path $backupDir
$backupXml = Join-Path $backupDir 'task.xml'
$xmlText = (& schtasks.exe /query /tn $TaskName /xml) -join "`r`n"
if ($LASTEXITCODE -ne 0 -or -not $xmlText) { Fail 'task-backup-failed' "无法导出计划任务 $TaskName" }
# schtasks XML 声明 encoding="UTF-16"，必须按 UTF-16LE 落盘；UTF-8 文本会被 schtasks 当成 UTF-16 读出乱码。
[System.IO.File]::WriteAllText($backupXml, $xmlText, [System.Text.Encoding]::Unicode)
$current = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if (-not $current) { Fail 'task-missing' "计划任务 $TaskName 不存在" }
$oldAutostart = Join-Path $Root 'host\Autostart.ps1'
if (Test-Path -LiteralPath $oldAutostart) { Copy-Item -LiteralPath $oldAutostart -Destination (Join-Path $backupDir 'Autostart.ps1') }
@{
    task_name = $TaskName
    backed_up_at = (Get-Date).ToString('o')
    root = $Root
    old_action = ($current.Actions | Select-Object -First 1 | ForEach-Object { $_.Execute + ' ' + $_.Arguments })
    old_trigger_delay = ($current.Triggers | Select-Object -First 1 | ForEach-Object { $_.Delay })
    stack = $stack
    wrapper = $wrapper
} | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $backupDir 'manifest.json') -Encoding utf8

$arguments = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "{0}" -Root "{1}"' -f $wrapper, $Root
Write-Output ("BACKUP {0}" -f $backupDir)
Write-Output ("PLAN action: {0} {1}" -f $pwsh, $arguments)
Write-Output 'PLAN trigger: 保留现有登录触发器与延迟（当前值见 manifest.json）'

if (-not $Apply) {
    Write-Output 'DRY-RUN：未修改计划任务。确认正式根已切换后，用 -Apply 执行迁移。'
    exit 0
}

$action = New-ScheduledTaskAction -Execute $pwsh -Argument $arguments -WorkingDirectory (Join-Path $Root 'host')
$triggers = $current.Triggers
try {
    Set-ScheduledTask -TaskName $TaskName -Action $action -Trigger $triggers | Out-Null
} catch {
    Write-Output ("APPLY-FAILED：{0}。可用 rollback-autostart.ps1 恢复 {1}" -f $_.Exception.Message, $backupXml)
    exit 1
}
$verified = Get-ScheduledTask -TaskName $TaskName
$verifiedAction = ($verified.Actions | Select-Object -First 1)
if ($verifiedAction.Execute -ne $pwsh -or $verifiedAction.Arguments -ne $arguments) {
    Write-Output "APPLY-VERIFY-FAILED：任务动作与预期不一致"
    exit 1
}
Write-Output 'APPLIED：登录自启已指向 stack-autostart.ps1（只调用 stack.ps1 up）'
Write-Output ("ROLLBACK：pwsh -File `"{0}\host\rollback-autostart.ps1`" -TaskName {1} -BackupXml `"{2}`"" -f $Root, $TaskName, $backupXml)
