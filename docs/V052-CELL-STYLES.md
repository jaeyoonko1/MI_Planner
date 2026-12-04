# V-052 표·셀 서식 통합

## 리본 연결

V-046의 리본 확장 명령에 `표·셀 서식` 버튼 하나를 추가하고 `extensions`의 해당 명령에서 `openExcelCellStyles(context)`를 호출한다. 기존 리본의 모든 테두리·아래 테두리·테두리 없음은 그대로 기존 `execute("border", value)` 경로를 사용한다. 패널의 사용자 테두리는 선택한 **영역의 변**을 지정하므로 단순 리본 명령과 별도다.

- `web/js/excel-cell-styles-panel.js`의 `openExcelCellStyles(context, { initial, targets, owner } = {})`는 열린 dialog 또는 열 수 없을 때 null을 반환한다. `initial`은 table, cell, border, pattern, clear 중 하나다. `mountExcelCellStyles(owner)`는 전용 CSS를 한 번 연결한다. open이 자동 호출한다.
- `web/js/excel-cell-styles.js`의 `applyExcelCellStyles(table, ranges, action)`은 기존 판독기가 승인한 표에 대해 `{ table }` 또는 `{ error }`를 반환한다. `styleExcelDocument(markdown, targets, action)`은 `{ markdown }` 또는 `{ error }`를 반환한다. targets는 `[{ tableId, range: { r0, r1, c0, c1 } }]`이며 좌표는 0부터 시작하고 양 끝을 포함한다.
- 현재 리본의 단일 범위는 context에서 얻는다. 상위 선택기가 같은 문서의 복수 범위·표를 제공하면 open의 targets로 전달한다. 적용은 열 때의 원문과 활성 위치를 검사한 뒤 문서 전체를 한 번 commit한다. commit이 false이면 대화상자와 설정을 유지한다. 저장·이력 관리는 상위 편집기가 맡는다.
- 병합에 일부만 닿은 선택은 병합 셀 전체에 적용한다. 맞닿은 선택은 연결된 영역으로 계산하고, 병합 셀의 한 변을 두 종류의 선으로 분할해야 하면 문서 전체 적용을 거부한다. 외곽·내부선은 지정한 변만 바꾼다. 영역 밖 셀이 자체 테두리를 가지면 브라우저의 기존 collapsed-border 우선순위가 적용된다.
- 표 스타일은 적용 시점의 머리글·행 줄무늬를 일반 셀 서식으로 저장한다. 선택 영역의 열별 연속 구간 첫 행이 머리글이다. 이후 삽입 행 자동 확장이나 스타일 ID·옵션 추적은 제공하지 않는다.
- 전체 서식 지우기는 styles, richText, fillPattern, numberFormat을 지운다. 부분 지우기는 지정한 서식만 지운다. 값·표시 문자열·수식·크기·식별자·병합·overflowRight·별도 조건부 서식 펜스를 보존한다. 기존 mdconv의 표시 경로로 그리며, 저장 모델은 DOM 색을 읽지 않는다.

## 검증

`node --test web/test/run_excel_cell_styles.mjs`와 `node --test tests/test_private_flow.mjs`를 실행한다. 로컬 정적 서버로 `web/test/excel_cell_styles_adapter.html`을 열면 합성 문서의 적용·실패·Undo·재열기·포커스를 검사한다. `?theme=light&panel` 또는 `?theme=dark&panel`은 청록 갤러리 미리보기를 남긴다. 제품 리본에서의 저장 충돌·문서 이력·복수 선택 전달은 공용 연결 후 확인한다.

## 제품 연결 검증
실제 표 리본의 표·셀 서식에서 패널을 열고 기존 expected 문서 트랜잭션을 사용한다. 합성 페이지에서 갤러리/숫자 raw·수식 보존/단일 문서 UndoRedo/조건 표시 해제 뒤 기본색/저장·재열기/사용자 테두리/실제 HTTP409 뒤 초안 보존까지 확인했다. 이는 실제 Excel·물리 IME 시험이 아니다.
