$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$sdk = Join-Path $repo '.toolchain\android-sdk'
$gradle = Join-Path $repo '.toolchain\gradle-8.13\bin\gradle.bat'
$project = Join-Path $repo 'android\voice-bridge'
$sourceApk = Join-Path $project 'app\build\outputs\apk\debug\app-debug.apk'
$assetDirectory = Join-Path $repo 'assets'
$assetApk = Join-Path $assetDirectory 'phone-life-voice-bridge.apk'
$modelZip = Join-Path $project 'app\src\main\assets\vosk-model-small-cn-0.22.zip'

if (!(Test-Path -LiteralPath (Join-Path $repo 'package.json')) -or !(Test-Path -LiteralPath (Join-Path $project 'settings.gradle'))) {
    throw "Script must run from the dsh-phone-life source workspace: $repo"
}
if (!(Test-Path -LiteralPath (Join-Path $sdk 'platforms\android-36\android.jar'))) {
    throw "Install Android SDK platform 36 under $sdk first."
}
if (!(Test-Path -LiteralPath $gradle)) {
    throw "Install Gradle 8.13 under $((Join-Path $repo '.toolchain')) first."
}
if (!(Test-Path -LiteralPath $modelZip)) {
    throw "The bundled offline Mandarin recognition model is missing: $modelZip"
}
$hashOutput = @(& certutil.exe -hashfile $modelZip SHA256)
if ($LASTEXITCODE -ne 0) { throw "Could not verify the bundled model archive: $modelZip" }
$modelHash = $null
foreach ($line in $hashOutput) {
    if ([string]$line -match '^\s*([0-9a-fA-F]{64})\s*$') { $modelHash = $Matches[1].ToLowerInvariant(); break }
}
if ($modelHash -ne '3af8b0e7e0f835ae9d414ce5df580237a3cfb08d586c9fbbb0f7ff29ad5b14ba') {
    throw "Bundled offline Mandarin model failed its pinned SHA-256 check: $modelZip"
}

$env:ANDROID_SDK_ROOT = $sdk
$env:ANDROID_HOME = $sdk
$env:GRADLE_USER_HOME = Join-Path $repo '.toolchain\gradle-home'
& $gradle '--no-daemon' '--console=plain' ':app:assembleDebug' -p $project
if ($LASTEXITCODE -ne 0) { throw "Voice bridge build failed with exit code $LASTEXITCODE" }
if (!(Test-Path -LiteralPath $sourceApk)) { throw 'Gradle reported success but the debug APK is missing.' }
New-Item -ItemType Directory -Path $assetDirectory -Force | Out-Null
Copy-Item -LiteralPath $sourceApk -Destination $assetApk -Force
Write-Output "Built Phone Life Voice Bridge APK: $assetApk"
