[CmdletBinding()]
param([switch]$Help)
$ErrorActionPreference='Stop'
if($Help){Write-Output 'install.ps1: install dependencies and build the standalone GUI';exit 0}
$root=Split-Path $PSScriptRoot -Parent
Push-Location $root
try {
 & pnpm install --frozen-lockfile
 if($LASTEXITCODE -ne 0){throw 'Dependency installation failed'}
 & node scripts/build.mjs
 if($LASTEXITCODE -ne 0){throw 'Build failed'}
 Write-Output 'Ready. Double-click start.cmd to open Phone Life.'
} finally {Pop-Location}
