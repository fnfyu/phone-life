param(
  [string]$PythonPath,
  [string]$ModelPath = (Join-Path $env:USERPROFILE '.phone-life\memory-models\multilingual-e5-small-614241f622f53c4eeff9890bdc4f31cfecc418b3'),
  [ValidateSet('https://huggingface.co','https://hf-mirror.com')][string]$Source = 'https://huggingface.co',
  [switch]$Smoke,
  [switch]$CreateEnvironment
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
# Default reuses voice Python without pip/config/dependency changes. No DB access.
if (-not $PythonPath) { $PythonPath = Join-Path $root '.venv-voice\Scripts\python.exe' }
if (-not (Test-Path -LiteralPath $PythonPath -PathType Leaf)) {
  throw 'Supply -PythonPath to an existing Python interpreter; no global environment is modified.'
}
$PythonPath = (Resolve-Path -LiteralPath $PythonPath).Path
if ($CreateEnvironment) {
  $environment = Join-Path $root '.venv-memory'
  $isolatedPython = Join-Path $environment 'Scripts\python.exe'
  if (-not (Test-Path -LiteralPath $isolatedPython -PathType Leaf)) {
    & $PythonPath -B -m venv $environment
    if ($LASTEXITCODE -ne 0) { throw 'Could not create isolated memory environment.' }
  }
  $PythonPath = $isolatedPython
  & $PythonPath -B -m pip install --index-url https://download.pytorch.org/whl/cpu torch==2.4.0
  if ($LASTEXITCODE -ne 0) { throw 'CPU PyTorch installation failed.' }
  & $PythonPath -B -m pip install -r (Join-Path $root 'requirements-memory.txt')
  if ($LASTEXITCODE -ne 0) { throw 'Isolated embedding dependency installation failed.' }
}
# Validate dependencies without attempting to update the chosen interpreter.
& $PythonPath -I -B -c 'import torch, transformers, tokenizers, safetensors, numpy'
if ($LASTEXITCODE -ne 0) { throw 'Embedding dependencies unavailable. Use -CreateEnvironment for an isolated install.' }
$arguments = @('-I','-B',(Join-Path $PSScriptRoot 'setup-memory.py'),'--model-path',$ModelPath,'--source',$Source)
if ($Smoke) { $arguments += '--smoke' }
& $PythonPath @arguments
if ($LASTEXITCODE -ne 0) { throw 'Memory model provisioning/smoke failed; runtime config was not changed.' }
Write-Host 'Provisioned local model. Set paths explicitly through lead integration; this script never changes runtime configuration.'
