# Windows 오프라인 배포 검증

검증 대상은 Windows 11 Education x64의 임시 한글·공백 경로에 푼 합성 패키지다. 개발 PC에 이미 설치된 Python은 번들 시험 프로세스의 PATH에서 제외했다. 원본 회사 데이터나 실제 로컬 설정은 사용하지 않았다.

## 재현

1. [배포 안내](WINDOWS-DEPLOYMENT.md)에 따라 잠금 목록으로 ZIP을 만든다. 같은 소스 커밋과 승인 입력으로 두 번 만들고 `.sha256` 값을 비교한다.
2. `py -3.13 -X utf8 scripts/smoke_windows_offline.py .\MI_Planner-Windows-x64.zip`을 실행한다. 시스템 Python 3.11 경로는 `py -3.11`로 같은 검증기를 실행한다.
3. `py -3.11 -m pytest -q` 및 `ruff check app/windows_bootstrap.py scripts/build_windows_offline.py scripts/smoke_windows_offline.py tests/test_windows_bootstrap.py`를 실행한다.

검증기는 임시 DB, 노트, 첨부, 합성 설정을 만들고 `START.bat`과 `REPAIR.bat`을 실행한다. 서버 프로세스에서 `/api/health`와 첫 HTML 응답을 확인한다. 검증용 포트는 임시로 선택한다. 기존 PC의 8765를 사용하는 프로세스는 유지한다. 외부 Git이나 패키지 인덱스에 접속하지 않는다.

## 합성 수용 범위

| 항목 | 확인 방법 |
| --- | --- |
| Python과 venv가 PATH에 없는 시작 | 번들의 CPython 3.13.17 x64 사용과 첫 환경 생성 |
| 일반 시작의 pip 0회 | 환경 선택 파일 재사용과 설치 로그 부재, 정상 실행 분기에서 pip 호출 없음 |
| 환경 복구 | 손상된 설치 라이브러리 및 런타임 재준비, 시스템 venv 복사 뒤 재생성과 REPAIR |
| 준비 실패 | 변조 wheel과 건강검사 실패에서 선택 파일을 그대로 두고 재실행 |
| 의존성 변경 | requirements 변경을 거부하고 맞는 잠금 목록이 생긴 뒤 재준비 |
| 포트 및 중복 안전 | 합성 앱이 점유한 포트 유지, 같은 설치에서 서버 중복 차단 |
| 데이터 보존 | SQLite 합성 레코드와 vault, 첨부, 로컬 설정 확인 |
| 자동 확인 정책 | opt-in과 승인 HTTPS 주소, 24시간 간격과 8초 인수, 실패 로그, 후보 보관을 표적 pytest로 확인 |

## 부서 출고 전 남은 확인

- Python이 설치된 적 없는 깨끗한 Windows 이미지, 운영체제 수준에서 네트워크를 차단한 회사 이미지, 배치 더블클릭과 기본 브라우저 자동 열기는 미실행이다. PATH를 비우고 응답하지 않는 프록시를 둔 시험은 이 세 가지를 대신하지 않는다.
- Git 원격에 실제로 연결하는 자동 업데이트와 신규 후보 전환은 업데이트 담당 모듈을 통합한 뒤 합성 승인 원격으로 함께 검증한다.
- 실제 사내 Windows 정책과 Microsoft 재배포 조건 및 배포자의 자격을 확인한 뒤 전달한다.
