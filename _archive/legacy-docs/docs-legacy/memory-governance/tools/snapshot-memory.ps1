# 内存与显存快照采集器（只读）
# 用途：为内存治理报告提供可复现的证据；不修改任何系统状态。
# 用法：pwsh -File snapshot-memory.ps1 -OutFile <path.json>

param(
    [string]$OutFile = "$PSScriptRoot\..\evidence\snapshot.json"
)

$ErrorActionPreference = 'Continue'

function MB($bytes) { if ($null -eq $bytes) { return $null }; return [math]::Round([double]$bytes / 1MB, 1) }

$os = Get-CimInstance Win32_OperatingSystem

# ---- 物理内存构成 ----
$counterPaths = @(
    '\Memory\Available Bytes',
    '\Memory\Committed Bytes',
    '\Memory\Commit Limit',
    '\Memory\Modified Page List Bytes',
    '\Memory\Standby Cache Core Bytes',
    '\Memory\Standby Cache Normal Priority Bytes',
    '\Memory\Standby Cache Reserve Bytes',
    '\Memory\Free & Zero Page List Bytes',
    '\Memory\System Cache Resident Bytes',
    '\Memory\Pool Paged Bytes',
    '\Memory\Pool Paged Resident Bytes',
    '\Memory\Pool Nonpaged Bytes',
    '\Memory\Pool Nonpaged Resident Bytes',
    '\Memory\System Driver Resident Bytes',
    '\Memory\System Code Resident Bytes'
)
$mem = @{}
foreach ($s in (Get-Counter -Counter $counterPaths -ErrorAction SilentlyContinue).CounterSamples) {
    $mem[(($s.Path -split '\\')[-1])] = MB $s.CookedValue
}

# ---- 进程（工作集 / 私有提交） ----
$procs = Get-Process | Where-Object { $_.Id -ne 0 } | ForEach-Object {
    [pscustomobject]@{
        name    = $_.ProcessName
        pid     = $_.Id
        wsMB    = MB $_.WorkingSet64
        privMB  = MB $_.PrivateMemorySize64
    }
}
$procSummary = [pscustomobject]@{
    count           = $procs.Count
    workingSetSumMB = MB (($procs | Measure-Object wsMB -Sum).Sum * 1MB)
    privateSumMB    = MB (($procs | Measure-Object privMB -Sum).Sum * 1MB)
}
$topProc = $procs | Group-Object name | ForEach-Object {
    [pscustomobject]@{
        name   = $_.Name
        count  = $_.Count
        wsMB   = [math]::Round((($_.Group | Measure-Object wsMB -Sum).Sum), 1)
        privMB = [math]::Round((($_.Group | Measure-Object privMB -Sum).Sum), 1)
    }
} | Sort-Object wsMB -Descending | Select-Object -First 15

# ---- 分页文件 ----
$pf = Get-CimInstance Win32_PageFileUsage | ForEach-Object {
    [pscustomobject]@{ name = $_.Name; allocatedMB = $_.AllocatedBaseSize; currentUseMB = $_.CurrentUsage; peakUseMB = $_.PeakUsage }
}

# ---- GPU ----
$gpu = @()
try {
    $raw = nvidia-smi --query-gpu=name,memory.total,memory.used,memory.free,utilization.gpu --format=csv,noheader,nounits 2>$null
    foreach ($line in $raw) {
        $p = $line -split ',\s*'
        $gpu += [pscustomobject]@{ name = $p[0]; totalMB = [int]$p[1]; usedMB = [int]$p[2]; freeMB = [int]$p[3]; utilPercent = [int]$p[4] }
    }
} catch { }

$gpuProc = @()
$agg = @{}
foreach ($s in (Get-Counter '\GPU Process Memory(*)\Dedicated Usage' -ErrorAction SilentlyContinue).CounterSamples) {
    if ($s.InstanceName -match 'pid_(\d+)') {
        $p = [int]$matches[1]
        if (-not $agg.ContainsKey($p)) { $agg[$p] = 0 }
        $agg[$p] += $s.CookedValue
    }
}
$agg.GetEnumerator() | Sort-Object Value -Descending | Select-Object -First 10 | ForEach-Object {
    $proc = Get-Process -Id $_.Key -ErrorAction SilentlyContinue
    $gpuProc += [pscustomobject]@{
        pid      = $_.Key
        name     = if ($proc) { $proc.ProcessName } else { '(exited)' }
        dedicatedMB = [math]::Round($_.Value / 1MB, 0)
    }
}

# ---- 容器 ----
$docker = @()
try {
    $rows = docker stats --no-stream --format '{{.Name}}|{{.MemUsage}}|{{.CPUPerc}}' 2>$null
    foreach ($r in $rows) {
        $p = $r -split '\|'
        $docker += [pscustomobject]@{ name = $p[0]; memUsage = $p[1]; cpu = $p[2] }
    }
} catch { }

$result = [pscustomobject]@{
    schema        = 'memory-snapshot/1'
    at            = (Get-Date -Format 'o')
    host          = $env:COMPUTERNAME
    uptimeHours   = [math]::Round(((Get-Date) - $os.LastBootUpTime).TotalHours, 2)
    physical      = [pscustomobject]@{
        totalMB   = [math]::Round($os.TotalVisibleMemorySize / 1024, 0)
        freeMB    = [math]::Round($os.FreePhysicalMemory / 1024, 0)
        usedMB    = [math]::Round(($os.TotalVisibleMemorySize - $os.FreePhysicalMemory) / 1024, 0)
        usedPercent = [math]::Round((($os.TotalVisibleMemorySize - $os.FreePhysicalMemory) / $os.TotalVisibleMemorySize) * 100, 1)
    }
    counters      = $mem
    processStats  = $procSummary
    topProcesses  = $topProc
    pageFile      = $pf
    gpu           = $gpu
    gpuProcesses  = $gpuProc
    containers    = $docker
}

$dir = Split-Path -Parent $OutFile
if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
$result | ConvertTo-Json -Depth 6 | Set-Content -Path $OutFile -Encoding UTF8
"快照已写入: $OutFile"
