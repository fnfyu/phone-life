[CmdletBinding()]
param(
  [int]$Port = 19878,
  [string]$DataDirectory,
  [switch]$Help
)

$ErrorActionPreference = 'Stop'

if ($Help) {
  Write-Output 'stop.ps1 [-Port 19878] [-DataDirectory PATH]'
  exit 0
}

$root = Split-Path $PSScriptRoot -Parent
$electronExe = Join-Path $root 'node_modules\electron\dist\electron.exe'
$mainScript = Join-Path $root 'electron\main.mjs'
$stoppedAny = $false

# 1. 若桌面端正在运行，通过单实例 --quit 触发优雅退出（IPC 通知后端释放资源并关闭窗口）
$expectedExe = $electronExe.ToLowerInvariant()
$expectedMain = $mainScript.ToLowerInvariant()
$desktopProcs = @(
  Get-CimInstance Win32_Process -Filter "Name='electron.exe'" -ErrorAction SilentlyContinue |
    Where-Object {
      $cmd = if ($_.CommandLine) { $_.CommandLine.ToLowerInvariant() } else { '' }
      $exe = if ($_.ExecutablePath) { $_.ExecutablePath.ToLowerInvariant() } else { '' }
      (-not $cmd.Contains('--type=')) -and (
        $cmd.Contains($expectedMain) -or
        ($exe -eq $expectedExe -and ($cmd.Contains('electron\main.mjs') -or $cmd.Contains('electron/main.mjs')))
      )
    }
)

if ($desktopProcs.Count -gt 0 -and (Test-Path -LiteralPath $electronExe -PathType Leaf)) {
  $previousRunAsNode = $env:ELECTRON_RUN_AS_NODE
  Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
  try {
    Start-Process -FilePath $electronExe -ArgumentList @($mainScript, '--quit') -WorkingDirectory $root -WindowStyle Hidden
  } finally {
    if ($null -ne $previousRunAsNode) {
      $env:ELECTRON_RUN_AS_NODE = $previousRunAsNode
    }
  }
  $deadline = (Get-Date).AddSeconds(10)
  while ((Get-Date) -lt $deadline) {
    $alive = $desktopProcs | Where-Object { Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue }
    if (-not $alive) {
      break
    }
    Start-Sleep -Milliseconds 150
  }
  Write-Output '已优雅退出 Phone Life 桌面端。'
  $stoppedAny = $true
}

# 2. 检查是否还有独立运行的后端 CLI 实例，通过本机控制通道优雅停止
$nodePath = Join-Path $root 'runtime\node.exe'
if (-not (Test-Path -LiteralPath $nodePath -PathType Leaf)) {
  $nodeCommand = Get-Command node -CommandType Application -ErrorAction SilentlyContinue
  if ($nodeCommand) { $nodePath = $nodeCommand.Source }
}

if ($nodePath -and (Test-Path -LiteralPath (Join-Path $root 'lib\cli.js') -PathType Leaf)) {
  Push-Location $root
  $prevPref = $ErrorActionPreference
  try {
    $cliArgs = @('--no-warnings', 'lib/cli.js', '--stop', '--port', "$Port")
    if ($DataDirectory) { $cliArgs += @('--data', $DataDirectory) }
    $ErrorActionPreference = 'Continue'
    $output = & $nodePath @cliArgs 2>&1
    $exitCode = $LASTEXITCODE
    $ErrorActionPreference = $prevPref
    $lines = @($output | ForEach-Object { $_.ToString() })
    if ($exitCode -ne 0) {
      throw ($lines -join "`n")
    }
    $text = ($lines -join "`n").Trim()
    if ($text -and (-not $stoppedAny -or -not $text.Contains('未发现正在运行'))) {
      Write-Output $text
    }
  } finally {
    $ErrorActionPreference = $prevPref
    Pop-Location
  }
} elseif (-not $stoppedAny) {
  Write-Output '未发现正在运行的 Phone Life 实例。'
}
