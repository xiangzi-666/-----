param(
    [Parameter(Mandatory)][string]$BackupXml,
    [string]$TaskName = 'DouyinStudio-HostServices'
)
# R1 回滚：把计划任务恢复为迁移前导出的 XML（登录触发器、延迟、动作一并恢复）。
$ErrorActionPreference = 'Stop'
if (-not (Test-Path -LiteralPath $BackupXml -PathType Leaf)) { throw "备份 XML 不存在：$BackupXml" }
& schtasks.exe /create /tn $TaskName /xml $BackupXml /f
if ($LASTEXITCODE -ne 0) { throw "恢复计划任务失败：$TaskName" }
$task = Get-ScheduledTask -TaskName $TaskName
Write-Output ("ROLLED-BACK {0} -> {1}" -f $TaskName, (($task.Actions | Select-Object -First 1).Execute))
