param([string]$StudioContainer = 'douyin-studio-studio-1', [string]$N8nContainer = 'n8n', [string]$AnimationLab = 'E:/AnimationLab')
$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$backupRoot = Join-Path $project '.studio-runtime/backups'
$stamp = 'studio-' + (Get-Date -Format 'yyyyMMdd-HHmmssfff')
$destination = Join-Path $backupRoot $stamp
$remote = "/tmp/$stamp"
function Invoke-Docker {
    & docker @args
    if ($LASTEXITCODE -ne 0) { throw 'Docker 备份操作失败' }
}
$null = New-Item -ItemType Directory -Force -Path $backupRoot
Invoke-Docker exec $StudioContainer node /app/backup.mjs studio /runtime "/runtime/backups/$stamp"
Invoke-Docker exec $N8nContainer mkdir -m 700 $remote
Invoke-Docker cp (Join-Path $PSScriptRoot 'backup.mjs') "${N8nContainer}:$remote/backup.mjs"
Invoke-Docker exec $N8nContainer node "$remote/backup.mjs" sqlite '/home/node/.n8n/database.sqlite' "$remote/database.sqlite"
Invoke-Docker cp "${N8nContainer}:$remote/database.sqlite" (Join-Path $destination 'n8n.sqlite')
Invoke-Docker cp "${N8nContainer}:/home/node/.n8n/config" (Join-Path $destination 'n8n-config')
$assetBackup = Join-Path $destination 'production-assets'
$null = New-Item -ItemType Directory -Path $assetBackup
Copy-Item -LiteralPath (Join-Path $AnimationLab 'assets/descriptors') -Destination $assetBackup -Recurse
Copy-Item -LiteralPath (Join-Path $AnimationLab 'projects/godot-asset-lab/assets/delivered') -Destination $assetBackup -Recurse
& node (Join-Path $PSScriptRoot 'backup.mjs') verify (Join-Path $destination 'studio.sqlite')
if ($LASTEXITCODE -ne 0) { throw '制作台恢复副本检查失败' }
& node (Join-Path $PSScriptRoot 'backup.mjs') verify (Join-Path $destination 'n8n.sqlite')
if ($LASTEXITCODE -ne 0) { throw 'n8n 恢复副本检查失败' }
Write-Output "校验通过：$destination"
