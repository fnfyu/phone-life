[CmdletBinding()]
param()
$ErrorActionPreference='Stop'
$root=Join-Path ([IO.Path]::GetTempPath()) ('phone-life-copy-test-'+[guid]::NewGuid().ToString('N'))
$source=Join-Path $root 'source';$backup=Join-Path $root 'backup';$restored=Join-Path $root 'restored'
New-Item -ItemType Directory -Path $source | Out-Null
try {
 Set-Content -LiteralPath (Join-Path $source 'fixture.txt') -Value 'offline synthetic fixture only' -Encoding UTF8
 & (Join-Path $PSScriptRoot 'backup.ps1') -Source $source -Destination $backup -AppStopped -ConfirmBackup
 & (Join-Path $PSScriptRoot 'restore.ps1') -Backup $backup -Destination $restored -AppStopped -ConfirmRestore
 $expected=(Get-FileHash -LiteralPath (Join-Path $source 'fixture.txt')).Hash
 if((Get-FileHash -LiteralPath (Join-Path $restored 'fixture.txt')).Hash -ne $expected){throw 'Restored fixture hash mismatch'}
 $blocked=$false
 try { & (Join-Path $PSScriptRoot 'restore.ps1') -Backup $backup -Destination $restored -AppStopped -ConfirmRestore } catch { if($_.Exception.Message -notmatch 'NEW'){throw};$blocked=$true }
 if(-not $blocked){throw 'Existing restore destination was not refused'}
 Write-Output 'PASS: synthetic offline backup/restore hashes match; existing destination rejected. No user database touched.'
} finally {
 $resolved=(Resolve-Path -LiteralPath $root).Path
 $expectedRoot=Join-Path ([IO.Path]::GetTempPath()) ([IO.Path]::GetFileName($root))
 if($resolved -ne $expectedRoot -or [IO.Path]::GetFileName($resolved) -notlike 'phone-life-copy-test-*'){throw 'Cleanup target verification failed'}
 Remove-Item -LiteralPath $resolved -Recurse -Force
}
