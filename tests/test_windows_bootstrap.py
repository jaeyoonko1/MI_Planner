import os
import shutil
import subprocess
from contextlib import nullcontext
from dataclasses import dataclass
from pathlib import Path
from types import SimpleNamespace

import pytest

import app
from app import windows_bootstrap as bootstrap


@dataclass
class Candidate:
    source: Path
    current: str = "before"
    target: str = "after"
    origin: str = "https://example.invalid/planner.git"
    ref: str = "synthetic"


class UpdateError(Exception):
    pass


@pytest.mark.parametrize("failure", [False, True])
def test_attempt_is_throttled_and_only_saves_a_checked_candidate(tmp_path, monkeypatch, failure):
    state = tmp_path / bootstrap.STATE
    state.mkdir()
    origin = Candidate.origin
    calls = []

    def check(root, approved_origin, timeout):
        calls.append((root, approved_origin, timeout))
        assert bootstrap.read_json(state / "update-attempt.json") == now
        if failure:
            raise UpdateError("sensitive proxy response")
        return Candidate(tmp_path)

    now = 200_000
    monkeypatch.setattr(bootstrap.time, "time", lambda: now)
    updater = SimpleNamespace(check_update=check, UpdateError=UpdateError, InstallStateError=UpdateError)
    bootstrap.check_daily(tmp_path, tmp_path, updater)
    assert calls == []

    config = tmp_path / "config/local.json"
    config.parent.mkdir()
    bootstrap.atomic_json(config, {"windows_update": {"auto_check": True, "approved_origin": origin}})
    bootstrap.check_daily(tmp_path, tmp_path, updater)
    assert calls == [(tmp_path, origin, 8)]
    candidate = state / "update-candidate.json"
    if failure:
        assert not candidate.exists()
        assert "sensitive" not in (state / "bootstrap.log").read_text(encoding="utf-8")
    else:
        assert bootstrap.read_json(candidate)["source"] == str(tmp_path)

    now += 86_399
    bootstrap.check_daily(tmp_path, tmp_path, updater)
    assert len(calls) == 1
    now += 1
    bootstrap.check_daily(tmp_path, tmp_path, updater)
    assert len(calls) == 2


def test_candidate_applies_on_a_later_start_and_failure_falls_back(tmp_path, monkeypatch):
    state = tmp_path / bootstrap.STATE
    state.mkdir()
    (tmp_path / ".git").mkdir()
    monkeypatch.setattr(bootstrap, "update_origin", lambda _root: Candidate.origin)
    monkeypatch.setattr(bootstrap, "launch_lock", lambda _state: nullcontext())
    monkeypatch.setattr(bootstrap, "prepare_environment", lambda *_args, **_kwargs: (Path("python"), None))
    events = []

    def check(root, origin, timeout):
        events.append("check")
        return Candidate(root)

    def execute(root, action, *, candidate, prepare_runtime, on_ready, browser):
        assert root == tmp_path and action == "update" and candidate == Candidate(tmp_path)
        assert prepare_runtime(tmp_path) == (Path("python"), None)
        assert browser is False
        events.append("failed update")
        return 1

    updater = SimpleNamespace(check_update=check, execute=execute, UpdateCandidate=Candidate,
                              UpdateError=UpdateError, InstallStateError=UpdateError)
    monkeypatch.setattr(app, "windows_update", updater, raising=False)
    monkeypatch.setattr(bootstrap.threading, "Thread", lambda target, args, daemon: (
        SimpleNamespace(start=lambda: target(*args))
    ))

    def run(_root, _python, _site, *, port, browser, on_ready):
        events.append("ready")
        on_ready()
        return 0

    monkeypatch.setattr(bootstrap, "run_local", run)
    options = SimpleNamespace(port=bootstrap.PORT, repair=False, check=False, no_browser=True)
    assert bootstrap.launch(tmp_path, options) == 0
    assert events == ["ready", "check"]
    assert bootstrap.launch(tmp_path, options) == 0
    assert events == ["ready", "check", "failed update", "ready"]
    assert not (state / "update-candidate.json").exists()


def test_update_setting_refuses_credential_url(tmp_path):
    config = tmp_path / "config/local.json"
    config.parent.mkdir()
    bootstrap.atomic_json(config, {
        "windows_update": {
            "auto_check": True,
            "approved_origin": "https://secret@example.invalid/planner.git",
        }
    })
    assert bootstrap.update_origin(tmp_path) == ""


def test_active_release_receives_no_browser(tmp_path, monkeypatch):
    (tmp_path / ".git").mkdir()
    state = tmp_path / ".mi-update"
    state.mkdir()
    (state / "active").write_text("synthetic", encoding="utf-8")
    monkeypatch.setattr(bootstrap, "launch_lock", lambda _state: nullcontext())
    monkeypatch.setattr(bootstrap, "update_origin", lambda _root: Candidate.origin)
    calls = []

    def execute(root, action, *, prepare_runtime, on_ready, browser):
        calls.append((root, action, browser))
        return 0

    updater = SimpleNamespace(selected_install=lambda root: root, execute=execute, InstallStateError=UpdateError)
    monkeypatch.setattr(app, "windows_update", updater, raising=False)
    options = SimpleNamespace(port=bootstrap.PORT, repair=False, check=False, no_browser=True)
    assert bootstrap.launch(tmp_path, options) == 0
    assert calls == [(tmp_path, "run", False)]


@pytest.mark.skipif(os.name != "nt", reason="START batch requires Windows")
def test_crlf_start_help_works_without_python_or_wheels(tmp_path):
    project = Path(__file__).resolve().parents[1]
    (tmp_path / ".mi-deploy").mkdir()
    (tmp_path / "scripts").mkdir()
    shutil.copyfile(project / "scripts/windows_bootstrap.ps1", tmp_path / "scripts/windows_bootstrap.ps1")
    batch = (project / "START.bat").read_bytes().replace(b"\r\n", b"\n").replace(b"\n", b"\r\n")
    (tmp_path / "START.bat").write_bytes(batch)
    result = subprocess.run(
        ["cmd.exe", "/d", "/c", ".\\START.bat", "-Help"], cwd=tmp_path, capture_output=True, timeout=20,
    )
    assert result.returncode == 0, result.stderr
    assert b".\\START.bat -NoBrowser" in result.stdout
    assert b".\\REPAIR.bat" in result.stdout
    assert not list((tmp_path / ".mi-deploy").iterdir())
