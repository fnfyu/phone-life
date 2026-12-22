<#
.SYNOPSIS
Open the existing DSH GUI or explicitly boot an ordinary web profile.
.DESCRIPTION
Never starts a second service unless -LaunchWeb is supplied. Desktop profile is owned by Electron. No silent autostart registration.
#>
[CmdletBinding()]
param([string]$GuiUrl='http://127.0.0.1:19387',[string]$DshCommand='dsh',[string]$Profile='web',[switch]$LaunchWeb,[switch]$OpenBrowser,[switch]$Help)
$ErrorActionPreference='Stop'
if($Help){Write-Output 'start.ps1 [-GuiUrl http://127.0.0.1:19387] [-OpenBrowser] [-LaunchWeb -Profile web -DshCommand PATH]';exit 0}
$uri=[uri]$GuiUrl
if($uri.Scheme -notin @('http','https') -or $uri.Host -notin @('127.0.0.1','localhost','::1')){throw 'GuiUrl must be loopback HTTP(S).'}
if($LaunchWeb){
 if($Profile -eq 'desktop' -or $Profile -notmatch '^[A-Za-z0-9_-]+$'){throw 'Explicit web launch requires a valid non-desktop profile.'}
 Write-Warning 'This explicitly starts a profile; it does not update an existing Desktop GUI. Check port conflicts first.'
 $command=Get-Command $DshCommand -ErrorAction Stop
 & $command.Source --profile $Profile
 if($LASTEXITCODE -ne 0){throw "DSH exited with status $LASTEXITCODE"}
}else{
 try{$r=Invoke-WebRequest -Uri $GuiUrl -TimeoutSec 5 -UseBasicParsing;Write-Output "Existing GUI HTTP $($r.StatusCode): $GuiUrl"}catch{if($_.Exception.Response -and [int]$_.Exception.Response.StatusCode -eq 401){Write-Output "Existing GUI requires authentication (HTTP 401): $GuiUrl"}else{throw 'Existing GUI is not reachable. Launch installed DeepSeek Harness manually; do not start a replacement server to update it.'}}
 if($OpenBrowser){Start-Process $GuiUrl}
 Write-Output 'Open Phone Life in the existing GUI. It remains stopped/paused until explicit user Start and required consent. No scheduled startup configured.'
}
