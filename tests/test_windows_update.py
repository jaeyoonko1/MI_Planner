import json
import os
import shutil
import socket
import sqlite3
import subprocess
import sys
import venv
from contextlib import closing, contextmanager, nullcontext
from pathlib import Path
from threading import Event
from urllib.error import HTTPError
from urllib.request import ProxyHandler, build_opener

import pytest
import uvicorn

from app import db, recovery, windows_update as update
from app.vault import Vault


APP = r"""
import json
import sqlite3

async def app(scope, receive, send):
    if scope["type"] == "lifespan":
        await receive()
        if VERSION == "broken":
            raise RuntimeError("synthetic startup failure")
        with sqlite3.connect("data/mi_planner.db") as conn:
            conn.execute("CREATE TABLE IF NOT EXISTS update_probe (version TEXT)")
            conn.execute("INSERT INTO update_probe VALUES (?)", (VERSION,))
        await send({"type": "lifespan.startup.complete"})
        await receive()
        await send({"type": "lifespan.shutdown.complete"})
        return
    await send({"type": "http.response.start", "status": 200, "headers": []})
    await send({"type": "http.response.body",
                "body": json.dumps({"status": "ok", "version": VERSION}).encode()})
"""
SYNTHETIC_SITE = Path(uvicorn.__file__).resolve().parents[1]


def git(root, *args):
    return subprocess.check_output(
        ["git", "-c", "user.name=Synthetic", "-c", "user.email=test@example.invalid", *args],
        cwd=root, encoding="utf-8", stderr=subprocess.PIPE,
    ).strip()


def commit(origin, version, requirements=""):
    (origin / "app/main.py").write_text(f"VERSION = {version!r}\n" + APP, encoding="utf-8")
    (origin / "requirements.txt").write_text(requirements, encoding="utf-8")
    git(origin, "add", "app", "requirements.txt")
    git(origin, "commit", "-m", version)
    return git(origin, "rev-parse", "HEAD")


def prepare_synthetic_runtime(candidate, *, install_path=False):
    builder = venv.EnvBuilder(with_pip=False)
    builder.create(candidate / ".venv")
    python = candidate / update.PYTHON
    site = subprocess.check_output(
        [str(python), "-c", "import sysconfig; print(sysconfig.get_path('purelib'))"], text=True,
    ).strip()
    if install_path:
        (Path(site) / "synthetic-runtime.pth").write_text(str(SYNTHETIC_SITE), encoding="utf-8")
        return python, None
    return python, SYNTHETIC_SITE


@pytest.fixture
def installation(tmp_path, monkeypatch):
    if shutil.which("git") is None:
        pytest.skip("Git is required for an isolated update")
    origin = tmp_path / "로컬 원격"
    source = tmp_path / "기존 설치"
    origin.mkdir()
    git(origin, "init", "-b", "main")
    (origin / "app").mkdir()
    (origin / "app/__init__.py").touch()
    before = commit(origin, "old")
    git(tmp_path, "clone", "--", str(origin), str(source))
    db.init_db(source / recovery.DATABASE)
    Vault(source / "vault").create("", "합성", content="preserved")
    (source / "config").mkdir()
    (source / "config/local.json").write_text('{"synthetic":true}', encoding="utf-8")
    with socket.socket() as free:
        free.bind(("127.0.0.1", 0))
        monkeypatch.setattr(update, "PORT", free.getsockname()[1])
    return origin, source, before


def get(url):
    with build_opener(ProxyHandler({})).open(url, timeout=3) as response:
        return json.load(response)


def test_restart_does_not_mark_unverified_previous_generation(tmp_path, monkeypatch):
    token = "a" * 32
    (tmp_path / "current").write_text(f"{token}:42:{'b' * 32}", encoding="ascii")
    monkeypatch.setattr(update, "_listener_pid", lambda key: 41)
    with socket.socket() as foreign:
        foreign.bind((update.HOST, 0))
        foreign.listen()
        monkeypatch.setattr(update, "PORT", foreign.getsockname()[1])
        with pytest.raises(update.UpdateError, match="포트"):
            update._request_local_restart(tmp_path, update._read_local_run(tmp_path))
        assert not (tmp_path / f"stop-{token}").exists()


def test_restart_coalesces_after_lock_only_when_replacement_owns_port(tmp_path, monkeypatch):
    old = update.LocalRun("a" * 32, 41, "b" * 32)
    new = update.LocalRun("c" * 32, 42, "d" * 32)
    reads = iter([old, new])
    monkeypatch.setattr(update, "_read_local_run", lambda state: next(reads))
    monkeypatch.setattr(update, "_listener_pid", lambda key: 42)
    monkeypatch.setattr(update, "_desktop_launch_lock", nullcontext)

    def unexpected_start(*args, **kwargs):
        pytest.fail("a second replacement was requested")

    monkeypatch.setattr(update, "_request_local_restart", unexpected_start)
    assert update.execute(tmp_path, "run", browser=False, restart=True) == 0


def test_desktop_handoff_keeps_checkout_until_a_new_install_is_selected(tmp_path, monkeypatch):
    checkout = tmp_path / "checkout"
    state = checkout / ".mi-update"
    state.mkdir(parents=True)
    active = state / "active"
    old = tmp_path / ("MI_Planner-release-" + "a" * 32)
    new = tmp_path / ("MI_Planner-release-" + "b" * 32)
    old.mkdir()
    new.mkdir()
    active.write_text(old.name, encoding="ascii")
    handoff = iter((True, False, False))
    monkeypatch.setattr(update, "_request_local_restart", lambda *args, **kwargs: next(handoff))
    monkeypatch.setattr(update, "_require_free_port", lambda: None)
    monkeypatch.setattr(update, "_desktop_launch_lock", nullcontext)
    sources = []

    def serve(source, *args, **kwargs):
        sources.append(source)
        return 0

    monkeypatch.setattr(update, "_serve_current", serve)
    assert update.execute(checkout, "run", browser=False, restart=True) == 0
    assert update.execute(checkout, "run", browser=False, restart=True) == 0
    assert active.read_text(encoding="ascii") == old.name
    active.write_text(new.name, encoding="ascii")
    assert update.execute(checkout, "run", browser=False, restart=True) == 0
    assert sources == [checkout, checkout, new]


@pytest.mark.skipif(os.name != "nt", reason="Windows desktop start uses a named mutex")
def test_restart_checks_even_a_free_port_under_the_desktop_mutex(tmp_path, monkeypatch):
    held = False

    @contextmanager
    def desktop_lock():
        nonlocal held
        held = True
        try:
            yield
        finally:
            held = False

    def require_free_port():
        assert held

    def serve(*args, **kwargs):
        assert held
        return 0

    monkeypatch.setattr(update, "_desktop_launch_lock", desktop_lock)
    monkeypatch.setattr(update, "_require_free_port", require_free_port)
    monkeypatch.setattr(update, "_serve_current", serve)
    assert update.execute(tmp_path, "run", browser=False, restart=True) == 0
    assert not held


def observed_browser(monkeypatch):
    sessions = []
    underlying = update._server
    seen = []

    @contextmanager
    def launch(*args, **kwargs):
        with underlying(*args, **kwargs) as process:
            sessions.append(process)
            yield process

    def browser(url):
        seen.append(get(url + "/")["version"])
        sessions[-1].stdin.close()

    monkeypatch.setattr(update, "_server", launch)
    monkeypatch.setattr(update.webbrowser, "open", browser)
    return seen


@pytest.mark.skipif(os.name != "nt", reason="requires Windows Pulse profiles")
def test_update_copies_only_previous_install_pulse_choice(installation, tmp_path, monkeypatch):
    from app import pulse_rendezvous as ipc

    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path / "pulse-profile"))
    origin, source, _ = installation
    commit(origin, "new")
    old = ipc.Scope(source / recovery.DATABASE, source / "vault", update.PORT, root=source)
    ipc.write(old.preference, enabled=False)
    other = ipc.Scope(source / recovery.DATABASE, source / "vault", update.PORT, root=origin)
    ipc.write(other.preference, enabled=False)
    plan = update.check_update(source, str(origin))
    assert plan is not None
    observed_browser(monkeypatch)

    def prepare_with_latest_choice(root):
        ipc.write(old.preference, enabled=True)
        return prepare_synthetic_runtime(root)

    assert update.execute(source, "update", candidate=plan, prepare_runtime=prepare_with_latest_choice) == 0
    staged = update.selected_install(source)
    new = ipc.Scope(staged / recovery.DATABASE, staged / "vault", update.PORT, root=staged)
    assert staged != source and new.source != old.source
    assert new.preference != old.preference and new.event("owner", "slot") != old.event("owner", "slot")
    assert ipc.read(new.preference) == ipc.read(old.preference) == {"enabled": True}
    assert new.predecessors() == {old.key: old.source}
    assert ipc.read(other.preference) == {"enabled": False}
    other_port = 1 if update.PORT != 1 else 2
    assert ipc.read(ipc.Scope(staged / recovery.DATABASE, staged / "vault", other_port, root=staged).preference) == {}


def test_update_checks_against_local_origin_and_keeps_old_installation(installation, monkeypatch):
    origin, source, old = installation
    target = commit(origin, "new")
    daily = recovery.daily(source / recovery.DATABASE, source / "vault", source / "backups")
    original_data = (source / recovery.DATABASE).read_bytes()
    with socket.socket() as listener:
        listener.bind((update.HOST, update.PORT))
        listener.listen()
        plan = update.check_update(source, str(origin))
        assert plan.target == target
        assert update.execute(source, "update", candidate=plan) == 1

    probes = observed_browser(monkeypatch)
    replace = update.replace_content

    def verify_gate(pointer, value):
        with pytest.raises(HTTPError) as blocked:
            get(f"http://{update.HOST}:{update.PORT}/")
        assert blocked.value.code == 503
        replace(pointer, value)

    monkeypatch.setattr(update, "replace_content", verify_gate)
    ready = Event()
    ready_roots = []

    def on_ready(code_root):
        ready_roots.append(code_root)
        ready.set()

    assert update.execute(
        source, "update", candidate=plan, prepare_runtime=prepare_synthetic_runtime, on_ready=on_ready,
    ) == 0
    assert probes == ["new"]
    selected = update.selected_install(source)
    assert ready.wait(2)
    assert ready_roots == [selected]
    assert git(selected, "rev-parse", "HEAD") == target
    assert git(source, "rev-parse", "HEAD") == old
    assert (source / recovery.DATABASE).read_bytes() == original_data
    assert (selected / "config/local.json").read_bytes() == (source / "config/local.json").read_bytes()
    with closing(sqlite3.connect(selected / recovery.DATABASE)) as conn:
        assert conn.execute("SELECT version FROM update_probe").fetchall() == [("new",)]
    assert daily.exists()
    assert len(list((source / "backups").glob("*before-update*.zip"))) == 1
    commit(origin, "broken")
    second_plan = update.check_update(source, str(origin))
    assert second_plan.source == selected
    assert update.execute(source, "update", candidate=second_plan, prepare_runtime=prepare_synthetic_runtime) == 1
    assert update.selected_install(source) == selected
    assert update.execute(source, "run", prepare_runtime=lambda root: (root / update.PYTHON, SYNTHETIC_SITE)) == 0
    assert probes == ["new", "new"]


@pytest.mark.parametrize("failure", ["restore", "dependency", "startup", "switch", "interrupt"])
def test_failed_update_runs_previous_version_and_preserves_backup(installation, monkeypatch, capsys, failure):
    origin, source, old = installation
    commit(origin, "broken" if failure == "startup" else "new")
    original_data = (source / recovery.DATABASE).read_bytes()
    plan = update.check_update(source, str(origin))
    prepare_synthetic_runtime(source, install_path=True)
    probes = observed_browser(monkeypatch)

    def fail(*args):
        if failure == "interrupt":
            raise KeyboardInterrupt
        raise PermissionError("synthetic failure")

    with monkeypatch.context() as patch:
        if failure in ("restore", "interrupt"):
            patch.setattr(recovery, "restore", fail)
        elif failure == "switch":
            patch.setattr(update, "replace_content", fail)
        runtime = fail if failure == "dependency" else prepare_synthetic_runtime
        assert update.execute(source, "update", candidate=plan, prepare_runtime=runtime) == (
            130 if failure == "interrupt" else 1
        )
    captured = capsys.readouterr()
    assert "검증 백업" in captured.err
    assert "준비 폴더" in captured.err
    assert str(source / "run.bat") in captured.err
    assert not (source / ".mi-update/active").exists()
    assert (source / recovery.DATABASE).read_bytes() == original_data
    assert git(source, "rev-parse", "HEAD") == old
    backup, = (source / "backups").glob("*before-update*.zip")
    restored = recovery.restore(backup, source.parent / "확인용 복원")
    assert Vault(restored / "vault").read("합성")["content"] == "preserved"
    assert update.execute(source, "run") == 0
    assert probes == ["old"]
    if failure == "switch":
        assert update.execute(source, "update", candidate=plan, prepare_runtime=prepare_synthetic_runtime) == 0
        assert probes == ["old", "new"]
        assert len(list((source / "backups").glob("*before-update*.zip"))) == 2


def test_origin_and_dirty_checks_do_not_create_backup(installation):
    origin, source, _ = installation
    commit(origin, "new")
    with pytest.raises(update.UpdateError, match="승인된"):
        update.check_update(source, str(source.parent / "다른 원격"))
    candidate = update.check_update(source, str(origin))
    (source / "requirements.txt").write_text("synthetic-dirty", encoding="utf-8")
    assert update.execute(source, "update", candidate=candidate) == 1
    assert not (source / "backups").exists()
    git(source, "add", "requirements.txt")
    git(source, "commit", "-m", "synthetic local change")
    with pytest.raises(update.UpdateError, match="이어 붙일 수 없습니다"):
        update.check_update(source, str(origin))
    assert not (source / "backups").exists()


def test_update_rejects_a_db_commit_after_backup(installation, monkeypatch):
    origin, source, old = installation
    commit(origin, "new")
    plan = update.check_update(source, str(origin))
    probes = observed_browser(monkeypatch)

    def changed_after_backup(candidate):
        with closing(sqlite3.connect(source / recovery.DATABASE)) as conn:
            conn.execute("INSERT INTO settings (key, value) VALUES ('synthetic-during-update', 'kept')")
            conn.commit()
        return prepare_synthetic_runtime(candidate)

    assert update.execute(source, "update", candidate=plan, prepare_runtime=changed_after_backup) == 1
    assert not probes
    assert update.selected_install(source) == source
    assert git(source, "rev-parse", "HEAD") == old
    with closing(sqlite3.connect(source / recovery.DATABASE)) as conn:
        assert conn.execute("SELECT value FROM settings WHERE key='synthetic-during-update'").fetchone() == ("kept",)


def test_existing_runtime_starts_without_git(installation, monkeypatch):
    _, source, _ = installation
    prepare_synthetic_runtime(source, install_path=True)
    (source / ".git").rename(source / ".git-synthetic-disabled")
    probes = observed_browser(monkeypatch)
    assert update.execute(source, "run") == 0
    assert probes == ["old"]


def test_no_browser_for_update_and_active_runtime(installation, monkeypatch):
    origin, source, _ = installation
    commit(origin, "new")
    plan = update.check_update(source, str(origin))
    underlying = update._server
    servers = []
    ready = []

    @contextmanager
    def launch(*args, **kwargs):
        with underlying(*args, **kwargs) as process:
            servers.append(process)
            yield process

    def on_ready(code_root):
        try:
            ready.append((code_root, get(f"http://{update.HOST}:{update.PORT}/")["version"]))
        finally:
            servers[-1].stdin.close()

    def unexpected_browser(_url):
        pytest.fail("NoBrowser launch opened a browser")

    monkeypatch.setattr(update, "_server", launch)
    monkeypatch.setattr(update.webbrowser, "open", unexpected_browser)
    def runtime(_root):
        return Path(sys.executable), SYNTHETIC_SITE

    assert update.execute(source, "update", candidate=plan, prepare_runtime=runtime, on_ready=on_ready, browser=False) == 0
    selected = update.selected_install(source)
    assert update.execute(source, "run", prepare_runtime=runtime, on_ready=on_ready, browser=False) == 0
    assert ready == [(selected, "new"), (selected, "new")]


def test_bundle_failure_and_help_point_to_start(tmp_path, monkeypatch, capsys):
    (tmp_path / ".mi-deploy").mkdir()
    (tmp_path / "START.bat").write_bytes(b"@echo off\r\nexit /b 0\r\n")
    monkeypatch.setattr(update, "_require_free_port", lambda: None)

    def fail(_root):
        raise OSError("synthetic bootstrap failure")

    assert update.execute(tmp_path, "run", prepare_runtime=fail, browser=False) == 1
    error = capsys.readouterr().err
    assert str(tmp_path / "START.bat") in error
    assert ".\\START.bat -NoBrowser" in error
    assert "run.bat" not in error
    monkeypatch.setattr(update.db, "ROOT", tmp_path)
    monkeypatch.setattr(sys, "argv", ["windows_update", "--help"])
    with pytest.raises(SystemExit) as finished:
        update.main()
    assert finished.value.code == 0
    assert ".\\START.bat -NoBrowser" in capsys.readouterr().out


@pytest.mark.skipif(os.name != "nt", reason="normal batch is Windows-only")
def test_update_batch_preserves_original_on_offline_requirement_failure(installation):
    origin, source, old = installation
    commit(origin, "new", "mi-planner-synthetic-wheel-does-not-exist==0.0.0\n")
    (source / "wheels").mkdir()
    prepare_synthetic_runtime(source, install_path=True)
    original_env = (source / ".venv/pyvenv.cfg").read_bytes()
    project = Path(__file__).resolve().parents[1]
    for name in ("db.py", "install_state.py", "recovery.py", "vault_content.py", "windows_update.py"):
        shutil.copyfile(project / "app" / name, source / "app" / name)
    helper = source / "app/windows_update.py"
    helper.write_text(helper.read_text(encoding="utf-8").replace("PORT = 8765", f"PORT = {update.PORT}"), encoding="utf-8")
    shutil.copyfile(project / "update.bat", source / "update.bat")
    outcome = subprocess.run(
        ["cmd.exe", "/d", "/c", ".\\update.bat"], cwd=source, input=b"\r\n",
        capture_output=True, timeout=90,
    )
    assert outcome.returncode == 1, (outcome.stdout, outcome.stderr)
    assert not (source / ".mi-update/active").exists()
    assert git(source, "rev-parse", "HEAD") == old
    assert (source / ".venv/pyvenv.cfg").read_bytes() == original_env
    staged, = source.parent.glob("MI_Planner-release-*")
    assert b"No matching distribution found" in (staged / "mi-update.log").read_bytes()
    assert len(list((source / "backups").glob("*before-update*.zip"))) == 1
