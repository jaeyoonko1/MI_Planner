@echo off
setlocal DisableDelayedExpansion
"%SystemRoot%\System32\chcp.com" 65001 >nul
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0scripts\windows_bootstrap.ps1" %*
set "RESULT=%errorlevel%"
if not "%RESULT%"=="0" if "%~1"=="" pause
exit /b %RESULT%
