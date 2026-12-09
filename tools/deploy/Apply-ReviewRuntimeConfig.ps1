param(
    [string]$Target = 'E:\AnimationLab\review-runtime\config\review.config.json',
    [string]$Template = (Join-Path $PSScriptRoot '..\..\deploy\review-runtime\review.config.template.json'),
    [string]$RuntimeRoot = 'E:\抖音流水线',
    [string]$AnimationLab = 'E:\AnimationLab',
    [switch]$Check,
    [switch]$NoBackup
)
# 评审运行器（宿主 Python）配置的可恢复应用入口。
# 仓库只保存 deploy/review-runtime/review.config.template.json（占位符、无凭据），
# 本脚本把模板渲染成实际配置，应用前自动备份，-Check 只比对不写入。
$ErrorActionPreference = 'Stop'

function Expand-Tokens($node) {
    if ($null -eq $node) { return $null }
    if ($node -is [string]) {
        return $node.Replace('{{RUNTIME_ROOT}}', $RuntimeRoot).Replace('{{ANIMATION_LAB}}', $AnimationLab)
    }
    if ($node -is [System.Collections.IEnumerable] -and $node -isnot [System.Collections.IDictionary]) {
        return @($node | ForEach-Object { Expand-Tokens $_ })
    }
    if ($node -is [psobject]) {
        $out = [ordered]@{}
        foreach ($property in $node.PSObject.Properties) { $out[$property.Name] = Expand-Tokens $property.Value }
        return [pscustomobject]$out
    }
    return $node
}

if (-not (Test-Path -LiteralPath $Template)) { throw "缺少配置模板：$Template" }
$templateObject = Get-Content -LiteralPath $Template -Raw -Encoding UTF8 | ConvertFrom-Json
$effective = Expand-Tokens $templateObject
$json = ($effective | ConvertTo-Json -Depth 20) + "`n"

# 契约自检：base_url 必须是正式 studio-video 的宿主回环端口；不得出现 C 盘路径。
$baseUrl = [string]$effective.video_service.base_url
$cDriveHits = @()
foreach ($line in ($json -split "`n")) {
    if ($line -match '"([^"]*)":\s*"C:\\\\') { $cDriveHits += $line.Trim() }
}
if ($baseUrl -ne 'http://127.0.0.1:8102') { throw "模板 base_url 非法：$baseUrl（必须是 http://127.0.0.1:8102）" }
if ($cDriveHits.Count -gt 0) { throw ("模板渲染后仍含 C 盘路径：`n" + ($cDriveHits -join "`n")) }

if ($Check) {
    if (-not (Test-Path -LiteralPath $Target)) {
        Write-Output "CHECK FAIL: 目标配置不存在 $Target"
        exit 1
    }
    $actual = Get-Content -LiteralPath $Target -Raw -Encoding UTF8 | ConvertFrom-Json
    $actualJson = $actual | ConvertTo-Json -Depth 20
    if ($actualJson -ne ($effective | ConvertTo-Json -Depth 20)) {
        Write-Output "CHECK FAIL: 运行配置与模板不一致（$Target）"
        exit 1
    }
    Write-Output "CHECK OK: 运行配置与模板一致（$Target, base_url=$baseUrl）"
    exit 0
}

$targetDir = Split-Path -Parent $Target
if (-not (Test-Path -LiteralPath $targetDir)) { $null = New-Item -ItemType Directory -Force -Path $targetDir }
if ((Test-Path -LiteralPath $Target) -and -not $NoBackup) {
    $stamp = Get-Date -Format 'yyyyMMddHHmmss'
    $backup = "$Target.bak.$stamp"
    Copy-Item -LiteralPath $Target -Destination $backup -Force
    Write-Output "已备份原配置：$backup"
}
[System.IO.File]::WriteAllText($Target, $json, [System.Text.UTF8Encoding]::new($false))
Write-Output "已应用评审配置：$Target（base_url=$baseUrl，runtime_root=$RuntimeRoot）"
