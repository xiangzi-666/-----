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
# 必须直接用数组字面量赋值：写成 `$forward = if (...) { @('up') } else { ... }` 时，
# if 的输出会经过管道展开，@('up') 被摊平成字符串，后续 += 变成字符串拼接。
$forward = @('up')
if ($CheckOnly) { $forward = @('ports', '--check') }
if ($WithVoice) { $forward += @('--profile', 'voice') }
if ($SkipContainers) { $forward += '--skip-containers' }
if ($SkipModel) { $forward += '--skip-model' }
if ($SkipDirector) { $forward += '--skip-director' }
$forward += @('--timeout', "$TimeoutSec")
# 必须以 native 方式调用：PowerShell 的数组 splatting（@forward）对 .ps1 脚本不会展开成
# 独立位置参数，只有对外部命令才会展开。原生调用与用户直接执行 stack.ps1 的参数语义一致。
$ps = Get-Command pwsh.exe -ErrorAction SilentlyContinue
if (-not $ps) { $ps = Get-Command powershell.exe -ErrorAction Stop }
& $ps.Source -NoProfile -ExecutionPolicy Bypass -File $stack @forward
exit $LASTEXITCODE
