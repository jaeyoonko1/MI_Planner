from fastapi.testclient import TestClient

from app.confluence_import_advice import ApprovedConfluenceAdvice, Excerpt, ModelError
from test_confluence_import import ROOT
from test_confluence_import_save import HEADERS, SELECTED, app_and_reader


class SyntheticExcerptReader:
    def __init__(self):
        self.reads = []

    def read_excerpt(self, page_id, version, max_chars):
        self.reads.append((page_id, version, max_chars))
        return Excerpt(page_id, version, f"https://wiki.example.invalid/pages/{page_id}", f"Synthetic input {page_id}")


class SyntheticModel:
    def summarize(self, documents):
        self.documents = documents
        return {"text": "합성 문서의 검증 요약", "refs": [documents[0].ref, "made-up"]}

    def recommend(self, source_titles, locations):
        self.source_titles = source_titles
        self.locations = locations
        return [
            {"ref": "unapproved", "reason": "임의의 경로"},
            {"ref": locations[1].ref, "reason": "시험 기록과 관련됩니다."},
            {"ref": locations[1].ref, "reason": "중복"},
            {"ref": locations[0].ref, "reason": "일반 참고 자료도 적합합니다."},
        ]


def test_advice_uses_only_verified_source_and_approved_title_metadata(tmp_path):
    app, _ = app_and_reader(tmp_path)
    vault = app.state.vault
    vault.create("", "자료", content="personal body")
    vault.create("자료", "검증", content="hidden scratchpad")
    vault.create("자료", "이슈", content="personal issue", extra_meta={"task_id": 99})
    vault.create("", "비공개", content="secret note")
    model = SyntheticModel()
    reader = SyntheticExcerptReader()
    app.state.confluence_advice = ApprovedConfluenceAdvice(model, reader, {"100"}, {"자료"})
    with TestClient(app, headers=HEADERS) as client:
        response = client.post("/api/confluence-import/advice", json={"url": ROOT, "pages": SELECTED})
    assert response.status_code == 200
    result = response.json()
    assert result["summary"]["text"] == "합성 문서의 검증 요약"
    assert result["summary"]["sources"] == [{"id": "100", "title": "검증 문서 100", "url": ROOT, "version": 2}]
    primary, alternative = result["destinations"]
    assert (primary["path"], primary["reason"]) == ("자료/검증", "시험 기록과 관련됩니다.")
    assert primary["created"]
    assert alternative["path"] == "자료"
    assert [(location.title, location.ancestors) for location in model.locations] == [("자료", ()), ("검증", ("자료",))]
    assert all(not hasattr(location, "path") for location in model.locations)
    assert model.source_titles == ("검증 문서 100", "검증 문서 200", "검증 문서 210")
    assert [id_ for id_, _, _ in reader.reads] == ["100", "200", "210"]
    assert vault.read("자료")["content"] == "personal body"
    assert "page_uid" not in vault.read("자료")["meta"]


def test_missing_unapproved_and_stale_requests_never_call_model(tmp_path):
    app, source_reader = app_and_reader(tmp_path)
    body = {"url": ROOT, "pages": SELECTED}
    with TestClient(app, headers=HEADERS) as client:
        assert client.post("/api/confluence-import/advice", json=body).json()["status"] == "unavailable"
        assert source_reader.calls == []
        model = SyntheticModel()
        reader = SyntheticExcerptReader()
        app.state.confluence_advice = ApprovedConfluenceAdvice(model, reader, {"200"}, {"자료"})
        assert client.post("/api/confluence-import/advice", json=body).json()["status"] == "unavailable"
        assert source_reader.calls == []
        app.state.confluence_advice = ApprovedConfluenceAdvice(model, reader, {"100"}, {"자료"})
        assert client.post("/api/confluence-import/advice", json={**body, "url": ROOT + "#unknown"}).status_code == 403
        assert source_reader.calls == []
        assert client.post("/api/confluence-import/advice",
                           json={**body, "pages": [{**SELECTED[0], "version": 1}]}).status_code == 409
    assert not hasattr(model, "documents")
    assert reader.reads == []


def test_bad_version_and_model_failure_keep_manual_path_working(tmp_path):
    app, _ = app_and_reader(tmp_path)
    app.state.vault.create("", "자료", content="개인 노트")

    class BadExcerpt(SyntheticExcerptReader):
        def read_excerpt(self, page_id, version, max_chars):
            return Excerpt(page_id, version - 1, f"https://wiki.example.invalid/pages/{page_id}", "out-of-date")

    class OfflineModel(SyntheticModel):
        def recommend(self, source_titles, locations):
            raise ModelError("private error")

    model = OfflineModel()
    app.state.confluence_advice = ApprovedConfluenceAdvice(model, BadExcerpt(), {"100"}, {"자료"})
    body = {"url": ROOT, "pages": SELECTED}
    with TestClient(app, headers=HEADERS) as client:
        result = client.post("/api/confluence-import/advice", json=body).json()
        assert result == {"status": "unavailable", "summary": None, "destinations": []}
        assert client.post("/api/confluence-import/save", json={**body, "mode": "tree"}).json()["created"] is True
    assert not hasattr(model, "documents")
