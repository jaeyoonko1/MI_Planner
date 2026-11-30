# WORKLOG

## 2026-11-30 · Codex · V-012 한 열 복사 시 마지막 빈 칸 보존

- 한 일. 공용 TSV 직렬화에서 여러 행의 한 열을 복사할 때 끝의 빈 셀을 명시적으로 표현한다. 일반 텍스트로 다시 붙여넣으면 대상의 기존 값과 원시 수치는 지워지고 셀 서식과 표시 형식은 유지된다. 공용 표·Excel 표 회귀 검사와 SPEC·VOC·FLOW·CURRENT·V012 인수인계를 갱신했다.
- 검증. 수정 전 마지막 빈 셀이 사라져 대상에 이전 값이 남는 문제를 Node 검사 두 곳에서 재현했다. 수정 후 Python 3.11 pytest 489건(기존 Starlette 경고 1건), Node 모델 30개, 격리 Edge 변환기 163/163 통과. 노트와 독립 이슈 메모에서 합성 클립보드의 일반 텍스트만 전달해 빈 셀 적용, Ctrl+Z/Y, 자동저장·새로고침과 앱 재시작 후 본문 바이트 일치를 확인했다.
- 남은 일. 실제 Windows Excel의 시스템 클립보드에서 빈 필드 해석과 한글 IME를 대조한다. 홈 리본·차트 화면 배치와 수식·조건부 규칙 편집 및 재계산은 범위 확인 대기다. V-012는 진행 상태다.

## 2026-11-30 · Codex · V-012 Excel 정렬에서 텍스트 유형 유지

- 한 일. Excel에서 텍스트로 지정한 `0012` 같은 코드를 숫자와 별도 그룹으로 정렬한다. 원시 수치, 유형이 없는 셀의 기존 비교 규칙, 빈 셀의 마지막 배치, 동점 순서와 행 ID를 보존한다. Excel·일반 표 모델과 회귀 검사, SPEC·VOC·FLOW·CURRENT·V012 인수인계를 갱신했다.
- 검증. 수정 전 명시적 텍스트가 숫자 그룹에 들어가는 회귀를 재현했다. 수정 후 Python 3.11 pytest 489건(기존 Starlette 경고 1건), Node 30개와 Flow 4건, 격리 Edge 변환 163/163 통과. 합성 노트와 독립 이슈 메모에서 양방향 메뉴 정렬, 실행 취소·다시 적용, 자동저장 및 재시작 후 바이트 일치를 확인했다.
- 남은 일. V-012는 진행 상태다. 실제 Excel Ctrl+C/Ctrl+V와 물리 한글 IME는 별도 Windows 시험에서 대조한다. 홈 리본·차트 UI 배치와 수식·조건부 규칙 편집 및 재계산의 범위를 확정한다. V-016~V-020은 별도 브랜치의 구현·리뷰·통합 상태부터 대조한다. P 시리즈는 홀드다.

## 2026-11-30 · Codex · V-012 Excel 표 행·열 편집과 정렬 통합
- 한 일. 노트와 독립 이슈 메모의 기존 표 메뉴에 행·열 삽입·삭제와 첫 행을 고정한 열 정렬을 통합했다. 우클릭·Shift+F10에서 실행하며 행·열 편집은 Alt+Shift 조합으로도 실행한다. 정렬은 원시 숫자를 사용하고 빈 값은 항상 마지막에 둔다.
- 저장. 남은 행·열의 ID, 값·서식·크기를 보존한다. 병합 일부와 마지막 행·열의 삭제, 세로 병합을 분리하는 정렬은 거부한다. 연결 차트는 동일한 ID 참조를 따라 현재 행 순서로 값을 읽는다. Ctrl+Z/Y로 한 번에 되돌리거나 다시 적용한다.
- 바뀐 파일. Excel 표 모델과 공용 편집기, 일반 표와 공유하는 값 비교, Node 모델 회귀 검사, DESIGN·SPEC·VOC·FLOW·CURRENT·V012-EXCEL.
- 브라우저 검증. 격리 Edge 변환기 163건 통과. 합성 노트·독립 이슈 메모에서 메뉴·단축키·양방향 정렬·병합 보호·차트 참조·실행 취소·다시 적용·자동저장·새로고침을 검증하고, 새 앱 프로세스에서 본문이 바이트 단위로 일치함을 확인했다.
- 자동 검증. Python 3.11 pytest 489건(기존 Starlette 경고 1건), Node 모델 검사 30개·Flow 4건 통과. 일부 열에만 너비를 지정한 기존 표의 열 ID가 JavaScript 객체의 기본 속성명과 같아도 열 삽입이 성공하는 회귀 검사를 추가했다.
- 남은 작업. 별도 Windows 시험에서 실제 Excel Ctrl+C/Ctrl+V와 한글 IME를 대조한다. 홈 리본과 차트 UI, 수식·조건부 규칙 편집·재계산이 남아 있다. Final 시안 밖 배치와 추가 기능 범위는 사용자와 확인한다. V-012는 진행 상태다.

## 2026-11-30 · Codex · V-014 구조 통합 검증 완료
- 한 일. V-015를 포함한 master에서 이슈 수준 통합의 수용 기준을 재검증하고 VOC·FLOW를 완료로 동기화했다. 바뀐 파일은 `docs/{VOC,CURRENT,WORKLOG}.md`와 `project_flow.html`이다.
- 검증. 합성 DB·vault의 격리 Edge에서 세 보기의 이슈 추가, 행 한 번 클릭과 키보드 탐색, 에픽→유형→이슈 전환, 값·자식·일지 연결 유지, 상위 편집, 실행 취소·다시 적용, 재열기와 같은 ID의 휴지통 복원을 확인했다. V-015에서 상위 경로 버튼에 수준명이 붙어 기존 검증 스크립트의 기대 문구를 갱신했다.
- Python 3.11 pytest 489건(기존 Starlette 경고 1건), Node 검사 30개, 최종 Flow Python 3건·Node 4건 통과. 실제 사용자 DB·vault와 한글 IME는 미실행이다. 다음은 V-012다.

> 새 항목은 **맨 위**에 추가. 형식은 AGENTS.md 6장 참고.

## 2026-11-30 · Claude Code · WS-03 이식형 규약 적용
- 한 일: `AGENTS.md`에 공통 규칙 구간(COMMON 마커)을 넣고 기존 MI 전용 규칙은 보존했다. 공통 "기본 브랜치에 바로 작업하지 않는다"에 대한 예외(VOC 1건=커밋 1개를 master에 직접 커밋)를 명시했다. `docs/CURRENT.md`를 새로 만들고 `docs/AGENT_TASKS.md`에 테스트 명령을 추가했다. 문서의 절대경로 예시와 외부 도구 언급을 일반 설명으로 바꿨다. 아직 없는 파일(`install.bat`, `app/llm.py`)에는 "예정" 표기를 붙였다.
- 바뀐 파일: `AGENTS.md`, `docs/{CURRENT,AGENT_TASKS,COMPANY_PC_CHECKLIST,DECISIONS,SPEC,WORKLOG}.md`. 코드·스키마·API 변경 없음.
- 검증: pytest 489건 중 487 통과, 2건 실패(`tests/test_flow_site.py`, `tzdata` 없음 — 기존 환경 문제). 이식성 검사 ERROR 0.
- 남은 것: 이식성 경고(WARN) 38건은 대부분 경로 약식 표기·계획된 파일·GitHub 링크로, 실제 코드 결함이 아니다.

## 2026-11-28 · Codex · V-015 이슈 배치에 따른 상위 경로
- 한 일: 업무구조 이슈 계층과 공유 상세에서 실제 부모 링크를 따라 상위 경로를 표시한다. 구조의 행 도구줄·컨텍스트 메뉴에서 조상 이슈 ID로 하위 가지를 좁힐 수 있다. 기준 이슈까지의 경로와 기존 접기 상태를 유지하고, 제품 분류·상세의 저장 분류는 출처를 표시한다. 스키마·API·페이지 위치 규칙 변경은 없다.
- 바뀐 파일: `web/js/{structure,structmodel,structselect,structissue,inspector}.js`, `web/css/structure.css`, `web/test/{run_issue_tree,run_structure_undo}.mjs`, `docs/{DESIGN,SPEC,VOC,WORKLOG}.md`, `project_flow.html`.
- 검증: 격리 Python 3.11 전체 pytest 489건 통과(Starlette 폐기 예정 경고 1건), Node `web/test/run_*.mjs` 30개 및 private flow 4건 통과. Chromium 변환 페이지의 집계는 `PASS summary: 163/163`이다. 임시 DB·vault로 이슈 생성, 같은 제목 가지 필터, 접기·해제·키보드 조작, 하위 트리 이동·되돌리기/다시 적용·재로드, 조상 제목/수준 이름 변경, 저장 분류·기존 필터·일지·페이지 보존 및 순환 거부를 확인했다. 오늘·할일·연결 페이지의 공유 상세 진입도 확인했다.
- 독립 리뷰 반영: 필터 해제 직후 보이는 선택에 포커스를 맞추고, 접힌 선택은 보이는 기준 행 또는 조상으로 선택·포커스·상세를 함께 옮긴다. 합성 Chromium에서 실제 Delete로 단일·복수 선택, 접힌 행, 명시적 선택 해제, 기준 행 삭제와 되돌리기를 확인했다. 1024/1280/1440/1680px에서 상세 개폐를 확인했고, 1440px 상세 열림 시 합성 제목 영역은 8px에서 83px로 늘었다. 누락된 상위 번호를 표와 상세에 표시한다. 삭제 직후 상세가 남는 기준 동작은 범위 밖으로 기록했다.
- 이동은 상세의 상위 선택과 Chromium의 합성 HTML5 드롭 이벤트로 확인했다. 포인터 자동화 명령으로는 네이티브 드래그가 발생하지 않았다. 실제 데이터·한글 IME·대량 트리 성능 계측은 미실행이다.

## 2026-11-28 · Claude Code · V-012·V-014 최신 master 통합
- 한 일: 최신 master(`6033dd3`) 위에 V-012 리뷰 커밋(`codex/v012-review-1128`)과 V-014 네 커밋을 합친 뒤(백업 `289d36d`), V-012 최종 누적 후보 `codex/v012-column-resize-1128`(`a58e858`)의 review 대비 순변경(범위 선택·복사·잘라내기·채우기·Delete·되돌리기, 한 열 텍스트 붙여넣기, 줄바꿈·축소 맞춤·맞춤별 넘침, 자동 맞춤, 열 너비 드래그)을 추가했다. 이전 후속 브랜치는 모두 이 후보에 포함된 누적 체인이다. VOC·FLOW·WORKLOG는 양쪽 기록을 보존했고 CLI `--level` 안내는 `docs/AGENT_TASKS.md`에 있다. V-014 구현 SHA는 VOC에 쓰지 않는다.
- 바뀐 파일: V-012·V-014 각 기능 파일과 `app/routers/tasks.py`, `web/js/inspector.js`, `docs/{VOC,WORKLOG,AGENT_TASKS}.md`, `project_flow.html`.
- 테스트(최초 통합): Python 3.11 격리 환경에서 전체 pytest 485건 통과(tzdata 필요), `web/test/run_*.mjs` 30개 통과(합성 Excel HTML 붙여넣기·표·차트 포함), Edge 헤드리스로 로컬 서버의 `web/test/mdconv.html` 163/163 통과, 합성 임시 DB·vault로 앱 기동 확인. 014 이관은 합성 DB로 검증했다.
- 수정(독립 리뷰 반영): 페이지 연결 이슈 PATCH가 실패(없는 level_id 등)하면 본문·revision이 바뀌지 않도록 변경 전 전체 검증과 실패 시 본문 복원을 추가했고 합성 회귀 테스트로 고정했다. 포커스된 Excel 셀이 있어도 허브 갱신 때 수준 배지가 즉시 바뀌고 blur 뒤 상세가 다시 그려진다. 메모는 저장 중이거나 미저장 입력이 있을 때만 동기화를 미루고, 그 외에는 최신 revision·본문을 받아 거짓 409가 없다(충돌은 숨기지 않음). 격리 Edge에서 합성 이슈로 수정 전 실패·수정 후 통과를 확인했다. pytest 483건 통과.
- 수정 2차(UI): 깨끗한 선택 셀에 외부 본문이 적용되면 같은 표·행·열 셀로 포커스와 선택을 복원한다. 셀이 사라지면 같은 단의 편집기에 포커스를 둔다. 미저장 입력과 충돌은 기존처럼 보존한다.
- 수정 3차(저장 경로): 연결 이슈의 메모 PATCH는 동일한 잠금 안에서 교체 직전 본문과 메타데이터를 읽고, 실제 본문 교체 직후 해당 요청의 복원을 등록한다. SQLite 갱신이 끝나면 복원 등록을 해제한다. 이 순서로 stale 409에서 쓰기와 보상 쓰기가 모두 생략된다. 경쟁하는 페이지 PUT은 DB 거울 갱신까지 잠금을 유지한다. 페이지 확장·이동, 구조 휴지통, 평가 페이지 생성은 로컬 페이지 락 → 공유 파일 락 → SQLite 순서를 따른다.
- 3차 회귀 검증: 공유 DB·vault의 합성 앱 두 개에서 같은 본문에 대한 stale 409와 revision 생략 PATCH의 DB 실패가 `e0c61da`에서는 B의 PUT 200 본문을 지웠고, 수정본에서는 B의 본문과 반환 revision을 보존했다. 잘린 메타데이터의 OSError, 실제 SQLite 갱신 오류, revision 생략 성공, 레거시 이슈의 stale 409, 동일 앱 및 두 앱의 확장·PATCH 동시 실행도 검증했다. 복원 경로 자체가 계속 쓰기 불가하거나 프로세스가 강제 종료되면 복원을 보장할 수 없다. 공유 잠금을 사용하지 않는 직접 파일 편집과 Windows 파일 락의 약 10초 재시도 한도를 넘는 대기는 검증 범위 밖이다.
- 3차 전체 검증: Python 3.11.2 격리 환경에서 pytest 489건 통과(기존 Starlette 폐기 예정 경고 1건), Node 검사 30개 통과, Edge 헤드리스 `web/test/mdconv.html` 163/163 통과. 변경 Python 파일의 Ruff와 `git diff --check`도 통과했다. 테스트 및 Edge 앱 기동은 합성 DB·vault로 수행했다.
- 남은 위험 / 다음 행동: 구조 화면 전체의 수동 클릭 검증과 실제 Excel Ctrl+C/Ctrl+V는 하지 못했다. V-012와 V-014는 모두 진행 상태이며 FLOW done:false다(V-014는 통합본 구조 화면 수동 검증 후 완료 판단). 실제 Excel 클립보드·홈 리본·차트 UI는 미완료다. V-012 후속(범위 선택·잘라내기·열 너비·자동 맞춤 등)은 누적 후보 `codex/v012-column-resize-1128`로 이미 포함했고, 다른 `codex/v012-*-1128` 브랜치는 그 후보의 부분 이력이라 별도로 포함하지 않았다.

## 2026-11-28 · Codex · V-012 Excel 표 열 너비 드래그
- 완료. 노트와 독립 이슈 메모에서 Excel 셀 오른쪽 경계를 끌어 열 너비를 조절한다. 드래그 중 기준선을 표시하고 놓으면 너비를 저장한다. 가로 병합 셀은 병합의 오른쪽 끝 열에 적용한다. 일부 너비가 없는 표는 나머지 열의 표시 너비도 기록한다. 한 번의 Ctrl+Z/Y로 너비 변경을 되돌리거나 다시 적용한다.
- 검증. Python 3.11 pytest 481건, Node 표·차트 검사와 격리 Edge 변환기 163건 통과. 실제 마우스 입력으로 두 편집기에서 경계 조절·취소·선택 유지·되돌리기·자동저장·새로고침을 확인했다. 새 앱 프로세스에서 두 본문을 바이트 단위로 대조했고 자동 맞춤과 축소 맞춤도 재검증했다.
- 미완료와 차단 요인. 실제 Excel Ctrl+C/Ctrl+V로 원시 값·수식 원문·조건 규칙·TSV를 대조하려면 별도 Windows 시험 세션이 필요하다. 수식과 조건부 서식 편집·재계산, 행·열 편집, 리본·차트 UI가 남았다. Final 시안 밖의 화면 배치와 추가 기능 호환 범위는 사용자 확인이 필요하다. V-012는 진행 상태다.

## 2026-11-28 · Codex · V-012 Excel 표 범위 잘라내기
- 완료. 노트와 독립 이슈 메모의 Ctrl+X는 병합을 포함한 선택 범위를 TSV와 앱 내부 형식으로 기록하고, 원본 내용만 비운다. 기존 서식과 병합·표 ID, 원본 선택 범위를 보존한다. 클립보드에 쓸 수 없으면 원본을 건드리지 않으며 Ctrl+Z/Y로 원본 변경을 되돌리고 다시 적용할 수 있다.
- 검증. Python 3.11 전체 pytest 481건과 격리 Chromium 변환·편집 검사 163건 통과. 두 화면에서 격리 Chrome의 실제 Ctrl+X/Ctrl+V와 Edge 합성 클립보드, 실행 취소·다시 적용, 자동저장·새로고침과 프로세스 재시작 뒤 바이트 단위 보존을 확인했다. 기존 열 너비 자동 맞춤도 재검증했다.
- 미완료와 다음 작업. 실제 Excel 클립보드는 별도 Windows 시험 세션에서 수식·조건 규칙·원시 값과 TSV 해석을 대조한다. 홈 리본과 차트 UI, 수동 열 너비 조정의 배치, 추가 기능 범위, 수식·조건부 서식이 남았다. V-012는 진행 상태다.

## 2026-11-28 · Codex · V-012 Excel 표 열 너비 자동 맞춤
- 한 일. 노트와 독립 이슈 메모에서 셀을 선택하고 우클릭 또는 Shift+F10으로 열 너비를 자동 맞춘다. 선택한 열의 전체 행을 사용하고 가로 병합과 빈 셀은 제외한다. 일부 너비가 없던 표는 선택 밖 열의 현재 너비를 기록한다. Ctrl+Z/Y는 이전 레이아웃과 선택 범위를 복원한다.
- 바뀐 파일. Excel 표 편집기, 기존 우클릭 메뉴 연동, CSS, 브라우저 회귀 검사, DESIGN·SPEC·VOC·FLOW·V012-EXCEL.
- 검증. Python 3.11 pytest 481건(기존 Starlette 경고 1건), Node 표·차트·메뉴 검사, Edge 변환기 157건 통과. 격리 Edge 두 화면에서 우클릭·키보드, 혼합 글자 서식, 줄바꿈·회전·축소·넘침, 병합 무시, 자동 맞춤 반복, Ctrl+Z/Y, 자동저장·새로고침·재시작을 확인했다. 두 본문은 재시작 뒤 바이트 단위로 일치했다. 범위 복사·채우기 회귀 검사도 통과했다.
- 다음과 차단 요인. 격리 Excel 웹 내보내기에서 수식 표시 값과 적용된 조건부 배경은 확인했고 수식 원문과 조건 규칙은 제공되지 않았다. 다음은 별도 Windows 시험 세션의 실제 Excel Ctrl+C/Ctrl+V로 클립보드 형식과 화면을 대조한다. 수식·조건부 서식의 편집·재계산, 홈 리본·차트 화면과 추가 기능 호환 범위가 남았다. Final 시안 밖의 배치와 추가 기능 범위는 사용자 확인이 필요하다.

## 2026-11-28 · Codex · V-012 Excel 표 범위 복사와 채우기
- 한 일: 노트와 독립 이슈 메모의 선택 범위를 Ctrl+C로 복사한다. 외부 붙여넣기에는 TSV 표시 값을 제공하고, 앱의 Excel 표 사이에는 원시 값·서식·병합·넘침 단서를 함께 전달한다. Ctrl+D/R로 첫 행·열의 값과 셀 서식을 채운다. 병합 모양이 다르면 범위 전체를 그대로 둔다.
- 바뀐 파일: Excel 표 모델·편집기·모델 회귀 검사, DESIGN·SPEC·VOC·FLOW·V012-EXCEL.
- 검증: Python 3.11 전체 pytest 481건(기존 Starlette 경고 1건), Node Excel 표·차트 검사와 Edge 변환기 154건 통과. 격리 Edge의 노트·독립 이슈 메모에서 합성 클립보드로 병합·퍼센트·글자 구간을 복사해 원문을 복원했다. Ctrl+D/R, 병합 불일치 거부, Ctrl+Z/Y 및 자동저장·새로고침을 확인했다. 앱 재시작 뒤 두 본문이 바이트 단위로 일치했다.
- 다음과 차단 요인: 기존 화면에서 열 너비 자동 맞춤을 검토한다. 실제 Windows Excel Ctrl+C/Ctrl+V와 TSV 해석은 별도 시험 세션에서 확인한다. 수식·조건부 서식 및 홈 리본·표 연결 차트 UI가 남았고, Final 시안 밖의 배치와 추가 기능 호환 범위는 사용자 확인이 필요하다. VOC와 FLOW는 진행 상태다.

## 2026-11-28 · Codex · V-012 Excel 표 범위 선택과 내용 지우기
- 한 일: 노트와 독립 이슈 메모의 Excel 표에서 드래그·Shift+클릭·Shift+방향키로 범위를 선택한다. 닿는 병합 셀 전체를 포함하고, Delete 한 번으로 선택된 값을 지운다. 병합·색·숫자 표시 형식을 보존하며 Ctrl+Z/Y로 같은 범위의 변경을 되돌리거나 다시 적용한다.
- 바뀐 파일: Excel 표 모델·편집기·선택 표시, 모델 회귀 검사, DESIGN·SPEC·VOC·FLOW·V012-EXCEL.
- 검증: Python 3.11/3.12 각각 pytest 481건(기존 Starlette 경고 1건), Node 표·차트 검사 및 Edge 변환기 154건 통과. 노트와 독립 이슈 메모에서 드래그·키보드로 연쇄 병합 범위를 선택하고 반복 Delete·Ctrl+Z/Y·자동저장·새로고침을 확인했다. 앱 재시작 후 두 본문이 바이트 단위로 일치했다.
- 남은 일과 차단 요인: 다음은 선택 범위 복사·채우기와 병합 또는 넘침 처리 검증이다. 앱 내 자동 맞춤, 수식·조건부 서식과 리본·차트 화면이 남았다. 실제 Windows Excel 클립보드는 별도 시험 세션에서 확인하고, Final 시안 밖의 리본·차트 배치와 추가 기능 호환 범위를 확정한다.

## 2026-11-28 · Codex · V-012 Excel 맞춤별 텍스트 넘침
- 한 일: 모든 열 너비가 있는 Excel 표의 가운데 맞춤 텍스트는 양쪽으로, 오른쪽 맞춤 텍스트는 왼쪽으로 인접 빈 셀에 표시한다. 병합·채움·테두리·값 앞에서 자르고 각 빈 셀의 편집 좌표를 유지한다. 왼쪽이나 오른쪽 인접 셀이 바뀌면 같은 줄의 표시를 갱신한다.
- 바뀐 파일: 노트 Excel 렌더러·CSS·셀 편집, Chromium 회귀 검사, SPEC·VOC·FLOW·V012-EXCEL.
- 검증: Python 3.11 전체 pytest 481건(기존 Starlette 경고 1건), Node 4개, Edge 변환기 154건 통과. 격리 Edge에서 합성 Excel 웹 내보내기를 노트와 독립 이슈 메모에 붙여 넣어 맞춤 방향, 셀 선택 대상, F2·Delete·Ctrl+Z/Y·자동저장·새로고침을 확인했다. 새 앱 프로세스에서 두 본문이 바이트 단위로 일치했다.
- 남은 일과 차단 요인: 실제 Excel 화면·Ctrl+C/Ctrl+V, 왼쪽 맞춤의 단서 없는 복사본과 축소율은 별도 Windows 시험 환경에서 확인한다. 앱 내 자동 맞춤과 범위 선택, 홈 리본·차트 UI, 수식·조건부 서식 및 추가 기능의 호환 범위가 남았다. V-012는 진행 상태다.

## 2026-11-28 · Codex · V-012 Excel 빈 셀로 넘치는 텍스트
- 한 일: Excel 내보내기에서 텍스트에 붙은 표시용 열 범위를 별도로 저장한다. 너비가 알려진 표에서 왼쪽 맞춤의 한 줄 텍스트를 오른쪽 빈 셀까지 표시하고, 값·배경·테두리·병합이 있는 셀 앞에서 자른다. 셀 선택·F2·Delete는 원래 좌표를 사용하며 인접 값 편집과 실행 취소/다시 실행 뒤 표시가 갱신된다.
- 바뀐 파일: Excel HTML 파서, 표 저장·검색 검증, 노트 렌더러·셀 편집, Node·Chromium 회귀 검사, SPEC·VOC·FLOW·V012-EXCEL.
- 검증: Python 3.11 pytest 481건(기존 Starlette 경고 1건), Node 스모크 4개, Edge 변환기 151건 통과. 가짜 Excel 내보내기를 격리 Edge의 노트와 이슈 메모에 붙여 넣어 양방향 재편집·자동저장·재열기를 확인했다. 새 앱 프로세스에서 두 본문을 바이트 단위로 대조했다.
- 남은 일과 차단 요인: 가운데·오른쪽 맞춤의 넘침 방향과 실제 Excel Ctrl+C/Ctrl+V는 격리된 Windows 시험 세션 또는 시험 PC에서 대조한다. 앱 안 자동 맞춤, 홈 리본·차트 배치, 추가 기능의 호환 범위, 수식·조건부 서식 및 수용 검증이 남았다. V-012는 진행 상태다.

## 2026-11-28 · Codex · V-012 Excel 축소하여 맞춤
- 한 일: Excel 웹 내보내기의 축소 맞춤 설정을 보존한다. 전체 열 너비가 있는 표에서 긴 가로 한 줄을 셀 안에 표시하고, 글꼴 크기와 값은 원래대로 저장한다. F2 값 수정과 되돌리기·다시 실행 뒤 현재 값의 길이에 맞춰 표시를 다시 계산한다.
- 바뀐 파일: Excel 붙여넣기·노트 표 렌더링·편집기, 회귀 검사, V012-EXCEL·VOC·FLOW·WORKLOG. 이전 검증 사본을 보존하고 별도 브랜치에 V-012 단일 커밋으로 정리했다.
- 검증: 격리 Python 3.11 pytest 481건(기존 Starlette 경고 1건), Node 4개, Edge 변환기 149건 통과. 시험용 Excel 웹 내보내기 HTML에서 좁은 열의 축소·줄바꿈·잘림을 대조했다. 격리 Edge의 노트와 독립 이슈 메모에서 F2·Ctrl+Z/Y·자동저장·새로고침을 확인하고, 새 앱 프로세스에서 두 본문을 바이트 단위로 대조했다.
- 다음 작업과 차단 요인: 인접 빈 셀 넘침과 앱 내 자동 맞춤이 남았다. 실제 Excel Ctrl+C/Ctrl+V와 Excel 화면의 축소율은 별도 시험 세션이나 시험 PC에서 확인한다. 홈 리본·차트 배치와 추가 기능 호환 범위를 확인한 뒤 후속 UI를 진행한다. V-012는 진행 상태이고 FLOW는 미완료다.

## 2026-11-28 · Codex · V-012 한 열 텍스트 범위 붙여넣기
- 한 일: Excel 표에서 탭 없는 한 열 범위를 선택한 셀부터 아래로 붙인다. 문자열의 앞자리 0과 따옴표 안의 개행을 보존하고, 셀 서식은 유지한다. 한 셀은 F2 안내를 표시하고 표를 벗어나는 범위는 전부 거부한다.
- 바뀐 파일: Excel 표 편집기·저장 모델, Node 모델 검사, V012-EXCEL·VOC·FLOW·WORKLOG. 직전 검증 커밋은 보존하고 6033dd3 위 새 리뷰 브랜치의 V-012 단일 커밋에 포함했다.
- 검증: Python 3.11 pytest 481건(기존 Starlette 경고 1건), Node 4개, 격리 Edge 변환기 147건 통과. 노트 및 독립 이슈 메모의 합성 텍스트 붙여넣기에서 한 열·따옴표 안 개행·단일 셀 및 경계 거부·Ctrl+Z/Y·자동저장·새로고침을 확인했다. 새 앱 프로세스에서 두 본문을 바이트 단위로 대조했다.
- 다음 작업과 차단 요인: 현재 별도 Windows 사용자 세션이 없어 실제 Excel Ctrl+C/Ctrl+V는 시험 세션 또는 시험 PC에서 확인한다. 인접 빈 셀 넘침, 축소 맞춤·자동 맞춤, 홈 리본·차트 배치와 추가 기능 범위 확인이 남았다. V-012는 진행 중이고 FLOW는 미완료다. V-014는 격리 브랜치의 원본 통합 대기, V-013은 불릿 모양과 적용 화면 확인 대기이며 P 시리즈는 홀드다.

## 2026-11-28 · Codex · V-012 Excel 열 너비와 좁은 셀 표시
- 한 일: 모든 열 너비가 있는 Excel 표에서 저장된 너비를 사용한다. 긴 문자열로 다른 열이 밀리는 문제를 고쳤다. Excel에서 가져온 줄바꿈 설정과 셀 안의 명시 개행을 표시하며, 잘린 Lot 값 전체는 원문과 F2 편집에 남는다. 일부 너비가 빠지면 내용에 따라 배치한다.
- 바뀐 파일: web/js/mdconv.js, web/css/note.css, web/test/mdconv.html, docs/V012-EXCEL.md, docs/VOC.md, project_flow.html, docs/WORKLOG.md. 로컬 origin/master 6033dd3 위에 누적 V-012를 한 커밋으로 정리했다.
- 검증: Python 3.11 pytest 481건, Node 차트·표·문서 스모크 4개, Edge 변환기 147건 통과. 가짜 Excel 웹 내보내기를 붙여 넣은 노트와 독립 이슈 메모에서 45pt의 좁은 열, 자동 맞춤이 반영된 80pt 열, 줄바꿈·명시 개행·잘린 값 전체의 F2 확인과 자동저장을 검증했다. 새로고침과 새 앱 프로세스에서 두 저장 본문을 재확인했다.
- 다음 작업과 차단 요인: 실제 Ctrl+C/Ctrl+V는 시험용 Windows 세션에서 확인한다. 인접 빈 셀로 넘치는 표시, 축소 맞춤과 앱 안의 자동 맞춤 명령은 남았다. Final 시안 밖 홈 리본·그래프 배치와 추가 기능 호환 범위를 확인한 후 후속 구현한다. V-012는 진행 중이고 FLOW는 미완료다.

## 2026-11-28 · Codex · V-012 차트 정의 편집 및 리뷰용 통합
- 한 일: 최신 master를 기준으로 V-012 작업을 독립 리뷰 브랜치의 한 커밋으로 정리했다. 표 연결 차트의 ID를 유지하며 유형·원본 참조를 교체하고 다른 블록과 구분자를 보존한다.
- 바뀐 파일: 이번 차트 편집은 `web/js/excel-chart-block.js`, `web/test/run_excel_chart_data.mjs`, SPEC·VOC·V012-EXCEL·WORKLOG·FLOW에 반영했다.
- 검증: Python 3.11 전체 pytest 481건 통과(Starlette 테스트 클라이언트 의존성 경고 1건), Node 차트·표·붙여넣기 스모크 4개 통과. 격리 Edge에서 차트 정의 교체 후 노트 자동저장·새로고침을 확인했다. 앱을 별도 프로세스로 다시 열어 새 차트 종류와 현재 표의 원시 값 0.2를 확인했다.
- 남은 위험 / 다음 행동: V-012는 진행 중이며 FLOW 완료값은 false다. 별도 Windows 세션에서 실제 Excel Ctrl+C/Ctrl+V 및 좁은 셀의 잘림·줄바꿈·자동 맞춤을 비교한다. Final 시안에 없는 리본 및 차트 배치와 추가 기능 호환 범위를 확인한 후 범위 편집·리본·차트 UI·수식·조건부 서식을 이어간다.

## 2026-11-28 · Codex · V-012 Excel 셀 내용 지우기
- 한 일: 노트 및 독립 이슈 메모에서 선택 셀의 내용 지우기를 Delete에 연결했다. 표시 문자열·원시 값·해당 글자 구간을 비우고 셀 서식·병합·크기·안정 ID를 보존한다. 모든 셀을 클릭 또는 방향키로 선택할 수 있고 표당 Tab 진입점은 하나다. 빈 셀에서 반복해도 실행 취소 항목을 만들지 않는다.
- 바뀐 파일: web/js/note-excel.js, web/js/excel-table-block.js, web/js/mdconv.js, docs/V012-EXCEL.md, docs/VOC.md, docs/WORKLOG.md, project_flow.html.
- 테스트: 전체 pytest 481건, 격리 Edge에서 가짜 노트 및 독립 이슈 메모의 퍼센트·병합 셀 클릭, Delete, 반복 Delete, Ctrl+Z/Y, 자동저장 및 새로고침 검증.
- 다음에 할 것 / 막힌 것: 실제 Windows Excel 클립보드와 좁은 셀 서식을 별도 Windows 세션에서 대조한다. 새 리본과 차트 배치, 추가 기능 호환 범위를 확인한 뒤 범위 선택, 리본 하위 명령, 차트 UI, 수식·조건부 서식 및 재시작 수용 검증을 진행한다. V-012는 진행 중이며 FLOW done:false.

## 2026-11-28 · Codex · V-012 표 연결 차트 데이터와 저장 정의
- 한 일: 같은 노트 본문에서 표·행·열 ID와 머리글을 참조하는 차트 모델을 추가했다. 막대·선에 범주형 X, 산점도에 숫자 X를 제공한다. 확인된 원시 숫자를 사용하고, 빈 값과 참조 누락을 구분한다. 차트 정의는 별도 버전형 Markdown 펜스에 저장하며 표 값은 조회할 때 읽는다.
- 바뀐 파일: web/js/{excel-chart-data,excel-chart-block,excel-table-block}.js, web/test/run_excel_chart_data.mjs, tests/test_lineeditor_js.py, docs/{V012-EXCEL,VOC,WORKLOG}.md, project_flow.html.
- 테스트: pytest 481, Node 차트·표·문서 붙여넣기, Flow 4개 통과. 격리 Edge의 노트 셀 편집, 자동저장 및 새로고침에서 다른 단에 저장된 차트 정의가 보존됐다. 별도 앱 프로세스에서 페이지 API로 재열기 후 원시 값 0.125 → 0.2 재조회와 펜스 보존을 확인했다.
- 다음에 할 것 / 막힌 것: V-012 진행 상태. 실제 Excel Ctrl+C/Ctrl+V와 좁은 셀 원본 대조는 격리된 Windows 클립보드 환경이 필요하다. 홈 리본과 차트 배치 및 Excel 추가 기능 대상 범위, 수식·조건부 서식, 차트 UI와 최종 수용 검증이 남았다.

## 2026-11-28 · Codex · V-012 Excel 텍스트 회전 및 세로 쓰기 표시
- 한 일: 셀 본문에 Excel의 ±45°·±90°와 같은 회전을 반영하고 글자를 돌리지 않고 아래로 쌓는 세로 쓰기를 표시한다. 각도 0과 지원 범위를 벗어난 각도는 별도 회전 없이 표시하고, 기존 숫자/문자 값과 각도 메타데이터는 유지한다.
- 바뀐 파일: web/js/{paste-excel,mdconv}.js, web/css/note.css, web/test/mdconv.html, docs/{V012-EXCEL,VOC,WORKLOG}.md, project_flow.html.
- 테스트: pytest 480, Node 모델·붙여넣기, Edge 변환기 145/145. 별도 Excel 인스턴스로 만든 가짜 워크북의 웹 내보내기를 격리 노트·독립 이슈 메모에 합성 이벤트로 붙여넣어 방향·저장·재열기와 셀 편집 확인. Chromium 결과는 1536px 라이트 화면에서 확인했다.
- 다음에 할 것 / 막힌 것: Excel 원본과 좁은 셀의 잘림·줄바꿈·자동 맞춤을 픽셀 수준에서 대조하고 실제 Ctrl+C/Ctrl+V를 별도 환경에서 확인한다. Final 시안에 없는 홈 리본·차트 배치 및 추가 기능 범위, 수식·조건부 서식·그래프 검증이 남았다.

## 2026-11-28 · Codex · V-012 Excel 표에 탭 구분 범위 붙여넣기
- 한 일: Excel HTML이 없고 클립보드에 탭 구분 범위가 있으면 선택 셀부터 표시 문자열을 채운다. 따옴표로 둘러싼 개행과 텍스트 기호, 대상 셀 서식·병합·ID를 유지한다. 셀의 원시 타입은 추정하지 않는다. 범위를 벗어나거나 병합에 값이 가려지거나 행마다 열 수가 다르면 어느 셀도 바뀌지 않는다.
- 바뀐 파일: web/js/{excel-table-block,note-excel,note-table-model}.js, web/test/run_excel_table_block.mjs, docs/{V012-EXCEL,VOC,WORKLOG}.md, project_flow.html.
- 테스트: pytest 480, Node Excel 모델·GFM·붙여넣기·Flow, Edge 변환기 141/141. 격리 노트·독립 이슈 메모에서 합성 TSV, 문자 보존, 원시 값 비움, 범위 거절, Ctrl+Z/Y와 저장·재열기 확인.
- 다음에 할 것 / 막힌 것: Office 방향 표시를 Excel 내보내기와 대조한다. 실제 Excel 클립보드, 리본·연결 그래프와 수용 검증은 남았다.

## 2026-11-28 · Codex · V-012 Excel 범위 값만 붙여넣기
- 한 일: 기존 표에서 원본 서식과 값만 붙여넣기를 같은 옵션 바에서 전환한다. 값만 선택하면 대상 셀·숫자 서식·병합을 유지하고 원본의 표시 문자열과 확인된 원시 값을 복사한다. 병합으로 값이 가려지면 값만 옵션을 제공하지 않는다. 나중에 편집한 셀을 이전 옵션이 덮어쓰지 않는다.
- 바뀐 파일: web/js/{excel-table-block,note-excel,paste-chip}.js, web/test/run_excel_table_block.mjs, docs/{V012-EXCEL,VOC,WORKLOG}.md, project_flow.html.
- 테스트: pytest 480, Node Excel 저장 모델·표/문서 붙여넣기, Edge 변환기 141/141. 격리 Edge의 노트와 독립 이슈 메모에서 두 방식 전환, 서식·ID 보존, Ctrl+Z/Y, 서버 저장·새로고침, 병합 충돌 안내와 이후 편집 보존 확인.
- 다음에 할 것 / 막힌 것: TSV 범위 처리와 Office 회전 표시, 실제 Excel 클립보드, 리본·연결 그래프와 수용 검증. V-012 진행 유지.

## 2026-11-27 · Codex · V-012 기존 Excel 표의 범위 붙여넣기
- 한 일: 선택 셀에서 Excel HTML 범위를 원본 셀 서식·값·병합으로 덮어쓴다. 표·행·열 ID 및 기존 행 높이·열 너비 설정을 유지한다. 경계 초과, 일부 병합만 덮는 범위, 한도로 잘린 범위를 거부한다. 범위 전체를 한 단계에서 되돌리고 다시 적용할 수 있다.
- 바뀐 파일: web/js/{excel-table-block,note-excel}.js, web/test/run_excel_table_block.mjs, docs/{V012-EXCEL,VOC,WORKLOG}.md, project_flow.html.
- 테스트: pytest 480, Node Excel 저장 모델·표 및 문서 붙여넣기·Flow 4건, Edge 변환기 141/141. 격리 노트·독립 메모에서 합성 Excel HTML로 범위 저장·새로고침·되돌리기/다시 적용, 경계 거부, F2 붙여넣기 분리 확인.
- 다음에 할 것 / 막힌 것: 표 안 값만 붙여넣기, Office 회전 표시, 실제 Excel 클립보드 및 리본·연결 그래프 검증. V-012 진행 유지.

## 2026-11-25 · Codex · V-014 세션 C
- 한 일: 구조의 행 한 번 클릭·방향키 탐색·Enter 제목 편집·Esc 복귀, 번호 옆 공용 수준 칩, 상위 경로와 하위 이슈 탐색·추가, 역순 안내, 다중 선택 요약 및 분류 값·자유 그룹 카드. 수준·상위 변경에 구조 실행 취소·다시 적용을 연결했다. V-014 A·B·C 및 FLOW 완료를 기록했다.
- 바뀐 파일: web/js/(inspector, structure, structissue, api).js, web/css/structure.css, app/(repositories/structure_free, routers/structure).py, DESIGN·SPEC·VOC·WORKLOG·FLOW.
- 테스트: 전체 pytest 468 passed. Node 이슈 트리·구조 실행 취소·상세 분류 통과. 격리 Edge 1280px 다크·1024px 라이트에서 세 보기의 추가, 행 선택·제목·수준·상위·하위, 실행 취소·다시 적용, 분류/그룹 이름, 새로고침 후 이슈 및 연결 보존 확인. 스모크는 작업 사본 상위의 `verify-v014-b-edge.mjs`, `verify-v014-c-edge.mjs`.
- 다음에 할 것 / 막힌 것: 원본 master의 미커밋 V-013·V-012·AGENTS·FLOW 및 데이터를 보존했다. 사용자 변경을 포함하는 통합 작업이 남아 있다. V-013은 불릿 모양·적용 화면 확인 대기. 그동안 진행할 수 있는 V-012는 별도 브랜치 `codex/v012-excel-fidelity-1125`의 `d929bab`부터 실제 Excel 클립보드와 서식 저장 모델을 검증한다.

## 2026-11-25 · Codex · V-014 세션 B
- 한 일: 구조 세 보기에서 제목·수준·상위·위치를 고르는 공통 추가 시트 적용. 분류 값 가져오기·제외, 자유 배치 그룹/행 앞뒤 배치, Ctrl+Enter·Shift+Enter, 수준 생성·이름 변경·순서·기본값·삭제·복원과 분류 보기 안내를 연결했다. 자유 배치 이슈 생성과 배치는 한 SQLite 트랜잭션으로 저장한다.
- 바뀐 파일: 할일·자유 배치 저장소와 라우터, 구조·수준 시트·우클릭 메뉴, 구조 CSS, 구조 API 회귀 테스트, DESIGN·SPEC·VOC·FLOW.
- 테스트: 전체 pytest 468 통과. Node 이슈 트리 통과. 격리 Edge에서 세 보기의 에픽·이슈 추가, 분류 값 적용과 제거, 자유 배치 앞뒤와 상위 연결, 칩 생성·이름·순서·기본·삭제·복원, 단축키 켬/끔, 1280 다크·1024 라이트 확인.
- 다음에 할 것 / 막힌 것: 세션 C에서 행 한 번 클릭·상세창 번호 옆 공용 수준 칩·상하위 편집·구조 실행 취소를 이어서 구현하고, 수용 기준 전체를 확인한 후에 V-014를 완료 처리한다. 원본 master의 사용자 변경과 V-013·V-012 기록을 보존한 상태에서 통합을 검토한다.

## 2026-11-25 · Codex · V-014 세션 A
- 한 일: 마이그레이션 014로 기존 NULL을 실제 기본 수준으로 이관. 수준과 상위 연결을 독립적으로 수정하고, 순환은 계속 거부한다. 수준 삭제 시 인접 수준으로 이동하고 같은 ID로 복원한다. CLI `task add/set --level 이름`, 기존 이슈 계층·상세창 호환, 구조 표 역순 표시, 상세창의 모든 이슈 삭제에 동일 ID 복원 적용.
- 바뀐 파일: migrations/014_issue_level_unify.sql, app/의 이슈 수준·할일·휴지통·CLI, web/js/의 구조·수준 시트·상세·이슈 삭제, 관련 테스트 및 SPEC·DECISIONS(D-49)·DESIGN·VOC·FLOW.
- 테스트: 전체 pytest 467 통과, Node 이슈 트리 모델 통과. 가짜 DB·vault의 Edge에서 상세 수준 변경 → 하위 역순 표시 → 일지 본문 유지 → 새로고침 → 삭제·되돌리기로 같은 ID와 상하위 연결 복원 확인.
- 다음에 할 것 / 막힌 것: V-014 진행 중이고 FLOW done:false. 다음 세션은 B(세 보기 공통 추가·수준 칩·단축키), 이후 C(행 한 번 클릭·상세창 맨 위 수준 선택·상위/하위·구조 실행 취소). VOC의 사용자 확정 설계로 진행한다. 원본 master의 사용자 문서와 데이터는 보존했다. 통합 전에 원본 VOC·FLOW의 V-013·V-012 및 사용자 변경을 대조해 보존한다.

## 2026-11-25 · Codex · V-012 단일 Excel 셀 본문 붙여넣기
- 한 일: 노트·이슈 메모에서 Excel로 확인한 단일 셀 HTML도 버전형 표에 저장한다. 일반 문서의 1셀 래퍼와 일지 붙여넣기는 기존 규칙을 쓴다. Excel 표의 선택 셀에서 붙인 경우 새 표가 본문에 생기지 않도록 차단하고 F2 안내를 표시한다.
- 바뀐 파일: web/js/{note,note-excel,paste-doc,paste-html}.js, web/test/run_paste_doc.mjs, docs/{V012-EXCEL,VOC,WORKLOG}.md, project_flow.html.
- 테스트: pytest 480, Edge 변환기 141/141 및 격리 노트·메모 스모크. 한 셀에 저장한 12.5% 표시·원시 값 0.125·무늬·배경색, 다중 셀·GFM 동작, 선택 셀과 F2 입력란의 붙여넣기 이벤트 분리 확인. Node 문서·표 붙여넣기 및 Excel 저장 모델 통과.
- 다음에 할 것 / 막힌 것: 선택한 셀에서 시작하는 Excel 표 안 범위 붙여넣기, 실제 Excel 클립보드와 Office 회전 표시부터 이어간다. V-012 진행 유지.

## 2026-11-25 · Codex · V-012 Excel 셀 무늬 표시
- 한 일: 저장에 사용되는 17종의 무늬를 노트·이슈 메모에서 CSS로 표시한다. 저장된 전경색과 배경색을 사용하며 색이나 무늬의 저장 형식은 그대로 유지한다.
- 바뀐 파일: web/js/mdconv.js, web/test/mdconv.html, docs/{V012-EXCEL,VOC,WORKLOG}.md, project_flow.html.
- 테스트: pytest 480 통과, Edge 변환기 141/141. 17가지 무늬의 스타일이 구분되고, 이웃 단색 셀과 코드 펜스 원문이 보존됨을 확인했다. 가짜 Excel HTML의 무늬 붙여넣기·저장과 기존 Excel 붙여넣기·재열기 스모크도 통과했다.
- 다음에 할 것 / 막힌 것: Excel과 픽셀 단위 무늬·배율 대조, Office 회전 표시와 표 안 범위 붙여넣기가 남았다. V-012 진행 유지.

## 2026-11-25 · Codex · V-012 노트 본문의 Excel 서식 붙여넣기
- 한 일: 상위 Excel 표 파서 결과를 버전형 블록으로 붙여넣고, 노트 전체(다른 단의 미지원 블록 포함)에서 새 ID의 충돌을 피한다. 붙여넣기 옵션으로 일반 텍스트 표를 선택했다가 같은 ID로 돌아갈 수 있다. 이후 수정한 표는 붙여넣기 옵션이 덮어쓰지 못한다. 모델 한도로 유효한 서식 블록을 만들 수 없으면 일반 표로 붙인 뒤 안내한다.
- 바뀐 파일: web/js/note-table.js, web/js/paste-html.js, docs/{V012-EXCEL,VOC,WORKLOG}.md, project_flow.html.
- 테스트: 격리 Edge에서 Excel이 만든 가짜 웹 내보내기의 병합·백분율·색상, 다른 단의 중복 ID 재시도, 서식 전환, 버튼·Ctrl+Z 되돌리기, 셀 편집 이후 이전 옵션 거부, 노트·독립 이슈 메모 저장·새로고침, 일반 TSV와 GFM 안 붙여넣기 확인. Node 표 붙여넣기·문서 붙여넣기·Excel 저장 모델과 pytest 전체 통과.
- 다음에 할 것 / 막힌 것: V-012 진행. Excel 표 안 범위 붙여넣기를 병합·원시 타입·값/서식 옵션과 함께 검증한다. 실제 Excel 클립보드, Final 시안에 없는 리본·차트 배치 및 추가 기능 범위, 수식·조건부 서식·연결 그래프·재시작 전체 수용 검증이 남았다.

## 2026-11-25 · Codex · V-012 저장된 Excel 표의 표시 값 편집
- 한 일: 노트와 이슈 메모에서 방향키로 Excel 셀을 선택하고 F2·더블클릭으로 표시 값을 편집한다. Enter·포커스 이동으로 확정, Esc로 취소, Alt+Enter로 줄바꿈을 입력한다. 표 안의 Ctrl+Z/Y는 셀 편집을 되돌리거나 다시 실행한다. 표시 값을 수정하면 원시 값을 미확인으로 처리하며 표시 형식, 병합, 셀 서식과 이웃 원문은 보존한다. 실제 값이 바뀔 때만 기존 글자 구간을 지운다.
- 바뀐 파일: web/js/note-excel.js, mdconv.js, note-table.js, note.js, note-columns.js, web/css/note.css, docs/V012-EXCEL.md, docs/VOC.md, project_flow.html
- 테스트: pytest 480, Node Excel 저장 모델·GFM 표, 격리 Edge 변환기 139/139 및 노트·단독 이슈 메모에서 키보드·더블클릭·저장·재열기 확인. 병합 탐색, 개행, 취소, 무변경, 원시 값·표시 형식, 중복/미지원 표 원문 및 실행 취소의 바이트 단위 복원을 대조.
- 다음에 할 것 / 막힌 것: V-012 진행. Excel 붙여넣기의 서식 보존 모델 연결과 표 안 붙여넣기 검증부터 진행한다. 실제 Excel 클립보드, 새 리본·차트 배치 및 추가 기능 범위 확인, 수식·조건부 서식·연결 그래프와 서버 재시작 검증이 남았다.

## 2026-11-25 · Codex · V-012 저장된 Excel 표 표시
- 한 일: 공용 노트 편집기가 검증된 버전형 표를 읽기 전용 그리드로 표시한다. 병합, 행·열 크기, 색·테두리·맞춤, 표시 문자열과 셀 내부 글자 구간을 반영한다. 단을 넘는 중복 ID는 버전과 관계없이 코드 펜스 표시로 돌아간다. 미지원·손상 표와 일반 GFM을 함께 열며 이웃 문단을 저장해도 펜스 원문을 유지한다.
- 바뀐 파일: web/js/{excel-table-block,mdconv,note-columns}.js, web/css/note.css, web/test/mdconv.html, docs/{V012-EXCEL,VOC,WORKLOG}.md, project_flow.html.
- 테스트: pytest 480 통과(기존 Starlette 경고 1건), Node Excel 저장 모델·표 붙여넣기·GFM 모델 통과. 격리 Edge의 변환기 139/139와 가짜 노트·독립 이슈 메모 표시, 두 단의 중복·미지원 원문 보존, 페이지 자동저장·새로고침 통과. V-007 이후 남아 있던 안전 링크 기대값을 수정하고 비허용 URL 사례도 확인했다.
- 다음에 할 것 / 막힌 것: 기존 표 쓰기·실행 취소에 Excel 셀 편집과 붙여넣기를 연결한다. 무늬·회전 표시, 새 리본·그래프 배치 및 추가 기능 범위, 실제 Excel 클립보드, 수식·조건부 서식과 전체 수용 검증이 남아 있다. FLOW 미완료 유지.

## 2026-11-25 · Codex · V-012 Excel 표에 타입이 명시된 값 채우기
- 한 일: `fill-table excel-fill`은 안정적인 표·행·열 ID와 JSON에 명시된 표시 문자열 및 원시 값을 사용한다. 기존 표시 형식·셀 전체 서식·병합을 유지하고, 문자가 변한 셀에서 이전 글자 구간을 제거한다. 미리보기에서 충돌을 보여 주고, 적용할 때 기존 vault 잠금과 원본 백업을 공유한다.
- 바뀐 파일: app/excel_table_search.py, skills/fill-table/(SKILL.md, scripts/fill_table.py), tests/test_skill_brief_fill.py, docs/(SPEC, V012-EXCEL, VOC, WORKLOG), project_flow.html.
- 테스트: 전체 pytest 480, fill-table 관련 13, Node Excel 저장 모델, 스킬 검사 통과. 실제 CLI 프로세스에서 UTF-8 표준 입력으로 가짜 노트에 저장한 값을 브라우저 JS 모델에서 다시 읽고 편집했다. 앱이 먼저 저장한 경우 백업이나 노트 교체 없이 CLI가 충돌을 반환함을 확인했다.
- 다음에 할 것 / 막힌 것: V-012 진행. 노트와 이슈 메모의 Excel 표 표시·붙여넣기·편집 연결을 Final 시안에서 검토한다. 새 리본·차트 배치와 추가 기능 범위 확인, 실제 Excel 클립보드, 수식·조건부 서식·연결 그래프·재시작 수용 검증이 남았다.

## 2026-11-25 · Codex · V-012 앱·fill-table 파일 교체 동시성
- 한 일: 앱과 `fill-table md --apply`가 vault의 같은 파일 잠금을 잡은 상태에서 읽어 둔 원문을 비교하고, 임시 파일을 같은 디렉터리에서 교체한다. GFM 백업 이름을 매번 고유하게 만들어 같은 초의 연속 쓰기도 보존한다.
- 바뀐 파일: app/(vault_content, vault, memo, routers/pages).py, skills/fill-table/scripts/fill_table.py, tests/(test_memo_unify, test_skill_brief_fill).py, docs/(SPEC, V012-EXCEL, VOC, WORKLOG), project_flow.html.
- 테스트: 전체 pytest 478, 관련 pytest 57, Node 표 저장 모델·Flow 4건 및 격리 Edge 통과. 실제 CLI 프로세스의 GFM 쓰기 뒤 열린 페이지의 오래된 저장이 409를 반환하고, 앱 쓰기 뒤 잠금에서 나온 CLI가 쓰기와 백업을 건너뛰는 것을 가짜 vault에서 확인했다.
- 다음에 할 것 / 막힌 것: V-012 진행. Excel 전용 표에 값을 쓰기 전에 raw 수치·문자 구분, 표시 문자열과 기존 표시 형식의 보존 계약을 검증한다. 앱과 fill-table 밖의 외부 편집기는 같은 잠금을 사용해야 동시 교체가 조정된다. 전용 표 붙여넣기·편집기 연동, Final 시안 밖 리본·차트 배치 확인, 실제 Excel 복사·붙여넣기와 수식·조건부 서식·연결 차트의 재시작 검증이 남았다.

## 2026-11-25 · Codex · V-012 본문 자동저장 충돌 처리
- 한 일: 페이지와 이슈 메모의 원문에 기반한 버전을 읽고 브라우저 자동저장에 보낸다. 가짜 vault에서 재현한 외부 수정 덮어쓰기와 동일 버전의 페이지·연결 메모 동시 저장은 409로 거부한다. 초안은 탭에 남고 복사한 뒤 최신 본문을 열 수 있다.
- 바뀐 파일: app/(vault, memo, routers/pages, routers/tasks).py, web/js/(note, note-columns, inspector).js, tests/test_memo_unify.py, docs/(SPEC, V012-EXCEL, VOC, WORKLOG), project_flow.html.
- 테스트: 전체 pytest 477, Node 표 저장 모델·문법 검사, 격리 Edge에서 페이지·연결 메모의 409, 탐색 후 초안 복원, 클립보드 대역을 통해 초안 복사 및 최신 본문으로 재저장을 확인했다.
- 다음에 할 것 / 막힌 것: V-012 진행. CLI도 협력하는 파일 교체의 동시성 및 타입과 Excel 표시 형식을 보존하는 입력 계약을 확인한다. 전용 표의 붙여넣기·편집, Final 시안 밖 홈 리본과 차트 배치, 실제 Excel 복사·붙여넣기, 수식·조건부 서식·연결 차트·재시작 수용 검증이 남았다.

## 2026-11-25 · Codex · V-012 표 ID 기반 값 내보내기
- 한 일: `fill-table excel-tables`로 표 ID·열 ID·행 수를 조회하고 `excel-export --table-id`로 행·열 순서, 표시 문자열, 확인된 원시 값·타입, 병합 범위의 JSON을 출력한다. 검색과 같은 그리드 검사를 공유한다. 원본 노트를 읽기만 하며 기존 GFM 표 번호를 유지한다. 출력은 값 전달용이고 Excel 서식은 원문 블록에 남는다.
- 바뀐 파일: app/excel_table_search.py, skills/fill-table/(SKILL.md, scripts/fill_table.py), tests/test_skill_brief_fill.py, docs/(SPEC, V012-EXCEL, VOC, WORKLOG), project_flow.html.
- 테스트: 전체 pytest 474, Node 저장 모델과 스킬 검사 통과. 저장소 밖에서 실제 CLI를 실행해 JSON과 원문 보존을 확인했다. 가짜 노트에는 병합·줄바꿈·퍼센트·문자형 0 접두어, 깨진 펜스·미지원 버전·중복 ID 및 GFM 표 두 개가 섞여 있었고, `md --table 2`가 기존 대상만 수정했다.
- 다음에 할 것 / 막힌 것: V-012 진행. 가짜 vault에서 기존 GFM에 CLI가 쓴 값을 오래된 편집기 본문을 보낸 페이지 PUT이 덮어쓰는 문제를 재현했다. Excel 표 쓰기를 연결하기 전에 페이지·연결 이슈 메모의 변경 감지 및 저장 충돌 처리와 숫자·텍스트 타입·표시 형식을 유지하는 입력 계약을 검증한다. 붙여넣기·편집기의 쓰기 연결, 홈 리본·차트 배치와 추가 기능 범위, 격리된 실제 Excel 복사·붙여넣기와 하위 메뉴, 수식·조건부 서식·연결 차트·재시작 수용 검증이 남았다. V-014 완료본은 별도 브랜치, V-013은 적용 화면·불릿 모양 확인 대기, P 시리즈는 홀드다.

## 2026-11-25 · Codex · V-012 표 표시 문자열 검색
- 한 일: 통합 검색·이슈 목록·CLI가 Excel 표 후보의 셀 표시 문자열을 찾는다. 연결 이슈는 현재 vault 페이지를 읽고 독립 이슈는 저장 메모를 읽는다. 표 ID, 표시 형식, 원시 값은 검색에서 제외하고 지원하지 않는 버전·깨진 JSON·중복 ID의 원문을 보존한다. 별표·따옴표·이모지를 셀의 실제 문자로 검색한다.
- 바뀐 파일: app/(excel_table_search, search, cli).py, app/(repositories, routers)/tasks.py, tests/test_search.py, docs/(SPEC, V012-EXCEL, VOC, WORKLOG), project_flow.html.
- 테스트: 전체 pytest 473 및 Node 저장 모델 검사 통과. 가짜 DB/vault에서 페이지·연결 이슈·독립 이슈·CLI 검색, 외부 파일 수정과 오래된 DB 미러, 저장 원문, 일반 GFM, 지원하지 않는 블록 및 백링크 회귀를 확인했다.
- 다음에 할 것 / 막힌 것: V-012 진행. 기존 GFM 번호를 유지하면서 안정적 ID로 Excel 표를 선택하는 fill-table 계약과 내보내기를 확인한 뒤 붙여넣기·편집기 저장을 연결한다. Final 시안 밖 홈 리본·차트 배치와 Excel 추가 기능 범위는 확인 대기다. 격리된 Windows Excel 복사/붙여넣기, 하위 메뉴, 수식·조건부 서식·표 연결 그래프와 재시작 수용 검증이 남았다. V-014 완료본은 별도 브랜치에 있고, V-013은 불릿 모양·적용 화면 확인 대기, P 시리즈는 홀드다.

## 2026-11-25 · Codex · V-012 표 복사·행 재정렬·셀 값 편집
- 한 일: 저장 후보에서 복사본에 새 표·행·열 ID를 부여하고 대상 노트의 ID 충돌을 검사한다. 셀 값 편집과 행 재정렬에서 ID·서식을 유지하고 세로 병합을 흩뜨리는 재정렬과 병합 내부 칸 직접 편집을 거부한다.
- 바뀐 파일: web/js/excel-table-block.js, web/test/run_excel_table_block.mjs, docs/(V012-EXCEL, VOC, WORKLOG), project_flow.html.
- 테스트: 전체 pytest 471. Node의 복사본 독립성·ID 재할당·지원/미지원 블록 충돌·병합 이동·편집·원문 교체 후 재파싱 통과. 가짜 DB/vault에서 통합 검색과 이슈 목록이 내부 ID·원시 숫자를 찾고 따옴표가 든 표시 문자열을 놓치는 현상을 재현했다.
- 다음에 할 것 / 막힌 것: V-012 진행. 검증된 표시 문자열로 페이지/이슈 검색을 맞추고 이어서 fill-table·내보내기와 편집기 쓰기를 연결한다. Final 시안 밖 홈 리본·차트 배치와 Excel 추가 기능 범위는 확인이 필요하다. 격리 Windows에서 실제 Excel 복사/붙여넣기·하위 메뉴를 대조하고 수식·조건부 서식·차트의 최종 수용 검증을 마쳐야 한다. 원본 사용자 변경은 보존했다. V-014의 완성본은 별도 브랜치에 있으며, V-013은 불릿 모양과 적용 화면 확인 대기, P 시리즈는 홀드다.

## 2026-11-25 · Codex · V-012 Excel 서식 저장 후보 변환
- 한 일: Excel 파서 결과의 셀 서식·글자 구간·무늬·숫자 구분 기호·너비와 높이를 표 ID 기반의 저장 후보로 변환한다. 열 너비는 열 ID를 키로 저장하고, 잘못된 크기나 목록 외 서식은 거부한다.
- 바뀐 파일: web/js/(excel-table-block, paste-excel).js, web/test/(run_excel_table_block, run_paste_table).mjs, docs/(V012-EXCEL, VOC, WORKLOG), project_flow.html.
- 테스트: 전체 pytest 471, 격리 Edge의 원문 왕복, Windows Excel 가짜 웹 내보내기 4종과 합성 Excel 표의 추출 서식 전체 왕복.
- 다음에 할 것 / 막힌 것: V-012 진행. 붙여넣기와 저장 후보의 쓰기 연결 전 복사 시 ID 재발급, 정렬·편집 시 ID와 병합의 동작, 페이지/이슈 검색·fill-table·내보내기를 확인한다. 홈 리본·차트 배치 및 Excel 추가 기능 범위 확인, 격리 Windows 클립보드에서 실제 Excel 복사/붙여넣기 검증, 편집·수식·조건부 서식·차트 수용 검증이 남았다.

## 2026-11-25 · Codex · V-012 버전형 Excel 표 저장 후보
- 한 일: 최상위 `mi-excel-table` 블록의 버전·표/행/열 ID·셀 값·병합 범위를 검증하고, 문서 전체에서 유일하게 조회된 표만 ID로 교체하는 모듈을 추가했다. 손상·미지원·중복 블록과 인접 GFM 원문을 보존한다.
- 바뀐 파일: web/js/excel-table-block.js, web/test/run_excel_table_block.mjs, tests/test_lineeditor_js.py, docs/(V012-EXCEL, VOC, WORKLOG), project_flow.html.
- 테스트: 전체 pytest 471, Node 블록·단·저장 후보 검사 통과. 격리 Edge에서 원문 블록 및 인접 문단 왕복, 가짜 DB/vault에서 페이지·이슈 양방향 저장과 독립 이슈의 페이지 승격·앱 재시작 통과.
- 다음에 할 것 / 막힌 것: V-012 진행 상태. 서식 필드와 Excel 파서 연결, 복사·정렬·검색·fill-table·차트의 계약을 검증한 뒤 편집기 쓰기 경로를 연결한다. Final 시안 밖 홈 리본·차트 배치와 Excel 추가 기능 범위 확인, 격리된 Windows 클립보드에서 실제 Ctrl+C/Ctrl+V 및 하위 메뉴 검증이 남았다. 수식·조건부 서식·차트 및 최종 수용 검증도 미완료다.

## 2026-11-25 · Codex · V-012 노트 편집기와 fill-table의 표 경계
- 한 일: 주석 속 예시 표, 제목·인용·목록, 편집할 수 없는 파이프 블록 때문에 CLI 표 번호가 달라지던 문제를 수정했다. 같은 가짜 노트에서 편집기와 CLI가 편집 가능한 GFM 표 두 개를 찾고 CLI가 두 번째 표만 수정하도록 검증했다.
- 바뀐 파일: skills/fill-table/scripts/fill_table.py, tests/test_skill_brief_fill.py, docs/(V012-EXCEL, VOC, WORKLOG), project_flow.html.
- 테스트: 전체 pytest 470 통과. Node 마크다운 블록 분리·표·단·Excel 표 및 문서 붙여넣기와 동일 재현 문서의 편집기 표 판별을 확인했다. CLI의 인접 블록과 백업 원문이 바이트 단위로 유지됐다.
- 다음에 할 것 / 막힌 것: V-012 진행 상태. 최상위 코드 펜스와 검증된 버전별 JSON, 문서 내 표 ID·행/열 ID, 지원하지 않는 블록 원문 보존을 저장 후보로 기록했다. 기존 GFM과 함께 여는 계약을 검토한 뒤 페이지·연결 이슈·독립 메모·검색에서 왕복한다. Final 시안에 없는 홈 리본·그래프 배치와 Excel 추가 기능 범위는 확인이 필요하다. 실제 Excel Ctrl+C/Ctrl+V와 하위 메뉴는 공유 클립보드와 분리된 환경에서 검증한다. 서식 편집·수식·조건부 서식·그래프·재시작 수용 검증은 미완료다. V-013은 모양·대상 화면 확인 대기, V-014는 별도 완료 브랜치, P 시리즈는 홀드다.

## 2026-11-25 · Codex · V-012 저장 호환성
- 한 일: `fill-table`이 코드 펜스 내부의 표를 GFM 목록·수정에서 제외하도록 보정했다. 여는 줄의 파이프, 더 짧은 구분자, 뒤에 문자가 있는 닫힘 후보를 처리한다. 원본 백업 및 편집하지 않은 본문 바이트를 지키고 수정 줄의 기존 줄 끝을 유지한다.
- 바뀐 파일: skills/fill-table/scripts/fill_table.py, tests/test_skill_brief_fill.py, docs/(V012-EXCEL, VOC, WORKLOG), project_flow.html
- 테스트: pytest 469 통과(기존 Starlette 경고 1건). Node 노트 표·단 및 붙여넣기 4종 통과. 격리 Edge에서 GFM 표 두 개와 펜스 한 개 구분, 펜스 내부 단 표식 무시, 인접 문단 편집·재열기 후 원문 일치를 확인했다.
- 다음에 할 것 / 막힌 것: V-012 진행 상태. D-20/D-43을 유지하는 편집형 블록의 버전·검증·안정적 표 ID, 페이지와 이슈 메모의 저장·검색 계약을 확정한다. Final 시안의 리본·그래프 배치와 Excel 추가 기능 호환 범위 확인, 격리 Windows 클립보드에서 실제 Excel 복사 및 홈 리본 하위 메뉴 확인이 남아 있다. 수식·조건부 서식·그래프 및 서버 재시작 수용 테스트는 후속이다.

## 2026-11-25 · Codex · V-012 Excel 텍스트 넘침과 실제 병합
- 한 일: Excel의 `mso-ignore:colspan`은 표시용 너비 계산에만 반영한다. 긴 텍스트와 연속 빈 칸 때문에 뒤 열이 밀리던 경우의 위치를 유지하고, 실제 병합 범위만 메타데이터와 병합 수에 넣는다. 숨김 열의 일반 셀 값은 표에서 제외한다. 기존 GFM 변환을 사용한다.
- 바뀐 파일: web/js/paste-html.js, web/test/(fixtures/excel-clipboard.html, run_paste_table.mjs), docs/(V012-EXCEL, VOC, WORKLOG).md, project_flow.html.
- 테스트: 전체 pytest 467 및 최종 FLOW 검사 3 통과. Node 표·문서·GFM 검사, Windows Excel 가짜 내보내기 2종의 실제 병합·넘침·맞춤 확인, 격리 Edge 합성 붙여넣기·자동저장·새로고침 통과.
- 다음에 할 것 / 막힌 것: V-012 진행. D-20/D-43과 편집 가능한 Excel 서식 및 표·차트 연결의 저장 계약을 검토한다. Final 시안 밖 리본·차트 배치와 추가 기능 범위를 확인하고, 격리된 Windows 클립보드에서 실제 Excel Ctrl+C/Ctrl+V 및 리본 하위 메뉴를 검증한다. 수식·조건부 서식·그래프 및 재시작 수용 검증이 남았다.

## 2026-11-25 · Codex · V-012 Excel 숨김 행 병합과 무늬 채우기
- 한 일: Excel HTML에서 숨김 행을 포함한 원본 좌표로 병합과 셀 위치를 계산한 뒤 보이는 행·열만 표에 넣는다. 숨김 행에서 시작해 일부가 보이는 병합은 첫 보이는 셀에 값과 서식을 둔다. 무늬 이름과 전경색을 `fillPattern`에 기록한다. 노트 저장은 기존 GFM을 사용한다.
- 바뀐 파일: web/js/(paste-html, paste-excel).js, web/test/run_paste_table.mjs, docs/(V012-EXCEL, VOC, WORKLOG).md, project_flow.html.
- 테스트: 전체 pytest 467 통과. Node 표·문서 붙여넣기와 GFM 표 구조 통과. 별도 Windows Excel 프로세스의 가짜 웹 내보내기로 숨김 행을 가로지르는 병합, 숨겨진 병합 시작 셀, 무늬 전경색을 확인했다. 격리 Edge에서 합성 붙여넣기·자동저장·새로고침 통과.
- 다음에 할 것 / 막힌 것: V-012 진행 상태 유지. 긴 문자열의 `mso-ignore:colspan`과 실제 병합을 비교한다. 실제 Excel Ctrl+C/Ctrl+V와 리본 하위 메뉴는 클립보드가 격리된 Windows에서 검증한다. 편집 가능한 서식과 차트의 저장 계약, Final 시안 밖 도구줄·차트 배치 및 추가 기능 범위 확인이 필요하다. V-014는 별도 브랜치에서 완료, V-013은 불릿 모양·적용 화면 확인 대기, P 시리즈는 홀드.

## 2026-11-25 · Codex · V-012 Excel 숨김 열과 병합 범위
- 한 일: Windows Excel 가짜 시트의 웹 내보내기에서 숨김 열의 값이 붙는 문제를 재현했다. Excel HTML에 선언된 숨김 열을 제외하고 보이는 열에 맞춰 너비, 셀 위치, 병합 범위를 계산한다. 일부만 보이는 병합 셀은 첫 보이는 칸에 값과 서식을 남긴다. 일반 HTML 표와 기존 GFM 저장 형식은 유지했다.
- 바뀐 파일: web/js/(paste-excel, paste-html).js, web/test/run_paste_table.mjs, docs/(V012-EXCEL, VOC, WORKLOG).md, project_flow.html.
- 테스트: 전체 pytest 467 통과, Node 표·문서 붙여넣기 및 GFM 표 구조 통과. Windows Excel 웹 내보내기에서 숨김 열·행 제외, 병합 범위와 테두리, 표시 값 확인. 격리 Edge에서 해당 HTML의 합성 paste, 자동저장과 새로고침을 확인했다.
- 다음에 할 것 / 막힌 것: V-012 진행 상태 유지. 같은 내보내기에서 확인한 `mso-pattern`과 세로 병합 안의 숨김 행을 검증한다. 실제 Excel Ctrl+C/Ctrl+V는 격리 클립보드가 필요하다. 서식 저장 계약과 Final 시안 밖의 리본·차트 배치, 추가 기능 범위를 확인한 뒤 기능 구현과 수용 검증을 이어간다. 원본 master의 사용자 변경은 보존했다. V-014는 별도 브랜치 완료, V-013은 불릿 모양·화면 확인 대기, P 시리즈는 홀드.

## 2026-11-25 · Codex · V-012 Excel 맞춤 및 숫자 구분 기호
- 한 일: 공통 CSS의 Excel 일반 맞춤과 셀의 HTML 맞춤 속성이 함께 있을 때 실제 맞춤 방향을 파서 결과에 남긴다. 표의 소수점·천 단위 구분 기호 선언도 보존한다. 명시적인 CSS 맞춤이 우선하며, 원시 값이 빠진 경우 표시 문자열을 숫자로 변환하지 않는다. 기존 GFM 저장 흐름을 유지했다.
- 바뀐 파일: web/js/(paste-excel, paste-html).js, web/test/run_paste_table.mjs, docs/(V012-EXCEL, VOC, WORKLOG).md, project_flow.html.
- 테스트: 전체 pytest 467 통과(기존 Starlette 경고 1건), Node 표·문서 붙여넣기와 GFM 표 구조 통과. 가짜 Excel 웹 내보내기의 12.5% 셀 오른쪽 맞춤과 구분 기호를 확인했다. 소수점이 쉼표인 합성 예와 명시적 CSS 맞춤 우선순위를 회귀 검사에 넣었다.
- 다음에 할 것 / 막힌 것: V-012 진행 중. 공유 클립보드가 격리된 Windows에서 실제 Excel Ctrl+C/Ctrl+V와 홈 리본 하위 메뉴를 검증한다. 노트 저장 계약, Final 시안 밖 리본·차트 배치와 추가 기능 범위를 확인한 뒤 편집·차트·수식·조건부 서식·재시작 검증을 이어간다. 원본 master의 사용자 작업을 보존했다. V-014는 별도 완료 브랜치, V-013은 불릿 모양·대상 화면 확인 대기, P 시리즈는 홀드.

## 2026-11-25 · Codex · V-012 Excel 셀 내부 혼합 서식 추출
- 한 일: 원본 CLAUDE·AGENTS·VOC·FLOW·WORKLOG와 Git을 확인하고 V-012 격리 브랜치에서 진행했다. Excel HTML의 셀 내부 글자 구간별 색상·크기·글꼴·굵기·장식과 개행을 추출했다. 복합 글자 서식은 선택적 `richText`에 담고 기존 GFM 변환을 유지했다. 저장 형식의 편집기·fill-table 진입점을 인수인계에 정리했다.
- 바뀐 파일: web/js/(paste-html, paste-excel).js, web/test/run_paste_table.mjs, docs/(V012-EXCEL, VOC, WORKLOG).md, project_flow.html.
- 테스트: 전체 pytest 467 통과(기존 Starlette 경고 1건, 격리 Asia/Seoul TZif), Node 표·문서·GFM 표 구조 검사 통과. 별도 Windows Excel 프로세스에서 만든 가짜 웹 내보내기로 16pt Arial, 원본 색과 글자 구간, 겹밑줄과 취소선, 개행, 12.5% 표시를 확인했다. 격리 Edge에서 같은 HTML을 합성 paste 이벤트로 넣어 기존 GFM 저장과 새로고침을 확인했다.
- 다음에 할 것 / 막힌 것: V-012 진행 중. Windows 공유 클립보드가 사용 중이라 실제 Ctrl+C/Ctrl+V와 형식 수집은 클립보드가 격리된 데스크톱에서 확인한다. 홈 리본 하위 메뉴 확인, 편집 가능 서식·표/차트 연결 저장 계약, Final 시안 밖 도구줄·차트 배치와 추가 기능 범위 결정, 수식·조건부 서식·저장 후 재시작 검증이 남았다. 원본 master와 사용자 작업 파일은 보존했다. V-013은 불릿 모양·대상 확인 대기, P 시리즈는 홀드.

## 2026-11-25 · Codex · V-012 Excel 원본 범위 파싱
- 한 일: 기존 Excel 표 붙여넣기 파서에서 원시 숫자·표시 문자열·다구간 표시 형식, 병합 시작 셀과 크기, 행·열 크기와 지원 서식 속성을 추출했다. 원시 숫자 없는 셀은 숫자를 추정하지 않는다. 기존 note/issue GFM 저장과 비Excel 붙여넣기는 같은 경로를 사용한다.
- 바뀐 파일: web/js/paste-html.js, web/js/paste-excel.js, web/test/run_paste_table.mjs, docs/V012-EXCEL.md, docs/VOC.md, project_flow.html.
- 테스트: 전체 pytest 467개, Node 표·문서 붙여넣기, 실제 Excel이 만든 가짜 웹 내보내기 데이터의 메타데이터, 격리 Edge의 자동저장·새로고침을 검증. Windows pytest는 격리 프로세스에 검증용 Asia/Seoul TZif를 지정했다.
- 다음에 할 것 / 막힌 것: V-012 진행 중. 격리 Windows 세션에서 실제 Excel Ctrl+C/Ctrl+V 및 하위 메뉴부터 확인한다. 편집 가능한 서식과 표·차트 연결의 노트 저장 형식 변경, Final 시안 밖의 표 도구줄·차트 배치, 추가 기능 호환 범위를 협의해야 한다. 혼합 셀 내부 원본 서식, 수식과 조건부 서식, 저장·재시작 검증도 남음. 원본 작업 트리에는 사용자 문서와 데이터가 있어 이 구현은 `codex/v012-excel-fidelity-1125`에 기록한다. 이전 V-014 별도 브랜치와 원본의 V-013 요구를 통합할 때 보존한다.

## 2026-11-25 · Codex · V-012 진행
- 한 일: 원본의 현행 VOC·FLOW와 P 시리즈 홀드를 확인했다. `d4e4b5d` 기반 격리 브랜치에서 이전 구현 `585e682`를 이식해 좁은 열에서 잘린 Excel 셀 접미사를 복원했다. GFM 저장으로 보존되지 않는 서식, 저장 설계안, 첨부 홈 리본 명령별 대응 및 검증 절차를 정리했다. V-012는 미완료다.
- 바뀐 파일: web/js/(paste-doc, paste-html).js, web/test/(run_paste_doc, run_paste_table).mjs, docs/(V012-EXCEL, WORKLOG).md
- 테스트: 전체 pytest 467 통과(Flow 포함, 격리 환경에서 Asia/Seoul TZif 사용), Node 표·문서·줄 붙여넣기 통과. 가짜 Excel에서 내보낸 표의 전체 Lot 값·12.5% 표시·셀 내부 개행을 GFM 저장/읽기에서 확인했다. 격리 Edge에서 해당 표와 합성 단일 셀의 붙여넣기·자동저장·새로고침을 확인했다. 실제 시스템 클립보드와 활성 Office 세션은 사용하지 않았다.
- 다음에 할 것 / 막힌 것: V-012 계속. 가짜 Windows Excel의 실제 Ctrl+C/Ctrl+V 및 하위 메뉴를 격리 환경에서 확인한다. 기존 GFM 외에 서식·병합·수치를 보존하는 구조화 블록, Final 시안에 없는 표 도구줄·그래프 배치, Excel 추가 기능 호환 범위는 검토가 필요하다. 원본 AGENTS·VOC·FLOW·WORKLOG 초안과 첨부 이미지는 원본에 유지했다.

## 2026-11-24 · Claude Code(Opus) · V-011
- 한 일: Jira식 이슈 계층(D-48). 상위 수준(에픽 등)도 이슈: 마이그레이션 013(`issue_levels` + `tasks.level_id`, 추가만), `app/repositories/issue_levels.py`(수준 CRUD·순서·삭제(이슈는 한 수준 아래로, 휴지통 복원)·rank 규칙·분류 값→상위 이슈 가져오기), `/api/structure/levels*`. 구조 기본 보기 `issues`(이슈 계층): 히어로 '이슈 추가'(수준·상위 칩, 계속 추가), 헤더 행 = 이슈 제목 + 수준 배지 + 하위 완료 수, 끌어 놓기·Alt+→/←·상위 바꾸기 창, 하위가 있는 이슈 삭제는 하위 올리기/함께 삭제 + Ctrl+Z. 이슈 상세에 수준·상위 행(구조 즉시 반영). 분류 기준 보기의 그룹(분류 값)도 F2 이름 변경·Delete(값만/이슈까지, 되돌리기). 이슈 상세·목록에서 상위/하위가 있는 이슈 삭제도 구조 휴지통 경로(같은 ID·연결 복원). 분류 삭제 불가 원인: API는 정상, 구조가 분류 그룹 삭제를 막고 분류 관리는 사용 중이면 보관만 함.
- 바뀐 파일: migrations/013_issue_levels.sql, app/repositories/(issue_levels.py 신규, structure.py, structure_trash.py, structure_copy.py, tasks.py), app/routers/(structure.py, tasks.py), web/js/(structissue.js 신규, structure.js, structmodel.js, structselect.js, structdelete.js, inspector.js, taskactions.js, api.js), web/css/structure.css, web/test/(run_issue_tree.mjs 신규, run_structure_undo.mjs), tests/(test_issue_hierarchy.py 신규, test_structure.py), docs/(VOC, DECISIONS, SPEC, DESIGN, WORKLOG), project_flow.html
- 테스트: pytest 464 passed(test_flow_site 제외 — tzdata), 신규 tests/test_issue_hierarchy.py 10건(수용 흐름+재시작, 수준 CRUD·복원, 분류 값 삭제·복원, 가져오기, 마이그레이션 보존, node 모델). 앱 내 브라우저(임시 DB·가짜 데이터): 에픽 4개 연속 추가 → 하위 이슈 → 상세에서 상위 변경 즉시 반영 → 삭제(하위 올리기/함께) + Ctrl+Z → 수준 추가·삭제·가져오기 → 분류 기준에서 값 이름 변경·삭제·되돌리기.
- 다음에 할 것 / 막힌 것: 헤더 수준 이름(에픽→유형) 사용자 확인. 형제 수동 순서는 저장하지 않음(수준→번호 순). 자유 배치에서 상세의 분류 값을 바꿔도 묶인 그룹 위치는 그대로(기존 동작, 별도 VOC 후보). 검증 중 다른 세션이 같은 포트(8791)로 요청을 보내 임시 DB가 섞인 일이 있어 포트를 바꿔 재검증함. VERIFY V-011 참고.

## 2026-11-24 · Codex · V-011 요구 등록
- 한 일: 사용자의 Jira식 애자일 업무 구조 요구를 단일 VOC V-011(개선, 우선순위 1 추정, L, 대기)로 등록. 모든 계층의 구조 내 이슈 생성·수정·삭제, 상위 소속/헤더 동기화, 분류 삭제 불가 조사, 임시 헤더 명칭 및 수용 기준을 기록. 구현 완료 처리는 하지 않음.
- 바뀐 파일: docs/VOC.md, project_flow.html, docs/WORKLOG.md
- 검증: 문서와 FLOW의 V-011 단일 항목·대기/미완료 일치 및 diff 확인. 요구 등록만 수행하여 pytest 재실행 안 함. 직전 현황 점검의 전체 테스트는 455 passed / 2 failed(tzdata 누락에 따른 test_flow_site 실패).
- 다음에 할 것 / 막힌 것: V-011 구현 착수 시 DESIGN/SPEC·기존 계층 모델을 확인하고 이관·삭제 정책과 헤더 명칭을 구체화. 이번 변경은 요구 등록 범위.

## 2026-11-24 · Claude Code(Opus) · P7-07
- 한 일: `lecture-html` 스킬. SKILL.md — 입력(모듈 ID·수준·참고 자료, 링크는 열지 않음), **뼈대 표(목표·절·위젯·확인 문제) 먼저 확인** → 템플릿으로 새 페이지 → 본문(직관→식→해석→현업 연결, MathML 수식, 위젯 API, 오개념을 겨냥한 문제, 수치는 위젯 계산과 일치) → check → 로드맵 sync → 보고. 공용 런타임(`templates/lecture.html`의 `mi-lecture-runtime` 블록, 외부 요청 0): 상단 바(진행 링·저장 상태·테마 칩 자동/밝게/어둡게), 목차 스크롤 추적(J/K), 절 "이해했어요" 토글, 확인 문제(정답·해설·다시 풀기), 위젯 도구(`ui.slider/chips/plot/field/readout`, 캔버스 HiDPI·테마 색), 수학(`besselJ/airy/…`), 상태는 앱 iframe이면 postMessage → `_state.json`, 파일로 열면 localStorage(try), 아니면 메모리. 예시 강의 `examples/optics_resolution.html`(OPT5 회절 한계와 분해능: Airy PSF·두 점 분해·MTF 위젯 3, 문제 3). 스터디 로드맵 `templates/roadmap.html`(7트랙 38모듈 408시간: 선형대수·광학·고체물리·빛-물질·AI·영상처리·MI 종합, 데이터는 `roadmap-data` JSON 블록만): 트랙 카드·진행 통계·다음에 할 것·경로 그래프(선수 관계 SVG 곡선, 선택 시 선후 모듈 강조)/목록 보기, 상태·검색 칩, 상세 서랍(상태 토글 칩·목표·선수/이어지는 모듈·교재·강의 경로 복사·메모). 도우미 `scripts/lecture_html.py`: `new --kind lecture|roadmap`(기본 미리보기, `--apply`는 `Vault.create`로 새 html 페이지만, `--from`, `--make-parent`, check 오류가 있으면 거부), `check`(외부 요청·파일 참조·`<script src>`·alert/confirm/prompt·fetch·등록 안 된 위젯·정답 없는 문제·`<select>`(D-12)·브라우저 저장소 직접 사용·로드맵 id/선수/순환), `sync`(강의 `_page.json`의 `module`로 로드맵 `page` 연결, 적용 시 `vault/.backup/lecture-html/` 백업 후 데이터 블록만 수정), `modules`.
- 바뀐 파일: skills/(lecture-html/SKILL.md, lecture-html/scripts/lecture_html.py, lecture-html/templates/(lecture, roadmap).html, lecture-html/examples/optics_resolution.html, README.md), tests/test_skill_lecture_html.py, docs/(SPEC, WORKLOG), project_flow.html
- 테스트: pytest 454 passed(test_flow_site 제외), 신규 tests/test_skill_lecture_html.py 8건(node --check 포함), `python scripts/check_skills.py` OK. 격리 vault로 앱 내 브라우저: 앱 iframe 안에서 강의 표시·"저장됨"(상태 브리지)·MathML·위젯, 파일 단독으로 칩·문제·이해 토글·localStorage 저장, 수치 검증(레일리 골 26.5%, MTF 15.4%), 라이트·다크, 로드맵 그래프·강조·서랍.
- 다음에 할 것 / 막힌 것: iframe은 앱의 수동 테마 설정을 모름(OS 테마를 따름 — 페이지 안 테마 칩으로 보완, 앱이 postMessage로 테마를 알려 주면 해결: 별도 작업). 샌드박스라 로드맵에서 강의 페이지로 바로 이동 불가(경로 복사만). 사내 LLM의 실제 작성 품질·회사 PC 브라우저는 VERIFY P7-07. 다음은 P7-05/P7-08(사내LLM) 또는 남은 Opus 작업.

## 2026-11-24 · Claude Code(Opus) · P7-06
- 한 일: `paper-patent` 스킬. SKILL.md — 종류(paper/patent/asset) 판단, 처음 묻는 것(종류·핵심 주장 한 문장·제목·위치), 자료 모으기 → **논리 뼈대(주장→근거 표) 먼저 확인** → 뼈대 페이지 → 본문(이론·시뮬레이션·실험·데이터·시각화·논리 축별 기준, 숫자 문장 출처 규칙, 청구항 작성 규칙) → 검사 → 보고. 도우미 `scripts/paper_patent.py`(표준 라이브러리 + `app.vault`): `refs`(vault 페이지·md/txt/html/csv/tsv/json·폴더를 R1..Rn으로, UTF-8/CP949, 링크는 열지 않고 `links`로, PDF·Office는 `skipped`로 본문 복사 안내, csv는 열·행 수), `outline --kind --title [--refs] [--parent 성과] [--apply]`(기본 미리보기, `--apply`는 `Vault.create`로 새 노트 페이지만 — 이름이 겹치면 `(2)`, `_page.json`에 `skill`·`doc_kind`), `check`(빠진 장, 정의 안 된/안 쓴 `[R#]`, 남은 `[확인 필요]`, 출처 없는 수치 문장, 외부 링크, 청구항 번호·인용 순서·`상기 X` 선행 도입). 예시 `skills/paper-patent/examples/refs/`(가짜 데이터).
- 바뀐 파일: skills/(paper-patent/SKILL.md, paper-patent/scripts/paper_patent.py, paper-patent/examples/refs/*, README.md), tests/test_skill_paper_patent.py, docs/(SPEC, WORKLOG), project_flow.html
- 테스트: pytest 446 passed(test_flow_site 제외), 신규 tests/test_skill_paper_patent.py 6건, `python scripts/check_skills.py` OK.
- 다음에 할 것 / 막힌 것: 장 구성은 일반적인 국내 특허 명세서·논문 형식 기준 — 회사 양식과 다르면 `SECTIONS`를 고쳐야 함(VERIFY P7-06). `상기 X` 검사는 첫 단어 기준 휴리스틱(한 글자 단어는 건너뜀). PDF·Office 본문 추출은 의존성 추가가 필요해 하지 않음. 다음은 P7-07(lecture-html).

## 2026-11-24 · Claude Code(Opus) · P7-04
- 한 일: 스킬 2개. `status-brief`(읽기 전용) — `scripts/brief.py`가 CLI만 불러(eval list/show --full/stalled, task list, search) 설비 이름(부분·대소문자 무시) 또는 평가 ID 기준으로 단계 묶음·다음 단계·최장 대기·경고 칸·기한 지남/임박 할일·빈 값 항목·참고 페이지를 JSON 또는 한국어 마크다운 초안(`--md`)으로 출력, SKILL.md에 우선순위 규칙(경고 → 기한 지남 → 다음 단계 → 임박 → 빈 값)과 출력 형식. `fill-table` — `scripts/fill_table.py raw|tables|md|board`: CSV/TSV/공백 raw(UTF-8·CP949) 읽기, 노트 GFM 표 찾기(코드펜스·들여쓰기 제외, 이스케이프 규칙은 note-table-model.js와 같음), key 열 매칭(공백·대소문자 무시, `01`=`1`), 기본 미리보기·빈 칸만 채움, 충돌·형식 오류·중복 key·표에 없는 raw 행 보고, `--overwrite`/`--add-missing`/`--apply` 명시. md 적용은 `vault/.backup/fill-table/`에 원본 복사 후 바뀐 표 줄만 다시 씀, board 적용은 `eval set-cell`만. 예시 `skills/fill-table/examples/`(가짜 데이터).
- 버그 수정(범위 안 — fill-table이 의존): CLI `eval set-cell --value`가 문자열을 그대로 넘겨 number/okng/check 항목이 항상 거부되던 문제. 항목 형식으로 변환하고 label도 받게 함(AGENTS.md 9장·SPEC 4.7 갱신).
- 바뀐 파일: skills/(status-brief/SKILL.md, status-brief/scripts/brief.py, fill-table/SKILL.md, fill-table/scripts/fill_table.py, fill-table/examples/*, README.md), app/cli.py, tests/test_skill_brief_fill.py, AGENTS.md, docs/(SPEC, WORKLOG), project_flow.html
- 테스트: pytest 440 passed(test_flow_site 제외), 신규 tests/test_skill_brief_fill.py 6건, `python scripts/check_skills.py` OK.
- 다음에 할 것 / 막힌 것: 사내 LLM이 SKILL.md 절차대로 따르는지·실제 raw 파일 형식은 VERIFY P7-04. 앱에서 같은 페이지를 열어 둔 채 md `--apply` 하면 편집기 저장이 덮어쓸 수 있음(SKILL.md에 새로고침 안내만 함). 다음은 P7-05(사내LLM) 또는 P7-06.

## 2026-11-24 · Claude Code(Sonnet) · P7-03
- 한 일: 상단 바에 `AI에게 요청` 버튼(팝오버). 현재 위치(화면 또는 페이지 경로 → `vault/<경로>/`) + 누른 순간 드래그해 둔 선택 글(4000자 제한) + 스킬 토글 칩(D-12, 여러 개) + 요청 입력을 합쳐 규칙(CLI·vault·RCP 쓰기 금지)이 붙은 요청문을 미리보기로 보여 주고 클립보드로 복사(권한이 막히면 미리보기 선택 + Ctrl+C 안내). 스킬 목록은 새 `GET /api/skills`(skills/*/SKILL.md frontmatter, 형식 불량 폴더는 제외). 순수 모듈 `ai-request-model.js`.
- 바뀐 파일: web/js/(ai-request, ai-request-model 신규; main, api).js, web/css/ai-request.css, web/index.html, app/(skills_index.py, routers/skills.py, main.py), web/test/run_ai_request.mjs, tests/test_ai_request.py, docs/(SPEC, WORKLOG), project_flow.html
- 테스트: pytest 434 passed(test_flow_site 제외), 신규 tests/test_ai_request.py 5건 + Node run_ai_request. 격리 DB로 앱 내 브라우저에서 팝오버·칩·미리보기 확인(다크).
- 다음에 할 것 / 막힌 것: 실제 Edge·Whale 선택 유지·클립보드는 VERIFY. 라이트 테마·1024px 시각 확인은 안 함. 다음은 P7-04(status-brief · fill-table 스킬).

## 2026-11-24 · Claude Code(Sonnet) · P7-02
- 한 일: flow에 Opus로 표시된 작업이라 안전한 범위만 구현. `skills/README.md`(폴더·SKILL.md 형식·공통 오프라인 규칙), `skills/skill-maker/SKILL.md`(대화로 목적 파악 → 이름 → 초안 → 검사 → 가짜 데이터 시험 → 보고), `scripts/check_skills.py`(frontmatter·name=폴더명·description·본문·외부 URL 검사, 표준 라이브러리). SPEC 4.7 갱신.
- 바뀐 파일: skills/(README.md, skill-maker/SKILL.md), scripts/check_skills.py, tests/test_skills.py, docs/(SPEC, WORKLOG), project_flow.html
- 테스트: pytest 429 passed(test_flow_site 제외), 신규 tests/test_skills.py 3건.
- 다음에 할 것 / 막힌 것: skill-maker 대화 절차의 품질은 Opus 검토 필요(VERIFY P7-02). 사내 OpenCode의 스킬 인식 방식 확인 필요. 다음은 P7-03.

## 2026-11-24 · Claude Code(Sonnet) · P7-01
- 한 일: 에이전트용 CLI `python -m app.cli`(표준 라이브러리 argparse, 새 의존성 없음). 기존 repository를 그대로 호출하므로 앱과 같은 검증·로그 규칙(D-09)을 따르고 출력은 항상 JSON 한 덩어리, 오류는 `{"error": ...}` + 종료 코드 1. 명령: `task list|show|add|set|done`, `eval list|show [--full]|stalled|set-stage|set-cell|history`, `search`. `--db`·`--vault`로 경로 지정(기본은 data/·vault/). RCP 쓰기 명령은 만들지 않음(D-11). AGENTS.md 9장에 사용법 추가, SPEC 4.7 갱신.
- 바뀐 파일: app/cli.py, tests/test_cli.py, AGENTS.md, docs/(SPEC, WORKLOG), project_flow.html
- 테스트: pytest 426 passed(test_flow_site 제외), 신규 tests/test_cli.py 5건(임시 DB·가짜 데이터).
- 다음에 할 것 / 막힌 것: 상태 시스템은 별도 저장소 없이 `eval set-stage --at <시각>`(상태 시스템 시각을 로그 시각으로)과 `eval stalled`로 다룸. 일지·노트는 파일이므로 CLI 대상 아님. 다음은 P7-02(skills/ 구조).

## 2026-11-24 · Claude Code(Sonnet) · V-003
- 한 일: 오늘·주간·월간 줄 편집기 개선(D-47). (1) 불릿: 모든 줄 종류가 고정 폭 마커 칸(`.le-mk`)을 써서 수준과 관계없이 같은 점(5px·같은 색)·같은 정렬, 수준은 들여쓰기 + 부모 마커 아래 얇은 안내선으로만 표시, ☐ ☑ ★ ! 는 그대로. (2) 줄 안 서식: 순수 `lineeditor-format.js`(노트와 같은 저장 표기·프리셋, 서식 명령을 쓴 줄만 다시 쓰므로 열기·저장만으로는 불변, 한 줄 선택=그 글자만 / 선택 없음·여러 줄=줄 본문 전체, 불렛·표시·`→ 할일 #N` 꼬리 제외, 이스케이프 보존), `note-format-core.js` 단축키·툴팁·`editorKeys` 켬/끔 재사용(Ctrl+B/I/U·Ctrl+-·Ctrl+Space·Ctrl+Shift+./,·Ctrl+Alt+H), 토글 칩 도구줄(오늘·확대 창 — 밀도 24/28/32px) / 월간·주간 칸은 편집 중에만 칸 아래 작은 띠(B I U S·노랑·더 보기: 크기·색·형광펜·서식 지우기·단축키 스위치), 보기 모드 클릭 위치→원문 오프셋 매핑(서식 표식 건너뜀), 한글 조합 중 서식 단축키·서식 붙여넣기 건너뜀. (3) 붙여넣기: `lineeditor-paste.js`가 `paste-doc.js`(V-007)로 클립보드 HTML을 줄·수준·서식으로 변환(빈 불렛 줄 대체, 코드·그림·순수 표는 일반 붙여넣기). (4) 서버: `app/inline_format.py strip_inline`(JS와 같은 규칙, pytest가 같은 입력 비교)을 줄→이슈 승격 제목·연결 줄 ↔ 이슈 제목 동기화·검색 본문에 사용, 이슈 상태·표시 변경으로 줄을 다시 쓸 때 서식 보존. (5) V-010: 편집기 호스트에 `registerContext`(편집 중=텍스트 그룹+서식 항목, 보기 모드=누른 줄에 적용, 크기·글자색·형광펜 하위 메뉴, 체크 표시).
- 바뀐 파일: web/js/(lineeditor, lineeditor-core, lineeditor-format 신규, lineeditor-paste 신규).js, web/css/(lineeditor, theme).css, web/test/(lineeditor_cases, lineeditor_format_cases 신규, run_lineeditor_format 신규, run_lineeditor_paste 신규).js/mjs, app/(inline_format 신규, journal, journal_links, search).py, tests/(test_inline_format 신규, test_lineeditor_js).py, docs/(DECISIONS D-47, DESIGN, VOC, WORKLOG), project_flow.html
- 테스트: Node run_lineeditor(기존 + highlight는 format 모듈로) · run_lineeditor_format(31건, 무작위 400회 쓰기→읽기 안정성 포함) · run_lineeditor_paste + pytest 전체 통과(제외: test_flow_site). 격리 vault 가짜 데이터로 앱 내 브라우저: 오늘(라이트 1280·다크 1024)·월간 칸·주간에서 보기 렌더, Ctrl+B 단축키·칩 상태, 월간 칸 띠 펼침, 편집 중 우클릭 메뉴(글자색 하위 메뉴 → 적용, Ctrl+Z로 되돌림), 서식 HTML 합성 붙여넣기(빈 불렛 대체·수준 유지), 콘솔 오류 없음.
- 다음에 할 것 / 막힌 것: 실제 Edge·Whale 단축키 충돌, 한글 IME, 실제 OneNote 붙여넣기는 VERIFY. 편집 중 텍스트칸에는 서식 표기(`**` `<mark>`)가 그대로 보임(보기 모드에서 렌더링) — 편집 중 WYSIWYG는 별도 작업. 월간 칸에서 `→ 할일` 버튼이 줄바꿈 칸을 차지해 체크 줄 사이가 벌어짐(기존 현상, screens.css `.jpromote`). 이슈 상세에서 제목을 바꾸면 그 줄의 서식은 사라짐(서식 없는 새 제목 우선). 링크 `[글](주소)`는 줄 편집기에서 글자 그대로 보임.

## 2026-11-24 · Claude Code(Sonnet) · V-010
- 한 일: 앱 전체 우클릭 컨텍스트 메뉴(D-46). 공용 `contextmenu.js`(우클릭·Shift+F10·메뉴 키, 화면 안 배치/뒤집기, 하위 메뉴, 방향키·Home/End·글자 이동, Esc 포커스 복귀, 체크·라디오·색 견본, 단축키 안내, 비활성 이유 글자, 위험 항목 아이콘, 밀도·테마 토큰, reduced-motion, Ctrl+우클릭=브라우저 메뉴, 입력창 최소 메뉴) + 순수 `contextmenu-core.js`. 연결: 노트 글(`note-menu.js`: 붙여넣기·서식 `note-format.js menuItems`·링크 걸기/열기/해제), 표 칸(행·열 삽입/삭제, 머리글, 열 정렬 방향 지정, 복사·붙여넣기·지우기, 표 삭제), 단(추가·행·삭제·되돌리기), 사이드바 페이지(열기·하위 추가·이름 변경 인라인·이동 하위 메뉴·경로 복사·휴지통+되돌리기), 구조 행(열기·이름 변경·복사·이동·삭제·삭제 되돌리기), 할일 행·상세 패널(`taskactions.js`: 완료·별표·긴급·상태·우선순위·날짜·삭제), 현황판 칸·헤더·배지(`eval-menu.js`: 다음 단계·단계 지정·제외/포함·설비/Lot 상태·편집·범위 선택). 새 API `POST /api/pages/restore`.
- 바뀐 파일: web/js/(contextmenu, contextmenu-core, note-menu, taskactions, eval-menu 신규; note, note-format, note-table, note-columns, tree, main, structure, taskrow, inspector, eval-board, api).js, web/css/contextmenu.css, web/index.html(아이콘 24개·CSS), app/routers/pages.py, web/test/run_contextmenu.mjs, tests/(test_contextmenu_js, test_page_restore).py, docs/(DECISIONS D-46, VOC), project_flow.html
- 테스트: Node run_contextmenu.mjs(배치·뒤집기·여백·하위 메뉴·항목 정리·키보드·글자 이동) + pytest 412 passed(제외: test_flow_site, test_lineeditor_core_cases, test_no_external_network_references_in_app_ui). 격리 vault 가짜 데이터로 앱 내 브라우저: 실제 우클릭·Shift+F10·ContextMenu 키(합성), 노트 글·표 칸(키보드로 행 삽입→Ctrl+Z)·사이드바 휴지통→되돌리기(하위 포함)·할일 별표·구조 행(라이트)·현황판 다음 단계, 하위 메뉴, 1024px 가장자리 뒤집기, 콘솔 오류 없음.
- 다음에 할 것 / 막힌 것: **오늘·일지 줄 편집기(lineeditor*.js)는 V-003 보류 중인 미커밋 파일이라 연결하지 않음** — V-003 완료 뒤 `registerContext(편집기 요소, …)` 한 줄 + `textGroup`으로 연결. test_no_external_network_references_in_app_ui는 mdconv.js의 `https://` 문자열 때문에 실패 중(이번 변경과 무관, 이전 세션 것). 실제 Edge·Whale·클립보드 권한은 VERIFY. 접기·펼치기(노트 제목)·이슈 메모(compact) 단 메뉴는 없음.

## 2026-11-24 · Claude Code(Sonnet) · V-007
- 한 일: 원노트 복붙이 그림·평문으로 오던 문제 개선(D-45). 순수 모듈 `paste-doc.js`가 OneNote(데스크톱·웹)·Word·Outlook·웹 클립보드 HTML을 문단·제목·불릿/번호(OneNote `ul` 안 `ul`, 웹 `data-aria-level`, Word `mso-list`)·할일 줄(`data-tag`·체크 글자·`<input>`·작은 그림 alt → `- [ ]` `[x]` `[!]` `[*]`)·표(V-001 변환기)·링크·그림으로 바꿔 노트 마크다운을 만들고, 앞 탭·NBSP·margin-left·`mso-tab-count`를 들여쓰기 단계로, 글자 크기는 문서 본문 크기 기준 6프리셋, 글자색은 색상 계열 최근접(표에도 적용), 형광펜은 `mso-highlight` 포함 5프리셋으로 매핑. `data:`·같은 출처 `blob:`·`/api/` 그림만 읽어 기존 첨부 API로 저장(`file:///`·`http(s)`는 읽지도 요청하지도 않고 안내), 읽을 그림만 있고 비트맵이 있으면 비트맵 붙임. `note-paste.js`가 블록 삽입·그림 저장·붙여넣기 띠(원본 서식 유지/텍스트만, 되돌리기·Ctrl+Z, 한글 조합 중에는 일반 텍스트). 노트 편집기가 `[글](주소)`를 링크로 보여 주고 같은 표기로 저장(Ctrl+클릭으로 열기). 공용 `paste-html.js`에 크기·링크·`mso-list:Ignore`·단일 칸 표를 문서로 넘기는 규칙을 추가(표 테스트 그대로 통과).
- 바뀐 파일: web/js/(paste-doc, note-paste 신규; paste-html, mdconv, note, note-table).js, web/css/note.css, web/test/run_paste_doc.mjs + fixtures/(onenote-desktop·onenote-web·word·web-hostile 가짜 클립보드), tests/test_paste_doc.py, docs/(DECISIONS D-45, VOC, WORKLOG), project_flow.html
- 테스트: Node run_paste_doc.mjs(구조·들여쓰기·표식·서식·링크·그림·이스케이프·한도·위험 HTML·한글, 4,500줄 변환 ≈2초) + 기존 표·단·서식 Node 테스트 통과, pytest tests/test_paste_doc.py 통과. 격리 vault·가짜 데이터로 앱 내 브라우저에서 합성 paste: OneNote·Word·웹 픽스처가 문단·목록·할일·표·링크·그림으로 붙고(저장된 파일 = 편집기 텍스트, 다시 열어 저장해도 동일, 두 번 저장해도 동일), 칩 토글·되돌리기·Ctrl+Z, 앞 줄 뒤에 붙이기, 인라인 구절, 일반 한 줄, 비트맵 대체, 엑셀 표, 한글 조합 중 일반 텍스트, 위험 HTML(스크립트·외부 요청 0), 다크·라이트, 1024·1280px, 콘솔 오류 없음(favicon·touch-icon 404만).
- 다음에 할 것 / 막힌 것: **실제 OneNote 클립보드는 미확인(VERIFY)** — 특히 할 일 태그가 어떤 모양으로 오는지, 그림이 어떤 주소로 오는지(file:/// 이면 읽을 수 없어 글만 붙음). 붙임을 되돌려도 저장된 그림 파일은 남음. 큰 굵은 줄을 제목으로 승격하지는 않음. 전체 pytest의 run_lineeditor·test_lineeditor_core_cases 실패는 보류 중인 V-003 미커밋 수정 때문.

## 2026-11-24 · Claude Code(Sonnet) · V-001
- 한 일: 엑셀 복붙이 그림으로 붙던 문제와 표 칸 편집을 엑셀 수준으로 개선(D-44). 붙여넣기 우선순위를 표 > 텍스트 > 이미지로 바꾸고(엑셀은 범위 그림도 함께 넣음) 표 HTML·탭 텍스트를 노트 마크다운 표로 변환하는 공용 모듈 `paste-html.js`(자체 토크나이저·엑셀 클래스 스타일·프리셋 최근접 색·정렬·병합 풀기·0 앞자리·`<br>`·파이프 이스케이프·10,000칸 한도 안내)를 만들고 V-007이 확장할 지점을 열어 뒀다. 붙인 직후 "원본 서식 유지 / 텍스트만" 칩 + 되돌리기(`paste-chip.js`). 표 칸은 선택/편집 모드(범위 선택·드래그·Shift+방향키, F2·입력·Enter·Tab·Esc, Delete, Ctrl+A/C/X/V(TSV+HTML+내부 페이로드)·Ctrl+D/R), 서식 칸은 렌더링 보기, 정렬 3단계(끔 복원), 열 너비 끌기(세션 한정 — 마크다운에 담을 곳 없음), 표별 Ctrl+Z/Y 기록(V-009 구조 편집 포함).
- 바뀐 파일: web/js/(paste-html, paste-chip, note-table-range 신규; note-table, note-table-model, note, mdconv).js, web/css/note.css, web/test/run_paste_table.mjs + fixtures/(엑셀·구글시트 가짜 클립보드 HTML), tests/test_lineeditor_js.py, docs/(DECISIONS D-44, VOC), project_flow.html
- 테스트: Node run_paste_table.mjs(엑셀·시트 HTML·TSV 변환, 서식·병합·한도, 범위 복사·채우기·지우기·붙여넣기·정렬 끔·이동) + 기존 표·단·서식 Node 테스트 통과, pytest 4건(표·붙여넣기·단·서식) 통과. 격리 vault에서 앱 내 브라우저로 합성 paste(엑셀 HTML+이미지 파일 동시 → 표만 붙음), 키 입력(범위·Ctrl+D·Ctrl+Z/Y·한글 입력·Enter), 정렬 3단계, 2000×50 붙여넣기(≈0.5초, 200×50으로 제한 안내), 칩 토글·되돌리기, 다크·라이트, 1024·1280px, 콘솔 오류 없음.
- 다음에 할 것 / 막힌 것: 실제 Excel 클립보드·Edge IME·단축키 충돌은 미확인(VERIFY). 글자 크기·테두리는 가져오지 않음. 열 너비는 새로고침하면 초기화. V-007은 `registerBlockParser`로 문단·불릿 파서를 추가하면 됨. 전체 pytest의 test_lineeditor_core_cases 등 V-003 관련 실패는 이번 변경과 무관.

## 2026-11-24 · Claude Code(Sonnet) · V-009
- 한 일: 노트 표를 한 번 만들면 지울 수 없던 버그(원인: 행 추가뿐이고 선택·삭제 수단이 전혀 없었음, D-43). `note-table-model.js`에 행·열 삽입/삭제, 머리글 켬/끔, 채운 칸 수(순수 함수), `note-table.js`에 아이콘 도구줄(aria-label·title+단축키, 탭으로 이동), 표 선택(칸에서 Esc, 표 블록 포커스) 후 Delete·Backspace로 표 삭제, 표 안 단축키 Alt+Shift+↑↓←→·Delete(행)·Backspace(열)·H(머리글), 범위 선택 시 여러 행·열 한 번에 처리, 채운 칸 3개 초과·마지막 행/열일 때만 인라인 확인 줄, 토스트 "되돌리기" + Ctrl+Z(V-008과 같은 stale 규칙, 편집기 캡처 단계에서 처리해 단 되돌리기와 충돌 없음). 단축키 안내는 표 도구줄의 키보드 버튼과 "단·표 단축키" 목록 양쪽에 둠.
- 바뀐 파일: web/js/(note-table-model, note-table, note-columns).js, web/css/note.css, web/test/run_note_tables.mjs, docs/(DECISIONS D-43, VOC, WORKLOG), project_flow.html
- 테스트: Node 표 모델 테스트(삽입·삭제·머리글 왕복·바이트 동일·마지막 행/열·채운 칸 수) + pytest test_note_table_cases/test_note_column_layout_cases 통과. 격리 vault·가짜 표로 앱 내 브라우저 확인: 행 삭제→Ctrl+Z, 표 선택→Delete→확인 줄→삭제→Ctrl+Z가 제자리 복원, 열·행 삽입·머리글 끄기 3단계 Ctrl+Z 후 파일이 원본과 바이트 동일, 다크 800/1280px·라이트 1024px, 콘솔 오류 없음.
- 다음에 할 것 / 막힌 것: 실제 Edge·IME 미확인(VERIFY). 열 정렬(:--- ---:) 변경 UI는 없음. V-001(엑셀 붙여넣기·셀 편집)은 같은 모델 위에서 진행. 전체 pytest의 test_lineeditor_core_cases는 V-003 보류 변경 때문일 수 있음.

## 2026-11-24 · Claude Code(Sonnet) · V-002
- 한 일: 노트·이슈 페이지에 PowerPoint 첨부(D-42). `app/ppt_attach.py` + `app/routers/ppt.py`(`/api/ppt`): 올리기(files/ 복사, 300MB·sha256) / 링크만(절대·UNC 검증, 복사 안 함) 사이드카 JSON, `missing`·`changed` 상태, 새로고침(해시 재읽기), 삭제는 .trash(링크 원본 불변), 슬라이드 개요·삽입 그림은 `pptx_read` 재사용(`data/ppt_cache`), 링크 덱 옆 PNG 폴더가 있으면 실제 슬라이드 그림으로 사용, `os.startfile` 열기는 루프백·Host·Origin·confirm·확장자 화이트리스트 가드. 화면: `ppt.js`(페이지 위 띠, 추가 창의 토글 칩 `파일 올리기|링크만` + 실시간 경로 검증, 풀윈도 뷰어: 썸네일 레일·←→·Home/End·F 전체 화면(막히면 창 안 집중 보기)·N 노트·E 편집·aria-live), `ppt-model.js`(순수 로직), `ppt.css`. 노트 쪽은 `note.js`에 두 줄(`host.before(mountPptPanel)`)만.
- 바뀐 파일: app/ppt_attach.py, app/routers/ppt.py, app/main.py, web/js/(ppt, ppt-model, note).js, web/css/ppt.css, web/index.html, web/test/run_ppt.mjs, tests/test_ppt_attach.py, docs/(SPEC, DECISIONS, VOC, WORKLOG), project_flow.html
- 테스트: pytest tests/test_ppt_attach.py 12 passed(업로드·링크 검증·변경/없음·개요·캐시·표지·.ppt·사전 렌더·열기 가드(원격·Host·Origin·확인·사이드카 변조)·삭제) + Node run_ppt.mjs. 격리 vault·가짜 덱으로 앱 내 브라우저 확인: 카드·추가 창(링크 검증 메시지)·뷰어(←→·E 확인 창·열기 호출)·집중 보기, 다크/라이트, 1024·1280px.
- 다음에 할 것 / 막힌 것: 실제 PowerPoint·UNC·대용량·실제 Edge 전체 화면은 미확인(VERIFY). 대체 보기는 도형·차트를 그리지 못함(PowerPoint PNG 내보내기 폴더로 보완). 업로드는 본문을 메모리에 올리므로 300MB 상한. 이슈 메모(페이지 없는 이슈)에는 띠가 없음 — 이슈 페이지를 만들면 보임. DOI 화면 연결은 후속. data/ppt_cache 정리 기능 없음.

## 2026-11-24 · Claude Code(Sonnet) · V-008
- 한 일: 노트 단 삭제 불가·아래 행 추가 불가 수정(D-41). 원인: 단 추가만 있고 삭제·행 개념이 없었다. 본문 표식 `<!-- row -->`로 행을 추가(`note-column-layout.js`: insertColumn·addRowBelow·deleteColumn·mergeTarget, 표식 종류에서 행 구조 계산), 레이아웃은 2행 이상일 때만 `note_layout.rows`. `note-columns.js`: 단별 hover/Tab 도구줄(아이콘 버튼 + aria-label), 삭제 확인 패널(토글 칩 앞 단에 합치기/내용까지 삭제, 빈 단은 즉시), 단·행 변경은 스냅샷 되돌리기(토스트 + Ctrl+Z, 그 뒤 입력하면 편집기 자체 실행 취소), 단축키 Alt+Shift+←·→·↓·Delete + "단 단축키" 목록. 다른 단 편집기는 유지(포커스·undo 이력 보존).
- 바뀐 파일: web/js/(note-column-layout, note-columns).js, web/css/note.css, app/routers/pages.py(`rows` 검증), web/test/run_note_columns.mjs, tests/test_pages.py, docs/(SPEC, DECISIONS, VOC, WORKLOG), project_flow.html
- 테스트: Node 왕복(원본==1차==2차, 표식 없는 파일 불변, 한도 초과 표식은 본문 유지)·삽입·삭제·병합·레이아웃 테스트 통과, pytest 신규 `test_note_layout_rows_round_trip_and_validation` 포함 test_pages 통과. 격리 vault·가짜 데이터로 앱 내 브라우저에서 확인: 삭제 확인 패널·합치기·되돌리기(Ctrl+Z)·행 추가·단축키 목록, 다크/라이트, 1024px, 콘솔 오류 없음(favicon 404만).
- 다음에 할 것 / 막힌 것: 실제 Edge·Whale 단축키·실제 노트 미확인(VERIFY). 단 합치기 시 앞 단의 접힘 상태는 제목 키 기준 유지. 이슈 메모(compact)는 `saveLayout`이 없어 도구줄을 숨김 — 필요하면 새 VOC. 전체 pytest의 test_lineeditor_core_cases 실패는 V-003 보류 중인 미커밋 수정 때문.

## 2026-11-24 · Claude Code(Sonnet) · V-004
- 한 일: 구조 화면에서 Delete 키·삭제 버튼으로 이슈·자유 배치 그룹을 삭제하고 Ctrl+Z(·되돌리기 버튼·토스트)로 복원, Ctrl+Shift+Z/Ctrl+Y로 다시 삭제(D-40). 서버 `app/repositories/structure_trash.py`: 한 트랜잭션 소프트 삭제 + `structure_trash` 스냅샷(마이그레이션 012), 그룹 삭제는 하위를 그 자리로 올리거나(기본) 하위까지 삭제, 이슈 페이지·이미지 폴더는 `vault/.trash`로(`Vault.restore_page`·`restore_issue_files`로 복원), 일지 연결은 풀었다가 줄이 그대로면 복원 시 다시 연결, 하위 할일 부모 연결·형제 순서 복원, 실패하면 DB·페이지 이동 전부 원복. 화면: 행 다중 선택(클릭·Shift·Ctrl·Shift+방향키·Ctrl+A, `structselect.js`), 순수 되돌리기 스택 `structundo.js`(다중 단계, 진행 중 중복 입력 무시), 영향 확인 창 `structdelete.js`(그룹·페이지·일지·하위 할일이 걸릴 때만, 하위 처리 칩), 삭제 뒤 이웃 행 선택·포커스, `aria-live` 안내. 입력창·열린 창·상세 패널 안에서는 키를 가로채지 않고 Z는 `e.code`로도 판별(한글 입력 상태 대응).
- 바뀐 파일: app/(repositories/structure_trash, routers/structure, vault).py, migrations/012_structure_trash.sql, web/js/(structure, structselect, structundo, structdelete, api).js, web/css/structure.css, web/index.html(undo 아이콘), web/test/run_structure_undo.mjs, tests/(test_structure_trash, test_lineeditor_js).py, docs/(SPEC, DECISIONS D-40, VOC, WORKLOG), project_flow.html
- 테스트: structure 신규 pytest 18(복원 정확도·중첩 그룹·순환 방지·다중 단계·사이 편집·페이지/일지/하위 할일·실패 원복·409·미배치) 전부 통과, Node 순수 테스트 통과. 격리 DB 가짜 데이터로 앱 내 브라우저에서 Delete→토스트→Ctrl+Z 위치·선택 복원, 그룹 삭제 확인 창(위로 올리기/함께 삭제), 다중 선택, 입력창 키 비가로채기, 라이트 테마 1024px, 콘솔 오류 없음. 전체 pytest 중 `test_flow_site`(tzdata 없음)·`test_lineeditor_core_cases`(V-003 작업 중)는 이번 변경과 무관.
- 다음에 할 것 / 막힌 것: 휴지통 목록·영구 비우기 화면은 없음(API `GET /api/structure/trash`만). 분류 기준 보기 그룹 삭제는 분류 관리 담당. 되돌리기 스택은 탭을 새로고침하면 비워짐(서버 기록은 남음). 1280px·실제 Edge IME는 VERIFY.

## 2026-11-24 · Claude Code(Sonnet) · V-005
- 한 일: 현황판에서 설비·Lot 상태 등을 화면 위에서 바로 수정(마이그레이션 011: `eval_equipment`·`eval_lots`에 `status`(wait/active/hold/done, 기본 active)·`note`). 헤더(설비 열·Lot 띠·Lot별 보기)에 아이콘+글자 상태 배지 → 누르면 팝오버(상태 칩 1~4키, 이름·설비사·메모, Enter 저장, Esc 닫기), 헤더 이름 더블클릭=이름 수정, 칸에서 `E`/`L` 키로 해당 설비·Lot 팝오버. 칸 패널에 설비·Lot 행(배지+편집), 다중 선택 패널에 설비·Lot 상태 일괄 칩, 칸 제외/포함 버튼, 요약의 평가 상태 배지도 편집. 모든 변경은 토스트 되돌리기. 새 API: `PATCH /api/evaluations/{id}`, `PATCH .../equipment/{eid}`, `PATCH .../lots/{lid}`, `POST .../status`(원자적 일괄), `POST .../cells/exclude`. 상태는 표시용 라벨이며 단계·대기 계산에 영향 없음(D-09). 제외했다가 포함하면 단계는 유지하고 이력에 같은 단계 재진입 1건을 남겨 대기 시간을 새로 시작. 엑셀 칸 목록에 `설비 상태`·`Lot 상태` 열, 요약 시트에 설비·Lot 상태 표.
- 바뀐 파일: migrations/011, app/(repositories/evaluations, routers/evaluations, eval_export).py, web/js/(eval-entity, eval-entity-model 신규; eval-board, eval-panel, api).js, web/css/evaluations.css, web/index.html(play·pause 아이콘), web/test/run_eval_entity.mjs, tests/(test_eval_entity 신규, test_eval_export, test_db·test_task_fields 마이그레이션 목록을 폴더 기준으로), docs/(SPEC, VOC, WORKLOG), project_flow.html
- 테스트: pytest 신규 API·검증·원자성·제외/포함 로그 + Node 모델 테스트. 격리 DB 가짜 데이터로 앱 내 브라우저에서 확인: 배지 클릭·상태 변경·되돌리기·이름 중복 오류·더블클릭 이름 수정·E/L 키·칸 제외/포함·평가 상태, 설비별/Lot별/단계별 보기, 다크 1280·라이트 1024, 콘솔 오류 없음(의도한 400 제외). 다른 세션 변경분(줄 편집기·구조) 때문에 test_lineeditor_core_cases는 이 세션과 무관하게 실패 중일 수 있음.
- 다음에 할 것 / 막힌 것: 실제 Edge·Whale·실제 규모(Lot 20×설비 10) 미확인(VERIFY). 남은 것만 필터는 칸 단계 기준 그대로(상태 완료 Lot·설비를 숨기지 않음) — 필요하면 새 VOC로.

## 2026-11-24 · Claude Code(Sonnet) · V-006
- 한 일: 이슈 상세에서 에픽·유형(분류) 값이 안 보이고 선택지가 '없음'만 뜨던 버그. 원인: `inspector.js`가 분류 목록을 모듈 변수에 한 번만 읽어 캐시(`if (!fields)`; 첫 읽기 실패 시 `[]`까지 영구 캐시) — 이후 분류 관리·계층 편집으로 만든 '제품' 같은 분류·선택지가 반영되지 않았고, 현재 값이 선택지에서 빠진(보관·삭제) 경우도 값이 사라져 보였음. 수정: 열 때마다 서버에서 다시 읽고(실패 시 마지막 좋은 목록 유지), 분류 관리·계층 적용 시 `hub.emit({kind:"fields"})`로 열린 상세를 즉시 갱신. 순수 모델 `web/js/inspector-fields.js`(활성 choice/multi 분류 전부, 하위 선택지 들여쓰기, 보관 선택지 숨김 단 현재 값이면 표시, 사라진 값은 점선 칩, 선택지 0개는 '선택지가 없어요 + 선택지 추가' 링크, '없음'은 해제 칩으로만).
- 바뀐 파일: web/js/(inspector, inspector-fields, classes, leveldialog).js, web/css/screens.css, web/test/run_inspector_fields.mjs, tests/test_inspector_fields.py, docs/(VOC, WORKLOG), project_flow.html
- 테스트: pytest 359 passed(신규 3). 격리 DB 가짜 데이터로 앱 내 브라우저에서 확인: 에픽 현재 값 표시, 선택지 없는 분류 안내, 선택지 추가 후 즉시 칩 갱신·선택·저장. 라이트 테마는 VERIFY.
- 다음에 할 것 / 막힌 것: 주간·월간·할일·구조 화면은 모두 같은 `openInspector`를 쓰므로 같이 고쳐짐.

## 2026-11-24 · Claude Code(Sonnet) · P6-04
- 한 일: 스냅샷 이력 + diff + 다중 레시피 비교(D-39, 새 패키지·마이그레이션 없음). `app/rcp_compare.py`: `compare_values`(text는 앞뒤 공백 제외 비교, number는 ±tolerance 경계 포함·부동소수 오차 흡수, 한쪽만 숫자면 `type_changed`, nan/inf는 글자), `Rules`(매핑에서 조회 시점에 읽음), `diff_params`·`snapshot_diff`·`history`(스냅샷마다 직전 대비 추가/삭제/변경/허용 이내/파일 변경 개수)·`compare_recipes`(2~6개, 첫 열 기준, `d`/`m` 표시)·`build_compare_xlsx`(`app/xlsx.py`, 문자열만). API `GET /api/recipes/{id}/history`·`/diff`, `GET /api/recipe-compare`·`/export.xlsx`. 화면: 레시피 표 `담기` 칩 + `비교 담기` 막대 → 비교 창(열 카드, `다른 것만/전체`·그룹 칩, 찾기, TSV 복사, 엑셀 저장, 가상 스크롤 표 `web/js/rcp-vtable.js`, `≠`·`∅ 없음`·줄무늬로 색에만 의존 안 함), 레시피 상세 `변경 이력` 타임라인 + 두 버전 diff(`web/js/rcp-history.js`). 모델 `web/js/rcp-compare-model.js`.
- 바뀐 파일: app/(rcp_compare, routers/recipes).py, web/js/(rcp-compare, rcp-compare-model, rcp-history, rcp-vtable, rcp, rcp-detail, api).js, web/css/rcp.css, web/test/run_rcp_compare.mjs, tests/(test_rcp_compare, test_lineeditor_js).py, docs/(SPEC 4.6.4, DECISIONS D-39, WORKLOG), project_flow.html
- 테스트: pytest 359 passed(신규: 허용오차 경계·부동소수·음수·nan/inf·형식 바뀜, 추가/삭제/변경/허용 이내, 다른 파일 같은 경로, 매핑 허용오차 즉시 반영, 되돌림 이력, 이력 limit, 비교 마킹·기준 열·없는 항목·고정 스냅샷·검증, 5천 행 속도, API·xlsx(수식 주입 없음) + Node 모델). Edge 앱 내 브라우저(가짜 5천 파라미터)에서 비교 창·이력·diff를 1024px 다크·라이트로 확인, 가상 스크롤 5천 줄 필터 5ms.
- 다음에 할 것 / 막힌 것: 실제 회사 레시피 미확인(VERIFY). 1280px는 앱 내 브라우저 폭 한계로 눈으로 못 봄(비교 창 폭 min(1240px, 100vw-32px)). 설비 시계 등 매번 바뀌는 값은 매핑 `ignore`로 거른다(안내 문구 필요하면 후속). 레시피 표가 `비교` 열 때문에 1024px에서 가로 스크롤이 생김. 이력 diff·비교의 엑셀 저장은 비교 창만(이력 diff는 TSV 복사만). P6-05(쓰기)는 하지 않음.

## 2026-11-24 · Claude Code(Sonnet) · P6-03
- 한 일: 범용 파서 + 매핑 + 수집 연결(D-38, 새 패키지·마이그레이션 없음). `parsers/generic.py`: `xml`(DOCTYPE·ENTITY 전체 거부, 깊이·요소 수 한도, 루트 생략 경로·속성 `@`·반복 `[n]`·네임스페이스 제거, 옵션 `key_attr`)·`ini`(줄 번호 보존, 직접 읽기)·`txt`(kv/table/fixed 모드), 인코딩 UTF-16·UTF-8(BOM)·CP949·Latin-1, 바이너리 거부. `parsers/mapping.py`: `file_rule`·`apply`(ignore → 매핑 항목 먼저 매핑 순서 → 나머지, `show_unmapped`, 숫자 경고)·`available`·`find_for`(설비사·모델 자동 선택)·`options` 검증. `app/rcp_parse.py`: `parse_one`(절대 예외 없음, 한국어 오류)·`parse_files`(blob 읽기·경로 이탈/해시 검사)·`reparse_snapshot`/`reparse_source`(제자리 갱신, 새 버전 없음)·`parse_state`(낡음). 수집: 새 버전일 때만 파싱, 실패 파일은 `파싱 실패`로 목록에 남고 실행은 계속·`missing` 영향 없음. API `GET /api/recipe-mappings`, `POST …/reparse`(스냅샷·소스), 스냅샷 `parse`. 화면: 레시피 표 `파싱` 배지, 레시피 상세 창(`web/js/rcp-detail.js`: 매핑 한 줄·낡음 띠·파일별 결과·파일 칩·찾기·`이름 붙은 항목만` 토글 칩·그룹 표·`다시 파싱`), 소스 `다시 파싱` 버튼, 소스 편집 `설비사 매핑` 칩. 가짜 매핑 3개 + `scripts/make_sample_recipes.py`.
- 바뀐 파일: parsers/(generic, mapping, base, fake, __init__).py, parsers/mappings/example_{xml,ini,txt}_vendor.json, app/(rcp_parse, rcp_collect, repositories/recipes, routers/recipes).py, web/js/(rcp, rcp-detail, rcp-model, api).js, web/css/rcp.css, web/test/run_rcp.mjs, scripts/make_sample_recipes.py, tests/(test_rcp_parse, test_recipes).py, docs/(SPEC, DECISIONS, WORKLOG), project_flow.html
- 테스트: pytest 340 passed(신규 33: 파서 등록·XML 경로·key_attr·인코딩 5종·깨진 XML·엔티티 폭탄/XXE/대소문자·UTF-16·파일 뒤쪽 DOCTYPE·깊이 5000·요소 수·20MB·바이너리·INI/TXT 3모드·잘못된 옵션·긴 줄, 매핑 적용·선택·우선순위·깨진 매핑, `parse_one` 예외 비노출, 수집 연동(실패 파일 격리·partial/error/unparsed·매핑 없음 대체·재수집 새 버전 없음·다시 파싱 제자리·blob 없음/변조/경로 이탈·자동 선택·수집 중 409) + Node 모델). Edge 앱 내 브라우저(가짜 데이터)에서 레시피 표·상세 창(부분 실패/완료, 파일 칩)을 다크·라이트로 확인.
- 다음에 할 것 / 막힌 것: 실제 설비 파일 미확인(VERIFY) — 경로 표기·옵션으로 안 읽히는 형식은 코드 파서가 필요할 수 있음. 비교(P6-04)는 매핑의 `compare`·`tolerance`를 매핑 파일에서 다시 읽어야 함(DB에 저장 안 함). 파서 `can_write`는 모두 False(P6-05 전). 상세 창은 현재 스냅샷만(이력 선택은 P6-04). 수집 중 자동 다시 파싱 없음(`낡음` 안내만). 오래된 스냅샷의 다시 파싱 버튼 없음(현재 스냅샷만). XML 혼합 내용(본문+하위 요소)은 본문을 버림. 파라미터 5만 개 초과 파일은 통째로 실패 처리.

## 2026-11-24 · Claude Code(Sonnet) · P6-02
- 한 일: RCP 수집(D-37, 새 패키지·마이그레이션 없음). `app/config.py`(config/local.json 프로필·한도), `app/rcp_ftp.py`(쓰기 메서드 없는 `ReadOnlyFtp`: MLSD → LIST 대체, 고정 한국어 오류 문구), `app/rcp_collect.py`(목록 → 이름 필터 → 임시 `.part` → sha256 blob `os.replace` → `add_snapshot`, 한도·취소·시간 제한, 완전 성공에서만 missing, 시작 시 `running` 정리), API(소스 POST/PATCH/DELETE, 필터·목록 미리보기, 수집 202 + 폴링, 취소, 프로필 이름 목록). 화면 `#/rcp`: `수집 켜짐/꺼짐` 토글, 소스 목록·상세·상태 카드·오류·이전 실행·레시피 표, 소스 편집 창(프로필·단위 칩, 규칙 행, 즉시 필터 미리보기).
- 바뀐 파일: app/(config, rcp_ftp, rcp_collect, main, repositories/recipes, routers/recipes).py, web/js/(rcp, rcp-model, api, main).js, web/css/rcp.css, web/index.html, web/test/run_rcp.mjs, tests/(test_rcp_collect, test_lineeditor_js).py, docs/(SPEC 4.6.2, DECISIONS D-37, WORKLOG), project_flow.html
- 테스트: pytest 307 passed(신규 22+1: 가짜 FTP로 성공·캐시 blob·재실행 unchanged·변경 시 새 버전·missing(부분 실패·빈 목록 제외)·일부 실패·다운로드/접속 타임아웃·거부·로그인 실패 문구에 호스트/계정/비밀번호 없음·파일 수/크기/합계 한도·LIST 대체·파일 단위·안전하지 않은 이름·꺼짐 403(연결 0회)·가드·취소·미리보기(다운로드 0)·프로필 비노출·소스 CRUD·시작 시 정리·LIST 파서 + Node 모델). Edge 앱 내 브라우저(가짜 FTP 서버 모델을 꽂은 임시 앱)에서 1280 라이트/다크·1024 라이트/다크 목록·편집 창·수집·로그인 실패 표시 확인, 콘솔 오류 0.
- 다음에 할 것 / 막힌 것: 파서 없음 → 파라미터 0개(P6-03). 같은 크기·수정 시각이면 다운로드 생략하는 최적화 없음(항상 전부 받음 — 레시피 수백 개면 느릴 수 있음). 수집은 수동만(예약 없음). 소스 복제·가져오기·정렬 없음. 캐시 `.tmp` 정리는 실행 끝에만(크래시 시 남음), blob 정리 없음. 연결 시험 전용 버튼 없음(`목록 불러오기`가 대신함). 실제 회사 FTP 동작은 flow VERIFY P6-02. 설정 화면이 따로 없어 RCP 토글은 RCP 화면 머리글에 둠.

## 2026-11-24 · Claude Code(Opus) · P6-01
- 한 일: RCP 관리 설계(SPEC 4.6.1, D-36) — FTP 프로필(config/local.json만), 수집 흐름·한도, 이름 필터(정규식 없음), `data/recipes/` 내용 주소 캐시, 파서 플러그인 인터페이스, 버전 있는 설비사 매핑 JSON, 스냅샷·diff 의미, P6-05 쓰기 안전장치(두 열쇠·dry run·기준 해시·백업·diff·이름 확인·업로드 후 검증·감사 로그)와 위협 목록 T1~T16. migration 010(`recipe_sources/runs/recipes/snapshots/files/params`), `app/repositories/recipes.py`, 읽기 전용 API(`/api/recipe-sources`, `/api/recipes`, `/api/recipe-snapshots`, `/api/recipe-runs`), `parsers/`(base 레지스트리·`fake` 테스트 파서·`mapping.py` 검증·`mappings/example_vendor.json` 가짜 예시), 설정 `rcp_enabled`·`rcp_write_enabled`(기본 off, 쓰기는 RCP 켠 뒤에만, RCP 끄면 같이 꺼짐). FTP·쓰기 코드 없음, UI 없음.
- 바뀐 파일: migrations/010_recipes.sql, app/(main, repositories/recipes, routers/recipes, routers/settings).py, parsers/(__init__, base, fake, mapping).py, parsers/mappings/example_vendor.json, tests/(test_recipes, test_db, test_task_fields).py, .gitignore(data/recipes/, config/recipe_mappings/), docs/(SPEC, DECISIONS, WORKLOG), project_flow.html
- 테스트: pytest 284 passed(신규 10: 필터 규칙·검증, 소스 검증(계정 형태 거부·중복), 스냅샷 생성/무변경/되돌림, 해시 순서 무관, 중복 경로·parse_status, missing 해제, 읽기 전용 API·LIKE 이스케이프·405, RCP 플래그, 파서 레지스트리·fake 파서(cp949), 매핑 예시·검증·로컬 우선)
- 다음에 할 것 / 막힌 것: P6-02 = 읽기 전용 FTP 래퍼(쓰기 메서드 없음 테스트) + 소스 등록 API/화면 + 수집 실행(`upsert_recipe`/`add_snapshot` 사용) + missing 표시. P6-03 = xml/ini/txt 파서(경로 표기 확정) + 매핑 적용. 설정 화면에 RCP 토글 UI 없음(API만) — RCP 화면(P6-02/04)과 함께 DESIGN.md 따라 추가. 캐시 blob 정리(.trash) 기능 없음. 회사 FTP 특성은 flow VERIFY P6-01.

## 2026-11-24 · Claude Code(Sonnet) · P5-04
- 한 일: DOI 공유 패키지 내보내기·가져오기(D-35, 새 패키지 없음). 내보내기: DOI 화면 헤더 `패키지 내보내기`(범위 칩 보이는/전체, 상세 패널 `패키지로 내보내기`)로 `manifest.json`(형식 버전·package_id·보낸 곳·DOI·이미지 sha256) + `README.txt` + `images/<DOI uid>/<이미지 uid>.<ext>`(+미리보기) zip 한 개 생성, 초안·휴지통 제외. 가져오기: `패키지 가져오기` 창 — 검증(경로 이탈·심볼릭 링크·암호·중복 이름·용량 한도·sha256·크기·이미지 형식·형식 버전, 하나라도 틀리면 전체 거부) → 미리보기(새 항목/이미 있음/충돌, 저장 없음) → 항목별 선택 칩(가져오기·건너뛰기·둘 다 두기·내 것 덮어쓰기) → 원자적 적용(`.part` 복사 → DB 트랜잭션 → 파일 교체, 실패 시 전부 되돌림). 가져온 DOI는 `imported`·읽기 전용·`가져온 곳` 표시. 덮어쓰기는 내가 만든 DOI만(이전 내용은 `.trash/overwritten_*.json` + 이미지 `.trash`로).
- 바뀐 파일: app/(doi_package, main, routers/doi_package).py, web/js/(doi-package, doi-package-model, doi, api).js, web/css/doi-package.css, web/index.html, web/test/run_doi_package.mjs, tests/test_doi_package.py, docs/(SPEC, DECISIONS, WORKLOG), project_flow.html
- 테스트: pytest 274 passed(신규 33: 내보내기 내용·초안/휴지통 제외·이미지 누락, 두 인스턴스 왕복·읽기 전용·재가져오기 identical·미리보기 무저장, 미리보기 썸네일, 충돌 덮어쓰기+스냅샷·둘 다 두기·건너뛰기·이미 가져온 DOI 덮어쓰기 거부·이미지 ID 충돌, 적용 중 실패 롤백(파일·DB), zip-slip 6종·심볼릭 링크·암호·중복 이름·매니페스트 경로 4종·sha256/크기 변조·파일 누락·SVG 위장·형식 버전·깨진 zip·한도·잘못된 uid + Node 모델). Edge 앱 내 브라우저(가짜 데이터)에서 1024px 가져오기 창 라이트/다크, 미리보기 3상태·선택 칩·적용 후 읽기 전용 패널 확인. 1280px는 창 크기만 DOM으로 확인(스크린샷 영역 한계).
- 다음에 할 것 / 막힌 것: 이미 가져온 DOI의 새 버전을 받는 "갱신" 선택 없음(읽기 전용 원칙으로 덮어쓰기 불가 — 사용해 보고 결정, D-35). 패키지는 메모리에 통째로 올려 검사(300MB 한도) — 더 큰 파일은 스트리밍 필요. 가져온 미리보기(thumb) 없는 DOI는 원본으로 대신 그림(성능 영향은 수천 장일 때 확인). 내보내기 범위에 "직접 고른 여러 개" 없음(필터 + 상세 한 개만). 실제 회사 PC 간 전달은 VERIFY 참고.

## 2026-11-24 · Claude Code(Sonnet) · P5-03
- 한 일: DOI PPT 가져오기. 표준 라이브러리 `.pptx` 읽기(`app/pptx_read.py`, D-34: python-pptx 미추가) — 슬라이드 순서·제목·본문(텍스트 상자·표·그룹·AlternateContent)·발표자 노트·삽입 그림(여러 장, 도형 채우기 그림), 번호·날짜·바닥글 제외, EMF/WMF/TIFF/SVG/알 수 없는 형식·외부 링크 그림·25MB 초과·40장 초과는 이유와 함께 건너뜀, 파일 300MB·슬라이드 500·이미지 1GB 한도, DTD 거부, `.ppt`·암호 파일·깨진 파일 한국어 안내. `routers/doi_import.py`: 미리보기(그림을 `data/doi/.import/<token>/`에 스테이징, sha256·source_ref 중복, 반복 그림 표시, 하루 지난 스테이징 정리) → 확인(슬라이드마다 `status='draft'` DOI + `add_image`, 실패 슬라이드는 휴지통 처리 후 보고) / 취소. 화면: DOI 헤더 `PPT에서 가져오기` → 가져오기 창(끌어놓기, 공통 항목, 설명에 넣기 토글 칩, 거르기 칩, 슬라이드별 선택·이미지 넣기/빼기·제목·결함 종류·설명, 상태 배지, 만든 뒤 브라우저 썸네일 진행률). 초안 확정: 상세 `초안 확정`, `초안만 보기`의 `보이는 초안 N개 모두 확정`, 상세에 `가져온 파일`(source_ref) 행. 가짜 .pptx 생성 `scripts/make_sample_pptx.py`.
- 바뀐 파일: app/(pptx_read, main, routers/doi_import).py, web/js/(doi-import, doi-import-model, doi-thumb, doi, api).js, web/css/doi-import.css, web/index.html, web/test/run_doi.mjs, scripts/make_sample_pptx.py, tests/test_doi_import.py, docs/(SPEC, DECISIONS, WORKLOG), project_flow.html. 마이그레이션 없음.
- 테스트: pytest 241 passed(리더: 텍스트·그룹·표·노트·숨김·EMF 건너뜀·중복 그림 1회·한도·깨진/암호/.ppt/DTD, API: 미리보기 무저장·반복 로고·스테이징 이미지·중복 감지·확인 초안 생성·부분 실패·정리 + Node 모델). Edge 앱 내 브라우저(가짜 PPT)에서 1024px 다크·1280px 라이트로 미리보기→확인→썸네일→초안 확정 패널, 재가져오기 중복 표시 확인, 잘못된 파일 오류 문구 확인.
- 다음에 할 것 / 막힌 것: 실제 회사 PPT 레이아웃 미확인(VERIFY) — 제목이 텍스트 상자인 슬라이드는 "첫 짧은 줄(120자 이하)"로 추측. 슬라이드 읽기 순서는 XML 순서(위치 정렬 안 함), 이미지 위에 얹은 글자·SmartArt·차트 텍스트는 읽지 않음, 그림 자르기(crop)는 적용 안 하고 원본 전체를 가져옴(표시만). 이미지 이름(설명)은 PPT 대체 텍스트(descr)를 쓰며 편집 UI 없음. 가져오기 창에서 미리보기 큰 이미지 보기·슬라이드 순서 바꾸기 없음. 초안을 한 개씩 편집하려면 기존 `편집`을 씀(초안 상태 유지). 창을 닫으면 미리보기 선택 내용은 사라짐(파일은 다시 골라야 함). 영구 삭제·`.import` 수동 정리 기능 없음(하루 뒤 자동 정리). 같은 슬라이드를 다른 파일명으로 가져오면 이미지 중복(sha256)만 알려 줌.

## 2026-11-24 · Claude Code(Sonnet) · P5-02
- 한 일: DOI 라이브러리 `#/doi`. migration 009(`doi`·`doi_images`, 안정 uid·상대 경로·sha256), `app/repositories/doi.py`·`routers/doi.py`(레코드 CRUD, 이미지 원본 바이트 업로드·순서·설명·삭제, 썸네일 PUT, 휴지통·되돌리기, 가져온 DOI 읽기 전용). 이미지 검증은 파일 앞부분으로(SVG 거부), 이미지 삭제는 `data/doi/.trash/`로 이동, 썸네일은 브라우저 캔버스(서버 이미지 라이브러리 없음). 화면: 카드/표 전환 칩, 찾기, 제품·Step·결함 종류 칩 + 태그 다중 칩(개수는 다른 필터 반영), 상세 패널(1240px 이상 옆, 미만 서랍), 이미지 뷰어·전체 화면 보기, 추가/편집 창(끌어놓기·붙여넣기·설명·순서·제안 칩·닫기 확인). 결정은 D-33, `data/doi/`는 .gitignore에 추가.
- 바뀐 파일: migrations/009_doi.sql, app/(main, repositories/doi, routers/doi).py, web/js/(doi, doi-model, api, main, sheet).js, web/css/doi.css, web/index.html(nav·아이콘 5개·css), web/test/run_doi.mjs, scripts/seed_doi_sample.py(가짜 DOI+생성 이미지를 실행 중인 앱에 추가), tests/(test_doi, test_db, test_task_fields, test_lineeditor_js).py, docs/(SPEC, DECISIONS, WORKLOG), project_flow.html, .gitignore. 부수 수정: `confirmSheet`의 `content` 기본값 `[]`(P5-01 Plan 지우기 확인 창이 content 없이 호출해 오류 나던 문제).
- 테스트: pytest 전체 통과(DOI API·검증·휴지통·읽기 전용·경로 이탈·썸네일 + Node 모델). Edge 앱 내 브라우저(가짜 이미지)에서 1280px 다크/라이트 옆 패널·표, 1024px 서랍, 추가(끌어놓기)·편집(설명·이미지 빼기)·닫기 확인·전체 화면 보기(←/→)·휴지통→되돌리기·빈 결과/빈 휴지통 확인. 콘솔 오류 0.
- 다음에 할 것 / 막힌 것: 영구 삭제(휴지통 비우기)·`data/doi/.trash` 정리 없음. 가져온 DOI를 "내 DOI로 복사"하는 기능 없음(P5-04에서 결정). 목록은 전부 한 번에 받아 브라우저에서 거름(수천 건이면 서버 쪽 거르기 필요). 이미지 확대는 전체 화면 보기만(확대·이동 없음), 이미지 드래그로 순서 바꾸기 없음(↑↓). 목록 키보드는 카드 방향키만(표는 Tab). P5-03은 `create(status='draft', source_ref=…)`+`add_image`, P5-04는 `uid`·`sha256`·`create(uid=…, origin='imported')`를 쓰면 됨(SPEC 참고). 실브라우저·회사 PC 확인은 flow VERIFY.

## 2026-11-24 · Claude Code(Sonnet) · P5-01
- 한 일: process plan 엑셀 가져오기 + Plan/Step 표. 표준 라이브러리 `.xlsx` 읽기(`app/xlsx_read.py`, D-32: openpyxl 미추가), 머리글 자동 탐지·한영 별칭 매핑·위 셀 값 이어받기·줄 오류(`app/plan_import.py`), 저장소/라우터(`plans`, migration 008, 설정 `plan_mapping`). 미리보기(dry run) → `N개 반영`(한 트랜잭션), 같은 파일 재가져오기는 키(제품·Plan·Step ID/이름)로 갱신하고 파일에 없는 Step은 `파일에 없음` 표시(삭제 안 함). 지정하지 않은 열은 `기타 열`로 보존. 화면 `#/plans`: 제품 칩 + Plan 목록 → Step 표(찾기, 파일에 없는 Step 토글 칩), 가져오기 창(끌어놓기, 시트 칩, 머리글 줄, 열 지정 칩, 개수·줄별 결과). 가짜 샘플 생성 `scripts/make_sample_plan_xlsx.py`(`--variant 2`로 개정판).
- 바뀐 파일: migrations/008_plans.sql, app/(xlsx_read, plan_import, main, repositories/plans, routers/(plans, settings)).py, web/js/(plans, plans-model, api, main).js, web/css/plans.css, web/index.html(nav·upload 아이콘·css), web/test/run_plans.mjs, scripts/make_sample_plan_xlsx.py, tests/(test_plans, test_lineeditor_js).py, docs/(SPEC, DECISIONS), project_flow.html.
- 테스트: pytest 전체 통과(리더 왕복·공유 문자열·날짜·숨김, 헤더 탐지·별칭, dry run 무저장, 재가져오기 중복 없음·갱신·파일에 없음·복원, 줄 오류, 열 지정 복구, 잘못된 요청, 삭제·설정 + Node 순수 로직). Edge 앱 내 브라우저(가짜 데이터)에서 1280px 라이트·1024px 라이트/다크로 가져오기→반영→재가져오기→`파일에 없음` 토글·찾기 빈 상태·잘못된 파일 오류 확인.
- 다음에 할 것 / 막힌 것: 실제 회사 엑셀 레이아웃 미확인(VERIFY) — 머리글 별칭·병합 셀·Step ID 유무에 따라 조정 필요. "process plan 정보 링크와 연동"(원본 파일/사내 링크 열기)은 경로를 기록만 하고 열지 않음. Plan/Step ↔ DOI 연결은 P5-02. Step 표는 읽기 전용(직접 편집·열 폭 조절·정렬 없음), 미리보기는 앞 300줄만 나열. 합쳐진 머리글(2줄 머리글)·여러 시트를 한 번에 가져오기는 미지원(시트 하나씩). 삭제한 Plan은 같은 파일을 다시 가져오면 돌아옴.

## 2026-11-24 · Claude Code(Sonnet) · P4-08
- 한 일: (1) 상태 시스템 붙여넣기 어댑터. 현황판 요약의 `상태 시스템에서 붙여넣기` 창: 붙여넣기(클립보드 버튼 포함) → 열 매핑(머리글 이름 목록, 단계 값 대응, 못 찾은 열은 붙여넣은 머리글 칩으로 지정, `settings.mos_mapping`에 저장) → 미리보기(적용/이미 같음/확인 필요/건너뛴 줄 카드, 줄별 결과 배지, 없는 Lot·설비·단계 모음, 보기 칩) → `N칸 적용`(기존 원자적 일괄 API 한 번, 이력 기록) → 토스트 `되돌리기`. 단계 되돌림·상태 시스템이 더 오래된 칸은 기본 건너뜀(토글 칩으로 명시 적용), 같은 칸 중복 줄은 더 늦은 상태 시스템 시각이 이김. 단계 전환 `moves[].at`로 상태 시스템 시각을 이력 시각으로 기록(미래·형식 오류 422). (2) 오늘 화면 `밀린 단계` 패널: `GET /api/dashboard/today`의 `evaluations`(상위 8, 심각 먼저·오래된 순)·`evaluations_stalled`, `GET /api/evaluations/stalled`. 행 클릭 → `#/page/<평가 페이지>?cell=<id>`로 현황판을 열고 칸 선택·스크롤.
- 바뀐 파일: app/(repositories/evaluations, routers/(dashboard, evaluations, settings)).py, web/js/(mos-paste-model, mos-paste, eval-board, today, main).js, web/css/evaluations.css, web/index.html(paste 아이콘), web/test/run_mos_paste.mjs, tests/(test_mos_stalled, test_p2_extras, test_lineeditor_js).py, docs/SPEC.md, project_flow.html. 마이그레이션·새 의존성 없음.
- 테스트: pytest 204 passed(상태 시스템 시각 이력·미래/형식 오류 원자적 거부·되돌리기·밀린 칸 정렬/제한/종료된 평가 제외·설정 검증·Node 순수 로직: 표 형식 6종, 열 이름 변형, 시각 형식 12종, 웨이퍼 지정, 줄 오류, 되돌림/오래됨/제외/중복 규칙). Edge 앱 내 브라우저(가짜 데이터)에서 1280px 다크·1024px 라이트로 오늘 패널, 행 클릭 칸 선택, 붙여넣기→미리보기→적용→되돌리기, 열 못 찾음→머리글 칩 지정→매핑 저장 확인.
- 다음에 할 것 / 막힌 것: `lot_status` 테이블·Lot 행 상태 시스템 배지·`POST /api/lot-status/paste`는 만들지 않음(상태 시스템의 step/Hold/위치 열을 실제로 보고 결정, SPEC 4.4에 적음). 되돌리기는 이력을 되돌림 시각으로 추가하므로 그 칸의 대기 시계가 다시 시작됨. 일지 자동 표시(flow 설명의 "일지 자동 표시 연결")는 하지 않음. 미리보기는 앞 200줄만 나열(집계·적용은 전체). 실제 상태 시스템 클립보드 형식은 회사 PC에서 확인(VERIFY). 오늘 화면은 열려 있는 동안 밀린 단계를 자동 갱신하지 않음(할일·일지 변경 때만 다시 읽음).

## 2026-11-24 · Claude Code(Sonnet) · P4-07
- 한 일: 평가 템플릿 편집 창(`#/evaluations`의 `템플릿 편집`)과 현황판 엑셀 내보내기. 편집은 P2B-07과 같은 초안·적용/취소 방식: 단계 추가·이름·순서(↑↓, Alt+↑↓)·삭제(사용 중이면 영향 확인), 단계별 경고 기본 시간(비우면 끔), 색 팔레트(색 이름·번호 병기), 값 항목 추가·이름·입력 방식 토글 칩·순서·삭제, 마스터 지정, 복사해서 새 템플릿, 템플릿 지우기(마스터 제외). 현황판 요약에 `새 마스터로 저장`(평가의 단계·값 항목을 템플릿으로 복사)과 `엑셀 내보내기`.
- 서버: `GET /api/eval-templates/{id}/usage`, `DELETE /api/eval-templates/{id}`, `POST /api/evaluations/{id}/save-as-template`, `GET /api/evaluations/{id}/export.xlsx`. 엑셀은 표준 라이브러리(`app/xlsx.py`, `app/eval_export.py`)로 요약·칸 목록·설비별 단계 3시트를 쓴다(새 의존성 없음, D-31). 마이그레이션 없음.
- 바뀐 파일: app/(xlsx, eval_export, repositories/eval_templates, routers/eval_templates, routers/evaluations).py, web/js/(eval-templates, eval-template-model, eval-board, evaluations, api).js, web/css/evaluations.css, web/index.html(download 아이콘), web/test/run_eval_template.mjs, tests/(test_eval_export, test_lineeditor_js).py, docs/(SPEC, DECISIONS), project_flow.html.
- 테스트: pytest 197 passed(xlsx를 zipfile+ElementTree로 다시 읽어 모든 파트 XML 파싱·시트·헤더·값·제외 칸 확인, 사용 현황·지우기·마스터 저장, Node 편집 모델). Edge 앱 내 브라우저(가짜 데이터)에서 다크/라이트, 경고 시간 적용, 사용 중 단계 삭제 확인 창, 이름 비움 검증·적용 막힘, Esc 취소 시 서버 불변, 새 마스터 저장, 내보내기 링크 응답(200·첨부·한글 파일명) 확인.
- 다음에 할 것 / 막힌 것: 실제 Excel에서 열기는 미확인(VERIFY). 단계를 지워도 기존 평가는 그대로이고 평가 안의 단계 편집(추가·삭제)은 없음. 템플릿 단계 전체를 이미 만든 평가에 반영하는 기능 없음. 값 항목 키는 이름을 바꿔도 유지. 편집 창에서 드래그 순서 변경은 없음(↑↓·Alt+↑↓만). 마스터 지정 해제는 다른 템플릿을 마스터로 지정해서만 가능(서버 규칙).

## 2026-11-24 · Claude Code(Sonnet) · P4-06
- 한 일: 단계별 대기 시간과 경고. `app/eval_wait.py`(순수 규칙: 대기=지금−최신 진입 이력, 달력 시간, 오프셋 없는 시각은 Asia/Seoul, 임계 초과 1단계·2배 초과 2단계)와 `web/js/eval-wait-model.js`(같은 규칙 + 표기·요약·이력 머문 시간). 보드 API에 `now`·칸별 `wait_h`·`warn`, `PUT /api/evaluations/{id}/warn-hours`(평가가 복사한 단계에 저장, 칸에는 저장 안 함 D-09). 마이그레이션 없음.
- UI: `대기 경고` 토글 칩 + `경고 기준` 편집 패널, 설비별 칸 배지·Lot별 개수 배지·단계별 정렬, 요약 블록, 칸 패널 대기 배지와 이력별 머문 시간. 경고는 색 외에 아이콘(시계/삼각)·점선/실선·시간 글자·aria 문장으로 구분.
- 바뀐 파일: app/(eval_wait, repositories/evaluations, routers/evaluations).py, web/js/(eval-wait-model, eval-board, eval-board-model, eval-select-model, eval-panel, api).js, web/css/evaluations.css, web/test/run_eval_wait.mjs, tests/(test_eval_wait, test_lineeditor_js).py, docs/SPEC.md, project_flow.html.
- 테스트: pytest 192 passed(고정 시각으로 임계·재진입·제외·로그 없음·불일치 이력·오프셋·미래 시각·검증, Node 순수 로직). Edge 앱 내 브라우저(가짜 데이터)에서 다크/라이트, 설비별·Lot별·단계별, 토글 끄기, 기준 저장·오류, 칸 패널 확인. 콘솔 오류 0.
- 다음에 할 것 / 막힌 것: 템플릿(마스터)의 `warn_hours` 편집은 P4-07(지금은 평가별 기준만). 열린 화면 자동 갱신 없음(새로고침 필요). 설비 열 폭이 좁아 긴 단계명이 배지에 가려 말줄임됨(툴팁·aria에는 전체). "오늘" 화면 Top N은 P4-08에서 `wait_h`를 쓴다. 영업일 기준 대기는 하지 않음(SPEC은 달력 시간). 실브라우저 확인 항목은 flow VERIFY 참고.

## 2026-11-24 · Claude Code(Sonnet) · P4-05
- 한 일: 현황판 칸 패널과 다중 선택 일괄 단계 전환. 선택이 패널을 결정(0 닫힘/1 상세/N 일괄). 클릭·Ctrl·Shift·드래그·머리글(열/행/Lot/전체)·방향키·Space·Enter·Ctrl+A·Esc 선택, 제외 칸은 선택에서 빼고 개수 안내. 단일 패널(단계 칩, 다음 단계, 값 입력, 메모, 단계 이력, 범위 넓히기 칩)과 일괄 패널(단계 분포, 옮길 단계 칩 + 옮기기, 각 칸 다음 단계로), 토스트 되돌리기, 오류·오래된 보드(404/409)는 새로고침 버튼. 드롭다운 없음(D-12).
- API: `POST /api/evaluations/{id}/cells/stage`(원자적, cell_ids 또는 moves, 바뀐 칸만 eval_stage_log 기록), `PATCH /api/eval-cells/{id}`(값 검증·병합, 메모), `GET /api/eval-cells/{id}/history`. 마이그레이션 없음.
- 바뀐 파일: app/(main.py, repositories/evaluations.py, routers/evaluations.py), web/js/(eval-board, eval-board-model, eval-select-model, eval-panel, api).js, web/css/evaluations.css, web/test/run_eval_select.mjs, tests/(test_evaluation_creation, test_lineeditor_js).py, docs/SPEC.md, project_flow.html.
- 테스트: pytest 통과(원자성·제외/없는 칸/다른 평가 칸 거부·로그·되돌리기·값 검증·5,000칸 일괄 + Node 선택 모델). 브라우저(앱 내 패널, 합성 데이터): 클릭·Shift·Ctrl·열 선택, 일괄 전환·되돌리기, 값·메모 저장과 칸 전환 시 미저장 값 자동 저장, 방향키·Shift+방향키·Ctrl+A·Esc·Enter, 800px(떠 있는 패널) 다크/라이트. 5,000칸: 전체 선택 약 170ms, 일괄 전환 약 1초(서버 5,000건 이력 포함).
- 다음에 할 것 / 막힌 것: 1280px 실화면 배치와 1024px은 창 크기 제약으로 800px 화면 + DOM 좌표로만 확인(VERIFY 참고). 일괄 값·메모 입력, 제외 해제(칸 복원), 다른 탭 동시 수정 충돌 감지는 범위 밖. 대기 시간 경고 색은 P4-06이 `at` 사용. 엑셀 내보내기는 P4-07.

## 2026-11-24 · Claude Code(Sonnet) · P4-04
- 한 일: 평가 현황판 화면. `GET /api/evaluations/{id}/board`(설비·Lot·웨이퍼·칸 평면 목록, `at`는 단계 이력 최신 시각)와 `web/js/eval-board.js`. D-30에 따라 고정 폭 네이티브 표 + 이벤트 위임, 가상화 없음. 보기 토글 칩(설비별/Lot별/단계별, 남은 것만, 칸 표시=단계 또는 값 항목, D-12 드롭다운 없음), 요약 카드(큰 진행률·단계 분포 막대·범례·새로고침), 설비 열 머리글 진행 막대, Lot 띠, 제외 칸 빗금, 미배정 표시. 단계 색은 막대·틴트에만 쓰고 칸 텍스트에 단계 이름을 항상 표기. 빈 상태(남은 평가 없음 → 전체 보기)·오류 상태(다시 시도)·스켈레톤. 표는 role=grid, 방향키·Home/End·PageUp/Down·Ctrl+Home/End, roving tabindex, 칸별 aria-label, 보기 전환 시 live region 안내. 순수 로직은 `eval-board-model.js`(Node 시험).
- 성능(5,000칸, Edge, 앱 내 합성 데이터): 최초 표 생성 26ms, 보기 전환·칸 표시 전환 레이아웃 포함 약 50–160ms(1초 목표 이내). 회사 PC는 미측정.
- 바뀐 파일: app/(repositories, routers)/evaluations.py, web/js/(eval-board, eval-board-model, evaluations, api).js, web/css/evaluations.css, web/test/run_eval_board.mjs, tests/(test_evaluation_creation, test_lineeditor_js).py, docs/SPEC.md, project_flow.html.
- 테스트: pytest 179 passed(보드 API·5,000칸 응답·최신 이력 시각·Node 모델). Edge 1280/1024px, 다크/라이트, 키보드 이동, 오류→재시도, 남은 것만 빈 상태 확인, 앱 콘솔 오류 0.
- 다음에 할 것 / 막힌 것: 칸 선택(다중)·패널·단계 전환은 P4-05(현재 `board-cell` 이벤트만 발생). 대기 시간 경고 색은 P4-06이 `at`을 써서 추가. 단계 수가 많은 템플릿(10+)의 색 구분, 설비 10개 × 1024px 가로 스크롤은 사용하며 점검. 평가 메모(페이지 본문)는 읽기 전용 표시이며 편집기는 없음. 평가 목록 화면(#/evaluations)은 변경 없음.

## 2026-11-24 · Claude Code(Sonnet) · P3-07 (Final 디자인 재작업)
- 한 일: HTML 페이지를 Final 디자인·P2B 셸에 맞춤. 문서 위 툴바(격리 실행 상태 칩, 화면에 맞춤/길게 토글 칩(D-12, 선택은 localStorage), 새로고침 아이콘 버튼), 외부 요청 경고를 접이식 `details` 배지(건수 + 목록, 테마 경고 토큰)로 교체, 프레임 높이를 화면 기준으로 계산. 빈 페이지·오류는 공용 emptyState/errorState(다시 시도). 외부 요청 검사 실패는 경고 없이 계속 표시. 트리에 `HTML` 태그(코드 아이콘 유지), 아이콘 lock·refresh를 인라인 SVG 심볼로 추가. 포커스 링·aria 라벨·iframe title 지정.
- 샌드박스: 변경 없음(`allow-scripts`만, CSP `default-src 'none'`·`connect-src 'none'`, 상태 저장은 postMessage). 이슈 페이지 링크(task_id)·경로 breadcrumb·휴지통은 기존 공용 헤더/API 그대로.
- 바뀐 파일: web/js/(htmlpage, tree, main).js, web/css/(style, structure).css, web/index.html(심볼 2개), tests/test_html_page.py.
- 테스트: pytest 176 passed(트리 type, 휴지통 이동 시 상태 동반, 샌드박스·CSP 문자열 고정, 빈 HTML 검사 추가). 임시 vault에서 Edge 1280/1024px·다크/라이트, 상태 저장 후 새로고침 복원, 외부 요청 배지, 빈 페이지 상태 확인, 콘솔 오류 0.
- 다음에 할 것 / 막힌 것: 빈 페이지 "다시 확인"(hashchange 재진입)·오류 상태 화면은 브라우저로 클릭 검증 못 함. 이슈 페이지가 html 타입인 경우의 헤더 배치, 문서 안 다크 테마 연동(문서는 흰 배경 유지)은 범위 밖.

## 2026-11-24 · Claude Code(Sonnet) · P3-04 (Final 디자인 재작업)
- 한 일: 서식 툴바를 Final 디자인으로 재구성. 토큰(라이트/다크)·밀도(컴팩트 26/기본 30/여유 34px)·인라인 SVG 아이콘·포커스 링·aria 라벨, 드롭다운 없는 토글 칩(D-12). 캐럿 위치의 굵게·기울임·밑줄·취소선·블록·목록·크기·글자색·형광펜을 `aria-pressed`로 표시하고, 같은 크기·색·형광펜을 다시 누르면 해제. 기본색 칩은 테마 기본색으로 되돌림(프리셋 #1f2430을 어두운 배경에 쓰던 문제 제거). 표 셀·읽기 전용 블록에서는 인라인 서식 버튼을 비활성화. 툴바 방향키 이동(roving tabindex)·Esc로 본문 복귀. 툴바 끝에 단축키 켬/끔 스위치(P2B-02 설정 `mi.editorKeys` 공유), 꺼지면 Ctrl+Alt+0~3·Ctrl+Shift+./,·Ctrl+Space·Ctrl+-·접기 단축키도 멈춤(Tab·Enter·Backspace·Ctrl+B/I/U는 유지). 툴팁은 단축키 상태를 따름. Ctrl+Shift+N도 서식 지우기로 받음(브라우저가 선점하면 Ctrl+Space).
- 저장 형식: 변경 없음(프리셋 크기·색·형광펜만, 허용 목록 밖은 저장 때 제거). 툴바로 만든 서식이 편집→저장→열기→저장에서 동일함을 mdconv.html에 21건 추가.
- 바뀐 파일: web/js/(note-format, note-format-core, note).js, web/css/note.css, web/test/(run_note_format.mjs, mdconv.html), tests/test_lineeditor_js.py, WORKLOG.
- 테스트: pytest 172 passed(node 순수 로직 케이스 추가). mdconv.html 131/131. Edge 1024/1280px·라이트/다크·컴팩트 밀도·이슈 메모(compact) 확인, 앱 콘솔 오류 0(테스트 페이지의 404는 이미지 픽스처 경로).
- 다음에 할 것 / 막힌 것: 실제 키 입력으로 Ctrl+Shift+./, Ctrl+Space(한글 IME 전환과 겹칠 수 있음)는 회사 PC에서 확인. 자동 입력 도구가 마침표 키 코드를 보내지 못해 합성 키 이벤트로 검증함. 다단 편집에서 열 전환 시 상태 칩이 새 열 캐럿을 반영하는지 사용 중 점검. 모두 접기 버튼은 아직 방향키 이동 대상이 아님.

## 2026-11-24 · Codex · P3-06
- 한 일: 다단 노트와 이슈 메모의 GFM 표에 셀·머리글 편집, 저장되는 열 정렬, 행·표 추가, Excel TSV 복사와 붙여넣기를 연결했다. 기본 HTML 표를 사용한다. 표를 수정하지 않으면 원문을 내보내고 수정한 표의 인접 블록과 줄바꿈도 보존한다.
- 바뀐 파일: web/js/(note-table-model, note-table, mdblocks, mdconv, note).js, web/css/note.css, web/test/(run_note_tables.mjs, mdconv.html), tests/test_lineeditor_js.py, SPEC, DECISIONS, FLOW, WORKLOG.
- 테스트: pytest 158 passed. Edge 1024/1280px에서 마크다운 회귀 102건과 실제 입력·클립보드로 셀 편집, 숫자 정렬, TSV로 행과 열 확장, 선택 영역 복사, 표 추가 및 새로고침 복원을 확인했다. 서로 다른 줄바꿈을 포함한 인접 문장과 둘째 단의 원본 표가 유지됐다.
- 다음에 할 것 / 막힌 것: 회사 PC에서 Excel 실앱과 IME 조합을 확인한다. 표 셀 편집은 마크다운 원문 기준이며 정렬·범위 붙여넣기의 묶음 실행 취소는 범위 밖이다. P1-05는 별도 vendor 판단 및 샘플 검증 작업으로 남겼다.

## 2026-11-24 · Codex · P4-03
- 한 일: 평가 현황판 및 페이지 추가에서 4단계 평가 마법사를 연결했다. 템플릿 복사, 설비·Lot·웨이퍼 붙여넣기, 마우스·키보드 조합 제외, board 페이지 생성과 재열기를 구현했다. 새 칸은 단계 미배정으로 만들고 제외 칸도 보존한다.
- 한 일: 007에서 요청 ID를 저장해 응답 유실 후 재시도와 동시 제출의 중복 생성을 막는다. 정상 오류 경로에서 DB 변경을 되돌리고 신규 파일은 휴지통으로만 옮긴다. 페이지 이동과 휴지통 처리 시 평가의 페이지 링크도 갱신한다.
- 바뀐 파일: migrations/007_evaluation_requests.sql, app/(main, placement, vault).py, app/(repositories, routers)/evaluations.py, web/index.html, web/js/(api, main, evaluation-input, evaluations).js, web/css/evaluations.css, web/test/run_evaluation_input.mjs, tests/(test_evaluation_creation, test_db, test_task_fields).py, docs/SPEC.md, project_flow.html.
- 테스트: pytest 167 passed. Edge 1024/1280px에서 기본·다른 템플릿, 마법사 입력 검증, 엑셀 두 열·공백/쉼표 붙여넣기, 제외 클릭·방향키·Space, 저장·새로고침, 페이지 추가·Esc 취소를 임시 데이터로 확인했다. DB 연결 실패·페이지 파일 쓰기 실패를 주입해 생성된 것만 정리되는 것도 확인했다.
- 다음에 할 것 / 막힌 것: P4-04에서 `GET /api/evaluations/{id}/board`와 `renderEvaluationPage` 표·보기 버튼을 연결한다. P4-05에서 최초 단계 배정과 이력 추가를 함께 처리한다. OS 강제 종료 시점의 DB/파일 복구는 별도 운영 검증이 필요하다.

## 2026-11-24 · Codex · P1-05
- 한 일: 격리 vault에서 가짜 계층 페이지 시드를 실제 CLI로 검증했다. P3-06은 D-20에 따른 브라우저 기본 기능으로 구현하기로 했으므로 P1-05의 vendor 계획을 로컬 자산 검증으로 정리했다.
- 바뀐 파일: AGENTS, DECISIONS, README, FLOW, WORKLOG.
- 테스트: pytest 159 passed. 격리 vault의 첫 실행 15개, 재실행 0개, 기존 편집 파일 바이트 동일을 확인했다. 앱 정적 자산의 로컬 참조 검사도 통과했다.
- 다음에 할 것 / 막힌 것: P3-06에서 셀 편집·정렬·클립보드 동작을 검증한다. 회사 PC 오프라인 설치와 1주 실사용은 P2-07에 남아 있다.

## 2026-11-24 · Codex · P3-08
- 한 일: 로컬 페이지 제목·본문과 이슈 제목·메모 검색, 명령 팔레트(Ctrl+K·/), 페이지 링크 자동 완성과 백링크를 구현했다. 동명 제목은 경로로 구분한다. 링크 스타일은 본문 DOM 밖의 CSS 강조로 적용하며 위키링크와 줄바꿈 저장 형태를 유지한다.
- 바뀐 파일: app/search.py, app/routers/search.py, app/main.py, web/js/(search-palette,wikilinks,main,mdconv,note,api).js, web/css/search.css, web/index.html, tests/test_search.py, web/test/mdconv.html, SPEC, FLOW, WORKLOG.
- 테스트: pytest 146 passed. Edge에서 1024/1280px·라이트/다크, 검색·결과 이동·포커스 복귀, 백링크, 동명 자동 완성, 특수문자 링크 편집·혼합 줄바꿈 보존 확인. 마크다운 104/104.
- 다음에 할 것 / 막힌 것: 대규모 사내 vault 검색 성능 및 실제 한글 IME 조합은 회사 PC 검증에 포함한다. D-20에 따라 페이지 이름·경로 변경 시 기존 위키링크 본문은 그대로 유지한다.

## 2026-11-24 · Codex · P3-03
- 한 일: 노트 본문에 2~4단 편집기, 단 추가, 포인터 또는 방향키 너비 조절, 맞춤/고정 너비 가로 스크롤을 연결했다. 포맷 도구 모음은 활성 단을 편집한다. 페이지 배치 옵션은 기존 API로 저장하며 열 개수와 저장 비율이 다르면 균등 너비로 표시한다.
- 한 일: 최상위 단 경계를 분리하고 원문 구분자와 줄바꿈을 보존해 재조립한다. 코드 펜스·인용의 예시와 4단 한도를 넘는 표식은 원문에 남는다. 모든 단의 본문을 한 큐로 자동 저장하고, 이슈 메모는 같은 구역을 좁은 패널에 세로로 표시한다.
- 바뀐 파일: web/js/(note, inspector, note-columns, note-column-layout).js, web/css/note.css, web/test/run_note_columns.mjs, tests/test_lineeditor_js.py, project_flow.html, WORKLOG.
- 테스트: pytest 145 passed. 격리 vault/DB를 사용한 Edge 1024/1280px에서 단 추가·4단 제한, 원문/줄바꿈 보존, 실제 포인터·키보드 조절, 설정 저장 실패와 다시 저장, 표시 모드와 새로고침 복원, 이슈 페이지↔메모 편집 동기화를 확인했다.
- 다음에 할 것 / 막힌 것: P3-06 표 편집은 같은 공용 편집기에서 이어간다. 열린 코드 블록이나 주석을 먼저 닫으면 단을 추가할 수 있다. 회사 PC에서 실제 한글 IME와 브라우저 단축키 우선순위 확인은 남았다.

## 2026-11-24 · Codex · P4-02
- 한 일: 006 평가 스키마, 기본 마스터, 템플릿 조회·생성·수정 API를 추가했다. 마스터 교체를 한 트랜잭션에서 처리하고, 복합 FK가 서로 다른 평가의 설비·Lot·웨이퍼 혼합을 막는다. 단계 진입 시각은 이력으로만 읽는다.
- 바뀐 파일: migrations/006_evaluations.sql, app/main.py, app/(repositories, routers)/eval_templates.py, tests/(test_eval_templates, test_db, test_task_fields).py, docs/SPEC.md, project_flow.html.
- 테스트: pytest 156 passed. 기존 DB 업그레이드, 마스터 시드·교체·잘못된 입력, 템플릿 수정 후 평가 사본 보존, 교차 평가·중복 칸 거부 및 단계 이력 정리를 임시 DB에서 확인했다.
- 다음에 할 것 / 막힌 것: P4-03에서 템플릿 스냅샷으로 평가·셀과 board 페이지를 생성한다. P4-05에서 단계 변경과 이력을 함께 기록하고 P4-06에서 최근 이력으로 대기 시간을 계산한다. 기존 할일의 `eval_id`는 이미 저장된 값과 API 호환을 위해 유지했다.

## 2026-11-24 · Codex · P3-03 (저장 단계 완료)
- 한 일: D-20에 따라 최상위 `<!-- column -->`을 단 경계로 문서화했다. 노트 페이지의 `PUT /api/pages/layout`에서 표시 모드와 2~4개 열 너비를 검증해 `_page.json`의 `note_layout`에 저장한다. 단 설정 저장과 앱의 페이지 자동 저장·이동이 같은 메타데이터를 덮어쓰지 않도록 직렬화했다.
- 바뀐 파일: app/(vault.py, routers/pages.py), tests/test_pages.py, web/test/mdconv.html, docs/(SPEC, WORKLOG).
- 테스트: pytest 144 passed. 저장 후 본문 바이트 일치, 본문 자동 저장·페이지 이름 변경 후 설정 보존, 잘못된 비율·타입 거부. Edge 마크다운 100/100(펜스 안 같은 문자열과 실제 단 경계 보존 포함), 제목 접기 회귀 확인.
- 다음에 할 것 / 막힌 것:
  - P3-03 FLOW는 미완료. 다음 실행은 최상위 경계를 읽어 2~4개 편집 구역을 만들고 본문을 조립하는 작업부터. 코드 펜스·인용 안의 표식은 예시로 보존한다. 본문 분할이나 외부 파일 수정으로 열 개수와 저장 비율이 다르면 균등 비율로 표시한다.
  - 이어서 단 추가, 경계 드래그·키보드 조절, 맞춤/스크롤 토글, 새로고침 복원, 단 없는 기존 페이지 및 이슈 메모 동기화를 1024/1280px Edge에서 검증한다.
  - P3-06/P3-08은 이후, P4-02는 독립적으로 진행 가능. 실제 한글 IME와 P2-07/P3-09는 회사 PC 필요.

## 2026-11-24 · Codex · P3-02R
- 한 일: 앞선 미커밋 변환기 작업을 이어서 공용 노트·이슈 메모에 연결했다. 중첩 목록, 네 가지 표시 및 원문 블록을 왕복 보존한다. 파일 API도 혼합 줄바꿈을 유지하고, 줄바꿈만 다른 기존 이슈 메모는 중복 병합하지 않는다.
- 한 일: Tab/Shift+Tab(줄과 목록), Ctrl+. 불렛, Ctrl+1/Alt+1 표시 순환, Ctrl+Enter 완료, Alt+↑/↓ 하위 포함 이동을 연결했다. Ctrl+Alt+1은 제목 1로 유지한다.
- 바뀐 파일: app/(vault, memo).py, web/js/(mdblocks, mdconv, note-lines, note).js, web/css/note.css, web/test/(mdconv.html, run_mdblocks.mjs), tests/(test_pages, test_memo_unify).py, SPEC, DECISIONS, FLOW, WORKLOG.
- 테스트: pytest 136 passed. Node 블록 분할 28/28. Edge 변환기 99/99 및 실제 페이지 라우트에서 한글 제목 편집 → API 저장, 혼합 줄바꿈·원문 펜스 보존, 목록 표시·다중 선택·마우스·Enter, 이동·접기 회귀 확인.
- 다음에 할 것 / 막힌 것:
  - P3-03 단 배치부터. D-20의 `<!-- column -->` 경계와 `_page.json` 너비를 사용해 저장/로딩부터 분리해 진행한다. 이후 P3-06/P3-08, 독립 작업 P4-02.
  - 일반 줄/목록의 자식 접기와 실제 회사 키보드의 한글 IME·브라우저 키 우선순위는 후속 검증 항목이다. 서로 다른 종류의 중첩 목록을 내어쓸 때는 표시와 종류 보존을 위해 원위치 유지. P1-05 vendor는 P3-06 결정, P2-07/P3-09는 회사 PC에서 진행.

## 2026-11-24 · Codex · P3-02R (진행 중)
- 한 일: 공용 노트/메모 편집기의 keydown에 IME `keyCode === 229` 가드를 추가했다. 기존 변환기 변경 네 개는 작업 사본에 보존했다. FLOW 상태는 미완료.
- 바뀐 파일: web/js/note.js, docs/WORKLOG.md.
- 테스트: pytest 134 passed. Edge 합성 키보드 이벤트에서 `isComposing`, `keyCode: 229` 각각 단축키를 건너뛰고 정상 키는 접기를 실행한다. 실제 한글 IME는 회사 PC에서 확인한다.
- 다음에 할 것 / 막힌 것:
  - 현재 `mdconv.html`은 인라인 문자열의 리터럴 닫는 script 태그 때문에 멈춘다. Edge 임시 iframe에서 태그만 이스케이프해 실행한 결과 89/92 통과. 메타데이터를 강제로 제거하는 `rw` 시험에서 코드 펜스·미닫힌 펜스·HTML 주석 3건이 실패했다. 원본이 있는 읽기 전용 블록은 보존되므로, `rw`가 읽기 전용 블록의 원문까지 지우는 것이 실제 편집 경로를 올바르게 재현하는지 먼저 확인한다.
  - 작업 사본의 `loadInto`를 노트 초기 열기와 `setMd`에 연결하고, Tab/Shift+Tab · Ctrl+. · 표시 순환 · Alt+↑↓ 및 체크리스트 상호작용을 검증한다. 이후 P3-03/P3-06과 P3-08. P4-02는 편집기와 독립적으로 진행 가능.
  - P1-05 샘플 시드 완료, vendor 결정은 P3-06에 남음. P2-07/P3-09는 회사 PC에서 진행.

## 2026-11-24 · Codex · P4-01
- 한 일: 평가 테이블의 평가 간 참조 무결성, 템플릿 스냅샷의 키 안정성, 단계 변경과 이력의 원자성을 검토하고 D-30에 기록했다. 합성 5,000칸 시험으로 P4-04 초기 방식은 고정 폭 네이티브 표로 결정.
- 바뀐 파일: docs/DECISIONS.md, web/test/eval_board_benchmark.html, project_flow.html, docs/WORKLOG.md.
- 테스트: pytest 134 passed. Edge headless 1024/1280px 각 10회, 전체 48–167ms·250칸 갱신 16–20ms. 회사 PC와 실제 앱 현황판은 P4-04에서 확인.
- 다음에 할 것 / 막힌 것:
  - 최우선 P3-02R. 기존 변경 네 개는 그대로 두었다. `run_mdblocks.mjs` 27개 통과. Edge에서 `mdconv.html`의 상태가 `running…`에 멈춤. 인라인 JS의 공격성 테스트 문자열에 리터럴 닫는 script 태그가 있어 HTML 파서가 테스트 스크립트를 일찍 닫는다. 문자열을 이스케이프한 뒤 왕복 시험부터 실행할 것.
  - `note.js` 초기 열기와 외부 본문 새로고침이 여전히 `mdToHtml`을 직접 호출한다. P3-02R 작업 사본의 `loadInto`(원본 블록 서명 초기화)를 양쪽에 연결하고, D-20/D-21 키 동작·`keyCode === 229`를 검증할 것. 이후 P3-03/P3-06 및 편집기 연계 P3-08.
  - P4의 다음은 P4-02. D-30에 따라 마이그레이션·템플릿 API와 참조 무결성을 검증한다. P1-05는 샘플 시드 테스트를 통과했으며 vendor 여부는 P3-06 의존성 결정 필요. P2-07/P3-09 및 실제 IME 조합은 회사 PC가 필요하다.

## 2026-11-24 · Codex · P3-05
- 한 일: 노트와 이슈 메모에 공용 제목 더블클릭 접기·펼치기를 연결했다. 왼쪽 화살표와 기존 설정 저장 경로를 재사용한다.
- 바뀐 파일: web/js/note.js, project_flow.html, docs/WORKLOG.md.
- 테스트: pytest 134 passed. Windows Edge에서 제목 텍스트·굵은 제목 더블클릭, 왼쪽 화살표 단일·연속 클릭, 하위 블록 없는 제목, 새로고침 복원, 본문 불변을 임시 vault/DB로 확인.
- 다음에 할 것 / 막힌 것: P3-02R 변환기 미커밋 작업을 보존. 변환기와 공용 편집기의 통합이 끝난 뒤 P3-03/P3-06 및 편집기와 맞닿는 P3-08을 진행.

## 2026-11-24 · Codex · P0-05
- 한 일: 최초 커밋 `cf23e32`와 프로젝트의 `.venv`(Python 3.12.9, 3.11+ 조건 충족)를 확인하고 완료 표시.
- 바뀐 파일: project_flow.html, docs/WORKLOG.md.
- 테스트: pytest 134 passed.
- 다음에 할 것 / 막힌 것: P3-02R 변환기 작업 사본의 미커밋 변경을 보존하고, 독립 작업 P3-05의 제목 더블클릭 접기를 확인.

## 2026-11-24 · Claude Code(Opus) · P3-01 (재검토)
- 한 일: Final 디자인(DESIGN.md·prototype_final)과 P2B 편집기(lineeditor·note.js `mountEditor`·mdconv·D-29) 기준으로 D-20 재검토. **결론: 직접 만든 contenteditable + mdconv 유지**(라이브러리 교체로 해결되는 문제 없음, 오프라인·무의존 유지). 단 변환기가 블록 수준에서 원문을 바꾸는 결함 3개 확인 → D-20에 재검토 메모·후속 제약 8개 기록, 보강 작업 P3-02R 추가. 코드 변경 없음.
- 증거: `web/test/mdconv.html` 12/12 PASS, `run_memo.mjs`·`run_lineeditor.mjs` PASS. 브라우저 추가 왕복: 한글 서식·`[!]`·` → 할일 #12`·표·`[[링크]]`·인용·`####` 원문 보존 / 중첩 목록 평탄화, `- [*]`→`- [\*]`, 코드 펜스 이스케이프는 원문 변경(제목 한 단어 편집만으로 파일 전체에 반영). note.js는 Tab 차단·표시 순환 없음·IME `keyCode 229` 가드 없음.
- 바뀐 파일: docs/DECISIONS.md(D-20 재검토), project_flow.html(P3-01 메모, P3-02R 추가), docs/WORKLOG.md.
- 테스트: pytest 134 passed.
- 다음에 할 것 / 막힌 것:
  - P3-02R(변환기 무손실화 + 노트 편집기 줄 동작 정합)을 P3-03/P3-06보다 먼저. 그 전에는 LLM이 쓴 코드 펜스·중첩 목록이 있는 페이지를 앱에서 편집하면 형식이 바뀜.
  - P3-05 제목 접기는 D-29에서 이미 구현됨 — 확인 후 완료 처리만. P3-06 Tabulator는 vendor 안 되어 있음(자체 구현 우선 검토).
  - 실제 한글 IME 조합 중 단축키 충돌은 회사 Edge에서 확인(점검표 6장).

## 2026-11-24 · Claude Code(Sonnet) · P2B-06
- 한 일: **통합 검증**. 자동 시나리오 `tests/test_integration_e2e.py`(입력 줄→승격→분류 변경·자유 배치 이동·복사→페이지 확장(두 번째는 기존 페이지)→메모·이미지→앱 재시작 두 번→전부 유지), 001 DB(기존 데이터)에 마이그레이션 전부 적용 호환, `web/`(디자인·테스트 페이지 제외)에 외부 URL·`@import`·프로토콜 상대 링크 없음, `index.html`은 로컬 자산만, `run.bat` 127.0.0.1 전용. **브라우저 점검**(격리 DB·vault, 1024·1280px × 다크·라이트 × 컴팩트·기본·여유 × 오늘/할일/주간/구조/분류 관리): 가로 넘침 없음, 버튼·입력 이름 누락 없음, Tab 포커스 링 표시, 구조 모달 Esc 닫힘+열기 버튼으로 포커스 복귀·`aria-labelledby`. **수정**: 라이트 테마 보조 글자색(`--dim` 3.2~3.8:1→#5f6b82)·노랑(`--yellow` 4.05:1→#8a5800)을 4.5:1 이상으로, 할일 제목 Shift+Enter=상세(키보드만으로 상세를 열 수 없던 문제, 제목 `role=button`), **위치 규칙 탭 저장 안 한 변경 경고**(`leaveguard.js`: 화면 이동 확인 창·"취소"면 이전 주소 복원, 새로고침·닫기는 beforeunload), **이슈 삭제 시 `.issue-files/<id>`를 `.trash/`로 이동**(id 재사용 시 이전 이미지 상속 방지). 회사 PC 점검표 `docs/COMPANY_PC_CHECKLIST.md` 작성.
- 바뀐 파일: tests/test_integration_e2e.py(신규), web/(js/leaveguard.js 신규, main.js, rules.js, taskrow.js, todos.js, css/theme.css), app/(vault.py, routers/tasks.py), docs/(COMPANY_PC_CHECKLIST.md 신규, WORKLOG), project_flow.html.
- 테스트: pytest 134 passed(신규 6). 브라우저에서 규칙 초안→이동 시 확인 창·Esc로 복귀·"저장하지 않고 이동" 동작, Shift+Enter 상세 열림 확인. 대비는 스크립트로 계산(글자 대 배경 4.5:1 / 큰 글자 3:1, 수정 후 라이트·다크 전 화면 위반 0).
- 다음에 할 것 / 막힌 것:
  - **회사에서만 확인 가능**: 실제 Edge/웨일 단축키 가로채기·클립보드 붙여넣기·마우스 끌기·IME 조합·배율 125%·백신/프록시·오프라인 `pip install` (점검표 6장).
  - 이미지 삽입의 Ctrl+Z 한 번 되돌리기는 미해결(DOM 직접 삽입, 범위 밖으로 남김). 두 화면 동시 편집 충돌 감지, 이슈 삭제 시 페이지 고아(`task_id`만 남음), 규칙 순서 끌기, 자유 배치 이동 되돌리기, 이슈 제목 변경 시 페이지 제목 미갱신은 그대로.
  - 일지 줄 편집기의 작은 클릭 대상(체크 17px·접기 16px)은 밀도 설계상 유지. 스크린리더 실사용 확인 안 함. 미리보기 캡처가 모달을 크롭해 모달 확인은 DOM 상태(modal·focus)로 함.
  - 다음 flow 작업: P2-07(회사 PC 1주일 실사용, 사람이 직접)과 이후 P3/P4.

## 2026-11-24 · Claude Code(Sonnet) · P2B-10
- 한 일: **메모 = 페이지 본문 (D-29)** — 페이지가 있는 이슈는 `index.md`가 유일한 원본, `tasks.note`는 거울(`app/memo.py`: 읽기 `GET /api/todos/{id}`·쓰기 `PATCH note`·`PUT /api/pages`가 서로 맞춤, 앱 밖 파일 수정은 다음 읽기에서 반영). **기존 어긋난 메모/본문**은 서버 시작 시·첫 읽기·쓰기 직전에 한 번 병합(한쪽 비었거나 포함이면 그대로, 다르면 `## 통합 전 이슈 메모`로 이어 붙이고 원문은 `_page.json.memo_before_merge`; `memo_unified` 표시), 상세 패널을 열 때 토스트로 알림. **편집기 공용화**: `note.js`를 `mountEditor`(페이지·상세 메모 겸용)로 분리 — 상세 패널의 textarea를 같은 위지윅으로 교체(포커스 때만 서식 툴바가 펼쳐짐, 저장 상태·재시도 토스트, 열려 있는 두 화면은 한쪽 저장 후 다른 쪽이 바쁘지 않으면 자동 갱신). **이미지**: 붙여넣기/끌어놓기 → 자기 블록으로 삽입, 호버·클릭·키보드 선택 시 크기 바(자동·소형·480·720·원본 칩 + px 입력 + 원본 해상도 + 모서리 끌기 핸들), 저장은 `![](files/x.png){size=small|orig}` / `{width=480}`(자동은 접미사 없음, 본문 폭 초과 시 본문 폭으로 제한). 페이지 없는 이슈의 이미지는 `vault/.issue-files/<id>/`, 페이지가 생기면 `files/`로 이동(참조 불변). **접힘**: 제목 아래 섹션을 화살표·"모두 접기"·Ctrl+Shift+[ / ]로 접고, 상태는 `settings.memo_folds`(`t:<이슈id>`; 이슈 메모와 이슈 페이지가 같은 범위)에만 저장 — 파일·`_page.json`은 안 건드림. 이슈 복사 시 이미지도 복사.
- 바뀐 파일: app/(memo.py 신규, vault.py, placement.py, main.py, routers/tasks·task_pages·pages·structure·settings.py), web/(js/memocore.js·foldstore.js 신규, note.js 재작성, mdconv.js, inspector.js, api.js, css/note.css·screens.css), web/test/(run_memo.mjs 신규, mdconv.html), tests/(test_memo_unify.py 신규, test_lineeditor_js.py, test_issue_pages.py 기대값 1줄: 메모=본문), docs/(SPEC, DECISIONS D-29), project_flow.html.
- 테스트: pytest 128 passed(신규 17: 메모↔본문 양방향·삭제·거울 검색, 외부 파일 수정 우선, 어긋난 쌍 병합·재병합 없음·백업, 페이지 열기/PATCH 시 선병합, 시작 시 일괄 병합, 이미지 업로드·페이지 생성 후 이동·URL 유지·재시작 후 열기·복사본 이미지, 접힘은 설정에만 저장, node 순수 케이스 7개). `web/test/mdconv.html` 12/12 PASS(이미지 폭 왕복 포함). 브라우저(격리 DB·vault, 1024px, 다크·라이트, 콘솔 오류 없음)에서 이미지 크기 바 클릭→저장, 붙여넣기(합성 ClipboardEvent), 제목 접기→새로고침 후 유지, 상세 패널 입력↔페이지 편집기 양방향 갱신 확인.
- 다음에 할 것 / 막힌 것:
  - 이미지 모서리 끌기·실제 클립보드 붙여넣기·실제 마우스 호버 경로는 합성 이벤트/클릭으로만 확인(Edge에서 사람이 한 번 시험). 이미지 삽입은 DOM 직접 삽입이라 Ctrl+Z로 한 번에 안 되돌려질 수 있음.
  - 두 화면이 동시에 열려 있을 때 같은 순간 양쪽에서 타이핑하면 마지막 저장이 이김(충돌 감지 없음). 옛 평문 메모는 마크다운으로 읽히므로 `*`·`#`로 시작하는 줄이 서식으로 바뀔 수 있음(저장 시 정규화).
  - 페이지를 휴지통으로 보내면 이미지는 휴지통 폴더에 남고 메모 글만 이슈에 남음. 이슈 삭제 시 `.issue-files/<id>`는 남음(정리 기능 없음). 접힘 키는 제목 글자가 바뀌면 풀림.
  - 미리보기 캡처가 창을 크롭해 화면 이동 트릭으로 확인함. 1280px·밀도 변경은 확인 못 함. 일지 줄 편집기의 줄 접기(별개 기능)는 건드리지 않음.

## 2026-11-24 · Claude Code(Sonnet) · P2B-09
- 한 일: **선택적 이슈 페이지** — 이슈 추가는 레코드만, "페이지로 확장"은 같은 이슈 ID에 페이지 하나(`_page.json.task_id`)를 한 번만 연결(두 번째는 기존 페이지 열기, 메모·일지 연결 유지, 어긋난 `page_path`는 task_id로 복구). "할일 페이지 추가"(Alt+N/Ctrl+N, 할일 화면 버튼)는 이슈+페이지 동시 생성. **조건부 배치** — 첫 일치 AND 규칙 → 기본 위치(일지 아래/유형별/할일 폴더), 생성 전 경로 미리보기(새 폴더 표시)와 덮어쓰기(일지 아래·폴더 지정·직접 경로). 분류를 바꿔도 자동 이동 없음, 명시적 "위치 변경"만 이동. 실패 시 롤백(자동 폴더·페이지 제거, 이동은 원위치+meta 복원, 동시 생성은 이슈도 제거). **UI**: 페이지 시트(`pagedialog.js`), 구조 › 페이지 위치 규칙 탭(`rules.js`: 조건 칩·값 칩·변수 칩·순서·초안 미리계산·저장/되돌리기), 이슈 상세 '페이지' 행, 트리의 `#id`·`자동` 표시. D-28.
- 바뀐 파일: app/(placement.py·routers/task_pages.py 신규, vault.py, routers/pages.py·task_fields.py, main.py), web/(js/pagedialog.js·rules.js 신규, inspector·todos·main·structure·tree·api.js, css/structure.css), tests/test_issue_pages.py(신규), docs/(SPEC, DECISIONS D-28), project_flow.html.
- 테스트: pytest 110 passed(신규 20: 단독 이슈=페이지 없음, AND·첫 일치·계층 값·변수, 기본 위치·일지 월 페이지, 미리보기 무쓰기·덮어쓰기·잘못된 경로 400, 이름 정리·중복 `(2)`, 분류 변경 시 불이동·명시적 이동·맨 끝 순서, 트리 이동·휴지통과 링크, 어긋난 캐시 복구, 링크/쓰기 실패 롤백 후 재시도, 동시 생성 원자성, 이동 실패 복원, 개요·초안). 브라우저(격리 DB·vault, 800x600, 다크·라이트, 콘솔 오류 없음)에서 확장·동시 생성·폴더 지정 시트·위치 변경·규칙 편집(오류 안내·저장)·트리 표시 확인.
- 다음에 할 것 / 막힌 것:
  - 페이지 본문은 만들 때 메모를 복사할 뿐 이후 독립(상세 메모 ≠ 페이지 편집기). 통합은 P2B-10. 이슈 제목을 바꿔도 페이지 제목·폴더명은 안 바뀜. 이슈 삭제 시 페이지는 남음(task_id만 고아).
  - 규칙 순서는 ↑↓ 버튼만(끌기 없음), 저장 전 다른 화면으로 가면 초안이 사라짐(경고 없음). 트리에서 끌어 놓은 페이지의 '위치 고정'은 없음(수동 이동은 그냥 이동되고 규칙은 새 이슈에만 적용).
  - `{에픽위치}`는 에픽 이름과 같은 제목의 페이지를 찾는 `[가정]`. 같은 이름 페이지가 여럿이면 트리 순서상 첫 번째.
  - 미리보기 브라우저 캡처가 모달을 크롭해 `showModal`을 비모달로 바꿔 확인함(실제 모달 포커스 트랩·Esc는 Edge에서 사람이 확인). 1024/1280px·실제 마우스 클릭 경로는 일부만 확인(JS 클릭 병행).

## 2026-11-24 · Claude Code(Sonnet) · P2B-08
- 한 일: **컴팩트 구조 작업표** — 한 행에 계층 이름·상태/완료 수·제품·요청자·납기, 그룹 완료 수 = 고유 이슈 완료/전체(진행 막대 포함), 모두 펼치기·접기와 그룹별 접기, 행 선택·방향키·F2 제목 수정·더블클릭 상세, 좁은 폭에서 제품 열 자동 숨김(컨테이너 쿼리). **분류 기준**: 계층 칩 끌기·Alt+←/→로 단계 순서 변경(전체 관점이 바뀜, 되돌리기), 이슈를 그룹에 놓거나 '이동…' 창(버튼 목록)으로 옮기면 그 그룹의 분류 값이 바뀜(되돌리기). **자유 배치**(분류 기준/자유 배치 토글 칩): 그룹을 하위와 함께 끌어 이동(가운데=하위, 위쪽 가장자리=앞), Alt+↑↓←→ 키보드 이동, 순환은 드롭 불가 표시+서버 400, '그룹 추가'. 위치는 마이그레이션 005 테이블(`structure_nodes/items`)에만 저장, vault 페이지 트리와 분리. **복사**: 이슈/에픽(다른 유형 가지의 같은 에픽 이슈 포함)/자유 배치 그룹(선택 하위 트리만)을 새 ID로, 원본과 독립. D-27.
- 바뀐 파일: migrations/005_structure_free.sql, app/repositories/(structure_free.py, structure_copy.py), app/routers/structure.py, web/(index.html 아이콘, css/structure.css, js/structure·structmodel·structmove·api.js), tests/(test_structure_layout.py 신규, test_db·test_task_fields 마이그레이션 목록), docs/(SPEC, DECISIONS D-27), project_flow.html.
- 테스트: pytest 90 passed(신규 11: 시드·vault 분리, 이슈 이동 값 변경·ID 유지, 그룹 이동, 순환 거부·무변경, 순서, 그룹 추가, 이슈 복사 독립성·새 ID, 에픽 복사 범위, 유형 그룹 복사 검증, 자유 그룹 복사 하위 트리, ID 안정). 브라우저(격리 DB, 1024px, 다크·라이트, 콘솔 오류 없음)에서 접기/펼치기, 계층 칩 순서 변경, 이슈 그룹 이동+토스트, 에픽 복사(5개 이슈), 자유 배치 전환·그룹 이동·순환 거부 표시·Alt 키 이동·그룹 복사·이동 창·그룹 추가·제목 수정·이슈 복사 확인.
- 다음에 할 것 / 막힌 것:
  - 실제 마우스 드래그는 합성 DragEvent로만 확인(Edge에서 사람이 한 번 시험 필요). 1280px·컴팩트/여유 밀도 눈 확인 못 함(미리보기 창 캡처가 크롭됨).
  - 자유 배치 이동은 되돌리기 없음(분류 기준 이동·계층 순서만 있음). 그룹 이름 바꾸기·삭제, 자유 배치 그룹 위치 규칙은 범위 밖. 분류 기준의 '이동…'은 이미 있는 그룹만 목적지(빈 선택지 그룹은 안 보임).
  - 새 이슈가 자유 배치에서는 최상위 끝에 놓임(복사본은 원본 옆). 최상위로 옮기면 분류 값은 그대로(변경 없음). 복사 이름은 자동("· 복사본")이며 분류 관리에서 바꿈.
  - 사람(person) 분류와 미분류 그룹은 복사 불가(안내 표시). 복사 중 새 선택지 생성 후 실패하면 선택지가 남을 수 있음(드묾).

## 2026-11-24 · Claude Code(Sonnet) · P2B-07
- 한 일: **구조 화면 `#/structure`**(사이드바 '구조') — 계층 바(모양+이름 칩, 에픽 › 유형 › 이슈), 분류별 묶음 읽기 보기(접기·완료율), 규칙이 깨지면 자유 배치 + 사유 안내. **계층 편집 창**(네이티브 dialog): 분류 기준/자유 배치 칩, 끌기·↑↓·Alt+↑↓ 순서 변경, 기존 분류 추가, 새 분류 만들기, 모양 6종×색 6종 선택(모양·이름 병기), '보기에서 제외', 적용(원자적 PUT)/취소(서버 호출 없음). **분류 관리 `#/structure/classes`**: 영향 이슈 수·선택지별 건수·위치 규칙 참조, 이름 바꾸기, 선택지 추가/삭제(비우기·옮기기), 구조 보기에서만 제외, 보관·복원, 값까지 완전 삭제(확인 창, 규칙 참조·기본 항목은 차단). 서버: 마이그레이션 004(epic·type 시드), `app/repositories/structure.py`·`routers/structure.py`, 설정은 `settings.structure_view`(재시작 후 복원). D-26.
- 바뀐 파일: migrations/004, app/(repositories/structure.py, routers/structure.py, main.py), web/(index.html, css/structure.css·theme.css, js/structure·leveldialog·classes·sheet·levels·api·main·shell.js), tests/(test_structure.py 신규, test_db·test_task_fields 기대값), docs/(SPEC, DECISIONS D-26), project_flow.html.
- 테스트: pytest 79 passed(신규 6: 초기 보기, 적용·복원·새 분류, 잘못된 적용 무변경, 제외 vs 보관→자유 모드, 영향·규칙 참조, 자유 모드 저장). 브라우저(격리 DB, 다크·라이트, 콘솔 오류 없음)에서 추가·순서(버튼·Alt 키·드래그 이벤트)·새 분류·모양/색·취소(서버 불변)·적용, 선택지 옮기며 삭제, 보관 확인 → 자유 배치 전환 확인.
- 다음에 할 것 / 막힌 것:
  - 미리보기 브라우저가 모달 dialog를 스크린샷에서 확대·잘라 보여, 스크린샷은 showModal을 비모달로 대체해 찍음. 실제 모달 동작(Esc·배경 클릭·포커스 복귀)과 실제 마우스 드래그는 Edge에서 사람이 확인 필요. 1280px 확인 안 함(1024px만).
  - 구조 화면은 읽기 보기만(그룹 이동·재정렬·복사·자유 배치 편집·전체 접기 버튼은 P2B-08). 자유 배치의 부모·순서 저장은 아직 없음(모드와 사유만 저장).
  - 새 분류는 선택지 없이 생성되므로 이슈에 값을 주려면 분류 관리에서 선택지를 먼저 추가해야 함(빠른 추가·상세 패널은 선택지가 있어야 칩이 뜸). 계층에 `person` 분류(요청자 등)를 쓰는 경우 그룹명은 입력된 이름 그대로.
  - 분류 순서 변경(`PUT /fields/order`)·필터/행 노출 토글·위치 규칙 편집 화면은 범위 밖.

## 2026-11-24 · Claude Code(Sonnet) · P2B-05
- 한 일: **간헐 500 수정** — 원인은 SQLite 잠김이 아니라 FastAPI가 `yield` 의존성의 연결을 생성/종료 스레드가 다르게 처리해 `sqlite3.ProgrammingError`(스레드 검사)가 나던 것. `db.connect`에 `check_same_thread=False` + `busy_timeout` 추가, 재현 테스트 2개. **서버**: 마이그레이션 003(`tasks.mark`), 일지 줄↔할일 양방향 동기화(`app/journal_links.py`: 제목·완료·★!·계획일 이동·하위 줄 동반 이동·복제 줄 연결 해제·승격 중복 방지·같은 제목 재사용), 할일 목록 필터(`ids`·`planned_from/to`·`due_from/to`·`unplanned`·`marked`·`open_only`), 오늘 API 확장. **화면**: 오늘(납기 임박/★!/오늘 일지 탭), 주간 신규(`#/week[/날짜]`, 이전·이번·다음 주, 주말 토글, 계획/납기/날짜 없음 탭, 확대), 월간(트레이·드롭·주 헤더·주말/납기/단축키 칩), 할일(빠른 추가 상세 칩 + 마지막 선택 기본값·끄기·비우기, `@사람 ~날짜 ! 필드:값` 입력, 칩 필터, 행 한 번 클릭 이름 변경·더블클릭 상세), 우측 상세 패널(상태·우선순위·표시·계획일·납기·요청자·사용자 정의 칩, 메모 자동 저장, 삭제 확인), 토스트(되돌리기·다시 시도), 오류·빈·로딩 상태. 줄 편집기에 이슈 칩(#id·납기·요청자)·이동 손잡이·더블클릭=상세 추가. 공통 `hub.js`가 한 화면의 편집기·목록을 같은 응답으로 갱신.
- 바뀐 파일: app/(db.py, journal.py, journal_links.py, repositories/tasks.py, routers/tasks·journal·dashboard.py), migrations/003_task_mark.sql, web/(index.html, css/screens.css·style.css, js/hub·ui·toast·dayeditor·taskrow·inspector·quickadd·week·today·todos·journal·lineeditor·main·api.js), tests/(test_journal_links.py, test_db.py 외 기대값 갱신), docs/(SPEC, DECISIONS D-25), project_flow.html.
- 테스트: pytest 73 passed(신규 12: 동기화 10 + 연결 스레드 2). 브라우저(1024px, 격리된 임시 DB·vault 서버)에서 오늘·주간·월간·할일 확인: 체크/제목/메모/상태 변경이 일지 줄·목록에 즉시 반영, 일지 줄 타이핑 → 할일 제목 갱신, 주간 드롭·되돌리기, 월간 트레이 드롭, 승격, 빠른 추가 기본값 유지(새로고침 후에도), 오류 상태·재시도, 다크·라이트, 콘솔 오류 없음.
- 다음에 할 것 / 막힌 것:
  - 1280px 레이아웃(트레이·주간 목록이 오른쪽 열)은 미리보기 창이 1024px라 눈으로 확인하지 못함(CSS 미디어쿼리 1100px 기준). 회사 PC Edge에서 확인 필요.
  - 실제 마우스 드래그(HTML5 DnD)는 합성 이벤트로만 검증. 손잡이(⠿)·행 드래그는 사람이 한 번 시험.
  - 되돌리기는 줄을 원래 날짜의 **끝**에 붙임(원래 위치 복원 아님, D-25). 호버 메모 미리보기·단축키 J/K/X·검색 팔레트·상세 메모의 서식 편집(P2B-10)은 범위 밖.
  - 월간 이전/다음 달 이동 시 비어 있는 월 페이지가 vault에 생성됨(기존 동작). 주간이 달 경계를 넘을 때도 다음 달 페이지를 만든다.
  - 일지 줄 편집기의 ★(`[*]`)·`[!]` 줄은 이제 승격 가능. 하위 불렛→하위 할일(parent_task_id) 연결은 아직 안 함.

## 2026-11-24 · Claude Code(Sonnet) · P2B-04
- 한 일: 워크스페이스 셸을 Final 시안에 맞춤. `theme.css`에 다크/라이트 토큰(D-23)·밀도 3단계·셸 레이아웃, 모든 화면 색을 토큰으로 교체(하드코딩 제거, 기존 변수는 별칭 유지). `boot.js`가 첫 페인트 전에 테마·밀도 적용(깜박임 없음), `shell.js`가 시스템/라이트/다크 + 컴팩트/기본/여유 버튼 토글(D-12), 사이드바 접기(`[`), 브레드크럼, 저장 상태 표시. 설정은 `settings.theme`/`density`에 저장(+localStorage 캐시). 사이드바 트리는 여섯 최상위(일지/MI 공정업무/연구 개발/성과/업무 매뉴얼/스터디)를 항상 표시(없으면 흐린 줄, 클릭 시 생성), 인라인 SVG 아이콘(`index.html` 스프라이트, 외부 자산 없음), 화살표·Home/End 키 이동(roving tabindex), 드래그로 하위 이동·형제 순서 변경(PATCH). 포커스 링, 1024/1280px 확인.
- 바뀐 파일: web/index.html, web/css/(theme.css 신규, style.css, lineeditor.css, note.css), web/js/(boot.js·icons.js·shell.js 신규, tree.js, main.js, api.js), app/routers/settings.py, app/main.py(정적 파일 no-cache), tests/test_settings.py, docs/SPEC.md, project_flow.html.
- 테스트: pytest 61 passed. 브라우저 미리보기에서 1024·1280px, 다크·라이트, 컴팩트·여유, 사이드바 접기, 트리 드래그(자식 이동·순서 변경)·키보드 이동, 콘솔 오류 없음 확인(이동 후 원상 복구).
- 다음에 할 것 / 막힌 것:
  - 오늘·할일 외 바로가기(주간·월간·구조·평가 현황판)와 검색 팔레트(`/`, Ctrl+K), 단축키 켬/끔 설정은 해당 작업(P2B-05 이후)에서.
  - 트리의 '자동 폴더'·할일 페이지 노드·위치 고정 표시는 P2B-07/08 범위. 고스트(미생성) 루트는 사용자가 클릭해 직접 만든다.
  - 일지 월간 표는 좁은 폭에서 가로 스크롤(기존 동작, 미개선). 사이드바는 900px 미만에서 자동 접힘 없음(수동 토글만).
  - 동시에 여러 요청(설정 저장 + 할일 조회)을 보내면 드물게 `/api/todos`가 500(SQLite 잠김 추정)을 낸 적이 있음 — 재현 조건 확인 필요(WAL/busy_timeout 점검).
  - 실제 Edge·웨일에서의 `[` 키 및 시스템 테마 전환 연동은 미확인(미리보기 브라우저만).

## 2026-11-24 · Claude Code(Sonnet) · P2B-03
- 한 일: 사용자 정의 필드 저장·API. `002_task_fields.sql`: `task_fields` 테이블 + `tasks.props`(JSON) 추가, 기본 항목 4개(우선순위·요청자·납기·하기로 한 날) 시드, 기존 값을 props로 복사. 기존 4개 컬럼은 props와 함께 쓰는 미러로 유지(기존 쿼리·필터·일지·대시보드 무변경). `app/repositories/task_fields.py`(정의 CRUD, 선택지 추가·삭제·옮기기·계층, 보관/purge 삭제, 규칙 검증·참조 검사)와 `app/routers/task_fields.py`. 할일 API에 `props`·`?field_<key>=` 필터 추가.
- 바뀐 파일: migrations/002_task_fields.sql, app/repositories/task_fields.py, app/repositories/tasks.py, app/routers/task_fields.py, app/routers/tasks.py, app/main.py, tests/test_task_fields.py, tests/test_db.py, docs/SPEC.md, project_flow.html. UI는 건드리지 않음.
- 테스트: pytest 58 passed (구버전 DB 마이그레이션, 미러 동기화, 값 검증, 필터, 선택지 삭제·이동, 보관/purge, 규칙 참조 보호 포함).
- 다음에 할 것 / 막힌 것:
  - 항목 관리 UI(보관·purge 확인 창, 선택지 옮기기 선택)와 필터 줄·행 메타의 자동 생성은 프론트 작업(P2B-04 이후)에서. 현재 프론트는 아직 고정 우선순위·요청자 UI.
  - `tasks.has_page`·`page_pin`, 위치 규칙의 실제 적용(페이지 이동)은 미구현 — 규칙은 저장·검증만 한다. 선택지 이름 변경은 value 유지라 규칙에 영향 없음.
  - `GET /api/todos`의 `requesters` 제안은 requester 컬럼 기준(보관/삭제 시 비워짐). 일반 person 항목 제안 API는 필요 시 추가.
  - `text:값` 토큰 매핑(승격 시 `키:값`)은 journal 승격 작업에서 이 API를 사용.

## 2026-11-24 · Claude Code(Sonnet) · P2B-02
- 한 일: 공통 줄 편집기(`web/js/lineeditor.js`, 순수 로직 `lineeditor-core.js`, `web/css/lineeditor.css`)를 만들어 오늘 일지와 월간 일지 칸에 연결. 한 번 클릭 편집(클릭한 위치에 커서), 더블클릭 오른쪽 확대 시트, 형광펜(`<mark>`)·별표(`[*]`), 체크 아이콘 클릭 완료 전환, 하위 줄 접기(보기 상태, 파일엔 안 씀), D-21 불렛·Tab/Shift+Tab(윗줄+1 제한)·Ctrl+1 순환·Enter 이어받기/빈 불렛 해제·Backspace 단계 해제·Alt+↑↓ 블록 이동·Ctrl+Enter 완료. 단축키 켬/끔 토글(Tab/Enter는 항상), 브라우저 예약 키 대안(Alt+1, Ctrl+Alt+1, Alt+Shift+H/S)과 도움말의 '키 확인' 패널. 한글 IME 조합 중에는 키 처리를 건너뜀. 변경은 execCommand로 적용해 Ctrl+Z 유지.
- 바뀐 파일: web/js/lineeditor.js, lineeditor-core.js, today.js, journal.js, web/css/lineeditor.css, web/index.html, web/test/(lineeditor_cases.js, run_lineeditor.mjs, lineeditor.html), tests/test_lineeditor_js.py, docs/DECISIONS.md, project_flow.html. API·스키마 변경 없음.
- 테스트: pytest 45 passed (node 줄 편집 케이스 25개 포함). 브라우저 미리보기에서 실제 키 입력으로 오늘·월간 칸 편집, Tab, Ctrl+1/Alt+1 순환, 형광펜, Alt+↑ 이동, 체크 클릭, 접기, 더블클릭 시트·Esc 반영·저장 확인.
- 다음에 할 것 / 막힌 것:
  - 주간·메모 화면은 아직 앱에 없음(P2B-05 주간, 할일 메모/상세는 이후). 모듈은 `mountLineEditor(host, opts)`로 그대로 재사용 가능.
  - 실제 Edge/Chrome/웨일 일반 탭에서 Ctrl+1이 탭 전환으로 가로채이는지는 미확인(미리보기 브라우저는 통과). 도움말 '키 확인'으로 사용자가 확인 후 DECISIONS에 기록.
  - 승격은 아직 `- [ ]`만 가능(`[*]`·`[!]` 승격, 하위 불렛→하위 할일은 백엔드 작업). 제목(#)·이미지 줄·취소선·날짜 입력 단축키는 미구현. 다크 테마 토큰은 P2B-04에서 연결(CSS 변수만 사용).
  - 편집 중 텍스트 영역은 마크다운 원문(`- [ ]`, `<mark>`)을 그대로 보여준다(WYSIWYG 아님).

## 2026-11-24 · Codex · P2B-01 최종 시안 반영
- 오늘·주간·월간의 v4 줄 편집기와 Astra 구조 표를 같은 이슈 데이터에 연결했다. 한 번 클릭으로 바로 수정하고 더블클릭으로 오른쪽 상세 또는 날짜 확대 창을 연다.
- 기준 파일은 web/design/prototype_final.html, docs/DESIGN.md, project_flow.html이다. P2B-01은 완료 상태이며 저장·API·vault 연결은 후속 단계다.
- Edge에서 주간 별표 줄의 월간 연결, 날짜 이동과 되돌리기, 제목 직접 수정과 확대, 구조 접기·복사·사용자 분류·자유 배치를 확인했다.

## 2026-11-24 · Codex · P2B-01 완료
- 한 일: 사용자 확정에 따라 Astra를 기준 시안으로 채택. 일반 이슈 생성과 기존 이슈의 페이지 확장을 분리했다. 전용 계층 편집 창에서 기본·사용자 정의 단계, 순서, 모양·색을 편집하고 적용하거나 취소한다.
- 바뀐 파일: web/design/prototype_astra.html, docs/DESIGN.md, docs/WORKLOG.md, project_flow.html.
- 테스트: pytest 44 passed. Headless Edge 상호작용 12개 통과(새 분류 적용·취소, 이슈 단독 생성과 동일 ID 페이지 확장 포함).
- 다음: P2B-02 공통 줄 편집기. 저장·마이그레이션·실제 vault 연동·테마·접근성 검증은 flow의 후속 구현 항목.

## 2026-11-24 · Codex · P2B-01 (Astra 구조 작업표)
- 한 일: Tempo Structure의 사용자 정의 계층과 스프레드시트형 보기를 참고해 독립 시안 제작. 계층 핸들 순서 변경, 임의 단계 추가, 전체 접기·펼치기, 자유 트리의 하위 그룹 이동, 이슈·에픽 복사와 그룹 완료 집계.
- 바뀐 파일: web/design/prototype_astra.html, docs/WORKLOG.md.
- 테스트: pytest 44 passed. Edge에서 전체 펼침·접힘, 유형을 에픽 위로 이동, 새 ID로 이슈 복사, 여러 유형에 걸친 에픽 복사, 세 번째 분류 추가, 하위 트리 이동, 순환 거부 확인.
- 다음: 실제 사용자가 구조 편집을 검토한 뒤 본 앱의 뷰 저장 형식 결정. 시안은 탭 메모리에서 작동.

## 2026-11-24 · Codex · P2B-01 (_solhigh 구조·일지·편집)
- 한 일: 구조 관리에서 분류와 선택지를 편집하고 할일을 그룹 간 이동. 페이지·폴더 트리 이동과 순서 변경, 조건부 노트 경로와 생성 전 미리보기, 그룹·날짜별 할일 페이지 생성. 일지·오늘·할일의 ID 연결과 완료/제목 반영. Tab/Shift+Tab, Ctrl+N·Alt+N, 본문 접기, 이미지 붙여넣기와 너비 제어.
- 바뀐 파일: web/design/prototype_solhigh.html, docs/DESIGN_solhigh.md, docs/SPEC.md, docs/WORKLOG.md.
- 테스트: pytest 44 passed. Headless Edge에서 합성 드래그·키·클립보드 이벤트로 필드 이동, 경로 규칙, 메모·이미지, 일지 연결 등 16개 확인. 실제 OS 예약 키와 시스템 클립보드는 별도.
- 범위: 오프라인 단일 HTML, 탭 메모리의 모의 페이지 트리. vault·DB 연동은 앱 적용 단계에서 진행.

## 2026-11-24 · Codex · P2B-01 (_solhigh 사용자 피드백)
- 한 일: 오늘 할일 행에 메모 미리보기, 메모 단축키·목록 연속 입력, 설정의 단축키 토글과 컴팩트 모드를 추가했다. 할일 상세 입력에서 납기·요청자·제품·유형·에픽·태그를 고르고 다음 입력에서 재사용한다. 할일과 연결된 페이지의 메모를 상세 패널과 공유한다.
- 바뀐 파일: web/design/prototype_solhigh.html, docs/DESIGN_solhigh.md, docs/WORKLOG.md
- 테스트: pytest 44 passed. 브라우저에서 제품 B·이슈·내일 선택 후 다음 입력의 기본값, Ctrl+. 불릿, 단축키 끄기, 할일에서 페이지 생성 및 메모 연결을 확인했다.
- 다음에 할 것: 실제 앱에 적용할 때 사용자 정의 필드와 페이지 연결의 저장 형식을 결정한다. 이 시안은 탭 메모리에서 동작한다.

## 2026-11-24 · Claude Code(Sonnet) · P3-04
- 한 일: 노트 편집기에 서식 툴바 추가 — 글자 크기 6단계 칩, 글자색 7, 형광펜 5 + 없음, 서식 지우기. 단축키 Ctrl+Alt+H(형광펜 켜고 끄기), Ctrl+Shift+. / ,(크기 한 단계 키우기·줄이기), Ctrl+Space(서식 지우기). 기존 Ctrl+B/I/U, Ctrl+-, Ctrl+Alt+0~3 유지. 저장은 프리셋 값만, 그 밖은 제거(mdconv.js, P3-02에서 구현)
- 바뀐 파일: web/js/note.js, web/css/note.css, project_flow.html
- 테스트: pytest 44 passed. 브라우저에서 크기·글자색+굵게·형광펜 적용 → 파일에 `<span style=…>`/`<mark>`/`**` 로 저장, 다시 열어도 유지, Ctrl+Shift+> 크기 단계 이동, Ctrl+Space 서식 지우기 확인(키 이벤트는 합성). 실제 마우스 드래그 선택·실제 키 입력은 사람이 확인 필요
- 다음에 할 것 / 막힌 것:
  - 글자색 기본(첫 칩)은 저장 시 생략됨(기본색과 같음)
  - 다음: P3-03(단·열 너비, L 크기 — 쪼개서), P3-05, P3-06 등

## 2026-11-24 · Claude Code(Sonnet) · P3-01 + P3-02
- 한 일: **P3-01** 편집기 결정 = 직접 만든 contenteditable + 마크다운 변환기(D-20, 외부 라이브러리 없음). **P3-02** note 페이지 열기·편집·자동 저장(0.7초 지연, 포커스 이탈·페이지 이동·pagehide 시 즉시 저장, 실패 시 다음 입력에서 재시도), 본문/제목1~3/목록/번호/체크/B·I·U·S 버튼, 단축키(Ctrl+Alt+0~3, Ctrl+-), 체크박스 클릭 토글, 이미지 붙여넣기·드래그 → `files/img-날짜.png` 저장 후 `![](files/…)`로 기록
- 바뀐 파일: web/js/mdconv.js·note.js·main.js, web/css/note.css, web/test/mdconv.html(신규), app/vault.py·routers/pages.py(이미지 업로드·조회), tests/test_note_files.py, docs/DECISIONS.md(D-20), docs/SPEC.md, project_flow.html. (일부 파일은 다른 세션 커밋 3cd0372에 함께 들어감)
- 테스트: pytest 44 passed(+이미지 업로드 4). 브라우저: web/test/mdconv.html 왕복 11/11 PASS, 실제 노트에서 입력·체크 토글·이미지 붙여넣기(합성 이벤트)→파일 저장 확인, 입력 직후 페이지 이동해도 저장됨
- 다음에 할 것 / 막힌 것:
  - 실제 키보드·마우스(드래그 선택, 실제 Ctrl+V 스크린샷)는 사람이 한 번 확인 필요
  - 이미지가 커서 위치(문단 끝)에 인라인으로 들어감 — 별도 줄로 넣는 개선 여지
  - **P3-04**: 서식 툴바(크기·글자색·형광펜·프리셋·Ctrl+Alt+H 등)만 얹으면 됨. 저장·읽기(변환기)는 이미 크기/색/형광펜을 처리하고 프리셋 밖 값은 제거. 프로토타입은 prototypes/p3-04_toolbar.html
  - 중첩 목록·링크·서식 붙여넣기는 미지원(D-20 한계)

## 2026-11-24 · Claude Code(Sonnet) · P2B-01 (설계, 승인 대기)
- 한 일: flow에 P2B(UI 리디자인) 단계 추가. 디자인 원칙·토큰·컴포넌트·화면 명세 `docs/DESIGN.md`, 오늘·할일·월간 일지 정적 프로토타입 `web/design/prototype.html`
- 바뀐 파일: project_flow.html, docs/DESIGN.md, web/design/prototype.html (app/·web/js 변경 없음)
- 테스트: pytest 44 passed (코드 변경 없음). 프로토타입은 브라우저로 3개 화면 확인
- 다음에 할 것 / 막힌 것: **사용자가 프로토타입 승인 → P2B-01 done 처리 → P2B-02 시작**. DESIGN.md 8장 열린 질문 3개 확정 필요. 작업 트리의 web/js/main.js 수정·web/test/는 이번 작업과 무관(손대지 않음)

## 2026-11-24 · Claude Code(Sonnet) · P2-04 + P2-05 + P2-06
- 한 일: 할일 화면(#/todos: 상태·우선순위·납기·요청자 토글 칩, 검색, 빠른 추가, 상태/우선순위 클릭 순환, 제목·납기·요청자 인라인 수정, 삭제, 단축키 N). 일지 자동 표시(설정 `journal_auto_show`, 칸 아래 납기 할일 읽기 전용, 켬/끔 칩) + 체크박스 줄 → 할일 승격(`POST /api/todos/from-line`, 줄에 `→ 할일 #id` 링크). '오늘' 화면(#/today: 오늘 일지, 오늘 하기로 한 일, 납기 임박 3일, 지남, 평가 자리만)
- 바뀐 파일: app/routers/settings.py·dashboard.py(신규), routers/journal.py·tasks.py, app/journal.py, app/main.py, web/js/todos.js·today.js(신규), main.js, journal.js, api.js, web/index.html, css/style.css, tests/test_p2_extras.py, docs/SPEC.md, project_flow.html
- 테스트: pytest 44 passed. 브라우저에서 #/todos·#/today·월간 일지 로드와 콘솔 오류 없음 확인. 승격 버튼 클릭·인라인 수정 클릭은 사람이 확인 필요
- 다음에 할 것 / 막힌 것:
  - **P2-07(회사 PC 시험 설치 + 1주일 실사용)은 직접 해야 함** → P2 완료 조건
  - 승격은 `- [ ]` 줄만, 한 번만 가능. 할일 완료 시 일지 줄 체크는 자동 반영 안 됨
  - 평가 진행 칸·밀린 단계 요약은 P4-08/P4에서 채움
  - app/repositories/tasks.py의 open_conn 미사용(정리 가능)

## 2026-11-24 · Claude Code(Sonnet) · P2-03
- 한 일: /api/todos CRUD + 필터(상태·우선순위 다중, 요청자, 납기 임박/지남, 하기로 한 날, 연결, 하위, 검색). 하위 할일 순환 방지. 검증 오류(422)도 {"error"} 형식으로 통일. 스키마 변경 없음(001의 tasks 사용)
- 바뀐 파일: app/repositories/tasks.py(+__init__), app/routers/tasks.py, app/main.py(라우터·오류 핸들러), tests/test_todos.py, docs/SPEC.md, project_flow.html
- 테스트: pytest 32 passed
- 다음에 할 것 / 막힌 것:
  - P2-04 화면은 `requesters` 목록으로 요청자 칩을 만들면 됨
  - eval_id는 평가 테이블(P4)이 생기기 전까지 FK 검증 없음
  - app/repositories/tasks.py의 open_conn은 미사용 (정리 가능)

## 2026-11-24 · Claude Code(Sonnet) · P3-07
- 한 일: html 페이지를 sandbox iframe(+CSP 주입)으로 표시, 외부 요청 감지 시 경고 배지, 페이지별 상태 API(`_state.json`) + iframe↔부모 postMessage 브리지
- 바뀐 파일: app/html_page.py, app/routers/html_pages.py, app/main.py(라우터 등록), web/js/htmlpage.js, api.js, main.js, css/style.css, tests/test_html_page.py, docs/SPEC.md, project_flow.html
- 테스트: pytest 29 passed. 브라우저 화면 확인은 안 함(사람이 HTML 페이지 하나 열어 배지·상태 저장 확인 필요)
- 다음에 할 것 / 막힌 것:
  - 상태 API는 id가 아닌 `?path=` 방식(기존 pages API와 동일)
  - 외부 요청 감지는 정규식 기반이라 동적으로 조립된 URL은 못 잡음(CSP가 실제 차단)
  - `_state.json`을 페이지 이동/삭제 시 함께 가는지(폴더째 이동이라 문제 없을 것) 확인 필요

## 2026-11-24 · Claude Code(Sonnet) · P3-04 (프로토타입만)
- 한 일: 서식 툴바 단독 프로토타입. 크기 6단계·굵게/기울임/밑줄/취소선·글자색 7·형광펜 5·서식 지우기 버튼, 단축키(Ctrl+B/I/U, Ctrl+-, Ctrl+Alt+H, Ctrl+Shift+./,, Ctrl+Space). 저장 형식(마크다운+허용 HTML) 실시간 표시, 저장→다시 열기 왕복 확인. 프리셋 밖 크기·색은 저장 시 제거
- 바뀐 파일: prototypes/p3-04_toolbar.html(신규, 앱과 무관한 단독 파일), docs/WORKLOG.md
- 테스트: pytest 36 passed. 브라우저에서 로드·저장 출력 확인, 버튼/단축키 실제 클릭은 사람이 확인 필요
- 다음에 할 것 / 막힌 것:
  - P3-04는 **done 처리 안 함**: 앱 연동은 P3-01(편집기 결정)·P3-02(노트 편집) 이후
  - 프로토타입은 execCommand 기반. P3-01에서 편집기를 고르면 툴바 UI·저장 규칙만 재사용

## 2026-11-24 · Claude Code(Sonnet) · P2-02b (편집)
- 한 일: 월 안의 칸 클릭 → textarea 편집, 입력 후 0.7초 뒤 자동 저장(PUT), 포커스를 잃으면 즉시 저장 후 보기로 복귀(Esc도 동일). 저장은 순서대로 한 줄로 실행, 상태 표시(저장 중/저장됨/실패). 내용을 비우면 서버가 섹션을 지움
- 바뀐 파일: web/js/journal.js, web/js/api.js, web/css/style.css, project_flow.html(P2-02 done)
- 테스트: pytest 25 passed. 브라우저에서 편집→저장→비우기 확인(API 응답으로 검증). 단 자동화 환경에서는 창 포커스가 없어 blur를 이벤트로 흉내 냈음 — 실제 클릭 이동은 사람이 한 번 확인 필요
- 다음에 할 것 / 막힌 것:
  - 서식 편집기(체크박스 클릭 토글 등)는 P3-01 결정 후. 지금은 `- [ ]` 텍스트를 직접 입력
  - 편집 중 월 이동 시 마지막 입력은 blur로 저장되지만 실패 표시는 못 볼 수 있음
  - 외부에서 파일을 고쳐도 화면은 다시 열기 전까지 갱신 안 됨

## 2026-11-24 · Claude Code(Sonnet) · P2-02 (보기 전용)
- 한 일: 월간 일지 그리드(열=주, 행=요일, 오늘 강조, 월 밖 날짜 흐리게, 주말 접기/펼치기 칩, 이전달/다음달/오늘). 체크박스 줄은 ☐/☑ 모양으로만 표시. journal 타입 페이지에서 자동으로 그리드 표시
- 바뀐 파일: web/js/journal.js(신규), web/js/api.js, web/js/main.js, web/css/style.css, project_flow.html, .claude/launch.json(미리보기용)
- 테스트: pytest 25 passed. 시드 데이터로 브라우저 확인(30칸, 오늘 강조, 주말 펼치면 42칸)
- 다음에 할 것 / 막힌 것:
  - **P2-02b 편집**: 칸 편집·자동 저장(PUT /api/journal/{yyyy-mm}/{dd}), 서식 편집기 여부 결정
  - 이전달/다음달 이동은 URL 해시를 바꾸지 않고 제자리 렌더링 (GET이 월 페이지를 자동 생성하므로 트리는 새로고침 전까지 안 갱신됨)
  - 서버 없이 돌리는 프론트 자동 테스트 없음

## 2026-11-24 · Claude Code(Sonnet) · P2-01
- 한 일: app/journal.py(## YYYY-MM-DD 파서·렌더러·set_day, 월 페이지 자동 생성), /api/journal/{yyyy-mm} GET, /{dd} PUT, Vault.exists와 create(folder_name) 추가. 시드의 일지 위치를 일지/2026/2026-11로 변경
- 바뀐 파일: app/journal.py, app/routers/journal.py, app/vault.py, app/main.py, scripts/seed_sample.py, tests/test_journal.py, docs/SPEC.md(4.2 확정 사항), project_flow.html
- 테스트: pytest 25 passed
- 다음에 할 것 / 막힌 것:
  - GET이 월 페이지를 자동 생성하는 부작용이 있음 (SPEC의 "월이 바뀌면 자동 생성" 구현). 미래 월을 조회해도 빈 페이지가 생김
  - 같은 날짜 섹션이 파일에 두 번 있으면 파서가 하나로 합침 (사람이 직접 고친 경우 대비)
  - /api/journal/{yyyy-mm}/auto (자동 표시)는 P2-05
  - P2-02 월간 일지 그리드 화면 (L 크기 — 보기/편집 두 세션으로 쪼개기 권장)

## 2026-11-24 · Claude Code(Sonnet) · P1-05 (일부)
- 한 일: scripts/seed_sample.py — 가짜 데이터 샘플 vault 시드(멱등). SPEC의 초기 트리(일지, MI 공정업무 등) 재현
- 바뀐 파일: scripts/seed_sample.py, scripts/__init__.py, tests/test_seed.py
- 테스트: pytest 17 passed
- 다음에 할 것 / 막힌 것:
  - **web/vendor/ 배치는 미완료**: Tabulator 파일(JS/CSS)을 외부에서 내려받아야 해서 사용자 승인 필요. 표를 처음 쓰는 P2-04 전에 하면 됨. 그래서 P1-05는 done 처리하지 않음
  - 시드 실행: .venv\Scripts\python scripts\seed_sample.py

## 2026-11-24 · Claude Code(Sonnet) · P1-04
- 한 일: web/ 프론트 셸 — 사이드바 페이지 트리(접기 상태 localStorage 저장), 해시 라우팅(#/page/<경로>), 칩 버튼 컴포넌트(chips.js), 페이지 추가 폼, 페이지 보기(읽기 전용)
- 바뀐 파일: web/index.html, web/css/style.css, web/js/{main,api,tree,chips}.js, project_flow.html
- 테스트: pytest 16 passed(백엔드). 프론트는 자동 테스트 없이 브라우저에서 직접 확인(트리 표시·페이지 이동·하위 추가·칩 선택·접기/펼치기)
- 다음에 할 것 / 막힌 것:
  - 트리에서 이름 변경·이동·삭제·드래그 순서 변경 UI는 아직 없음 (API는 있음)
  - 제목에 금지문자(예: ':')가 있으면 폴더명에서만 빠지고 표시 제목은 그대로 유지됨
  - P1-05 vendor 배치 + 샘플 vault 시드 (Codex 권장 작업)

## 2026-11-24 · Claude Code(Sonnet) · P1-03
- 한 일: app/vault.py(트리·생성·읽기/쓰기·이름변경/이동/순서·휴지통 삭제, 경로 탈출 차단), /api/pages 라우터, VaultError → {"error"} 응답
- 바뀐 파일: app/vault.py, app/routers/pages.py, app/main.py, tests/test_pages.py, tests/test_health.py, project_flow.html
- 테스트: pytest 16 passed
- 다음에 할 것 / 막힌 것:
  - GET /api/pages/tree 응답은 {"tree": [...]} 형태 (SPEC에는 형태 미명시)
  - 폴더명 = 제목에서 금지문자 제거한 값. 같은 이름이면 " (2)" 붙임
  - P1-04 프론트 셸 (사이드바 트리 + 라우팅 + 칩 버튼)

## 2026-11-24 · Claude Code(Sonnet) · P1-02
- 한 일: app/db.py(connect, 마이그레이션 러너, init_db), migrations/001_init.sql(tasks, settings), 앱 시작 시 자동 마이그레이션(lifespan)
- 바뀐 파일: app/db.py, app/main.py, migrations/001_init.sql, tests/test_db.py, tests/test_health.py, project_flow.html
- 테스트: pytest 4 passed (멱등 적용, 신규 파일만 적용, 실패 시 롤백)
- 다음에 할 것 / 막힌 것:
  - tasks.eval_id의 FK는 evaluations 테이블이 생기는 P4에서 추가 (SQLite는 컬럼 FK 추가가 번거로워 그때 테이블 재생성 필요)
  - P1-03 vault 모듈 + 페이지 트리 API

## 2026-11-24 · Claude Code(Sonnet) · P1-01
- 한 일: .venv 생성(Python 3.12), FastAPI 골격 + /api/health, 정적 web/ 마운트, run.bat, pytest 세팅
- 바뀐 파일: app/main.py, app/__init__.py, web/index.html, tests/test_health.py, pytest.ini, run.bat, requirements.txt, requirements-dev.txt, project_flow.html
- 테스트: pytest 1 passed; uvicorn 기동 후 /api/health·/ 응답 확인 (run.bat 자체는 미실행)
- 다음에 할 것 / 막힌 것:
  - P0-05 첫 커밋은 아직 없음(스테이징만 됨)
  - TestClient가 httpx 사용 deprecation 경고를 냄 (동작엔 문제 없음)
  - P1-02 SQLite + 마이그레이션 러너

## 2026-11-24 · Claude(채팅, Opus) · P0-03, P0-04
- 한 일: 2차 질의응답 반영 + 설계 리뷰 → SPEC v1.0. 서식(D-15), Chromium 대상(D-16), 사외 반출 금지(D-17), DOI 이미지 라이브러리·공유 패키지(D-18), 레시피 범용 파서(D-19). D-01/02/10 확정.
- 바뀐 파일: docs/SPEC.md, docs/DECISIONS.md, AGENTS.md, project_flow.html(P3 서식 툴바·원노트 이관 시험, P5 DOI 세분화), .gitignore
- 테스트: 해당 없음 (코드 없음)
- 다음에 할 것 / 막힌 것:
  - P0-05 git init + venv (사용자 직접, pip은 사내 프록시 필요 시 `--proxy`)
  - P1-01부터 Claude Code(Sonnet)로 구현 시작

## 2026-11-24 · Claude(채팅, Opus) · P0-02, P0-03(일부)
- 한 일: 사용자 목표 갱신 + 1차 질의응답 반영 → SPEC v0.2. 범위가 "대기 관리 툴"에서 "계층 페이지 기반 업무 워크스페이스"로 바뀜. 우선순위 일지·할일 → 노트 → 평가 현황판.
- 바뀐 파일: docs/SPEC.md(v0.2), docs/DECISIONS.md(D-03 변경, D-08~D-14 추가, Q-07~Q-12 추가), AGENTS.md(저장 규칙·폴더 구조), project_flow.html(단계 P0~P8로 재편, 저장 키 v2)
- 테스트: 해당 없음 (코드 없음)
- 다음에 할 것 / 막힌 것:
  - 사용자: DECISIONS 미결 질문 Q-01(pip·브라우저), Q-07~Q-12 답하기
  - P0-04 Opus 설계 리뷰 → SPEC v1.0
  - P0-05 git init + venv (사용자 직접)

## 2026-11-23 · Claude(채팅, Opus) · P0-01
- 한 일: 프로젝트 폴더와 기본 문서 생성 (AGENTS.md, CLAUDE.md, README.md, docs/SPEC.md, docs/DECISIONS.md, project_flow.html)
- 바뀐 파일: 위 파일 전부 신규
- 테스트: 해당 없음 (코드 없음)
- 다음에 할 것 / 막힌 것:
  - P0-02 SPEC 검토 (사용자)
  - P0-03 DECISIONS.md의 미결 질문 답하기
