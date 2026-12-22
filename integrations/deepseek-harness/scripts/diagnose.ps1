<#
.SYNOPSIS
Read-only local tool/config diagnostics; never contacts a phone or starts adb daemon.
#>
[CmdletBinding()]
param([string]$AdbPath,[string]$PythonCommand='python',[string]$NodeCommand='node',[string]$DshCommand='dsh',[switch]$Help)
$ErrorActionPreference='Stop'
if($Help){Write-Output 'diagnose.ps1 [-AdbPath OFFICIAL_ADB] [-PythonCommand PATH] [-NodeCommand PATH] [-DshCommand PATH]';exit 0}
Write-Output "PowerShell: $($PSVersionTable.PSVersion)"
foreach($entry in @(@{Name='Python';Cmd=$PythonCommand;Arg='--version'},@{Name='Node';Cmd=$NodeCommand;Arg='--version'},@{Name='DSH';Cmd=$DshCommand;Arg='--version'})){
 $cmd=Get-Command $entry.Cmd -ErrorAction SilentlyContinue
 if($cmd){Write-Output "$($entry.Name) executable: $($cmd.Source)";& $cmd.Source $entry.Arg;if($LASTEXITCODE -ne 0){Write-Warning "$($entry.Name) version command failed: $LASTEXITCODE"}}else{Write-Warning "$($entry.Name) not found"}
}
$profileRoot=if($env:DSH_HOME){$env:DSH_HOME}else{Join-Path $env:USERPROFILE '.dsh'}
Write-Output "DSH configuration directory: $profileRoot (exists: $(Test-Path -LiteralPath $profileRoot))"
Write-Output "Phone Life data directory: $(Join-Path $profileRoot 'phone-life')"
foreach($k in @('ANDROID_HOME','ANDROID_SDK_ROOT')){$v=[Environment]::GetEnvironmentVariable($k);if($v){Write-Output "$k path: $v (exists: $(Test-Path -LiteralPath $v))"}}
$adbs=@(Get-Command adb -All -ErrorAction SilentlyContinue)
foreach($a in $adbs){Write-Output "PATH adb candidate: $($a.Source)"}
if(-not $AdbPath -and $adbs.Count){$AdbPath=$adbs[0].Source}
if($AdbPath){
 $absolute=(Resolve-Path -LiteralPath $AdbPath).Path
 $item=Get-Item -LiteralPath $absolute
 Write-Output "adb path: $absolute; bytes: $($item.Length); modified: $($item.LastWriteTime.ToString('o'))"
 Write-Output "adb SHA256: $((Get-FileHash -LiteralPath $absolute -Algorithm SHA256).Hash)"
 try{$zone=Get-Content -LiteralPath $absolute -Stream Zone.Identifier -ErrorAction Stop;$zone | Where-Object {$_ -match '^(ZoneId|HostUrl|ReferrerUrl)='} | ForEach-Object {if($_ -match '^(HostUrl|ReferrerUrl)=(.+)$'){try{$u=[uri]$Matches[2];Write-Output "$($Matches[1])=$($u.GetLeftPart([UriPartial]::Path))"}catch{Write-Output 'Download source URL is unparsable (redacted).'}}else{Write-Output $_}}}catch{Write-Output 'No readable download provenance stream.'}
 if($absolute -match '[\\/]Windows[\\/](System32|SysWOW64)[\\/]'){Write-Warning 'Legacy Windows-directory adb excluded: version/start-server/devices NOT executed. Use an explicit official platform-tools path.'}else{& $absolute version;if($LASTEXITCODE -ne 0){Write-Warning "adb version failed: $LASTEXITCODE"}}
}else{Write-Warning 'No adb executable located. Run install-platform-tools.ps1 only after explicit download consent.'}
Write-Output 'Credentials, .env contents, model keys and effective config were not printed. No adb devices/start-server, Portal call, screenshot or phone action executed.'
