[CmdletBinding()]
param(
  [int]$Port = 19878,
  [string]$DataDirectory,
  [switch]$NoBrowser,
  [switch]$Web,
  [switch]$Autostart,
  [switch]$Foreground,
  [switch]$Help
)

$ErrorActionPreference = 'Stop'
if ($Help) {
  Write-Output 'start.ps1 [-Port 19878] [-DataDirectory PATH] [-NoBrowser] [-Web] [-Autostart] [-Foreground]'
  exit 0
}

$root = Split-Path $PSScriptRoot -Parent
$nodePath = Join-Path $root 'runtime\node.exe'
if (-not (Test-Path -LiteralPath $nodePath -PathType Leaf)) {
  $nodeCommand = Get-Command node -CommandType Application -ErrorAction SilentlyContinue
  if (-not $nodeCommand) {
    throw 'Node.js is missing. Extract the complete Phone Life release, including runtime\node.exe.'
  }
  $nodePath = $nodeCommand.Source
}

Push-Location $root
try {
  if (-not (Test-Path -LiteralPath 'lib/cli.js') -or -not (Test-Path -LiteralPath 'lib/server.js') -or -not (Test-Path -LiteralPath 'web/app.js')) {
    & $nodePath scripts/build.mjs
    if ($LASTEXITCODE -ne 0) { throw 'Build failed. Run pnpm install first.' }
  }
  $electronExe = Join-Path $root 'node_modules\electron\dist\electron.exe'
  if ((-not $NoBrowser) -and (-not $Web) -and (Test-Path -LiteralPath $electronExe -PathType Leaf)) {
    $previousRunAsNode = $env:ELECTRON_RUN_AS_NODE
    $previousNode = $env:PHONE_LIFE_NODE
    Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
    $env:PHONE_LIFE_NODE = $nodePath
    try {
      $electronArgs = @((Join-Path $root 'electron\main.mjs'), '--port', "$Port")
      if ($DataDirectory) { $electronArgs += @('--data', $DataDirectory) }
      if ($Autostart) { $electronArgs += '--autostart' }
      if ($Foreground) {
        & $electronExe @electronArgs
        if ($LASTEXITCODE -ne 0) { throw "Phone Life Desktop exited with status $LASTEXITCODE" }
      } else {
        Start-Process -FilePath $electronExe -ArgumentList $electronArgs -WorkingDirectory $root
      }
    } finally {
      if ($null -ne $previousRunAsNode) { $env:ELECTRON_RUN_AS_NODE = $previousRunAsNode }
      if ($null -ne $previousNode) { $env:PHONE_LIFE_NODE = $previousNode } else { Remove-Item Env:PHONE_LIFE_NODE -ErrorAction SilentlyContinue }
    }
  } else {
    $appArgs = @('lib/cli.js', '--port', "$Port")
    if ($DataDirectory) { $appArgs += @('--data', $DataDirectory) }
    if (-not $NoBrowser) { $appArgs += '--open' }
    & $nodePath @appArgs
    if ($LASTEXITCODE -ne 0) { throw "Phone Life exited with status $LASTEXITCODE" }
  }
} finally {
  Pop-Location
}
