param([string]$PythonPath = $env:PHONE_LIFE_PYTHON, [switch]$SkipPackages, [switch]$SkipModels)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
if ([string]::IsNullOrWhiteSpace($PythonPath) -or ![System.IO.Path]::IsPathRooted($PythonPath)) { throw 'Set PHONE_LIFE_PYTHON or pass -PythonPath with the absolute path to the DSH bundled Python; global Python/PATH fallback is disabled.' }
$python = [System.IO.Path]::GetFullPath($PythonPath)
if (!(Test-Path $python -PathType Leaf)) { throw 'DSH bundled Python unavailable at the configured absolute path; no global Python fallback is used.' }
$arguments = @((Join-Path $PSScriptRoot 'setup-asr.py'))
if ($SkipPackages) { $arguments += '--skip-packages' }
if ($SkipModels) { $arguments += '--skip-models' }
& $python @arguments
if ($LASTEXITCODE -ne 0) { throw "ASR setup failed: $LASTEXITCODE" }
