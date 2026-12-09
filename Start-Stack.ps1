param(
    [string]$ProjectRoot = $PSScriptRoot,
    [string]$AnimationLab = 'E:/AnimationLab',
    [switch]$WithVoice,
    [switch]$SkipContainers,
    [switch]$SkipModel,
    [switch]$SkipDirector,
    [switch]$CheckOnly,
    [int]$TimeoutSec = 120
)
# 兼容 shim：只做旧参数到 stack.ps1 的翻译，不保留任何服务管理实现。
$ErrorActionPreference = 'Stop'
$stack = Join-Path $PSScriptRoot 'stack.ps1'
$forward = if ($CheckOnly) { @('status', '--check') } else { @('up') }
if ($WithVoice) { $forward += @('--profile', 'voice') }
if ($SkipContainers) { $forward += '--skip-containers' }
if ($SkipModel) { $forward += '--skip-model' }
if ($SkipDirector) { $forward += '--skip-director' }
$forward += @('--timeout', "$TimeoutSec")
& $stack @forward
exit $LASTEXITCODE
