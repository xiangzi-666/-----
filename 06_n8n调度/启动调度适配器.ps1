# 启动 AI-3 调度适配器（Windows 宿主机进程，不新增容器）
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $root
if (-not $env:OPS_PORT) { $env:OPS_PORT = '8788' }
node orchestrator/server.mjs
