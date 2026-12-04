"""V-063: no auxiliary text below 12px (only the compact density may use 11px, through --fs-min)."""
import re
from pathlib import Path

CSS = Path(__file__).resolve().parents[1] / "web" / "css"
# decorative glyphs / thumbnails that are not reading text
ALLOWED = {("doi.css", "8px"), ("ppt.css", "8.5px")}


def test_no_text_size_below_12px_outside_the_allowed_decorations():
    bad = []
    for sheet in CSS.glob("*.css"):
        text = sheet.read_text(encoding="utf-8")
        for match in re.finditer(r"font-size:\s*([\d.]+)px|font:[^;{}]*?\b([\d.]+)px", text):
            size = match.group(1) or match.group(2)
            if float(size) < 12 and (sheet.name, size + "px") not in ALLOWED:
                bad.append((sheet.name, size + "px"))
    assert not bad, bad


def test_the_minimum_is_one_token_and_only_compact_density_lowers_it():
    theme = (CSS / "theme.css").read_text(encoding="utf-8")
    screens = (CSS / "screens.css").read_text(encoding="utf-8")
    assert re.search(r"--fs-min:\s*12px", theme)
    assert re.search(r'\[data-density="compact"\]\s*\{[^}]*--fs-min:\s*11px', screens)
    assert not re.search(r'\[data-density="(?:cozy)"\][^}]*--fs-min', screens)
