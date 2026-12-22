param(
  [string]$Serial = '',
  [string]$AdbPath = (Join-Path $PSScriptRoot '..\tools\google-platform-tools\platform-tools\adb.exe')
)

$ErrorActionPreference = 'Stop'

if (-not (Test-Path $AdbPath)) {
  $AdbPath = 'adb'
}

if (-not $Serial) {
  $lines = & $AdbPath devices | Select-String '\tdevice$'
  if (-not $lines) {
    throw '未检测到已授权连接的 Android 设备，请先连接 USB 并开启调试。'
  }
  $Serial = ($lines[0].Line -split '\t')[0].Trim()
}

Write-Host "Target device: $Serial" -ForegroundColor Cyan

$packages = @('com.dsh.phonelife.voice', 'com.mobilerun.portal')
foreach ($pkg in $packages) {
  Write-Host "Stabilizing $pkg ..."
  & $AdbPath -s $Serial shell dumpsys deviceidle whitelist "+$pkg" | Out-Null
  & $AdbPath -s $Serial shell appops set $pkg AUTO_REVOKE_PERMISSIONS_IF_UNUSED ignore
  & $AdbPath -s $Serial shell appops set $pkg RUN_IN_BACKGROUND allow
  & $AdbPath -s $Serial shell appops set $pkg RUN_ANY_IN_BACKGROUND allow
  & $AdbPath -s $Serial shell appops set $pkg WAKE_LOCK allow
  & $AdbPath -s $Serial shell appops set $pkg START_FOREGROUND allow
  & $AdbPath -s $Serial shell cmd app_hibernation set-state $pkg false
  & $AdbPath -s $Serial shell am set-standby-bucket $pkg active
}

# 允许 Phone Life 语音桥使用内部音轨投影、录音与悬浮窗
& $AdbPath -s $Serial shell appops set com.dsh.phonelife.voice PROJECT_MEDIA allow
& $AdbPath -s $Serial shell appops set com.dsh.phonelife.voice RECORD_AUDIO allow
& $AdbPath -s $Serial shell appops set com.dsh.phonelife.voice SYSTEM_ALERT_WINDOW allow

# 保持插电常亮（AC + USB + 无线 = 7）
& $AdbPath -s $Serial shell settings put global stay_on_while_plugged_in 7

# 关闭 Mobilerun Portal 多余的 8081 WebSocket 服务与 Toast 提示（保留 Phone Life 中文输入所需的 8080 HTTP）
& $AdbPath -s $Serial shell content insert --uri content://com.mobilerun.portal/toggle_websocket_server --bind enabled:b:false | Out-Null
& $AdbPath -s $Serial shell appops set com.mobilerun.portal TOAST_WINDOW ignore | Out-Null

# 确保无障碍服务与输入法保持启用
$acc = (& $AdbPath -s $Serial shell settings get secure enabled_accessibility_services).Trim()
$needVoice = 'com.dsh.phonelife.voice/.PhoneLifeAccessibilityService'
$needPortal = 'com.mobilerun.portal/com.mobilerun.portal.service.MobilerunAccessibilityService'
$parts = @()
if ($acc -and $acc -ne 'null') { $parts = $acc -split ':' | Where-Object { $_ } }
if ($parts -notcontains $needVoice) { $parts += $needVoice }
if ($parts -notcontains $needPortal) { $parts += $needPortal }
& $AdbPath -s $Serial shell settings put secure enabled_accessibility_services ($parts -join ':')
& $AdbPath -s $Serial shell settings put secure accessibility_enabled 1

Write-Host "`nVerification:" -ForegroundColor Green
foreach ($pkg in $packages) {
  $revoke = (& $AdbPath -s $Serial shell appops get $pkg AUTO_REVOKE_PERMISSIONS_IF_UNUSED | Out-String).Trim()
  $hib = (& $AdbPath -s $Serial shell cmd app_hibernation get-state $pkg | Out-String).Trim()
  $procId = (& $AdbPath -s $Serial shell pidof $pkg | Out-String).Trim()
  Write-Host "  $pkg | pid=$procId | hibernation=$hib | $revoke"
}
$pm = (& $AdbPath -s $Serial shell appops get com.dsh.phonelife.voice PROJECT_MEDIA | Out-String).Trim()
Write-Host "  PROJECT_MEDIA: $pm"
Write-Host "Done." -ForegroundColor Green
