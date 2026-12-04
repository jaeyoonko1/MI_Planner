# V-050 Excel 클립보드 검증

V-012의 실제 Excel 클립보드 수용은 진행 중이다. 이 작업으로 HTML 클립보드 어댑터와 파서, 미실행된 실물 시험용 워크북을 추가했다. 현재 호스트에는 Excel이 설치돼 있고, 기존 Excel이 실행 중인 콘솔 세션 하나만 확인됐다. 별도 대화형 세션, Windows Sandbox 실행 파일, 로컬 VM 관리 도구는 확인되지 않았다. 실제 Excel 또는 공유 클립보드에 접근하지 않았다.

## 통합

- 공용 복사·잘라내기 핸들러에서 검증된 최신 표와 범위를 `onRangeCopy({clipboardData, table, range, cut})`에 넘긴다. 성공은 `true`, 실패는 `{error: "source" | "clipboard"}`다. 잘라내기 원본 지우기와 Undo는 성공 뒤 기존 핸들러에서 한 번 적용한다.
- 기존 내부 MIME 및 표시 문자열 TSV에 Excel 표 HTML을 추가한다. HTML은 선택 범위, 숫자 원시 값, 표시 문자열, 지원 셀 서식·병합·치수를 담는다. Excel이 HTML에 든 형식을 어느 범위까지 받는지는 실물 시험이 필요하다. TSV에서 Excel이 문자열을 다시 해석하는 방식은 로캘과 붙여넣기 옵션에 따라 달라질 수 있다.
- 실제 HTML에 `x:fmla`가 있을 때만 선택 좌표와 수식 원문을 `block.excel.formulas`로 제공한다. 같은 셀의 `value`와 `displayText`는 계산값과 표시 문자열이다. 파서는 입력 수식을 실행하거나 참조 형식을 추정하지 않는다. v1 저장에는 계산값을 사용하고 붙여넣기 옵션에 이를 표시한다. `block.excel.links`의 대상 URL은 파서에서 확인한 메타데이터이며 v1 Excel 표에는 표시 글자만 저장된다. 범위 안 붙여넣기에도 `excelClipboardNotes` 안내를 연결한다.
- 새 API·DB·설정·배포 관련 변경은 없다. v1 저장 스키마와 지원 버전은 그대로다. 수식 원문 저장, 링크 대상 보존, Excel 조건부 규칙은 통합 계약과 실제 노출 데이터 확인이 필요하다.

## 격리된 Windows에서 실행할 시험

Excel이 설치된 별도 Windows 로그인 세션 또는 격리 VM에서만 실행한다. VM을 쓸 때는 호스트 클립보드 공유를 꺼 둔다. 같은 로그인 세션에서 Excel 인스턴스만 새로 열면 클립보드는 여전히 공유된다.

1. 새 Excel 인스턴스에서 [합성 워크북](../web/test/fixtures/v050-clipboard-workbook.xml)을 연다. 파일은 UTF-8 SpreadsheetML이며 매크로 없이 고정 합성 데이터만 사용한다. Excel 버전과 표시 언어, Windows·Chromium 버전을 기록한다. 앱은 별도 임시 DB·vault를 쓰는 서버와 테스트 브라우저 프로필로 실행한다.
2. 이름 상자에 `A1:F5`를 입력한 뒤 Ctrl+C를 누른다. 같은 테스트 세션의 Windows PowerShell을 `-STA`로 열어 아래처럼 Windows가 제공하는 원본 형식과 두 데이터의 길이를 확인한다. HTML 헤더가 있으면 UTF-8 기준 오프셋을 기록한다. 클립보드를 설정하거나 비우는 명령은 사용하지 않는다.

   ```powershell
   Add-Type -AssemblyName System.Windows.Forms
   $excelClipboard = [Windows.Forms.Clipboard]::GetDataObject()
   $excelClipboard.GetFormats($false)
   $excelHtml = $excelClipboard.GetData('HTML Format', $false)
   $excelText = $excelClipboard.GetData('UnicodeText', $false)
   $excelHtml.Length
   $excelText.Length
   ```

3. 노트와 독립·연결 이슈 메모에서 Ctrl+V를 실행한다. 개발자 도구에서 HTML/텍스트 MIME을 확인할 때는 페이지에 붙여넣을 때만 아래 수신기를 동작시킨다. 네이티브 수용 기록에는 `trusted: true`가 필요하다.

   ```js
   window.addEventListener("paste", ({ clipboardData, isTrusted }) => {
     console.log({
       trusted: isTrusted,
       types: [...clipboardData.types],
       htmlLength: clipboardData.getData("text/html").length,
       textLength: clipboardData.getData("text/plain").length,
     });
   }, { capture: true, once: true });
   ```

4. 날짜 `2026-12-04`(1900 날짜 체계 원시 값 `46360`), `12.5%`(`0.125`), 소수 `-1234.5`와 표시 자릿수, 수식 셀 값 `1234.625`, `001`, 문자 그대로의 `=1+1`, 한글 두 줄, 끝의 빈 셀을 대조한다. 병합, 열 너비, 행 높이, 색·테두리·폰트, 링크 표시와 실제 MIME 안의 링크·수식 원문, 숨긴 행·열이 선택 결과에 미치는 영향을 따로 적는다. 링크는 클릭하지 않는다.
5. 앱에서 선택 범위를 Ctrl+C로 복사하고 새 합성 시트에 Ctrl+V로 붙인다. Excel의 값, 수식 표시줄, 병합·서식·치수를 비교하고 HTML과 텍스트 전용 경로의 차이를 기록한다. 앱으로 다시 복사한 뒤 저장, 새로고침, 서버 재시작 후 본문과 원시 값을 확인한다.
6. 추가로 `A4:B4` 병합, `F5` 단일 빈 셀, `A1:BI180` 큰 범위를 확인한다. 표 본문에서 크기 제한 안내를 확인하고 기존 표 안에서 넘치는 범위는 전체가 적용되지 않는지 확인한다. Esc와 되돌리기, 메뉴 클립보드 권한 거절, 잘라내기 실패, 재시도, F2 텍스트 편집을 각각 확인한다. Word/OneNote HTML, 일반 TSV, 노트·이슈 메모의 기존 붙여넣기도 대조한다.

개발 회귀는 `node --test web/test/run_excel_clipboard.mjs`, `node web/test/run_paste_table.mjs`, `node web/test/run_paste_doc.mjs`로 재현한다. 이 검사는 합성 CF_HTML/TSV, 범위·형식·숨김 데이터 투영, 수식 원문과 계산값 분리, 쓰기 예외를 검증한다. 합성 붙여넣기 이벤트와 웹 페이지 내보내기는 실제 Office 키 입력의 수용 증거에서 제외한다.
