param(
  [string]$InputJson,
  [string]$Plan,
  [string]$Binding,
  [string]$RunDir,
  [string]$ProjectId,
  [string]$Capabilities,
  [switch]$SkipRender,
  [switch]$Print
)

$ErrorActionPreference = 'Stop'
$runner = Join-Path $PSScriptRoot 'runner\sprint1Runner.mjs'
if (-not (Test-Path $runner)) { throw "runner 不存在：$runner" }

$argv = @($runner)
if ($InputJson) { $argv += @('--input', $InputJson) }
if ($Plan) { $argv += @('--plan', $Plan) }
if ($Binding) { $argv += @('--binding', $Binding) }
if ($RunDir) { $argv += @('--run-dir', $RunDir) }
if ($ProjectId) { $argv += @('--project-id', $ProjectId) }
if ($Capabilities) { $argv += @('--capabilities', $Capabilities) }
if ($SkipRender) { $argv += '--skip-render' }
if ($Print) { $argv += '--print' }

& node @argv
exit $LASTEXITCODE
