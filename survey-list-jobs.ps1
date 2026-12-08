$root = 'E:\抖音流水线\.studio-runtime\jobs'
foreach ($j in Get-ChildItem -LiteralPath $root -Directory) {
  $files = Get-ChildItem -LiteralPath $j.FullName -Force -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Name
  Write-Host ('[' + $j.Name + ']')
  Write-Host ('  ' + ($files -join ', '))
}
