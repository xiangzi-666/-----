param([ValidateSet('all','source','system','python','model')][string]$Step='all')
$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$runtime = Join-Path $project '.studio-runtime'
$models = Join-Path $runtime 'models'
$null = New-Item -ItemType Directory -Force -Path $models
$image = 'python:3.11-slim-bookworm'
$startup = @('--rm','--pull=never','-v',"${models}:/models",'-v',"$PSScriptRoot/tts:/setup:ro",'-e','HTTP_PROXY=','-e','HTTPS_PROXY=','-e','ALL_PROXY=','-e','http_proxy=','-e','https_proxy=','-e','all_proxy=','-e','PIP_CACHE_DIR=/models/pip-cache','-e','PIP_CONSTRAINT=/setup/build-constraints.txt','-e','HF_HOME=/models/cache','-e','HF_HUB_DISABLE_TELEMETRY=1')
function Get-Source([string]$Repository,[string]$Revision,[string]$Name) {
    $location = Join-Path $runtime $Name
    if (Test-Path -LiteralPath (Join-Path $location "revision-$Revision")) { return }
    $archive = Join-Path $runtime "$Name-$Revision.tar.gz"
    & curl.exe --noproxy '*' --fail --location --retry 3 --output $archive "https://codeload.github.com/$Repository/tar.gz/$Revision"
    if ($LASTEXITCODE -ne 0) { throw "下载 $Repository 失败" }
    $null = New-Item -ItemType Directory -Force -Path $location
    # The distribution includes links for upstream training examples. Keep inference files on the Windows bind mount.
    & tar.exe -xf $archive -C $location --strip-components=1 --exclude=examples --exclude=runtime
    if ($LASTEXITCODE -ne 0) { throw "解压 $Repository 失败" }
    New-Item -ItemType File -Path (Join-Path $location "revision-$Revision") | Out-Null
}
function Invoke-Setup([string]$Container,[string]$Command) {
    $exists = & docker ps -a --filter "name=^/$Container$" --format '{{.Names}}'
    if ($LASTEXITCODE -ne 0) { throw 'Docker 不可用' }
    if ($exists) { throw "$Container 已存在，避免重复下载" }
    & docker run --name $Container @startup $image sh -ec $Command
    if ($LASTEXITCODE -ne 0) { throw "$Container 安装失败" }
}
if ($Step -in @('all','source')) {
    Get-Source 'QwenAudio/CosyVoice' '074ca6dc9e80a2f424f1f74b48bdd7d3fea531cc' 'cosyvoice'
    Get-Source 'shivammehta25/Matcha-TTS' 'dd9105b34bf2be2230f4aa1e4769fb586a3c824e' 'cosyvoice-matcha'
}
if ($Step -in @('all','system')) { Invoke-Setup 'douyin-tts-system' 'sh /setup/prepare-system.sh' }
if ($Step -in @('all','python')) {
    if (Test-Path -LiteralPath (Join-Path $models 'python/torch/__init__.py')) {
        Invoke-Setup 'douyin-tts-deps' 'mkdir -p /models/tmp && TMPDIR=/models/tmp PYTHONPATH=/models/inference/lib/python3.11/site-packages:/models/python pip install --no-compile --prefix /models/inference -r /setup/requirements.txt'
    } else {
        Invoke-Setup 'douyin-tts-deps' 'mkdir -p /models/tmp && TMPDIR=/models/tmp pip install --no-compile --target /models/python -r /setup/requirements.txt'
    }
}
if ($Step -in @('all','model')) {
    Invoke-Setup 'douyin-tts-model' 'mkdir -p /models/download-tmp && TMPDIR=/models/download-tmp pip install --target /models/downloader huggingface-hub==0.30.2 && PYTHONPATH=/models/downloader python /setup/download_model.py'
}
