@echo off
rem Delayed expansion starts off, so a path or argument containing ! is seen as written (#101 N2).
setlocal DisableDelayedExpansion
rem Resolve node.exe from PATH or Program Files only, before changing into this folder, so a
rem node.exe inside the checkout can never run (#97 F6). where $PATH: never searches the current folder.
rem Subroutine for the where.exe loop below, jumped over by goto :main. Inside the for loop,
rem %CANDIDATE:~1,2% would be expanded before the loop runs, and %%N does not support substrings.
rem Delayed expansion is off here, so the check runs in this subroutine, where %...% is read when
rem it is called. Only a drive-letter absolute result such as C:\... is used (#98 N2, #109 F4).
goto :main
:pick_node
set "CANDIDATE=%~1"
if "%CANDIDATE:~1,2%"==":\" set "NODE=%CANDIDATE%"
exit /b 0
:main
set "NODE="
rem where.exe is called by its absolute System32 path, so a where.* in the clone never runs (#98 N2).
for /f "delims=" %%N in ('"%SystemRoot%\System32\where.exe" $PATH:node.exe 2^>nul') do if not defined NODE call :pick_node "%%N"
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
rem With delayed expansion, ! in the clone path, the node path, %ProgramFiles% or an argument would be
rem removed and node would not start. Refuse early with a clear message instead (#101 N2).
set "BANG_FOUND="
set "CHECK=%~dp0"
if not "%CHECK%"=="%CHECK:!=%" set "BANG_FOUND=1"
set "CHECK=%NODE%"
if not "%CHECK%"=="%CHECK:!=%" set "BANG_FOUND=1"
set "CHECK=%ProgramFiles%"
if not "%CHECK%"=="%CHECK:!=%" set "BANG_FOUND=1"
set "CHECK=%*"
if defined CHECK if not "%CHECK%"=="%CHECK:!=%" set "BANG_FOUND=1"
if defined BANG_FOUND (
  echo The live launcher cannot start because a folder path, the Node.js path or an argument contains "!".
  echo Move the clone to a folder without "!" in its name, or remove "!" from the argument. Nothing was started.
  pause
  exit /b 1
)
"%NODE%" -e "process.exit(process.versions.node.split('.')[0]==='24'?0:1)" >nul 2>&1
if errorlevel 1 (
  echo Node.js 24 is needed. See DESKTOP.md. No system changes were made.
  pause
  exit /b 1
)
rem Follows this clone's branch, or -PR <number> [-AllowDraft] / -Branch <name>. See DESKTOP.md.
rem Keep the launch on one line: an update may rewrite this file while it runs.
rem Save node's exit code before pause (which resets it), so refusals exit nonzero (#99).
rem Delayed expansion is turned on only here, for !ERRORLEVEL! and !code! on the launch line (#109 F4).
setlocal EnableDelayedExpansion
"%NODE%" "%~dp0family\live.mjs" %* & set "code=!ERRORLEVEL!" & pause & exit /b !code!
