import json
import multiprocessing
import os
import stat
import subprocess
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.main import create_app

ORIGIN = "http://127.0.0.1:9876"
GET = {"x-mi-launcher": "1", "sec-fetch-site": "same-origin", "sec-fetch-mode": "same-origin"}
WRITE = {**GET, "origin": ORIGIN, "content-type": "application/json"}
ROOT = "/api/launcher"
EXE = r"C:\Program Files\Fixture\MiFake.exe"
OTHER = {"recipe_ftp": {"profiles": {"lab": {"host": "synthetic.invalid", "password": "p"}}}, "keep": [1, 2]}
# Odd spacing, a BOM and unicode must survive byte for byte outside the launcher section.
RAW_HEAD = '\ufeff{\n"recipe_ftp"  :   {"profiles":{"lab":{"host":"synthetic.invalid","password":"p"}}},\n  "keep": [1,2]'


@pytest.fixture
def fixture(tmp_path):
    config = tmp_path / "config" / "local.json"
    config.parent.mkdir()
    app = create_app(tmp_path / "data.db", tmp_path / "vault")
    app.state.launcher_config = config
    app.state.launcher_target = lambda raw: Path(raw) if raw == EXE else None
    with TestClient(app, base_url=ORIGIN, client=("127.0.0.1", 52111), raise_server_exceptions=False) as client:
        yield client, config


def send(client, method, path, body=None, headers=None):
    version = client.get(ROOT, headers=GET).json()["version"]
    payload = {"headers": {**WRITE, "x-mi-launcher-version": version, **(headers or {})}}
    if body is not None:
        payload["content"] = body if isinstance(body, (str, bytes)) else json.dumps(body)
    elif method == "DELETE":
        payload["headers"].pop("content-type", None)
    return client.request(method, path, **payload)


def listed(client):
    return client.get(ROOT, headers=GET).json()["items"]


def link(label="Example portal", url="https://portal.example.invalid:9443/library?view=a", **extra):
    return {"kind": "link", "label": label, "aliases": ["portal", " 포털 "], "url": url, **extra}


def test_link_add_edit_delete_without_other_sections_changing(fixture):
    client, config = fixture
    config.write_bytes((RAW_HEAD + "\n}\n").encode("utf-8"))
    head = RAW_HEAD.encode("utf-8")
    created = send(client, "POST", ROOT + "/entries", link())
    assert created.status_code == 201 and "url" not in created.json()
    key = created.json()["id"]
    saved = json.loads(config.read_text("utf-8").removeprefix("\ufeff"))
    assert saved["launcher"]["enabled"] is True and saved["launcher"]["link_origins"] == ["https://portal.example.invalid:9443"]
    assert saved["launcher"]["entries"][0]["aliases"] == ["portal", "포털"]
    assert config.read_bytes().startswith(head)
    item = listed(client)[0]
    assert item["id"] == key and item["url"].startswith("https://portal.example.invalid:9443/library")
    assert config.with_name("local.json.bak").read_bytes() == (RAW_HEAD + "\n}\n").encode("utf-8")

    edited = send(client, "PATCH", f"{ROOT}/entries/{key}", {"label": "Renamed", "aliases": [], "url": "https://other.example.invalid/a"})
    assert edited.status_code == 200
    saved = json.loads(config.read_text("utf-8").removeprefix("\ufeff"))
    assert saved["launcher"]["link_origins"] == ["https://other.example.invalid"], "unused origin is dropped"
    assert {k: v for k, v in saved.items() if k != "launcher"} == OTHER
    assert listed(client)[0]["label"] == "Renamed"

    assert send(client, "DELETE", f"{ROOT}/entries/{key}").status_code == 200
    assert listed(client) == []
    after = json.loads(config.read_text("utf-8").removeprefix("\ufeff"))
    assert after["launcher"]["entries"] == [] and after["launcher"]["link_origins"] == []
    assert config.read_bytes().startswith(head)


def test_creates_file_and_shared_origin_is_kept_until_last_link_is_gone(fixture):
    client, config = fixture
    a = send(client, "POST", ROOT + "/entries", link("A", "https://same.example.invalid/a")).json()["id"]
    b = send(client, "POST", ROOT + "/entries", link("B", "https://same.example.invalid/b")).json()["id"]
    assert send(client, "DELETE", f"{ROOT}/entries/{a}").status_code == 200
    assert json.loads(config.read_text("utf-8"))["launcher"]["link_origins"] == ["https://same.example.invalid"]
    assert send(client, "DELETE", f"{ROOT}/entries/{b}").status_code == 200
    assert json.loads(config.read_text("utf-8"))["launcher"]["link_origins"] == []


@pytest.mark.parametrize("url", [
    "javascript:alert(1)", "data:text/html,x", "file:///C:/x", "http://portal.example.invalid/", "https://user:pw@a.example.invalid/",
    "https://a.example.invalid/?token=abc", "https://a.example.invalid/a b", "//a.example.invalid/", "", "https://localhost./x",
    "https://a.example.invalid\\@b.example.invalid/", "https://" + "a" * 2100 + ".example.invalid/",
])
def test_unsafe_links_are_rejected_and_nothing_is_written(fixture, url):
    client, config = fixture
    response = send(client, "POST", ROOT + "/entries", link(url=url))
    assert response.status_code == 422
    assert not config.exists()
    assert url[:30] not in response.text or not url


def test_http_needs_the_existing_allow_http_policy(fixture):
    client, config = fixture
    config.write_text(json.dumps({"launcher": {"enabled": True, "allow_http": True}}), "utf-8")
    assert send(client, "POST", ROOT + "/entries", link(url="http://legacy.example.invalid:8080/x")).status_code == 201
    saved = json.loads(config.read_text("utf-8"))["launcher"]
    assert saved["allow_http"] is True and saved["link_origins"] == ["http://legacy.example.invalid:8080"]


def test_empty_label_unknown_fields_and_client_ids_are_rejected(fixture):
    client, config = fixture
    for body in ({**link(), "label": "  "}, {**link(), "id": "mine"}, {**link(), "kind": "x"}, {**link(), "aliases": "a"},
                 {**link(), "aliases": ["x" * 49]}, {**link(), "enable_apps": "yes"}, []):
        assert send(client, "POST", ROOT + "/entries", body).status_code == 422
    assert not config.exists()
    first = send(client, "POST", ROOT + "/entries", link()).json()["id"]
    second = send(client, "POST", ROOT + "/entries", link()).json()["id"]
    assert first != second, "ids are generated, never duplicated"


def test_program_requires_confirmation_and_a_valid_installed_path(fixture):
    client, config = fixture
    body = {"kind": "app", "label": "Tool", "aliases": ["t"], "exe": EXE}
    refused = send(client, "POST", ROOT + "/entries", body)
    assert refused.status_code == 409 and refused.json()["code"] == "apps_disabled" and EXE not in refused.text
    assert not config.exists()
    for exe in (r"C:\Windows\System32\cmd.exe", r"C:\Program Files\X\run.lnk", r"C:\Program Files\X\a.bat", r"\\server\share\a.exe",
                r"C:\Program Files\X\..\..\Temp\a.exe", r"C:\Program Files\Fixture\Missing.exe", "relative.exe",
                r"C:\Program Files\Python\python.exe", r"C:\Program Files\X\a.exe:stream"):
        response = send(client, "POST", ROOT + "/entries", {**body, "exe": exe, "enable_apps": True})
        assert response.status_code == 422 and exe not in response.text, exe
        assert not config.exists()
    ok = send(client, "POST", ROOT + "/entries", {**body, "enable_apps": True})
    assert ok.status_code == 201 and set(ok.json()) == {"id", "version"}
    saved = json.loads(config.read_text("utf-8"))["launcher"]
    assert saved["apps_enabled"] is True and saved["entries"][0]["exe"] == EXE
    entry = listed(client)[0]
    assert entry["kind"] == "app" and "exe" not in entry and EXE not in json.dumps(entry)
    # Editing the name never needs the path; a new path is checked again.
    assert send(client, "PATCH", f"{ROOT}/entries/{ok.json()['id']}", {"label": "Tool 2"}).status_code == 200
    bad = send(client, "PATCH", f"{ROOT}/entries/{ok.json()['id']}", {"exe": r"C:\Windows\x.exe"})
    assert bad.status_code == 422
    assert json.loads(config.read_text("utf-8"))["launcher"]["entries"][0]["exe"] == EXE


def test_write_guard_rejects_foreign_requests(fixture):
    client, config = fixture
    key = send(client, "POST", ROOT + "/entries", link()).json()["id"]
    snapshot = config.read_bytes()
    bad_headers = [
        {"origin": "http://evil.example.invalid"}, {"origin": "http://localhost:9876"}, {"sec-fetch-site": "cross-site"},
        {"sec-fetch-site": "same-site"}, {"x-mi-launcher": "0"}, {"host": "localhost:9876"}, {"x-forwarded-for": "10.0.0.1"},
        {"forwarded": "for=1.2.3.4"}, {"content-type": "text/plain"},
    ]
    for headers in bad_headers:
        for method, path, body in (("POST", "/entries", link()), ("PATCH", f"/entries/{key}", {"label": "x"}), ("DELETE", f"/entries/{key}", None)):
            if method == "DELETE" and "content-type" in headers:
                continue  # a bodiless DELETE has no content type to get wrong
            response = send(client, method, ROOT + path, body, headers)
            assert response.status_code in (403, 404, 405, 422), (headers, method, response.status_code)
            assert config.read_bytes() == snapshot, (headers, method)
    no_origin = {k: v for k, v in WRITE.items() if k != "origin"}
    assert client.post(ROOT + "/entries", headers=no_origin, content=json.dumps(link())).status_code == 403
    assert client.post(ROOT + "/entries?x=1", headers=WRITE, content=json.dumps(link())).status_code == 403
    assert client.post(ROOT + "/entries", headers=WRITE, content="x" * 9000).status_code == 413
    assert config.read_bytes() == snapshot


def test_remote_peer_and_alias_hosts_are_refused(tmp_path):
    config = tmp_path / "local.json"
    app = create_app(tmp_path / "data.db", tmp_path / "vault")
    app.state.launcher_config = config
    for base, peer in (("http://127.0.0.1:9876", ("203.0.113.9", 5000)), ("http://localhost:9876", ("127.0.0.1", 5000))):
        with TestClient(app, base_url=base, client=peer, raise_server_exceptions=False) as client:
            headers = {**WRITE, "origin": base}
            assert client.post(ROOT + "/entries", headers=headers, content=json.dumps(link())).status_code == 403
    assert not config.exists()


def test_unknown_missing_and_malformed_config(fixture):
    client, config = fixture
    assert send(client, "PATCH", f"{ROOT}/entries/nope", {"label": "x"}).status_code == 404
    assert send(client, "DELETE", f"{ROOT}/entries/nope").status_code == 404
    for text in ("not json", "[1]", '{"launcher": 5}', '{"launcher": {"entries": 3}}'):
        config.write_text(text, "utf-8")
        response = send(client, "POST", ROOT + "/entries", link())
        assert response.status_code == 409
        assert config.read_text("utf-8") == text, "a broken file is never overwritten"


def test_stale_or_missing_version_is_409_and_nothing_changes(fixture):
    client, config = fixture
    key = send(client, "POST", ROOT + "/entries", link()).json()["id"]
    snapshot = config.read_bytes()
    old = client.get(ROOT, headers=GET).json()["version"]
    assert send(client, "POST", ROOT + "/entries", link("Second")).status_code == 201
    saved = config.read_bytes()
    for method, path, body in (("POST", "/entries", link("Third")), ("PATCH", f"/entries/{key}", {"label": "x"}), ("DELETE", f"/entries/{key}", None)):
        stale = send(client, method, ROOT + path, body, {"x-mi-launcher-version": old})
        assert stale.status_code == 409 and stale.json()["code"] == "stale", method
        bare = {**WRITE}
        response = client.request(method, ROOT + path, headers=bare, **({"content": json.dumps(body)} if body else {}))
        assert response.status_code == 409 and response.json()["code"] == "stale", method
        assert config.read_bytes() == saved
    assert snapshot != saved


def test_backup_and_lock_files_are_git_ignored_and_keep_the_file_mode(fixture):
    client, config = fixture
    config.write_text("{}", "utf-8")
    os.chmod(config, 0o640 if os.name != "nt" else stat.S_IREAD | stat.S_IWRITE)
    assert send(client, "POST", ROOT + "/entries", link()).status_code == 201
    backup = config.with_name("local.json.bak")
    assert backup.read_text("utf-8") == "{}"
    assert stat.S_IMODE(backup.stat().st_mode) == stat.S_IMODE(config.stat().st_mode) or os.name == "nt"
    root = Path(__file__).resolve().parent.parent
    for name in ("config/local.json", "config/local.json.bak", "config/local.json.lock", "config/local.json.1a2b3c4d.tmp"):
        result = subprocess.run(["git", "check-ignore", "-q", name], cwd=root)
        assert result.returncode == 0, name + " must be ignored by git"


WORKER = """
import json, sys
sys.path.insert(0, sys.argv[1])
from pathlib import Path
from app import launcher_store as store
path, label, ready, go = Path(sys.argv[2]), sys.argv[3], Path(sys.argv[4]), Path(sys.argv[5])
body = {"kind": "link", "label": label, "aliases": [], "url": "https://" + label + ".example.invalid/x"}
version = store.version(path)
ready.write_text("1")
while not go.exists():
    pass
try:
    store.add_entry(path, body, lambda raw: None, version)
    print("ok")
except store.StoreError as exc:
    print(exc.code or "error")
"""


def run_workers(tmp_path, config, names, same_version):
    root = str(Path(__file__).resolve().parent.parent)
    script = tmp_path / "worker.py"
    script.write_text(WORKER, "utf-8")
    go = tmp_path / "go"
    procs, readies = [], []
    for name in names:
        ready = tmp_path / f"ready-{name}"
        readies.append(ready)
        procs.append(subprocess.Popen([sys.executable, str(script), root, str(config), name, str(ready), str(go)],
                                      stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True))
    import time
    while not all(r.exists() for r in readies):
        time.sleep(0.02)
    go.write_text("1")
    results = [p.communicate(timeout=60) for p in procs]
    assert all(out.strip() for out, _ in results), [err[-400:] for _, err in results]
    return [out.strip() for out, _ in results]


def test_two_processes_saving_at_once_never_lose_an_entry(tmp_path):
    config = tmp_path / "config" / "local.json"
    config.parent.mkdir()
    config.write_text('{"keep": 1}', "utf-8")
    outcomes = run_workers(tmp_path, config, ["alpha", "beta", "gamma", "delta"], True)
    saved = [entry["label"] for entry in json.loads(config.read_text("utf-8"))["launcher"]["entries"]]
    assert outcomes.count("ok") == len(saved) >= 1, (outcomes, saved)
    assert all(o in ("ok", "stale") for o in outcomes), outcomes
    assert json.loads(config.read_text("utf-8"))["keep"] == 1
    assert len(set(saved)) == len(saved)


def test_lock_wait_gives_up_with_busy_instead_of_overwriting(tmp_path, monkeypatch):
    from app import launcher_store as store
    config = tmp_path / "config" / "local.json"
    config.parent.mkdir()
    config.write_text("{}", "utf-8")
    monkeypatch.setattr(store, "LOCK_WAIT", 0.2)
    other = open(config.with_name("local.json.lock"), "a+b")
    assert store._try_lock(other)
    try:
        body = {"kind": "link", "label": "x", "aliases": [], "url": "https://x.example.invalid/"}
        with pytest.raises(store.StoreError) as raised:
            store.add_entry(config, body, lambda raw: None, store.version(config))
        assert raised.value.code == "busy" and raised.value.status == 409
    finally:
        store._unlock(other)
        other.close()
    assert config.read_text("utf-8") == "{}"


def test_list_and_version_come_from_one_read(fixture, monkeypatch):
    """A change landing right after the file is read must not give the old list a newer version."""
    client, config = fixture
    key = send(client, "POST", ROOT + "/entries", link("Original")).json()["id"]
    original = config.read_bytes()
    changed = json.loads(original)
    changed["launcher"]["entries"][0]["label"] = "Changed elsewhere"
    outside = json.dumps(changed).encode("utf-8")
    real_bytes, real_text = Path.read_bytes, Path.read_text
    state = {"armed": True}

    def swap(self):
        if self == config and state["armed"]:
            state["armed"] = False
            config.write_bytes(outside)

    def read_bytes(self):
        data = real_bytes(self)
        swap(self)
        return data

    def read_text(self, *args, **kwargs):
        data = real_text(self, *args, **kwargs)
        swap(self)
        return data

    monkeypatch.setattr(Path, "read_bytes", read_bytes)
    monkeypatch.setattr(Path, "read_text", read_text)
    listing = client.get(ROOT, headers=GET).json()
    monkeypatch.undo()
    assert listing["items"][0]["label"] == "Original", "the list is the snapshot that was read"
    stale = client.patch(f"{ROOT}/entries/{key}", headers={**WRITE, "x-mi-launcher-version": listing["version"]},
                         content=json.dumps({"label": "Overwrite attempt"}))
    assert stale.status_code == 409 and stale.json()["code"] == "stale"
    assert json.loads(config.read_bytes())["launcher"]["entries"][0]["label"] == "Changed elsewhere"
    delete = client.delete(f"{ROOT}/entries/{key}", headers={**WRITE, "x-mi-launcher-version": listing["version"]})
    assert delete.status_code == 409 and json.loads(config.read_bytes())["launcher"]["entries"]
