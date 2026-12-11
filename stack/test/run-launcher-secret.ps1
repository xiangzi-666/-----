param(
    [string]$WorkDir = 'E:\抖音流水线\.studio-runtime\test\p1-wave1-launcher',
    [string]$OutFile
)
# 5.2 验收：Start-Daemon 生成的 launcher 只保存配置引用，不得出现真实密钥。
# 用一次性测试密钥跑真实 launcher（真实进程 + 真实环境注入），再核对：
#   1) launcher 文本不含测试密钥；
#   2) launcher 错误日志不含测试密钥；
#   3) 子进程确实拿到了密钥（用 SHA256 指纹核对，不落明文）。
# 不接触真实评审令牌、不改生产配置。
$ErrorActionPreference = 'Stop'
$RepoRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$Daemon = Join-Path $RepoRoot 'Start-Daemon.ps1'
$PwshExe = (Get-Process -Id $PID).Path
$NodeExe = 'C:\Program Files\nodejs\node.exe'
$versionsPath = Join-Path $RepoRoot 'stack\versions.json'
if (Test-Path -LiteralPath $versionsPath) {
    $versions = Get-Content -LiteralPath $versionsPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($versions.host_node -and $versions.host_node.path -and (Test-Path -LiteralPath $versions.host_node.path)) { $NodeExe = $versions.host_node.path }
}
if (-not (Test-Path -LiteralPath $WorkDir)) { $null = New-Item -ItemType Directory -Force -Path $WorkDir }

$results = New-Object System.Collections.Generic.List[object]
function Add-Result([string]$Name, [bool]$Ok, [string]$Detail) {
    $results.Add([pscustomobject]@{ name = $Name; ok = $Ok; detail = $Detail })
    Write-Output ("{0} {1} :: {2}" -f $(if ($Ok) { 'PASS' } else { 'FAIL' }), $Name, $Detail)
}

function Get-Sha256([string]$Text) {
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($Text)
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try { return ([System.BitConverter]::ToString($sha.ComputeHash($bytes)) -replace '-', '').ToLowerInvariant() }
    finally { $sha.Dispose() }
}

$stamp = Get-Date -Format 'yyyyMMddHHmmss'
$testToken = 'TESTKEY-' + [Guid]::NewGuid().ToString('N') + '-' + $stamp
$keyToken = 'DIRECTOR-TEST-' + [Guid]::NewGuid().ToString('N')
$envFile = Join-Path $WorkDir 'test.env'
$keyFile = Join-Path $WorkDir 'test.key'
[System.IO.File]::WriteAllText($envFile, "OTHER=1`nTEST_TOKEN=`"$testToken`"`n", [System.Text.UTF8Encoding]::new($false))
[System.IO.File]::WriteAllText($keyFile, $keyToken, [System.Text.UTF8Encoding]::new($false))

$hashOut = Join-Path $WorkDir 'env-hash.json'
$stdout = Join-Path $WorkDir 'child.out.log'
$stderr = Join-Path $WorkDir 'child.err.log'
$pidFile = Join-Path $WorkDir 'child.pid'
$launcherDir = Join-Path $WorkDir 'launchers'
Remove-Item -LiteralPath $hashOut -Force -ErrorAction SilentlyContinue

$childFile = Join-Path $WorkDir 'child.mjs'
$childCode = @'
import crypto from 'node:crypto';
import fs from 'node:fs';
const hash = (value) => crypto.createHash('sha256').update(value ?? '').digest('hex');
fs.writeFileSync(process.env.HASH_OUT, JSON.stringify({
  token: hash(process.env.TEST_TOKEN),
  key: hash(process.env.KEY_TOKEN),
}));
setTimeout(() => {}, 8000);
'@
[System.IO.File]::WriteAllText($childFile, $childCode, [System.Text.UTF8Encoding]::new($false))
$envRefs = @{
    TEST_TOKEN = 'envfile:' + $envFile + '#TEST_TOKEN'
    KEY_TOKEN = 'keyfile:' + $keyFile
}
$childPid = 0
try {
    $childPid = [int](& $Daemon -Name 'secret-test-runner' -FilePath $NodeExe -Arguments @($childFile) `
        -WorkingDirectory $WorkDir -Environment @{ HASH_OUT = $hashOut } -EnvironmentRefs $envRefs `
        -Stdout $stdout -Stderr $stderr -PidFile $pidFile -LauncherDirectory $launcherDir -WaitSeconds 20)
} catch {
    Add-Result 'launcher-process-started' $false $_.Exception.Message
}

if ($childPid -gt 0) {
    Add-Result 'launcher-process-started' $true "PID=$childPid"
    $deadline = (Get-Date).AddSeconds(20)
    while ((Get-Date) -lt $deadline -and -not (Test-Path -LiteralPath $hashOut)) { Start-Sleep -Milliseconds 500 }
    if (Test-Path -LiteralPath $hashOut) {
        $hash = Get-Content -LiteralPath $hashOut -Raw | ConvertFrom-Json
        Add-Result 'child-received-envfile-secret' ($hash.token -eq (Get-Sha256 $testToken)) '子进程环境已注入 envfile 引用值'
        Add-Result 'child-received-keyfile-secret' ($hash.key -eq (Get-Sha256 $keyToken)) '子进程环境已注入 keyfile 引用值'
    } else {
        Add-Result 'child-received-envfile-secret' $false '子进程未产出指纹文件'
        Add-Result 'child-received-keyfile-secret' $false '子进程未产出指纹文件'
    }
    Stop-Process -Id $childPid -Force -ErrorAction SilentlyContinue
}

$launcher = Join-Path $launcherDir 'secret-test-runner.ps1'
$launcherErr = Join-Path $launcherDir 'secret-test-runner.launcher.err.log'
if (Test-Path -LiteralPath $launcher) {
    $content = [System.IO.File]::ReadAllText($launcher, [System.Text.Encoding]::UTF8)
    Add-Result 'launcher-no-plaintext-envfile' (-not $content.Contains($testToken) -and $content.Contains('envfile:')) 'launcher 只含 envfile 引用'
    Add-Result 'launcher-no-plaintext-keyfile' (-not $content.Contains($keyToken) -and $content.Contains('keyfile:')) 'launcher 只含 keyfile 引用'
} else {
    Add-Result 'launcher-no-plaintext-envfile' $false 'launcher 不存在'
    Add-Result 'launcher-no-plaintext-keyfile' $false 'launcher 不存在'
}
if (Test-Path -LiteralPath $launcherErr) {
    $errText = [System.IO.File]::ReadAllText($launcherErr, [System.Text.Encoding]::UTF8)
    Add-Result 'launcher-log-no-plaintext' (-not $errText.Contains($testToken) -and -not $errText.Contains($keyToken)) 'launcher 错误日志无明文'
} else {
    Add-Result 'launcher-log-no-plaintext' $true 'launcher 未产生错误日志'
}
foreach ($logPath in @($stdout, $stderr)) {
    if (Test-Path -LiteralPath $logPath) {
        $text = [System.IO.File]::ReadAllText($logPath, [System.Text.Encoding]::UTF8)
        Add-Result ('process-log-no-plaintext:' + (Split-Path -Leaf $logPath)) (-not $text.Contains($testToken) -and -not $text.Contains($keyToken)) '子进程日志无明文'
    }
}

$failed = @($results | Where-Object { -not $_.ok })
$summary = [ordered]@{ at = (Get-Date -Format 'o'); total = $results.Count; failed = $failed.Count; results = $results }
$json = $summary | ConvertTo-Json -Depth 6
if ($OutFile) {
    $dir = Split-Path -Parent $OutFile
    if ($dir -and -not (Test-Path -LiteralPath $dir)) { $null = New-Item -ItemType Directory -Force -Path $dir }
    [System.IO.File]::WriteAllText($OutFile, $json + "`n", [System.Text.UTF8Encoding]::new($false))
}
Write-Output ''
Write-Output ("launcher 密钥测试合计 {0} 项，失败 {1} 项" -f $results.Count, $failed.Count)
if ($failed.Count -gt 0) { exit 1 }
