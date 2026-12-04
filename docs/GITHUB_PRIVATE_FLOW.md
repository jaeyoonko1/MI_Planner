# MI Planner — GitHub 개발 로드맵

개발 진행표는 GitHub 공개 `main`에서 읽을 수 있습니다. 인터랙티브 HTML은 Actions에서 아티팩트로 내려받아 로컬 브라우저에서 엽니다. GitHub Pages 게시는 사용하지 않습니다.

## 링크

- **[현재 진행률](https://github.com/jaeyoonko1/MI_Planner/blob/main/docs/PROJECT_FLOW_STATUS.md)**: 모바일·PC에서 읽는 공개 Markdown 진행표
- **[최신 업데이트와 HTML 다운로드](https://github.com/jaeyoonko1/MI_Planner/actions/workflows/update-private-flow.yml)**: 각 push의 GitHub Actions 화면. 실행 요약에 진행률이 표시되며 아티팩트 `MI-Planner-Flow-HTML`을 다운로드할 수 있습니다.

## 작동 방식

1. 승인된 변경을 기본 브랜치 `main`에 push하거나 Actions에서 **Run workflow**를 실행합니다.
2. 워크플로가 프로젝트의 `project_flow.html`에서 최신 `FLOW` 데이터를 읽습니다.
3. `docs/PROJECT_FLOW_STATUS.md`를 자동 갱신하고, GitHub Actions 실행 요약에도 같은 대시보드를 표시합니다.
4. 원본 HTML은 최신 커밋·KST 생성 시각을 포함해 ZIP 아티팩트로 30일간 보관됩니다. 브라우저에서 `index.html`을 열면 원래 HTML의 검색·필터·단계 진행률을 사용할 수 있습니다.

GitHub 저장소에서는 HTML 원본을 소스 형태로 볼 수 있습니다. 아티팩트를 내려받으려면 GitHub에 로그인하세요.

## 보안

- 소스 코드와 승인된 문서는 공개 `main`에서 제공하며 GitHub Pages·외부 CDN·제3자 호스팅은 사용하지 않습니다.
- HTML 아티팩트의 원본은 `project_flow.html`입니다. 실제 업무 자료, `vault/`, `data/`, 로컬 설정과 비밀값은 Git 및 아티팩트에서 제외합니다.
- 로드맵의 작업 완료는 `FLOW`의 `done: true` 값을 바꿔서 확정합니다. Push 자체로 완료 처리하지 않습니다.

## 초기 설치 및 테스트

`.github/workflows/update-private-flow.yml`을 포함한 변경 PR을 기본 브랜치에 병합하면 자동으로 작동합니다. 별도의 Settings → Pages 설정은 **하지 않습니다**.

```powershell
node --test tests/test_private_flow.mjs
py -3.11 -m unittest discover -s tests -p test_flow_site.py -v
node scripts/render_flow_markdown.mjs
py -3.11 scripts/build_flow_site.py --output _site
```

로컬에서 생성한 `_site/`는 Git에 추가하지 마세요.
Windows에서 기본 Python에 시간대 데이터가 빠져 있으면 `tzdata`가 있는 기존 프로젝트 가상환경으로 Python 명령을 실행하세요.
