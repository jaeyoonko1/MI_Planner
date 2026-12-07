<div align="center">

# MI_Planner

**할일, 일지, 평가 현황을 한 화면에서.**

설비별 검사·리뷰 대기와 Lot별 평가 진행을 추적하고,<br>관련 할일과 기록을 한곳에 모아 두는 Windows용 로컬 워크스페이스입니다.

[화면](#화면) · [예시 데이터](#예시-데이터) · [빠른 시작](#빠른-시작) · [사용법](#사용법) · [구조](#구조) · [문서](#프로젝트-문서)

<br>

<a href="docs/readme/01-today.png"><img src="docs/readme/01-today.png" alt="오늘 화면: 밀린 단계, 오늘 일지, 지금 챙길 일" width="920"></a>

<sub>아래 화면은 모두 합성 샘플 데이터입니다. 한 장으로 보는 소개 페이지는 <a href="docs/readme/index.html"><code>docs/readme/index.html</code></a>을 내려받아 브라우저에서 여세요(인터넷 없이 열립니다).</sub>

</div>

### 노트와 표 편집

![실제 합성 앱의 문맥별 표 리본](docs/screenshots/V-046-ribbon-c13.png)

1. 본문을 클릭해 바로 기록한다. 글 서식·단 배치·첨부는 **편집 도구 · 첨부**에서 연다.
2. 표의 셀/범위를 고르면 표 리본이 열린다. 값·수식 입력, 서식·집계·차트·조건 규칙을 실행한다.
3. 되돌리기와 저장 상태를 확인한다. 위 화면은 합성 데이터이며 실물 Excel/IME 검증을 대신하지 않는다.

![실제 합성 앱의 표·셀 서식 갤러리](docs/screenshots/V-052-cell-styles.png)

표 리본의 **표·셀 서식**에서 적용 범위와 미리보기를 확인한 뒤 적용한다.

### 숫자·날짜 표시 형식 · V-055

1. 셀이나 범위를 고르고 **숫자 표시 형식**에서 예시 또는 직접 코드를 미리 본다.
2. 날짜는 확인한 **1900/1904 체계**를 표별로 직접 선택한다. 기본 미상이며 표 전체 표시의 영향 범위를 안내한다.
3. 적용 뒤 원래 값·수식과 저장 상태를 확인한다. 날짜 설정 해제/표 삭제도 같은 문서 Undo로 복구한다.

합성 앱 캡처다. 독립 리뷰를 통과했다. 실제 Excel·IME·Windows 클립보드 시험은 미실행이다. [계약과 지원 범위](docs/V055-NUMBER-FORMAT.md).

![실제 합성 앱의 숫자 표시 형식 미리보기](docs/screenshots/V-055-number-format.png)

<details><summary>셀 안 문자 일부 서식</summary>

![실제 합성 앱의 문자 선택 편집](docs/screenshots/V-051-characters.png)

문자 셀에서 F2를 누르거나 숫자 셀의 **문자 선택 편집**을 연 뒤, 문자를 선택하고 리본의 글꼴 명령을 적용한다. Enter로 확정, Esc로 취소한다. 입력 중 Undo와 확정 뒤 문서 Undo를 구분한다. 수식/숫자의 F2 원문 입력과 실물 Office 검증은 별개다.

</details>

<details><summary>표에서 찾기·필터·정렬</summary>

![실제 합성 앱의 조회·필터 미리보기](docs/screenshots/V-053-query.png)

1. 표 리본에서 **필터** 또는 **찾기·바꾸기**를 연다. 비교할 열/대상·범위를 고른다.
2. **미리보기**에서 원본 주소·표시 행/바꿀 수를 확인한 뒤 적용한다. 다중 정렬은 숨긴 행을 포함한 전체 표 순서다.
3. 보기 집합이 달라지면 보이는 셀을 다시 선택한다. 빈 결과는 **필터 초기화**로 돌아가며 숨은 셀을 포함해 선택을 확대하지 않는다. 합성 화면이며 실물 Office 시험이 아니다.

</details>

### 셀 이동·숨김·채우기 · V-054
1. 표의 셀이나 연속 범위를 선택하고 **셀 이동·숨김·채우기**를 연다.
2. 이동/채우기/숫자 계열/자동 높이/행열 숨김을 선택하고 표시된 실제 대상 ID를 확인한 뒤 적용한다.
3. 숨김은 원문을 지우지 않으며 **다시 표시**에서 명시 대상을 복원한다. 표현할 수 없는 참조 변경은 부분 적용 없이 거부한다. 적용·Undo 뒤에는 편집할 셀을 다시 선택한다.

실제 합성 앱 캡처다. 독립 리뷰를 통과했다. 실제 Excel·IME·Windows 클립보드 시험은 미실행이다. [계약과 한계](docs/V054-TABLE-OPERATIONS.md).

![실제 합성 앱의 셀 작업 대상 미리보기](docs/screenshots/V-054-operations.png)

## 이런 앱입니다

- **내 PC 안에서만 동작합니다.** 서버는 `127.0.0.1`에서 열리고, 설치가 끝나면 핵심 기능은 인터넷 없이 씁니다.
- **데이터는 폴더와 파일입니다.** 노트와 일지는 `vault/`의 일반 Markdown 파일, 정형 데이터는 SQLite 한 파일입니다.
- **하나의 데이터를 여러 화면에서 봅니다.** 일지의 체크 줄, 할일 목록, 구조 표가 같은 이슈를 가리킵니다.

## 화면

### 월 전체 폭 확인 (V-037 · 로컬 리뷰 후보)

![1280px 합성 월간 화면: 5주 전체와 정확한 추가 줄 펼치기](docs/screenshots/V-037-month-fit.png)

요일 행·주 열을 유지한 실제 합성 앱 화면이다. 본문을 누르면 전체 줄을 편집하고, 추가 줄·긴 줄은 펼쳐 볼 수 있다. 교차 리뷰 전 로컬 후보이며 아직 원격 배포하지 않았다.
### 평가 카드 진행 요약 (V-038 · 로컬 리뷰 후보)

![합성 평가 목록: 완료 비율·단계 분포·기준시간 초과와 전체 카드 링크](docs/screenshots/V-038-evaluation-summary.png)

실제 합성 앱 화면이다. 목록에서 진행 수치를 확인하고 카드 전체를 클릭하거나 Tab/Enter로 보드를 연다. 교차 리뷰 전 로컬 후보이며 아직 원격 배포하지 않았다.

### 오늘
열자마자 챙길 것이 보입니다. 기준 시간을 넘긴 평가 칸, 오늘 일지, 납기 임박 할일을 한 화면에 놓았습니다. 일지 줄은 한 번 눌러 그 자리에서 씁니다.

<a href="docs/readme/01-today.png"><img src="docs/readme/01-today.png" alt="오늘 화면" width="820"></a>

### 평가 현황판
설비 × Lot·웨이퍼 표에서 칸마다 지금 어느 단계인지 봅니다. 단계가 바뀐 시각을 기록해 두어 대기 시간이 저절로 계산되고, 단계마다 정한 기준을 넘기면 경고와 심각으로 표시합니다. 여러 칸을 골라 단계를 한 번에 바꾸고, 현황을 Excel로 내보냅니다.

<a href="docs/readme/06-board.png"><img src="docs/readme/06-board.png" alt="평가 현황판" width="820"></a>

### 구조
에픽 아래에 이슈를 묶고, 한 행에서 상태·요청자·납기를 봅니다. 계층 이름과 모양·색은 직접 편집하고, 이슈를 페이지로 확장해 관련 기록을 붙일 수 있습니다.

<a href="docs/readme/05-structure.png"><img src="docs/readme/05-structure.png" alt="구조 화면" width="820"></a>

### 주간 · 월간 일지
같은 날짜의 본문은 오늘, 주간, 월간 어디서 열어도 같습니다. 할일을 날짜 칸으로 끌어다 놓으면 계획일이 바뀌고, 납기는 따로 표시됩니다.

<table>
<tr>
<td width="50%"><a href="docs/readme/03-week.png"><img src="docs/readme/03-week.png" alt="주간 일지"></a></td>
<td width="50%"><a href="docs/readme/04-month.png"><img src="docs/readme/04-month.png" alt="월간 일지"></a></td>
</tr>
</table>

### 할일 · 노트

할일은 일지의 체크 줄, 여기서 추가한 항목, 상세 패널이 모두 같은 목록입니다. 노트는 폴더 기반 트리에 정리하며 제목·목록·표·글자색 서식 편집기를 갖췄습니다.

<table>
<tr>
<td width="50%"><a href="docs/readme/02-todo.png"><img src="docs/readme/02-todo.png" alt="할일 목록"></a></td>
<td width="50%"><a href="docs/readme/07-note.png"><img src="docs/readme/07-note.png" alt="노트 편집기"></a></td>
</tr>
</table>

### 라이트 테마
시스템·라이트·다크 테마와 컴팩트·기본·여유 밀도를 지원합니다.

<a href="docs/readme/08-today-light.png"><img src="docs/readme/08-today-light.png" alt="오늘 화면 라이트 테마" width="820"></a>

### 그 밖의 기능

| 화면 | 할 수 있는 일 |
| --- | --- |
| **Plan · Step / DOI 라이브러리** | Excel에서 Plan·Step 정보를 가져옵니다(가져오기 전에 미리보기). 결함 이미지와 태그를 모아 검색하고 PowerPoint에서 DOI 초안을 만듭니다. |
| **RCP 관리** | 읽기 전용을 기본으로 레시피 파라미터를 수집·비교하고 스냅샷 이력을 확인합니다. |
| **검색 · 바로가기** | `/` 또는 `Ctrl+K`로 페이지·이슈·명령을 찾고, PC에 등록한 사내 링크와 승인된 프로그램을 [바로가기](docs/V018-LAUNCHER.md)로 엽니다. |

## 예시 데이터

위 화면의 값은 모두 지어낸 것입니다. 설비는 `EQ-A01`, Lot은 `LOT-TEST-001`처럼 시험용 이름만 씁니다.

| 종류 | 예시 값 | 보이는 곳 |
| --- | --- | --- |
| 설비 | `EQ-A01` · `EQ-B01` · `EQ-C01` | 평가 현황판의 열 |
| Lot · 웨이퍼 | `LOT-TEST-001` (W01–W05) · `LOT-TEST-002` (W01–W04) | 평가 현황판의 행 |
| 단계 | 검사대기 → 검사완료 → 리뷰대기 → 리뷰완료&분류대기 → 분류완료 → 정리완료 | 칸 색, 상단 진행 막대 |
| 에픽 · 이슈 | 샘플 평가 진행(이슈 5개), 레시피 개선 검토(이슈 2개) | 구조, 할일, 월간 트레이 |
| 일지 | 2026-12-01 ~ 12-04의 체크 줄과 메모 | 오늘, 주간, 월간 |

## 빠른 시작

Windows 오프라인 ZIP을 받았다면 쓰기 권한이 있는 새 폴더에 압축을 풀고 `START.bat`을 더블클릭하세요. 첫 시작, 데이터 이전, `REPAIR.bat` 복구는 [Windows 오프라인 시작](docs/WINDOWS-DEPLOYMENT.md)을 따릅니다.

Windows에서 **Python 3.11 이상**과 **Chromium 계열 브라우저**(Edge, Chrome, 웨일)를 사용합니다. 아래 명령을 PowerShell로 실행합니다.

```powershell
git clone https://github.com/jaeyoonko1/MI_Planner.git
cd MI_Planner
py -3.11 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\run.bat
```

위 명령은 Python 3.11을 선택합니다. 더 높은 버전만 설치했다면 `-3.11`을 설치된 버전에 맞춰 바꾸세요. 다음부터는 [`run.bat`](run.bat)을 더블클릭하면 됩니다. 브라우저가 열리지 않으면 주소창에 `http://127.0.0.1:8765`를 입력하세요.

**MI Pulse 위젯**은 Windows x64에서 **설정 → MI Pulse**로 켭니다. Git 설치에는 실행 파일이 포함되며 Windows에 설치된 Microsoft Edge WebView2 Evergreen Runtime을 사용합니다. Runtime이 없으면 배포 담당자에게 승인된 Runtime 설치 또는 오프라인 Pulse 패키지를 요청하세요. [설치와 복구 방법](docs/MI-PULSE.md#git-설치와-오프라인-복구)

**업데이트**: 앱을 정상 종료하고 처음 설치한 폴더에서 [`update.bat`](update.bat)을 실행하세요. 업데이트 직전의 검증 백업을 만든 뒤, 별도 폴더에서 이어지는 `main` 버전의 코드·실행 환경·복원 데이터로 앱을 시작해 확인합니다. 확인이 끝나면 처음 설치한 폴더의 `run.bat`이 새 버전을 엽니다. 전환 전에 실패하면 같은 배치로 직전 정상 설치를 실행할 수 있습니다. [업데이트와 복구 절차](docs/WINDOWS_RECOVERY.md)

다른 프로그램이 기본 포트 `8765`를 사용 중이라면, 아래 명령으로 실행하고 `http://127.0.0.1:8875`를 여세요.

```powershell
.\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8875 --no-proxy-headers
```

### 합성 샘플로 둘러보기

아래 명령을 실행한 뒤 앱을 열면 페이지 트리에 예제 일지와 노트가 나타납니다. 같은 명령을 다시 실행하면 기존 페이지를 유지하고 빠진 샘플 페이지만 추가합니다.

```powershell
.\.venv\Scripts\python.exe scripts/seed_sample.py
```

다른 폴더에 샘플 파일만 만들려면 `--vault "C:\Temp\MI_Planner_sample"`을 추가하세요. 설비 × 웨이퍼 현황판을 체험하려면 **평가 현황판 → 평가 만들기**에서 테스트 설비와 Lot을 추가하세요.

## 사용법

| 하고 싶은 일 | 방법 |
| --- | --- |
| 일지에 바로 쓰기 | 오늘 화면에서 줄을 한 번 누르면 그 자리에서 씁니다. 더블클릭하면 그날 전체를 크게 엽니다. |
| 줄을 할일로 만들기 | 줄 앞에 체크·별표·느낌표를 답니다. `Ctrl+1`로 표시가 순환합니다. |
| 한 줄로 할일 추가 | `N`을 눌러 `보고서 정리 @요청자 ~내일 !`처럼 입력합니다. 요청자·날짜·긴급 표시가 속성으로 나뉩니다. |
| 평가 칸 단계 바꾸기 | 현황판에서 칸을 여러 개 고른 뒤 단계를 지정합니다. |
| 목록 키보드 조작 | `J` `K` 이동, `X` 완료, `Enter` 상세. 글자 입력 중에는 단축키가 끼어들지 않습니다. |
| 날짜 옮기기 | 주간·월간에서 할일을 날짜 칸으로 끌어 놓습니다. 직후에 되돌리기가 나옵니다. |

단축키 전체 목록은 앱에서 `?`를 누르면 볼 수 있습니다.

## 구조

브라우저가 내 PC의 작은 서버와 이야기하고, 서버는 폴더와 데이터베이스 파일을 읽고 씁니다.

```text
 브라우저 (web/ 의 HTML · CSS · JS, 빌드 없음)
     │  HTTP · 127.0.0.1
     ▼
 FastAPI 서버 (app/)
     ├─ routers/       할일 · 평가 · 일지 · 구조 API
     ├─ repositories/  저장소 계층
     ├─ vault.py       페이지 파일 입출력
     ├─ parsers/       레시피 · Excel 읽기
     └─ migrations/    스키마 변경
     │
     ├──► vault/                Markdown 노트·일지, HTML, 첨부파일
     └──► data/mi_planner.db    SQLite: 할일 · 평가 · 레시피
```

## 로컬 데이터

Python/FastAPI와 Python 내장 `sqlite3`, 빌드 없이 제공하는 HTML·CSS·JavaScript를 사용합니다.

| 위치 | 내용 |
| --- | --- |
| `vault/` | 폴더별 페이지 메타데이터, Markdown 노트·일지, HTML 및 첨부파일 |
| `data/mi_planner.db` | 할일·평가·레시피 등 정형 데이터 |
| `data/doi/` | DOI 이미지 파일 |
| `config/local.json` | 로컬 연동 설정 |

위 경로는 Git 추적에서 제외됩니다. 개발과 테스트에는 합성 자료를 사용하세요.

## 프로젝트 문서

소스 코드와 개발 진행표는 GitHub 공개 `main`에서 볼 수 있습니다. 로드맵 HTML은 Actions 아티팩트로 제공하며 GitHub Pages에는 게시하지 않습니다. 실제 업무 데이터와 로컬 설정은 PC에 보관합니다.

| 문서 | 내용 |
| --- | --- |
| [진행 현황](docs/PROJECT_FLOW_STATUS.md) · [로드맵 원본](project_flow.html) | GitHub에서는 진행 현황을 읽고, 검색·필터가 있는 로드맵은 내려받아 브라우저에서 엽니다. |
| [로드맵 생성·다운로드 안내](docs/GITHUB_PRIVATE_FLOW.md) | 공개 `main`의 진행표 갱신 방식과 HTML 아티팩트 확인 방법 |
| [기능 명세](docs/SPEC.md) · [설계 결정](docs/DECISIONS.md) · [UI 설계](docs/DESIGN.md) | 화면, 데이터 모델, API와 설계 근거 |
| [사내 PC 체크리스트](docs/COMPANY_PC_CHECKLIST.md) | 사내 환경에서 확인할 항목 |
| [사용자 피드백](docs/VOC.md) · [작업 기록](docs/WORKLOG.md) | 개선 요청과 작업 이력 |
| [에이전트 규칙](AGENTS.md) · [Claude Code 안내](CLAUDE.md) · [작업 참고](docs/AGENT_TASKS.md) | 에이전트 작업 규약과 앱 CLI 사용법 |

에이전트에 작업을 맡길 때는 `AGENTS.md`와 `docs/VOC.md`를 확인하도록 하고, 진행할 VOC ID를 지정하세요.

## 라이선스

[MIT License](LICENSE)
