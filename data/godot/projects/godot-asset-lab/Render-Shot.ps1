param(
    [Parameter(Mandatory)] [string] $Destination,
    [string] $Shot = (Join-Path $PSScriptRoot 'shot.json'),
    [string] $Assets,
    [ValidateSet('png','avi')] [string] $Format = 'png',
    [switch] $Headless
)

$ErrorActionPreference = 'Stop'
$lab = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$godot = Join-Path $lab 'tools/Godot/Godot_v4.7.2-stable_win64_console.exe'
$project = $PSScriptRoot
$shotPath = (Resolve-Path -LiteralPath $Shot).Path
$folder = (New-Item -ItemType Directory -Path $Destination -Force).FullName
if (Get-ChildItem -LiteralPath $folder -Force | Select-Object -First 1) {
    throw "Choose an empty output folder: $folder"
}
$movie = Join-Path $folder "frame.$Format"
$log = Join-Path $folder 'godot.log'
$godotArgs = @('--path', ('"' + $project + '"'), '--write-movie', ('"' + $movie + '"'),
    '--fixed-fps', '30', '--disable-vsync', '--quit-after', '300', '--log-file', ('"' + $log + '"'),
    '--', '--shot', ('"' + $shotPath + '"'))
if ($Assets) {
    $assetsPath = (Resolve-Path -LiteralPath $Assets).Path
    $godotArgs += @('--assets', ('"' + $assetsPath + '"'))
}
if ($Headless) {
    $godotArgs = @('--headless') + $godotArgs
}
$watch = [Diagnostics.Stopwatch]::StartNew()
$process = Start-Process -FilePath $godot -ArgumentList $godotArgs -WorkingDirectory $project -WindowStyle Hidden -PassThru
if (-not $process.WaitForExit(45000)) {
    $process | Stop-Process
    throw "Godot did not finish in 45 seconds. Read $log"
}
$watch.Stop()
if ($process.ExitCode -ne 0 -or (Select-String -LiteralPath $log -Pattern '(^| )ERROR:' -Quiet)) {
    throw "Godot export failed. Read $log"
}
[pscustomobject]@{
    directory = $folder
    elapsedSeconds = [Math]::Round($watch.Elapsed.TotalSeconds, 2)
    pngCount = @(Get-ChildItem -LiteralPath $folder -Filter 'frame*.png').Count
    aviBytes = if (Test-Path -LiteralPath $movie -PathType Leaf) { (Get-Item -LiteralPath $movie).Length } else { 0 }
}
