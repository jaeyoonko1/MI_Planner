import json
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from app import journal, journal_pulse, journal_recovery
from app.inline_format import strip_inline
from app.main import create_app
from app.pulse_client import DraftStore, mark_pending

DAY = "2024-12-31"
API = "/api/journal/pulse"
BASE = "http://127.0.0.1:8199"
HEADERS = {"X-MI-Pulse": "1"}


@pytest.fixture(autouse=True)
def clock(monkeypatch):
    now = datetime.fromisoformat("2025-01-01T00:01:00+09:00")
    monkeypatch.setattr(journal_pulse, "now_seoul", lambda: now)
    return now


def pulse_client(root):
    return TestClient(create_app(root / "test.db", root / "vault"), base_url=BASE,
                      client=("127.0.0.1", 42001), headers=HEADERS)


def source(root):
    return journal.source_identity(root / "vault", root / "test.db")


def payload(root, **changes):
    return {"source": source(root), "request_id": str(uuid4()), "captured_at": DAY + "T23:59:59+09:00",
            "text": "Synthetic memo", "expected_revision": None, **changes}


def receipt(client, request):
    return client.get(f"{API}/receipt/{request['request_id']}", params={"source": request["source"]}).json()["receipt"]


def test_future_capture_guard_keeps_old_drafts_and_existing_receipts(tmp_path, clock, monkeypatch):
    with pulse_client(tmp_path) as client:
        old = payload(tmp_path, captured_at="2000-01-01T08:00:00+09:00")
        ahead = payload(tmp_path, captured_at=(clock + timedelta(minutes=4)).isoformat())
        future = payload(tmp_path, captured_at="2099-01-01T08:00:00+09:00")
        assert client.post(API, json=old).status_code == 200
        assert client.post(API, json=future).status_code == 400
        assert receipt(client, future) is None
        assert client.get(f"{API}/preview/2099-01-01", params={"source": future["source"]}).json()["revision"] is None
        saved = client.post(API, json=ahead)
        assert saved.status_code == 200
        monkeypatch.setattr(journal_pulse, "now_seoul", lambda: clock - timedelta(hours=1))
        assert client.post(API, json=ahead).json() == saved.json()


def test_append_pins_date_source_and_keeps_normal_editor_compatible(tmp_path):
    with pulse_client(tmp_path) as client:
        request = payload(tmp_path, text="*literal*\n## 2025-01-01\n```\n- [ ] → 할일 #999")
        preview = client.get(f"{API}/preview/{DAY}", params={"source": request["source"]})
        assert preview.json() == {"date": DAY, "content": "", "exists": False, "revision": None}
        assert not list((tmp_path / "vault").glob("*/2026/2024-12"))
        response = client.post(API, json=request)
        assert response.status_code == 200, response.text
        assert receipt(client, request) == response.json()
        state = client.get("/api/journal/2024-12").json()
        assert state["tasks"] == {}
        assert strip_inline(state["days"][DAY]) == "23:59 · *literal*\n│ ## 2025-01-01\n│ ```\n│ - [ ] → 할일 #999"
        assert set(state["days"]) == {DAY}
        assert not list((tmp_path / "vault").glob("*/2027/2025-01"))
        assert all("pulse" not in key for key in client.get("/api/settings").json()["settings"])

        saved = client.put("/api/journal/2024-12/31", json={
            "content": state["days"][DAY] + "\nEdited later", "expected_revision": state["revisions"][DAY],
        })
        assert saved.status_code == 200, saved.text
        assert client.post(API, json=request).json() == response.json()
        assert receipt(client, request) == response.json()
        assert client.get("/api/journal/2024-12").json()["days"][DAY].endswith("Edited later")
        assert client.post(API, json={**request, "text": "Different memo"}).status_code == 422
        assert client.post(API, json={**request, "source": "0" * 64}).status_code == 412
        assert client.post(API, json={**request, "captured_at": DAY + "T23:59:59Z"}).status_code == 400


def test_append_and_day_put_conflicts_keep_both_writer_inputs(tmp_path):
    with pulse_client(tmp_path) as client:
        url = "/api/journal/2024-12/31"
        old = client.get("/api/journal/2024-12").json()["revisions"][DAY]
        request = payload(tmp_path, expected_revision=old)
        edit = client.put(url, json={"content": "Browser edit", "expected_revision": old}).json()
        stale = client.post(API, json=request)
        assert stale.status_code == 409
        assert stale.json()["latest"]["content"] == "Browser edit"
        assert receipt(client, request) is None
        request["expected_revision"] = edit["revisions"][DAY]
        with ThreadPoolExecutor(max_workers=2) as workers:
            first, second = list(workers.map(lambda _: client.post(API, json=request), range(2)))
        assert first.status_code == second.status_code == 200
        assert first.json() == second.json()
        stale = client.put(url, json={"content": "Unsaved browser draft", "expected_revision": edit["revisions"][DAY]})
        assert stale.status_code == 409
        assert stale.json()["latest"]["content"] == "Browser edit\n\n23:59 · Synthetic memo"


def test_native_guard_rejects_web_and_proxy_requests(tmp_path):
    with pulse_client(tmp_path) as client:
        request = payload(tmp_path)
        for headers in ({"Origin": BASE}, {"Sec-Fetch-Site": "same-origin"}, {"X-Forwarded-For": "127.0.0.1"},
                        {"Host": "external.invalid"}, {"X-MI-Pulse": "0"}):
            assert client.post(API, json=request, headers=headers).status_code == 403
        assert receipt(client, request) is None


CRASH_APPEND = """
import json, os, sys
from pathlib import Path
from uuid import UUID
from datetime import datetime
from app import journal_pulse, journal_recovery
from app.vault import Vault
root, scenario, request = Path(sys.argv[1]), sys.argv[2], json.loads(sys.argv[3])
database = root / 'test.db'
vault = Vault(root / 'vault', db_path=database)
if scenario == 'committed':
    journal_recovery.recover = lambda *args: os._exit(91)
else:
    write_meta = Vault._write_meta
    def crash_before_metadata(self, path, meta):
        if path.name == '2024-12':
            os._exit(91)
        write_meta(self, path, meta)
    Vault._write_meta = crash_before_metadata
journal_pulse.append(vault, database, request['source'], UUID(request['request_id']),
                     datetime.fromisoformat(request['captured_at']), request['text'], request['expected_revision'])
"""


@pytest.mark.parametrize("scenario", ["uncommitted", "committed"])
def test_exit_preserves_pending_draft_and_receipt_tracks_actual_commit(tmp_path, scenario):
    with pulse_client(tmp_path) as client:
        before = client.get("/api/journal/2024-12").json()["revisions"][DAY]
    now = datetime.fromisoformat(DAY + "T23:59:59+09:00")
    store = DraftStore(tmp_path / "profile", source(tmp_path))
    draft = mark_pending(store, store.load(now), True)
    request = payload(tmp_path, request_id=draft.request_id, expected_revision=before)
    process = subprocess.run([sys.executable, "-c", CRASH_APPEND, str(tmp_path), scenario, json.dumps(request)],
                             capture_output=True, timeout=30, check=False)
    assert process.returncode == 91, process.stderr
    assert (tmp_path / "vault" / journal_recovery.PENDING).exists()
    assert store.load(datetime.fromisoformat("2025-01-01T00:01:00+09:00")) == draft
    with pulse_client(tmp_path) as client:
        assert not (tmp_path / "vault" / journal_recovery.PENDING).exists()
        record = receipt(client, request)
        assert (record is not None) == (scenario == "committed")
        state = client.get("/api/journal/2024-12").json()
        if not record:
            assert state["days"] == {} and state["revisions"][DAY] == before
        response = client.post(API, json=request)
        assert response.status_code == 200
        if record:
            assert response.json() == record
        assert client.get("/api/journal/2024-12").json()["days"][DAY] == "23:59 · Synthetic memo"
