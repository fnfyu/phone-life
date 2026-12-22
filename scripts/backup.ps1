<#
.SYNOPSIS
Offline backup of Phone Life data; requires explicit confirmation that Phone Life is stopped.
#>
[CmdletBinding()]
param([string]$Source,[string]$Destination,[switch]$AppStopped,[switch]$ConfirmBackup,[switch]$Help)
$ErrorActionPreference='Stop'
if($Help){Write-Output 'backup.ps1 -Source ABS_DATA_DIR -Destination ABS_NEW_BACKUP_DIR -AppStopped -ConfirmBackup';exit 0}
if(-not $Source){$Source=if($env:PHONE_LIFE_HOME){$env:PHONE_LIFE_HOME}else{Join-Path $env:USERPROFILE '.phone-life'}}
if(-not $AppStopped -or -not $ConfirmBackup){throw 'Stop Phone Life fully first, then explicitly supply -AppStopped -ConfirmBackup. Never copy a live SQLite/WAL database.'}
$src=(Resolve-Path -LiteralPath $Source).Path
if(-not (Get-Item -LiteralPath $src).PSIsContainer){throw 'Source must be a data directory.'}
if(-not $Destination -or $Destination -notmatch '^(?:[A-Za-z]:[\\/]|\\\\[^\\]+\\[^\\]+\\)'){throw 'Destination must be an explicit absolute NEW directory.'}
$dst=[IO.Path]::GetFullPath($Destination)
if(Test-Path -LiteralPath $dst){throw 'Backup destination already exists; no overwrite permitted.'}
if($dst.StartsWith($src.TrimEnd('\')+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Destination must not be inside source.'}
Write-Output "Confirmed backup source: $src -> NEW destination: $dst"
New-Item -ItemType Directory -Path $dst | Out-Null
Get-ChildItem -LiteralPath $src -Force | Copy-Item -Destination $dst -Recurse -Force
Write-Output 'Offline copy completed, including any SQLite WAL/SHM sidecars. Backup may contain private memories; store securely. No secrets printed.'
