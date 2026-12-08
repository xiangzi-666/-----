# AI-1 提交封装：固定身份 + 范围检查，避免误提交共享文件
# 用法： pwsh -File design\tools\ai1-commit.ps1 -Message "feat(ai1): 导演工作台骨架"
param(
  [Parameter(Mandatory = $true)][string]$Message,
  [string]$Root = "E:\抖音流水线\.worktrees\ai1-frontend",
  [string[]]$AllowPrefix = @("design/", "02_模块交付/前端/")
)

$ErrorActionPreference = "Stop"
Set-Location -LiteralPath $Root

$branch = (git rev-parse --abbrev-ref HEAD).Trim()
if ($branch -ne "ai1/frontend-design") {
  throw "拒绝提交：当前分支是 '$branch'，只允许在 ai1/frontend-design 提交。"
}

# -z 输出 NUL 分隔、不转义中文路径，避免 core.quotepath 把 `design/GIT-管理.md` 变成八进制字符串
$raw = git -c core.quotepath=false diff --cached --name-only -z
$staged = @($raw -split "`0" | Where-Object { $_.Trim() -ne "" })
if ($staged.Count -eq 0) { throw "拒绝提交：暂存区为空。" }

$outside = $staged | Where-Object {
  $p = $_ -replace '\\', '/'
  -not ($AllowPrefix | Where-Object { $p.StartsWith($_) })
}
if ($outside) {
  Write-Host "以下文件不在 AI-1 模块范围内：" -ForegroundColor Red
  $outside | ForEach-Object { Write-Host "  $_" }
  throw "拒绝提交：先把不属于本模块的文件移出暂存区（git restore --staged <file>）。"
}

$env:GIT_AUTHOR_NAME = "AI-1"; $env:GIT_AUTHOR_EMAIL = "ai1@local"
$env:GIT_COMMITTER_NAME = "AI-1"; $env:GIT_COMMITTER_EMAIL = "ai1@local"

git commit -m $Message
if ($LASTEXITCODE -ne 0) { throw "git commit 失败，请检查输出。" }

$sha = (git rev-parse --short HEAD).Trim()
$count = $staged.Count
Write-Host "已提交 $sha · $count 个文件 · $Message" -ForegroundColor Green
