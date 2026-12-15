@echo off
setlocal
cd /d "%~dp0"
title Farm Kitchen - Live Pilot
set "NODE_OPTIONS="
set "NODE_PATH="
set "NODE=node.exe"
if exist "%~dp0runtime\node.exe" set "NODE=%~dp0runtime\node.exe"
"%NODE%" -e "process.exit(process.versions.node.split('.')[0]==='24'?0:1)" >nul 2>&1
if errorlevel 1 (
  echo Node.js 24 is needed. See DESKTOP.md. No system changes were made.
  pause
  exit /b 1
)
where git.exe >nul 2>&1 || if exist "%ProgramFiles%\Git\cmd\git.exe" set "PATH=%ProgramFiles%\Git\cmd;%PATH%"
where git.exe >nul 2>&1 || (echo Git for Windows is needed. See DESKTOP.md. No system changes were made.& pause & exit /b 1)
rem Follows this clone's branch, or -PR <number> / -Branch <name>. See DESKTOP.md.
rem Keep the launch on one line: an update may rewrite this file while it runs.
"%NODE%" "%~dp0family\live.mjs" %* & pause & exit /b
