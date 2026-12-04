# V-051 셀 안 문자 편집 인계

기준은 새 `origin/main`의 `0dc6a98def026783e0213376d1bca2c9743e68c8`이다. 이 절의 과거 기준은 독립 모듈 작성 시점이다. 아래 제품 연결 절이 현재 상태이며 공용 리본·편집기·저장 큐까지 통합했다.

## 편집 모델

- `web/js/excel-richtext-edit.js`의 순수 함수는 `formatCharacters(cell, start, end, command, value?, inherited?)`, `copyCharacterFormat(cell, start, end, inherited?)`, `replaceCharacters(cell, start, end, text)`다. 인덱스는 UTF-16 시작 포함·끝 제외이며, 선택이 걸친 사용자 인식 문자 전체를 처리한다. 줄은 기존 v1 배열로 보존한다.
- `format` 명령은 `font-family`, `font-size`, `color`, `grow`, `shrink`, `bold`, `italic`, `underline`, `doubleUnderline`, `pasteFormat`, `superscript`, `subscript`다. 크기 증감은 각 run의 유효 크기에서 1pt씩 적용한다. 혼합 선택의 토글은 전체에 켜고, 모두 켜져 있으면 끈다. 서식 복사는 선택의 첫 문자를 기준으로 한다. 리본이 반환된 서식 객체를 메모리에 가지고 다음 선택에 적용한다.
- `mountRichTextEditor(td, {cell, submit, close, isRibbonTarget, label})`은 셀 안에 편집기를 연다. 반환 핸들은 `field`, `format`, `copyFormat`, `finish(save=true, focus=true)`, `undo`, `redo`, `getDraft`, `isComposing`을 제공한다. 조합 중 변경·확정은 거절한다. 표시 문자열과 기존 richText 원문이 불일치하면 마운트 전에 예외를 반환하므로 호출부에서 오류를 표시한다.
- `openRichTextEditor(td, context, options)`는 위 핸들에 문서 commit 어댑터를 연결한다. 서식만 바뀌면 기존 셀의 `richText`만 교체한다. 텍스트가 바뀌면 `options.resolveText({table, rowId, columnId, text})`를 한 번 호출한다. V-048 소유자 API를 감싸 계산을 마친 `{table}` 또는 `{error}`를 동기로 반환해야 한다. 기존 표시 문자열과 원시 값의 관계를 편집기에서 추정하지 않는다. 계산 후 표시와 문자 서식 초안이 충돌하면 초안을 유지한다.
- 새 저장 키는 없다. 추가 run 메타데이터가 주어진 경우 분할 시 필드를 보존한다. 최신 통합 reader는 run의 `text`/`styles`에 선택적 `script: "sup"|"sub"` 및 안전 스킴의 `href`를 엄격 허용한다. 알 수 없는 필드·스크립트·실행형 링크는 거부한다. v1/v2 표의 기존 셀·수식 구조는 바꾸지 않으며 Python 검색/CLI reader와도 호환된다.

## 공용 연결 패치

1. 공용 스타일 진입점에서 `/css/excel-richtext-edit.css`를 로드하고 `note-excel.js`에서 `openRichTextEditor`를 import한다. 기존 `let field`와 함께 바인딩 단위로 `let editor`를 둔다.
2. 기존 `edit(cell)`에서 보이는 표·편집 중복 가드, `select(cell)` 및 현재 좌표 확인을 유지한다. textarea 생성부터 기존 `saveCell` 호출까지 다음 연결로 대체한다. 예시의 `context`, `ribbonRoot`, `resolveText`는 통합 담당이 공급한다.

```js
try {
  editor = openRichTextEditor(cell, context, {
    label: `Excel ${cell.parentElement.rowIndex + 1}행 ${Number(cell.dataset.excelX) + 1}열 내용`,
    resolveText,
    reportError: message => toast(message, { error: true }),
    isRibbonTarget: target => target != null && ribbonRoot.contains(target),
    close({ focus }) {
      field = null;
      editor = null;
      if (focus) context.focus();
    },
  });
  field = editor.field;
} catch (error) {
  toast(error.message, { error: true });
}
```

3. 리본의 버튼은 pointerdown에서 기본 포커스 이동을 막거나 포커스 가능한 리본 컨트롤을 `isRibbonTarget`에 포함한다. 키보드로 포커스를 옮길 수 있어야 한다. 팝오버가 별도 DOM이면 그 루트도 포함한다. 리본에서 셀 밖 다른 문맥으로 떠날 때 `editor.finish(true, false)` 성공 여부를 먼저 확인한다.
4. 편집 중에는 `editor.format(command, value)` 또는 `editor.copyFormat()`만 호출한다. 반환이 false/null인 조합 중·문자 미선택도 여기서 멈춘다. 편집기를 닫은 상태에서만 V-046 셀 범위 서식으로 보낸다. `field.parentElement === cell` 등 기존 표 드래그·키·복사 가드를 유지한다. 편집 중 Ctrl+Z/Y는 초안 이력, 확정 후 Ctrl+Z/Y는 공용 문서 이력에 연결한다.
5. `context.getState()`에서 전체 문서 Markdown과 현재 표·셀 ID를 제공한다. `context.commit(next, {expected, label})`은 예상 원문 확인·문서 이력 한 단계·필요한 재렌더·저장 큐를 맡는다. 동기 거절은 false다. 승인 후 비동기 409는 공용 큐의 문서 초안으로 남겨야 한다. 외부에서 필드 DOM을 재생성하기 전 `editor.finish()` 결과를 확인한다. 조합 중 및 충돌로 거절되면 기존 DOM을 유지한다.

## 검증 근거

- `node web/test/run_excel_richtext_edit.mjs`에서 한글·결합 문자·이모지 경계, 빈 줄·혼합 서식, 값/원문 보존, 구간 교체, v1 직렬화·복사를 확인했다.
- `web/test/check_excel_richtext_browser.py --chromium <실행파일> --captures <임시폴더>`를 Python으로 실행한다. 별도 Chromium 프로필에서 1280×800, 125% 배율로 어두운 테마의 합성 리본을 실행하고 두 번째 프로세스에서 밝은 테마로 재열기한다. 역방향 선택·포커스, 초안 Undo/Redo, 합성 조합 중 DOM 유지와 확정, 충돌 거절 후 재시도, 값 해석 호출 횟수, 여러 단의 구분자와 CRLF 보존을 검사한다.
- `tests/test_v051_richtext_storage.py`는 모듈이 출력한 v1 블록을 임시 DB·vault에서 독립/연결 이슈로 저장하고 복사한다. 오래된 revision의 실제 API 409와 앱 재생성 후 원문 일치, 연결 페이지의 파일 바이트를 확인했다.
- 제품 리본·공용 저장 큐의 지연 409·실제 수식 정책·문서 Undo/Redo와 렌더 복원은 통합 후 검증 대상이다. 물리 한글 IME·Office 클립보드는 미실행이다. API/DB 스키마·환경 변수·배포·CI 변경은 필요하지 않다.
- 전체 pytest 896건 통과(기존 Starlette 경고 1건), Node `web/test/run_*.mjs` 44개 통과, private FLOW 4건 통과. 격리 Chromium 어댑터는 어두운 테마·밝은 테마 재열기·합성 조합 중 캡처 세 가지에서 PASS를 확인했다.

## 실제 제품 연결
- 문자 셀의 F2/Enter/더블클릭은 문자 선택 편집이다. 숫자·수식 F2는 원시값/원문을 유지한다. 숫자의 표시문자는 리본 **문자 선택 편집**으로 연다. 수식 계산 결과는 부분 서식 저장 대상이 아니며 수식 원문 편집으로 안내한다.
- 글꼴·크기/증감·색·굵게/기울임·단/이중 밑줄·위/아래 첨자는 선택 문자만 변경한다. 혼합 선택의 리본 상태는 선택 첫 문자를 기준으로 표시한다. 선택이 없으면 안내하며 셀 전체로 범위를 확대하지 않는다. 문자 서식 복사/적용은 메모리 안에서만 동작하며 OS 클립보드를 읽거나 쓰지 않는다.
- 초안은 Enter/확정 또는 다른 문맥 이동 때 원문 expected를 검사해 문서 한 Undo로 저장한다. 편집 중 Ctrl+Z/Y는 초안 이력만 사용한다. 다른 셀 클릭 시 재렌더 뒤 그 셀의 stableID로 초점을 복원한다. 조합 중 앱 명령/확정은 거부하고 브라우저 조합 DOM을 덮어쓰지 않는다.
- 텍스트 변경은 editExcelCellInput에 한 번 위임한다. 명시적으로 입력한 수식으로 전환하면 문자 run을 계산 결과에 붙이지 않고 수식 원문을 저장한다. 숫자 표시의 서식만 바꾸면 raw/numberFormat은 그대로다. 409 후에는 기존 저장 큐의 문서 초안을 보존한다.
- 저장된 링크·첨자는 부분 서식·표 복사·HTML 왕복·저장/재열기에서 보존한다. 실제 링크 실행은 시험하지 않는다. 확장 필드를 모르는 이전 reader는 해당 블록을 지원 불가 원문으로 보존할 수 있다. 새 reader는 기존 v1/v2와 GFM을 계속 읽는다.
- 합성 제품15경로·1280/1600 라이트/다크4조합(첫 본문 y111·가로 넘침0), 실제 리비전409와 재열기 확인. 원 독립 모듈의 어댑터 결과와 제품 결과는 별개다. 물리IME/Windows 클립보드/Office/F11은 미실행이며 최초 Claude 리뷰는 통과했으며 승인된 출고를 준비한다.

## 최초 리뷰의 비차단 관찰
- 숫자 표시문자의 **서식만** 바꾸면 raw/numberFormat을 유지한다. 표시문자 **내용을** 바꿔 숫자로 해석할 수 없는 문자열이 되면 기존 V048 입력 정책에 따라 텍스트로 전환할 수 있다. 숫자 원문을 바꾸려면 숫자 F2 입력을 사용한다.
- 문자 편집 시작은 전체 선택 상태다. 바로 입력하면 선택 내용을 교체하며 Esc/초안 Undo로 복원한다. Excel의 F2 캐럿 위치와 다르다.
- 링크 검증은 ECMAScript 공백·C0/DEL·역슬래시·실행형 스킴을 거부한다. C1의 U+0085는 허용되며 속성 escape 뒤 실행 위험은 발견되지 않았다. 실제 링크 클릭은 미실행이다.
- 문자 편집 중 글꼴 그룹이 길어지는 밀도와 선택 첫 문자의 폰트가 목록에 없을 때 select가 비는 모습은 시각적 비차단 관찰로 남긴다. 이번 통과 후보에는 추가 기능/디자인 수정을 하지 않았다.

## 수정1 · 일반키로 입력 시작
출고 후 셀 선택 상태에서 바로 문자 키를 누르는 경로의 textarea 전용 호출을 분리했다. rich editor의 replaceSelection(text)은 현재 선택을 기존 초안/Undo 경로로 교체하며 조합 중/종료 후에는 false다. 숫자/수식의 기존 textarea 입력 시작은 유지한다. 직접 입력·초안 Undo/Redo·확정/문서 Undo 및 Esc 취소를 표적 검사한다. 원 최초 리뷰/출고 기록은 보존하며 같은 기존 리뷰어가 이 수정의 해결·새 원문손실/보안/회귀 없음을 표적 확인했다.
