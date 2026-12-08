param(
    [string]$AnimationLab = 'E:/AnimationLab',
    [string]$ProjectRoot = (Split-Path -Parent $PSScriptRoot)
)
$ErrorActionPreference = 'Stop'
$runtime = Join-Path $ProjectRoot '.studio-runtime'
$folder = Join-Path $runtime 'thumbnails'
$indexPath = Join-Path $AnimationLab 'dsl-compiler/build/asset-index.i2.json'
$index = Get-Content -Raw -LiteralPath $indexPath | ConvertFrom-Json
$null = New-Item -ItemType Directory -Force -Path $folder
$engine = [System.IO.Path]::GetFullPath((Join-Path $AnimationLab 'projects/godot-asset-lab'))
foreach ($row in $index.assets.PSObject.Properties.Value) {
    if (!$row.production_eligible -or $row.content_hash -notmatch '^[a-f0-9]{64}$') { continue }
    if ($row.sheet_png -notmatch '^res://assets/delivered/[a-zA-Z0-9_./@-]+\.png$') { continue }
    $source = [System.IO.Path]::GetFullPath((Join-Path $engine $row.sheet_png.Substring(6)))
    if (!$source.StartsWith($engine + [System.IO.Path]::DirectorySeparatorChar, [System.StringComparison]::OrdinalIgnoreCase)) { continue }
    if (Test-Path -LiteralPath $source -PathType Leaf) {
        Copy-Item -LiteralPath $source -Destination (Join-Path $folder ($row.content_hash + '.png'))
    }
}
Copy-Item -LiteralPath $indexPath -Destination (Join-Path $runtime 'asset-index.json')
Write-Output ('已同步生产索引，可预览素材 ' + @(Get-ChildItem -LiteralPath $folder -Filter '*.png').Count + ' 项。')
