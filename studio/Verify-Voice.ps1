param(
    [string]$Pilot = '0dbf74cf-32b8-47ca-a838-f31d4b7cd645',
    [string]$Portrait = 'latest',
    [int]$WaitMinutes = 120
)
$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$runtime = Join-Path $project '.studio-runtime'
$reportPath = Join-Path $runtime 'voice-verification.json'
$base = 'http://127.0.0.1:8787'
$headers = @{'X-Studio-Request' = '1'}
$report = [ordered]@{started=(Get-Date).ToString('o'); status='waiting_for_downloads'; pilot=$null; portrait=$null; revised=$null}
Set-Location -LiteralPath $project
function Save-Report { $report | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath $reportPath -Encoding utf8 }
function Invoke-Api([string]$Relative, $Body) {
    if ($null -eq $Body) { return Invoke-RestMethod -Uri "$base$Relative" -TimeoutSec 30 }
    return Invoke-RestMethod -Uri "$base$Relative" -Method Post -Headers $headers -ContentType 'application/json; charset=utf-8' `
        -Body ($Body | ConvertTo-Json -Depth 24 -Compress) -TimeoutSec 30
}
function Wait-Until([scriptblock]$Check, [int]$Seconds, [string]$TimeoutMessage) {
    $deadline = (Get-Date).AddSeconds($Seconds)
    do {
        if (& $Check) { return }
        Start-Sleep -Seconds 8
    } while ((Get-Date) -lt $deadline)
    throw $TimeoutMessage
}
function Wait-Job([string]$Id) {
    Wait-Until {
        $job = Invoke-Api "/api/jobs/$Id" $null
        if ($job.status -in @('failed','cancelled','interrupted')) { throw "任务 $Id $($job.status)：$($job.error)" }
        $job.status -eq 'succeeded'
    } 2100 "任务 $Id 等待超时"
    return Invoke-Api "/api/jobs/$Id" $null
}
function Assert-Audio($Job) {
    $file = Join-Path $runtime "jobs/$($Job.id)/quality.json"
    $quality = Get-Content -Raw -LiteralPath $file | ConvertFrom-Json
    if ($quality.result.status -ne 'pass' -or !$quality.result.media.audio -or !$Job.stages.voice.result.cues) {
        throw "任务 $($Job.id) 缺少通过的音轨或字幕时间轴"
    }
}
function Invoke-Revision([string]$Parent, [string]$Id, [hashtable]$InputData) {
    $InputData.id=$Id
    $job=$null
    try { $job=Invoke-Api "/api/jobs/$Id" $null } catch {
        if ($_.Exception.Response.StatusCode -ne 404) { throw }
    }
    if (!$job) { $job=Invoke-Api "/api/jobs/$Parent/revise" $InputData }
    elseif ($job.status -in @('failed','interrupted','cancelled')) { $job=Invoke-Api "/api/jobs/$Id/retry" @{} }
    if ($job.parent.id -ne $Parent) { throw '验收任务来源不一致' }
    return Wait-Job $job.id
}
try {
    Save-Report
    Wait-Until {
        $active = @(& docker ps --format '{{.Names}}')
        $LASTEXITCODE -eq 0 -and 'douyin-tts-deps' -notin $active -and 'douyin-tts-model' -notin $active -and 'douyin-tts-system' -notin $active
    } ($WaitMinutes * 60) '配音下载与安装尚未结束'
    foreach ($file in @('models/python/torch/__init__.py','models/cosyvoice3/llm.pt','models/cosyvoice3/flow.pt','models/cosyvoice3/hift.pt','models/cosyvoice3/speech_tokenizer_v3.onnx')) {
        if (!(Test-Path -LiteralPath (Join-Path $runtime $file))) { throw "配音准备不完整：$file" }
    }
    $asgi = @('models/python/uvicorn/__init__.py','models/inference/lib/python3.11/site-packages/uvicorn/__init__.py') | Where-Object { Test-Path -LiteralPath (Join-Path $runtime $_) }
    if (!$asgi) { throw '配音运行依赖未完成安装' }
    $report.status='starting_tts'; Save-Report
    & docker compose --profile voice up -d studio-tts
    if ($LASTEXITCODE -ne 0) { throw '无法启动 Docker 配音服务' }
    Wait-Until {
        try { ((Invoke-Api '/api/health' $null) | Where-Object name -eq 'tts').ready } catch { $false }
    } 420 '配音服务未就绪，请检查 docker compose logs studio-tts'
    $report.status='rendering_voice'; Save-Report
    $pilotSource = Wait-Job $Pilot
    $pilotLines = @('指示灯亮了。','再确认一下。')
    $voicedPilot = Invoke-Revision $pilotSource.id 'b106bb05-5ae3-45e0-8aa1-9b22b7531fc9' @{script=($pilotLines -join "`n"); voice='以平实的普通话说，先报告，再谨慎确认。'}
    Assert-Audio $voicedPilot
    $report.pilot=$voicedPilot.id; Save-Report
    $revised=Invoke-Revision $voicedPilot.id '46e3c655-fcb1-4b6a-b6c3-02cbbc39746b' @{script="指示灯亮了。`n再看一眼。";regenerate=@(1)}
    Assert-Audio $revised
    $originalVoice = Get-FileHash -LiteralPath (Join-Path $runtime "jobs/$($voicedPilot.id)/voice-1.wav")
    $retainedVoice = Get-FileHash -LiteralPath (Join-Path $runtime "jobs/$($revised.id)/voice-1.wav")
    if ($originalVoice.Hash -ne $retainedVoice.Hash -or $revised.stages.render.result.hash -ne $voicedPilot.stages.render.result.hash) {
        throw '逐句返工未保留原画面或其他音频'
    }
    $previousSecond=(Get-FileHash -LiteralPath (Join-Path $runtime "jobs/$($voicedPilot.id)/voice-2.wav")).Hash
    $revisedSecond=(Get-FileHash -LiteralPath (Join-Path $runtime "jobs/$($revised.id)/voice-2.wav")).Hash
    if ($previousSecond -eq $revisedSecond -or $revised.stages.voice.result.cues[1].text -ne '再看一眼。') {
        throw '修改的第二句没有随台词更新'
    }
    $report.revised=$revised.id; Save-Report
    if ($Portrait) {
        if ($Portrait -eq 'latest') {
            $candidate=Invoke-Api '/api/jobs' $null | Where-Object { $_.status -eq 'succeeded' -and $_.input.outputLayout -eq 'portrait' -and $_.input.brief -eq '灯亮之后' -and !$_.input.lines } | Select-Object -First 1
            if (!$candidate) { throw '没有通过质检的无声竖屏样片可以配音' }
            $Portrait=$candidate.id
        }
        $portraitSource=Wait-Job $Portrait
        $portraitRun = Invoke-Revision $portraitSource.id '7c0273c0-2471-4319-b9c1-eb719177ccd7' @{
            script="先按一下，看看反应。`n灯亮了，再等一会儿。`n指示稳定，可以收工。"
            voice='像耐心的检修员，用自然普通话。'
            starts=@(0.9,10.65,20.5)
            tones=@('平稳地开始检查。','谨慎，逗号处短暂停顿。','确认后放松，尾音自然落下。')
        }
        Assert-Audio $portraitRun
        $report.portrait=$portraitRun.id; Save-Report
    }
    & docker compose --profile voice restart studio-tts
    if ($LASTEXITCODE -ne 0) { throw '无法重启配音容器以验证模型重新加载' }
    Wait-Until {
        try { ((Invoke-Api '/api/health' $null) | Where-Object name -eq 'tts').ready } catch { $false }
    } 420 '重启后配音模型未重新就绪'
    $probe = Invoke-Revision $pilotSource.id '75c06478-288f-4f44-ac72-0cfb6b96f801' @{script='重启后，继续检查。';voice='请用清晰自然的普通话。'}
    Assert-Audio $probe
    $report.restartProbe=$probe.id
    $report.status='passed'
} catch {
    $report.status='failed'; $report.error=$_.Exception.Message
    throw
} finally {
    $report.ended=(Get-Date).ToString('o'); Save-Report
}
