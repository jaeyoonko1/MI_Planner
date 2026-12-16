# Journal and rail implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal** 월간 일지에 두 배치를 제공하고 충돌이 없는 날과 접은 사이드바가 차지하는 공간을 줄인다.

**Architecture** 기존 편집기를 보존하고 CSS Grid의 배치 방향만 변경한다. 임시 사이드바는 저장된 접힘 여부와 별개로 제어한다.

**Tech Stack** Vanilla JS, CSS Grid, Edge, Playwright

**Spec** [승인 설계](../specs/2026-12-16-journal-rail-design.md)

## Global Constraints

합성 데이터만 사용한다. 서버 API, 컨트롤러, 서비스, 저장소, DB, 배포 설정은 그대로 둔다. 회귀가 발생하면 V-081 커밋을 되돌린다. 브라우저에 남은 배치 설정은 이전 버전이 무시한다.

## Review Focus

주말, 주차 경계, 같은 날짜 편집기 보존, 저장 충돌 복구, 임시 열림 중 본문 이동을 확인한다.

## Task 1: V-081

- [x] web/test/check_journal_rail_browser.py에서 두 배치의 날짜 좌표와 주말, 새로고침, 편집기 보존, 충돌과 복구, 접힘과 임시 열림을 검사한다. `python -B -m web.test.check_journal_rail_browser`에서 기존 화면의 실패를 확인한다.
- [x] web/js/journal.js와 web/css/screens.css에서 두 선택 칩과 mi.month.weekdayColumns를 사용해 날짜 칸을 재배치한다.
- [x] web/js/dayeditor.js의 복구 버튼에 클래스를 추가하고 web/css/screens.css에서 hidden을 적용한다.
- [x] web/js/shell.js와 web/css/theme.css에서 접힌 상태의 왼쪽 가장자리 오버레이를 구현하고 버튼과 단축키, 모션 감소를 유지한다.
- [x] 동일 Edge 검사, 기존 트리와 플로팅 검사, JS 구문 검사, Ruff, pytest를 실행한다. docs/DESIGN.md, docs/VOC.md, docs/CURRENT.md, docs/WORKLOG.md, project_flow.html을 갱신하고 V-081을 한 커밋으로 기록한다.
