@echo off
setlocal DisableDelayedExpansion
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" (
  if exist "START.bat" (
    echo Run .\START.bat or .\START.bat -NoBrowser from this folder.
  ) else (
    echo [ERROR] .venv not found. See the README setup instructions.
  )
  pause
  exit /b 1
)
".venv\Scripts\python.exe" -m app.windows_update run --restart %*
set "RESULT=%errorlevel%"
pause
exit /b %RESULT%
