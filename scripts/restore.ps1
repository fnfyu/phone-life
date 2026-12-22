<#
.SYNOPSIS
Restore backup to a NEW directory only, never overwrite live data.
#>
[CmdletBinding()]
param([string]$Backup,[string]$Destination,[switch]$AppStopped,[switch]$ConfirmRestore,[switch]$Help)
$ErrorActionPreference='Stop'
if($Help){Write-Output 'restore.ps1 -Backup ABS_BACKUP_DIR -Destination ABS_NEW_DATA_DIR -AppStopped -ConfirmRestore';exit 0}
if(-not $AppStopped -or -not $ConfirmRestore){throw 'Stop Phone Life fully and supply -AppStopped -ConfirmRestore. Back up current data before switching configuration.'}
if(-not $Backup -or -not $Destination -or $Backup -notmatch '^(?:[A-Za-z]:[\\/]|\\\\[^\\]+\\[^\\]+\\)' -or $Destination -notmatch '^(?:[A-Za-z]:[\\/]|\\\\[^\\]+\\[^\\]+\\)'){throw 'Backup and Destination must be explicit absolute directory paths.'}
$src=(Resolve-Path -LiteralPath $Backup).Path
if(-not (Get-Item -LiteralPath $src).PSIsContainer){throw 'Backup must be a directory.'}
$dst=[IO.Path]::GetFullPath($Destination)
if(Test-Path -LiteralPath $dst){throw 'Restore target must be NEW; existing data is never overwritten.'}
if($dst.StartsWith($src.TrimEnd('\')+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Destination must not be inside backup.'}
Write-Output "Confirmed restore: $src -> NEW destination: $dst"
New-Item -ItemType Directory -Path $dst | Out-Null
Get-ChildItem -LiteralPath $src -Force | Copy-Item -Destination $dst -Recurse -Force
Write-Output "Restore copy completed. It is NOT active. Back up current data, then start Phone Life with --data '$dst'. Never replace in-use SQLite/WAL files. Verify configuration, budgets and paused mode before Start."
