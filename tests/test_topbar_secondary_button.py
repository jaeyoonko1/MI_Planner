"""V-066: the top-bar shortcut button is secondary, so a screen's own main action is the only blue fill."""
import re
from pathlib import Path

CSS = Path(__file__).resolve().parents[1] / "web" / "css" / "launcher.css"


def test_top_bar_shortcut_button_uses_the_quiet_surface_not_the_blue_fill():
    css = CSS.read_text(encoding="utf-8")
    rule = re.search(r"^#launcher-trigger \{([^}]*)\}", css, re.M)
    assert rule, "#launcher-trigger rule"
    assert "background: var(--panel-2)" in rule.group(1)
    assert "var(--blue-s)" not in rule.group(1)
