@echo off
setlocal
cd /d "%~dp0" || exit /b 1
if exist ".venv\Scripts\python.exe" (
  ".venv\Scripts\python.exe" -m scripts.verify_connectors %*
) else (
  py -3.11 -m scripts.verify_connectors %*
)
exit /b %errorlevel%
