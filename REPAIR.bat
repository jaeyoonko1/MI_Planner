@echo off
setlocal DisableDelayedExpansion
chcp 65001 >nul
call "%~dp0START.bat" -Repair %*
set "RESULT=%errorlevel%"
if "%~1"=="" pause
exit /b %RESULT%
