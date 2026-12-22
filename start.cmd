@echo off
setlocal
cd /d "%~dp0"
if "%~1"=="" (
  if exist "%~dp0node_modules\electron\dist\electron.exe" (
    set "ELECTRON_RUN_AS_NODE="
    start "" /D "%~dp0" "%~dp0node_modules\electron\dist\electron.exe" "%~dp0electron\main.mjs"
    exit /b 0
  )
)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start.ps1" %*
if errorlevel 1 pause
