@echo off
setlocal DisableDelayedExpansion
cd /d "%~dp0"
if exist ".venv\Scripts\python.exe" (
  ".venv\Scripts\python.exe" -m app.recovery %*
) else (
  py -3.11 -m app.recovery %*
)
exit /b %errorlevel%
