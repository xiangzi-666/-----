param([string]$AnimationLab = 'E:/AnimationLab')
$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$runtime = Join-Path $project '.studio-runtime'
if (!(Test-Path -LiteralPath (Join-Path $runtime 'worker.key'))) { throw '请先启动 Docker 制作台以生成项目执行密钥。' }
try {
    $health = Invoke-RestMethod -Uri 'http://127.0.0.1:18767/health' -TimeoutSec 2
    if ($health.ready) { Write-Output 'Windows 渲染进程已就绪。'; return }
} catch {}
$env:ANIMATION_LAB = $AnimationLab
$env:STUDIO_RENDER_BIND = '0.0.0.0'
$env:STUDIO_RUNTIME = $runtime
$env:STUDIO_PWSH = (Get-Command pwsh.exe -ErrorAction Stop).Source
$process = Start-Process -FilePath (Get-Command node.exe -ErrorAction Stop).Source `
    -ArgumentList 'studio/renderer.mjs' -WorkingDirectory $project -WindowStyle Hidden -PassThru `
    -RedirectStandardOutput (Join-Path $runtime 'renderer-stdout.log') `
    -RedirectStandardError (Join-Path $runtime 'renderer-stderr.log')
Set-Content -LiteralPath (Join-Path $runtime 'renderer.pid') -Value $process.Id
Write-Output "Windows 渲染进程 PID $($process.Id)"
