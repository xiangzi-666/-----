$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location -LiteralPath $here
$node = 'C:\Program Files\nodejs\node.exe'
if (-not (Test-Path -LiteralPath $node)) { $node = 'node' }
Write-Host '逐帧 · AI 动画工作台原型'
Write-Host '打开：http://127.0.0.1:8795'
Write-Host '停止：Ctrl+C'
& $node (Join-Path $here 'serve.mjs') 8795
