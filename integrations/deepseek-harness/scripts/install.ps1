<#
.SYNOPSIS
Install a local release bundle through the official DSH profile package manager.
.DESCRIPTION
Default prints the preferred existing GUI Plugin Manager procedure. -UseCli -ConfirmInstall explicitly performs dsh plugin --profile NAME add --workspace-root LOCAL.tgz. Does not edit core, git, PATH, startup tasks or secrets.
#>
[CmdletBinding()]
param([string]$Artifact,[string]$Profile='desktop',[string]$DshCommand='dsh',[switch]$UseCli,[switch]$ConfirmInstall,[switch]$Help)
$ErrorActionPreference='Stop'
if($Help){ Write-Output 'install.ps1 -Artifact LOCAL.tgz [-Profile desktop] [-DshCommand PATH] [-UseCli -ConfirmInstall]'; exit 0 }
$root=Split-Path $PSScriptRoot -Parent
if(-not $Artifact){
 $files=@(Get-ChildItem -LiteralPath (Join-Path $root 'artifacts') -Filter 'dsh-phone-life-*.tgz' -File -ErrorAction SilentlyContinue)
 if($files.Count -ne 1){throw 'Specify -Artifact explicitly; automatic selection requires exactly one local artifacts/dsh-phone-life-*.tgz.'}
 $Artifact=$files[0].FullName
}
$absolute=(Resolve-Path -LiteralPath $Artifact).Path
if([IO.Path]::GetExtension($absolute) -ne '.tgz'){throw 'Artifact must be a local .tgz release archive.'}
if($Profile -notmatch '^[A-Za-z0-9_-]+$'){throw 'Invalid profile name.'}
Write-Output "Local artifact: $absolute"
Write-Output 'Preferred: existing DSH GUI -> Plugins -> Add plugin -> paste the full local artifact path -> inspect -> review compatibility/build consent -> install/enable -> follow any restart-required message.'
if(-not $UseCli){Write-Output 'No installation performed. To opt in to official CLI dependency installation, add -UseCli -ConfirmInstall.';exit 0}
if(-not $ConfirmInstall){throw 'CLI installation requires -ConfirmInstall. Package installation can execute approved package lifecycle behavior.'}
$command=Get-Command $DshCommand -ErrorAction Stop
if($Profile -eq 'desktop'){
 if($command.Source -notlike '*runtime*cli*bin*dsh.cmd'){throw 'For desktop use the Desktop installation resources/runtime/cli/bin/dsh.cmd via -DshCommand. Ordinary npm DSH CLI rejects reserved desktop profile.'}
}
& $command.Source plugin --profile $Profile add --workspace-root $absolute
if($LASTEXITCODE -ne 0){throw "DSH plugin manager exited with status $LASTEXITCODE"}
Write-Output 'Dependency installed through official CLI; inspect/enable bundle in the existing GUI and honor restart-required. Do not assume a running GUI hot-reloaded.'
