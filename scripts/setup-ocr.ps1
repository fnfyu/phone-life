#Requires -Version 5
# Downloads the offline Tesseract Chinese language data used by the inspect action.
# Idempotent: re-running only fetches what is missing. No phone or network calls beyond GitHub raw.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$tessdata = Join-Path $root 'controller\tessdata-best'
New-Item -ItemType Directory -Force -Path $tessdata | Out-Null
# Tesseract needs its config files (tsv etc.) alongside the models; copy from the install if present.
foreach ($install in @("$env:ProgramFiles\Tesseract-OCR\tessdata", 'C:\Program Files\Tesseract-OCR\tessdata')) {
  if (Test-Path (Join-Path $install 'configs')) { Copy-Item (Join-Path $install 'configs') (Join-Path $tessdata 'configs') -Recurse -Force; break }
  if (Test-Path (Join-Path $install 'eng.traineddata')) { Copy-Item (Join-Path $install 'eng.traineddata') $tessdata -Force }
}
$ProgressPreference = 'SilentlyContinue'
foreach ($model in @('chi_sim.traineddata', 'eng.traineddata')) {
  $target = Join-Path $tessdata $model
  if (Test-Path $target) { Write-Output "have $model"; continue }
  Write-Output "fetching $model (tessdata_best, offline)..."
  Invoke-WebRequest "https://raw.githubusercontent.com/tesseract-ocr/tessdata_best/main/$model" -OutFile $target -TimeoutSec 600
}
Write-Output "OCR language data ready in $tessdata"
