#Requires -Version 5.1
# HarnessCommon.ps1 — shared helpers for the Godot 2D render harness.
# Read-only with respect to the Godot project: every function here either reads
# files or writes below an explicit output directory supplied by the caller.

Set-StrictMode -Version Latest

function Get-Sha256Hex {
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$LiteralPath)
    return (Get-FileHash -LiteralPath $LiteralPath -Algorithm SHA256).Hash.ToLowerInvariant()
}

function Get-BytesSha256Hex {
    param([Parameter(Mandatory)][byte[]]$Bytes)
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        return ([BitConverter]::ToString($sha.ComputeHash($Bytes)) -replace '-', '').ToLowerInvariant()
    }
    finally {
        $sha.Dispose()
    }
}

function Get-TextSha256Hex {
    param([Parameter(Mandatory)][AllowEmptyString()][string]$Text)
    return (Get-BytesSha256Hex -Bytes ([System.Text.Encoding]::UTF8.GetBytes($Text)))
}

function Read-JsonDocument {
    param([Parameter(Mandatory)][string]$LiteralPath)
    if (-not (Test-Path -LiteralPath $LiteralPath -PathType Leaf)) {
        throw "JSON file not found: $LiteralPath"
    }
    $raw = Get-Content -LiteralPath $LiteralPath -Raw -Encoding utf8
    if ([string]::IsNullOrWhiteSpace($raw)) {
        throw "JSON file is empty: $LiteralPath"
    }
    return ($raw | ConvertFrom-Json)
}

function Write-JsonDocument {
    param(
        [Parameter(Mandatory)][string]$LiteralPath,
        [Parameter(Mandatory)]$InputObject,
        [int]$Depth = 12
    )
    $dir = Split-Path -Parent $LiteralPath
    if ($dir -and -not (Test-Path -LiteralPath $dir)) {
        New-Item -ItemType Directory -Path $dir -Force | Out-Null
    }
    $json = $InputObject | ConvertTo-Json -Depth $Depth
    Set-Content -LiteralPath $LiteralPath -Value $json -Encoding utf8NoBOM
}

function Get-ConfigValue {
    param($InputObject, [string]$Path, $Default = $null)
    $current = $InputObject
    foreach ($segment in $Path.Split('.')) {
        if ($null -eq $current) { return $Default }
        $prop = $current.PSObject.Properties[$segment]
        if ($null -eq $prop) { return $Default }
        $current = $prop.Value
    }
    if ($null -eq $current) { return $Default }
    return $current
}

# Reads width/height straight from the PNG IHDR chunk, without decoding pixels.
function Get-PngDimensions {
    param([Parameter(Mandatory)][string]$LiteralPath)
    $stream = $null
    try {
        $stream = [System.IO.File]::Open($LiteralPath, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
        $buffer = [byte[]]::new(33)
        $read = $stream.Read($buffer, 0, 33)
        if ($read -lt 33) { return $null }
        if ($buffer[0] -ne 0x89 -or $buffer[1] -ne 0x50 -or $buffer[2] -ne 0x4E -or $buffer[3] -ne 0x47) { return $null }
        if ($buffer[12] -ne 0x49 -or $buffer[13] -ne 0x48 -or $buffer[14] -ne 0x44 -or $buffer[15] -ne 0x52) { return $null }
        $width = ([int]$buffer[16] -shl 24) -bor ([int]$buffer[17] -shl 16) -bor ([int]$buffer[18] -shl 8) -bor [int]$buffer[19]
        $height = ([int]$buffer[20] -shl 24) -bor ([int]$buffer[21] -shl 16) -bor ([int]$buffer[22] -shl 8) -bor [int]$buffer[23]
        return [pscustomobject]@{ Width = $width; Height = $height }
    }
    catch {
        return $null
    }
    finally {
        if ($stream) { $stream.Dispose() }
    }
}

function Get-FileFingerprint {
    param(
        [Parameter(Mandatory)][string]$Root,
        [Parameter(Mandatory)][string]$RelativePath
    )
    $full = Join-Path $Root $RelativePath
    $exists = Test-Path -LiteralPath $full -PathType Leaf
    $item = $null
    if ($exists) { $item = Get-Item -LiteralPath $full }
    $bytes = $null
    $sha = $null
    $lastWrite = $null
    if ($item) {
        $bytes = $item.Length
        $sha = Get-Sha256Hex -LiteralPath $full
        $lastWrite = $item.LastWriteTimeUtc.ToString('o')
    }
    return [ordered]@{
        path           = $RelativePath.Replace('\', '/')
        exists         = $exists
        bytes          = $bytes
        sha256         = $sha
        last_write_utc = $lastWrite
    }
}

# Creates Parent/Name, never reusing an existing directory. Returns the new path.
function New-UniqueDirectory {
    param(
        [Parameter(Mandatory)][string]$Parent,
        [Parameter(Mandatory)][string]$Name
    )
    if (-not (Test-Path -LiteralPath $Parent)) {
        New-Item -ItemType Directory -Path $Parent -Force | Out-Null
    }
    $candidate = Join-Path $Parent $Name
    $counter = 1
    while (Test-Path -LiteralPath $candidate) {
        $counter++
        $candidate = Join-Path $Parent ('{0}-{1:d2}' -f $Name, $counter)
        if ($counter -gt 999) { throw "Cannot allocate a unique directory for '$Name' under '$Parent'." }
    }
    New-Item -ItemType Directory -Path $candidate -Force | Out-Null
    return $candidate
}

# Starts a process with an exact argument list (no shell quoting), captures both
# streams, and enforces a wall-clock timeout. Returns a result object only.
function Invoke-ProcessCapture {
    param(
        [Parameter(Mandatory)][string]$FilePath,
        [string[]]$Arguments = @(),
        [string]$WorkingDirectory,
        [int]$TimeoutSeconds = 120
    )
    $psi = [System.Diagnostics.ProcessStartInfo]::new()
    $psi.FileName = $FilePath
    if ($WorkingDirectory) { $psi.WorkingDirectory = $WorkingDirectory }
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.CreateNoWindow = $true
    $psi.StandardOutputEncoding = [System.Text.Encoding]::UTF8
    $psi.StandardErrorEncoding = [System.Text.Encoding]::UTF8
    $psi.Arguments = ($Arguments -join ' ')

    $process = [System.Diagnostics.Process]::new()
    $process.StartInfo = $psi
    $watch = [System.Diagnostics.Stopwatch]::StartNew()
    $null = $process.Start()
    $stdoutTask = $process.StandardOutput.ReadToEndAsync()
    $stderrTask = $process.StandardError.ReadToEndAsync()

    $timedOut = $false
    if (-not $process.WaitForExit($TimeoutSeconds * 1000)) {
        $timedOut = $true
        try { $process.Kill($true) } catch { }
        $null = $process.WaitForExit(5000)
    }
    $watch.Stop()

    $stdout = ''
    $stderr = ''
    try { $stdout = $stdoutTask.GetAwaiter().GetResult() } catch { }
    try { $stderr = $stderrTask.GetAwaiter().GetResult() } catch { }

    $exitCode = $null
    if (-not $timedOut) {
        try { $exitCode = $process.ExitCode } catch { }
    }
    $process.Dispose()

    return [pscustomobject]@{
        FilePath         = $FilePath
        Arguments        = $Arguments
        ExitCode         = $exitCode
        TimedOut         = $timedOut
        DurationSeconds  = [Math]::Round($watch.Elapsed.TotalSeconds, 3)
        StdOut           = $stdout
        StdErr           = $stderr
    }
}

function Format-CommandLine {
    param([string]$FilePath, [string[]]$Arguments)
    $parts = @($FilePath)
    foreach ($argument in $Arguments) {
        if ($argument -match '[\s"]') {
            $parts += ('"' + ($argument -replace '"', '\"') + '"')
        }
        else {
            $parts += $argument
        }
    }
    return ($parts -join ' ')
}

# Maps a Windows NTSTATUS exit code to a readable crash label.
function Get-ExitCodeLabel {
    param($ExitCode)
    if ($null -eq $ExitCode) { return 'no-exit-code (killed or timed out)' }
    $value = [int64]$ExitCode
    if ($value -lt 0) { $value += 4294967296 }
    $unsigned = [uint32]$value
    switch ($unsigned) {
        0 { return '0 (success)' }
        3221225477 { return '-1073741819 / 0xC0000005 (access violation)' }
        3221225725 { return '-1073741571 / 0xC00000FD (stack overflow)' }
        3221225595 { return '-1073741701 / 0xC000007B (bad image)' }
        default { return [string]$ExitCode }
    }
}

function Get-LogMatches {
    param(
        [AllowEmptyString()][string]$Text,
        [string]$Pattern = '(?m)^\s*(ERROR|SCRIPT ERROR|USER ERROR):|CrashHandlerException|Program crashed with signal'
    )
    if ([string]::IsNullOrWhiteSpace($Text)) { return @() }
    $matches = [regex]::Matches($Text, $Pattern)
    $lines = @()
    foreach ($match in $matches) {
        $lineStart = $Text.LastIndexOf("`n", [Math]::Max(0, $match.Index - 1))
        $lineEnd = $Text.IndexOf("`n", $match.Index)
        if ($lineEnd -lt 0) { $lineEnd = $Text.Length }
        $line = $Text.Substring([Math]::Max(0, $lineStart + 1), $lineEnd - [Math]::Max(0, $lineStart + 1)).Trim()
        if ($line -and $lines -notcontains $line) { $lines += $line }
        if ($lines.Count -ge 20) { break }
    }
    return $lines
}
