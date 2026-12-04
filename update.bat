@echo off
setlocal EnableExtensions
chcp 65001 >nul
cd /d "%~dp0"
echo MI_Planner 업데이트
echo.

where git >nul 2>&1
if errorlevel 1 (
  echo [오류] git을 찾을 수 없어요. Git for Windows가 설치돼 있어야 해요.
  pause
  exit /b 1
)
if not exist ".git" (
  echo [안내] 이 폴더는 git으로 받은 폴더가 아니에요. README의 "빠른 시작"대로 새로 clone해 주세요.
  pause
  exit /b 1
)

rem 1) 실행 중인 서버(127.0.0.1:8765)가 있으면 종료 여부를 묻는다.
set "SERVER_PID="
for /f "tokens=5" %%P in ('netstat -ano ^| findstr /R /C:"127.0.0.1:8765 .*LISTENING"') do set "SERVER_PID=%%P"
if defined SERVER_PID (
  echo [안내] 플래너 서버가 실행 중이에요. PID %SERVER_PID% 업데이트 전에 종료해야 해요.
  choice /C YN /M "지금 종료할까요"
  if errorlevel 2 (
    echo 종료하지 않아 업데이트를 중단해요. 서버 창을 닫고 다시 실행해 주세요.
    pause
    exit /b 1
  )
  taskkill /PID %SERVER_PID% /T /F >nul 2>&1
  timeout /t 2 /nobreak >nul
)

rem 2) 최신 이력을 받고, 이어 붙일 수 있는 폴더인지 확인한다.
echo 최신 변경을 확인하는 중...
git fetch origin
if errorlevel 1 (
  echo [오류] 원격에서 가져오지 못했어요. 네트워크와 저장소 주소를 확인해 주세요.
  pause
  exit /b 1
)
git merge-base --is-ancestor HEAD origin/main
if errorlevel 1 (
  echo.
  echo [중단] 이 폴더의 이력이 현재 저장소와 이어지지 않아요. 옛 이력 폴더이거나 로컬 커밋이 있어요.
  echo        pull하지 않았어요. 폴더를 새로 clone한 뒤 아래 항목만 복사해 주세요.
  echo          data\
  echo          vault\
  echo          config\local.json
  echo          docs\voc-assets\
  echo        새 clone 후에는 README의 "빠른 시작" 순서로 venv를 만들고 run.bat을 실행하세요.
  pause
  exit /b 1
)

rem 3) 받아 온 변경만 이어 붙인다. 데이터(data, vault, config)는 건드리지 않는다.
for /f %%H in ('git rev-parse HEAD') do set "OLD_HEAD=%%H"
git pull --ff-only origin main
if errorlevel 1 (
  echo [오류] 업데이트하지 못했어요. 수정한 파일이 있으면 되돌리거나 저장한 뒤 다시 시도해 주세요.
  pause
  exit /b 1
)

rem 4) requirements가 바뀌었으면 의존성을 갱신한다.
git diff --quiet %OLD_HEAD% HEAD -- requirements.txt
if errorlevel 1 (
  echo requirements.txt가 바뀌어 의존성을 갱신해요.
  if not exist ".venv\Scripts\python.exe" (
    echo [오류] .venv가 없어요. README의 "빠른 시작"대로 가상환경을 만들어 주세요.
    pause
    exit /b 1
  )
  if exist "wheels" (
    ".venv\Scripts\python.exe" -m pip install --no-index --find-links wheels -r requirements.txt
  ) else (
    ".venv\Scripts\python.exe" -m pip install -r requirements.txt
  )
  if errorlevel 1 (
    echo [오류] 의존성을 설치하지 못했어요. 오프라인이면 wheels 폴더에 새 wheel을 넣고 다시 실행해 주세요.
    pause
    exit /b 1
  )
)

echo.
echo 현재 버전:
git log -1 --format="%%h %%ad %%s" --date=short
echo.
call "%~dp0run.bat"
