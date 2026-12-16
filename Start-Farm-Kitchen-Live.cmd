@echo off
setlocal EnableDelayedExpansion
rem Resolve node.exe from PATH or Program Files only, before changing into this folder, so a
rem node.exe inside the checkout can never run (#97 F6). where $PATH: never searches the current folder.
set "NODE="
rem where.exe is called by its absolute System32 path, so a where.* in the clone never runs (#98 N2).
for /f "delims=" %%N in ('"%SystemRoot%\System32\where.exe" $PATH:node.exe 2^>nul') do if not defined NODE (set "CANDIDATE=%%N" & if "!CANDIDATE:~1,2!"==":\" set "NODE=%%N")
if not defined NODE if exist "%ProgramFiles%\nodejs\node.exe" set "NODE=%ProgramFiles%\nodejs\node.exe"
if not defined NODE (
  echo Node.js 24 is needed. See DESKTOP.md. No system changes were made.
  pause
  exit /b 1
)
cd /d "%~dp0"
title Farm Kitchen - Live Pilot
set "NODE_OPTIONS="
set "NODE_PATH="
"%NODE%" -e "process.exit(process.versions.node.split('.')[0]==='24'?0:1)" >nul 2>&1
if errorlevel 1 (
  echo Node.js 24 is needed. See DESKTOP.md. No system changes were made.
  pause
  exit /b 1
)
rem Follows this clone's branch, or -PR <number> [-AllowDraft] / -Branch <name>. See DESKTOP.md.
rem Keep the launch on one line: an update may rewrite this file while it runs.
rem Save node's exit code before pause (which resets it), so refusals exit nonzero (#99).
"%NODE%" "%~dp0family\live.mjs" %* & set "code=!ERRORLEVEL!" & pause & exit /b !code!
