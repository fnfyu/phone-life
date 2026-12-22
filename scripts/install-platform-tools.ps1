<#
.SYNOPSIS
Explicit opt-in Google official platform-tools download; no PATH or system changes.
.DESCRIPTION
HTTPS Google source only. New user-selected directory, no overwrites, no device calls. The archive has no pinned publisher digest unless caller provides -ExpectedSha256.
#>
[CmdletBinding()]
param([string]$Destination,[switch]$Download,[string]$ExpectedSha256,[switch]$Help)
$ErrorActionPreference='Stop'
if($Help){Write-Output 'install-platform-tools.ps1 -Destination ABS_NEW_DIR -Download [-ExpectedSha256 VERIFIED_PUBLISHER_DIGEST]';exit 0}
$official='https://dl.google.com/android/repository/platform-tools-latest-windows.zip'
if(-not $Download){Write-Output "No download performed. Official source: $official";Write-Output 'Supply -Download and an absolute NEW Destination only after accepting download consent.';exit 0}
if(-not $Destination -or $Destination -notmatch '^(?:[A-Za-z]:[\\/]|\\\\[^\\]+\\[^\\]+\\)'){throw 'Destination must be an explicit absolute NEW directory.'}
$dst=[IO.Path]::GetFullPath($Destination)
if(Test-Path -LiteralPath $dst){throw 'Destination exists; refusing overwrite.'}
$windows=[IO.Path]::GetFullPath($env:WINDIR).TrimEnd('\')+'\'
if($dst.StartsWith($windows,[StringComparison]::OrdinalIgnoreCase)){throw 'Never install adb under the Windows system directory.'}
if($ExpectedSha256 -and $ExpectedSha256 -notmatch '^[A-Fa-f0-9]{64}$'){throw 'ExpectedSha256 must be 64 hex characters.'}
New-Item -ItemType Directory -Path $dst | Out-Null
$zip=Join-Path $dst 'platform-tools-latest-windows.zip'
Invoke-WebRequest -Uri $official -OutFile $zip -TimeoutSec 120 -MaximumRedirection 0
$hash=(Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash
Write-Output "Downloaded archive SHA256: $hash"
if($ExpectedSha256 -and $hash -ne $ExpectedSha256){throw 'Digest mismatch; archive retained for inspection, not extracted.'}
if(-not $ExpectedSha256){Write-Warning 'HTTPS official Google download verified by transport only; reported SHA256 is not a publisher-pinned authenticity proof.'}
Expand-Archive -LiteralPath $zip -DestinationPath $dst
$adb=Join-Path $dst 'platform-tools\adb.exe'
if(-not (Test-Path -LiteralPath $adb)){throw 'Official archive did not contain expected platform-tools/adb.exe.'}
Write-Output "Installed local dependency: $adb"
Write-Output 'Set this absolute adbPath in Phone Life settings. PATH/System32 untouched; adb was not executed; no phone connection or driver installation performed.'
