param([string]$AnimationLab = 'E:/AnimationLab')
$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$runtime = Join-Path $project '.studio-runtime'
$null = New-Item -ItemType Directory -Force -Path $runtime
$workerKey = Join-Path $runtime 'worker.key'
if (!(Test-Path -LiteralPath $workerKey)) {
    $secret = [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32)).ToLowerInvariant()
    Set-Content -LiteralPath $workerKey -Value $secret -Encoding utf8NoBOM -NoNewline
}
Push-Location -LiteralPath $project
try {
    & docker compose up -d studio studio-video studio-portrait
    if ($LASTEXITCODE -ne 0) { throw 'Docker 制作台启动失败' }
    & (Join-Path $PSScriptRoot 'Sync-ProductionAssets.ps1') -AnimationLab $AnimationLab
    & (Join-Path $PSScriptRoot 'Start-Renderer.ps1') -AnimationLab $AnimationLab
    Write-Output 'http://127.0.0.1:8787'
} finally { Pop-Location }
