# Confluence 페이지 게시 설정

일반 노트 제목 아래의 **Confluence 게시 설정**에서 게시 여부, 대상 별칭, 주기를 저장한다. 기존 노트와 가져온 페이지는 기본 꺼짐이다. 일반 페이지 추가 화면에서 새로 만든 노트는 앱 기본값을 상속한다. 개인 일지와 그 하위 노트에는 이 화면을 제공하지 않는다.

앱 기본값과 승인 대상 별칭은 Git에서 제외된 `config/local.json`에서 읽는다. 아래는 합성 예시다.

```json
{
  "confluence_publish": {
    "default_enabled": false,
    "default_target": "sample",
    "default_schedule": "manual",
    "targets": {"sample": {}}
  }
}
```

앱 기본 주기는 수동이다. 페이지에서 선택한 값은 앱 기본값에 우선한다. 등록이 해제된 별칭은 실행 가능 상태로 해석하지 않는다. 실제 목적지 식별자와 서비스 설정은 사내 로컬 설정에만 둔다.

## 통합

1. `app/main.py`에서 `app.routers.confluence_publish.router`를 정적 파일 마운트 전에 등록한다.
2. `app/routers/pages.py`의 일반 페이지 생성 함수에서 `app.confluence_publish.initial_meta(body.parent, body.type)`를 `Vault.create`의 `extra_meta`로 전달한다. 가져오기 생성 경로는 `confluence_publish: {"mode":"off"}`를 기록하고 별도 원문 식별 메타를 유지한다.
3. `web/index.html`에서 `/css/confluence-publish.css`를 로드한다. `web/js/main.js`의 일반 페이지 로드에서 `mountReferences` 뒤에 `mountPublishPolicy(view, page)`를 호출한다.
4. 정상 제품 진입점은 연결돼 있다. 검증은 `python -m pytest -q tests/test_confluence_publish.py`를 실행한다. 코드 롤백은 기존 본문과 정책 메타데이터를 보존한다.

## 다음 출고 범위

- 앱 설정 화면에 새 페이지 기본값 표시와 편집을 연결한다. 이슈에서 확장하는 노트 등 추가 생성 경로와 가져온 페이지의 기본 꺼짐을 확인한다.
- 수동 발행, 저장 직후, 마지막 변경 5분 뒤, 매일 실행을 통합 writer의 성공한 저장 경로에 연결한다. 매일 실행 시각과 재시작 복구, 오프라인 영속 대기열, 중복 방지, 재시도, 원격 버전 충돌, 첨부 교체·누락을 검증한다.
- 원문과 게시용 산출물·대상 데이터를 분리한다. 쓰기는 승인된 MCP 어댑터만 연결하고 로컬 실행자를 교체할 수 있게 한다. 사내 서버 구현은 범위 밖이다.
- 별도 검증 BAT는 승인된 읽기, 요약 어댑터, 임시 공간, 선택적 쓰기를 확인한다. 결과를 비식별화하며 실제 실행은 추후 사용자 확인이다.
