@echo off
setlocal
cd /d "%~dp0"
title Farm Kitchen - Desktop Pilot (phones on the tailnet)
set "NODE_OPTIONS="
set "NODE_PATH="
set "NODE=node.exe"
if exist "%~dp0runtime\node.exe" set "NODE=%~dp0runtime\node.exe"
"%NODE%" -e "process.exit(process.versions.node.split('.')[0]==='24'?0:1)" >nul 2>&1
if errorlevel 1 (
  echo Node.js 24 is needed. Use a portable Node 24 in the runtime folder.
  echo See DESKTOP.md for instructions. No system changes were made.
  pause
  exit /b 1
)
rem Reads the phone address from public-origin.txt in the local pilot profile. See DESKTOP.md.
"%NODE%" "%~dp0family\desktop.mjs" --pilot --reader --auto-read --origin-file --open
if errorlevel 1 pause
