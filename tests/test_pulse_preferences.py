import json

import pytest

from app.pulse_preferences import DEFAULT_PINS, Preferences


@pytest.mark.parametrize("contents", [b"{", b"\xff", b"null", b"[]", b'{"custom":null,"unknown":1}'])
def test_preferences_recovers_to_safe_defaults(tmp_path, contents):
    path = tmp_path / "preferences.json"
    path.write_bytes(contents)
    settings = Preferences.load(path)
    assert settings.defaults == DEFAULT_PINS and settings.custom == {}
    assert len(settings.profile) == 43 and not settings.hotkey


def test_preferences_preserves_valid_fields_and_rejects_bad_pins_and_types(tmp_path):
    path = tmp_path / "preferences.json"
    pin = {"kind": "note", "path": "Synthetic/Note", "label": "Synthetic note", "created": "old"}
    path.write_text(json.dumps({
        "profile": "a" * 43, "limit": True, "opacity": "85", "position": [],
        "topmost": False, "alerts": "false", "hotkey": True, "key": {"bad": "value"}, "unknown": 1,
        "defaults": [[], "note-invalid", "note-good", "today", "note-good", "note-escape"],
        "custom": {"note-invalid": "str", "note-good": pin, "note-escape": {**pin, "path": "../Note"}},
    }), encoding="utf-8")
    settings = Preferences.load(path)
    assert settings.profile == "a" * 43 and settings.defaults == ["note-good", "today"]
    assert settings.custom == {"note-good": pin}
    assert (settings.limit, settings.opacity, settings.position) == (4, 100, "top-right")
    assert (settings.topmost, settings.alerts, settings.hotkey) == (False, True, False)
    settings.defaults = []
    settings.save(path)
    assert Preferences.load(path) == settings
