# Windows 오프라인 시작

1. 배포 담당자가 전달한 ZIP과 SHA‑256을 대조합니다. PowerShell에서 `Get-FileHash -Algorithm SHA256 .\MI_Planner-Windows-x64.zip`을 실행합니다.
2. Windows 10/11 x64에서 쓰기 권한이 있는 새 폴더에 압축을 모두 풉니다. ZIP 안에서 직접 실행하지 마세요.
3. `START.bat`을 더블클릭합니다. 첫 실행은 제공된 wheel로 실행 환경을 준비합니다. 상태 검사가 끝나면 기본 브라우저가 열립니다. 주소는 `http://127.0.0.1:8765`입니다. 서버 창을 닫기 전에 편집을 저장하세요.
4. 실행 환경이 손상됐거나 경로가 바뀌었으면 실행 창에서 Ctrl+C로 중지한 뒤 `REPAIR.bat`를 실행합니다. 검사가 끝나면 `START.bat`를 다시 엽니다. 중복 실행이나 포트 충돌이 발생하면 먼저 열려 있는 앱과 로그를 확인합니다. 다른 프로그램이 포트를 사용 중이면 앱이 해당 프로그램을 임의로 종료하지 않습니다.

번들 Python이 기본입니다. ZIP을 풀고 첫 실행과 복구는 인터넷, 관리자 권한, PATH의 Python 없이 진행됩니다. 회사 정책상 로컬 PowerShell 스크립트가 차단되면 배포 담당자에게 허용된 실행 경로를 확인하세요. 실패 기록은 `.mi-deploy/bootstrap.log`에 있습니다. 파일에는 작업 단계와 고정 메시지가 기록됩니다.

같은 폴더에서 `PULSE.bat`으로 Windows 캡슐을 엽니다. 메모로 시작하려면 `PULSE.bat -Memo`를 실행합니다. Planner 서버를 별도 포트로 실행했다면 동일한 `-Port`를 전달합니다. Windows 10에서는 Pulse가 패키지의 전용 Runtime 폴더에 AppContainer 그룹의 읽기·실행 권한을 부여합니다. [Pulse 실행](MI-PULSE.md)

ZIP 배포에서 포트 8765를 사용하는 다른 프로그램을 함께 실행해야 하면 PowerShell에서 `.\START.bat -Port 8766`을 입력하고 `http://127.0.0.1:8766`을 엽니다. Git 체크아웃은 기본 포트 8765를 사용합니다.

처음 설치한 폴더에서 `.\START.bat -NoBrowser`를 실행하면 브라우저를 자동으로 열지 않고 앱을 시작합니다. 업데이트 전환 실패 뒤에도 같은 명령으로 직전 정상 버전을 시작할 수 있습니다. `.\START.bat -Help`는 런타임을 준비하기 전에 실행 방법을 표시합니다.

## 데이터 옮기기

앱을 종료하고 원본 폴더 전체를 따로 백업합니다. 새 폴더에 `data/`, `vault/`(첨부 포함), `config/local.json`, 필요한 `config/recipe_mappings/`과 `docs/voc-assets/`를 복사합니다. 이미 새 폴더에서 기록을 썼다면 덮어쓰기 전에 배포 담당자에게 병합을 문의하세요. `.venv/`, `.mi-deploy/`는 이전할 필요가 없습니다. 준비 실패 시 기존 환경 선택은 유지되고, 성공한 환경만 원자적으로 활성화됩니다. 설치 파일이 손상됐으면 검증된 ZIP을 별도 폴더에 다시 푼 다음 데이터를 옮깁니다.

## Git 업데이트 설정

Git 체크아웃에 업데이트 모듈이 포함된 경우에만 사용할 수 있습니다. `config/local.json`의 기존 최상위 설정을 보존하고 `windows_update` 키를 추가하세요.

```json
{
  "windows_update": {
    "auto_check": true,
    "approved_origin": "https://git.example.org/team/MI_Planner.git"
  }
}
```

`approved_origin`은 부서가 승인한 실제 HTTPS 원격 주소와 일치해야 합니다. 기본값은 꺼짐입니다. `START.bat`으로 서버가 시작되면 백그라운드에서 24시간당 한 번, 최대 8초 동안 승인된 원격의 main을 확인합니다. 확인한 후보는 다음 시작 시 별도 백업 후 준비합니다. Git 없는 ZIP 배포는 평소처럼 로컬에서 실행합니다. ZIP 배포 업데이트는 검증된 새 ZIP으로 옮기는 방법을 사용합니다.

## 배포 담당자

1. 잠금 목록의 Python ZIP, wheel, WebView2 SDK NUPKG와 Fixed Version Runtime CAB를 승인된 경로에서 확보합니다. 원래 파일명을 유지합니다. 입력 폴더 바로 아래에 CPython ZIP과 WebView2 입력 두 개를 두고 `wheels/` 하위에 wheel을 둡니다. [라이선스와 DLL 출처](WINDOWS-NOTICE.md)
2. .NET SDK 8.0.400과 Windows .NET Framework가 있는 Windows 개발 PC에서 커밋을 지정해 ZIP을 만듭니다. 생성기는 네트워크를 사용하지 않고 각 입력의 SHA‑256을 확인합니다.

   ```powershell
   py -3.13 scripts/build_windows_offline.py --ref HEAD --inputs .\approved-inputs --output .\MI_Planner-Windows-x64.zip
   ```

3. 새 폴더에 압축을 풀어 `START.bat`으로 확인합니다. ZIP과 별도로 생성된 `.sha256`을 배포 경로에 전달합니다. 재현 시 같은 커밋, 입력과 Python/zlib 빌더를 사용합니다. ZIP에는 Git, 기존 DB·vault, 로컬 설정, 기존 실행 환경을 넣지 않습니다.

검증된 ZIP의 `vendor/`에서 Python과 wheel 입력을 다시 가져올 수 있습니다. WebView2는 빌드 입력 저장소의 공식 NUPKG와 CAB 원본을 사용합니다. 실제 Windows 합성 시험은 `py -3.13 scripts/smoke_windows_offline.py .\MI_Planner-Windows-x64.zip`으로 재현합니다. 증거와 남은 범위는 [Windows 배포 검증](WINDOWS-VERIFICATION.md)을 봅니다.

시스템 Python 보조 경로는 소스 체크아웃에서 사용할 수 있습니다. CPython 3.11/3.13 x64 및 동일한 잠금 목록의 `vendor/wheels/`가 필요합니다. 번들 또는 ZIP 배포 표식이 있는 설치는 해당 번들을 검증합니다. 환경은 `.mi-deploy/`에 생성됩니다. 기존 개발용 `run.bat` 경로는 자체 `.venv`를 사용하는 개발자에게 제공됩니다.

## 기존 실행 경로의 재시작

`run.bat`을 다시 실행하면 같은 설치의 관리 중인 서버에 정상 종료를 요청합니다. 종료와 포트 해제 뒤 기존 시작 경로를 한 번 실행합니다. 같은 서버를 관찰한 동시 실행은 정상 준비된 교체 서버를 공유합니다. 교체 완료 뒤 다시 실행하면 그 서버를 한 번 더 교체합니다. 배치가 시작한 서버는 현재 리스너의 PID와 세대별 소유 증명을 확인한 뒤 종료 표식을 기록합니다.

관리형 바탕화면 실행기로 시작한 서버도 같은 체크아웃의 DB·vault를 사용하는 경우 `run.bat`에서 이어받습니다. Windows 배치는 바탕화면 시작 잠금을 얻은 뒤 포트를 확인합니다. 리스너 PID, 서비스 명령줄, 실행 세대와 데이터 경로를 확인하고 기존 서버가 정상 종료하면 현재 체크아웃을 시작합니다. 인계 당시의 활성 설치 선택값이 그대로인 동안 후속 배치도 같은 체크아웃의 데이터를 엽니다. 활성 설치가 새로 선택되면 기존 설치 선택 규칙을 따릅니다. 소유 확인에 실패하면 배치는 포트 충돌을 알리고 끝납니다. 소유 증명이 도입되기 전 배치나 별도 실행 경로로 시작한 서버는 해당 경로에서 먼저 정상 종료하세요. `START.bat`과 원격 업데이트는 기존 절차를 사용합니다.

기존 관리형 바탕화면 바로가기에는 현재 `Launch-MI_Planner.ps1`의 사본을 보관한 뒤 검증한 전체 실행기와 `scripts/windows_desktop_restart.ps1`을 같은 실행기 폴더에 적용합니다. 전체 실행기를 재현할 때는 원본 SHA-256 `32cbea1de9969440fd9a5fcb03ae85ef9b9de705d1259c10d156d9d848f858f0`을 확인하고, 원본 사본이 있는 임시 폴더에서 `scripts/windows_desktop_launch.patch`를 `git apply --unidiff-zero`로 적용하세요.

바깥 실행기는 잠금 전에 관찰한 실행 폴더를 잠금 안에서 다시 비교하고, 준비된 서버의 실행 기록을 원자적으로 교체합니다. 종료 보조 스크립트는 현재 리스너 PID, 서비스 명령줄, 데이터 경로와 프로세스 생성 시각을 확인한 뒤 기존 `stop.request`를 만듭니다. 바로가기와 CMD, 승인 릴리스 지정은 현재 설치의 값을 그대로 사용합니다. 실행기 롤백은 보관한 PowerShell 파일을 복원해 진행합니다.

`requirements.txt`나 잠금 목록의 SHA가 바뀌면 일치하는 검증된 wheelhouse가 필요합니다. 새 환경을 검증한 후 세대 선택 파일을 교체합니다. 정상 재실행은 선택된 환경의 지문과 파일 SHA를 검사하며 pip를 실행하지 않습니다.
