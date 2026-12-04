"""Exclude only supported, unambiguous conditional metadata from search text."""
from __future__ import annotations

from collections import Counter
import json
import math
import re

_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}")
_FENCE = re.compile(r"^ {0,3}(`{3,}|~{3,})(.*)$")


def _only(value: object, keys: set[str]) -> bool:
    return isinstance(value, dict) and value.keys() <= keys


def _ids(value: object, maximum: int) -> bool:
    return (isinstance(value, list) and 0 < len(value) <= maximum
            and all(isinstance(item, str) and _ID.fullmatch(item) for item in value)
            and len(set(value)) == len(value))


def _condition(value: object) -> bool:
    if not isinstance(value, dict):
        return False
    kind = value.get("kind")
    if not isinstance(kind, str):
        return False
    if kind == "number":
        operator, operands = value.get("operator"), value.get("operands")
        return (_only(value, {"kind", "operator", "operands"}) and isinstance(operator, str)
                and operator in {"eq", "ne", "gt", "gte", "lt", "lte", "between", "notBetween"}
                and isinstance(operands, list) and len(operands) == (2 if operator in {"between", "notBetween"} else 1)
                and all(_number(item) for item in operands)
                and (len(operands) == 1 or operands[0] <= operands[1]))
    if kind == "text":
        text = value.get("text")
        return (_only(value, {"kind", "operator", "text"}) and isinstance(value.get('operator'), str) and value.get("operator") in {"eq", "contains"}
                and isinstance(text, str) and 0 < len(text.encode("utf-16-le", "surrogatepass")) <= 512)
    if kind in {"blank", "error"}:
        return _only(value, {"kind"})
    if kind == "formula":
        source = value.get("formula")
        return (_only(value, {"kind", "formula"}) and isinstance(source, str)
                and re.fullmatch(r"=[^\r\n]+", source) is not None
                and len(source.encode("utf-16-le", "surrogatepass")) <= 8192)
    return False


def _number(value: object) -> bool:
    try:
        return type(value) in (int, float) and math.isfinite(value)
    except OverflowError:
        return False


def _definition(value: object) -> bool:
    if (not _only(value, {"version", "tableId", "rules"}) or type(value.get("version")) not in (int, float)
            or value["version"] != 1 or not isinstance(value.get("tableId"), str)
            or not _ID.fullmatch(value["tableId"]) or not isinstance(value.get("rules"), list)
            or len(value["rules"]) > 64):
        return False
    seen: set[str] = set()
    for rule in value["rules"]:
        if (not _only(rule, {"id", "rowIds", "columnIds", "condition", "style", "enabled", "stopIfTrue"})
                or not isinstance(rule.get("id"), str) or not _ID.fullmatch(rule["id"]) or rule["id"] in seen
                or not _ids(rule.get("rowIds"), 1000) or not _ids(rule.get("columnIds"), 60)
                or len(rule["rowIds"]) * len(rule["columnIds"]) > 10000
                or type(rule.get("enabled")) is not bool or type(rule.get("stopIfTrue")) is not bool
                or not _condition(rule.get("condition")) or not _only(rule.get("style"), {"background-color", "color", "font-weight"})
                or not rule["style"]):
            return False
        for key, setting in rule["style"].items():
            if not isinstance(setting, str) or (setting != "bold" if key == "font-weight" else re.fullmatch(r"#[0-9a-fA-F]{6}", setting) is None):
                return False
        seen.add(rule["id"])
    return True


def project(text: str) -> str:
    if "mi-excel-conditional" not in text:
        return text
    lines = text.splitlines(keepends=True)
    candidates: list[tuple[int, int, dict, bool]] = []
    index = 0
    while index < len(lines):
        line = lines[index].rstrip("\r\n")
        if line.lstrip().startswith("<!--"):
            while index < len(lines) and "-->" not in lines[index]:
                index += 1
            index += 1
            continue
        match = _FENCE.fullmatch(line)
        if not match:
            index += 1
            continue
        start = index
        marker, info = match.groups()
        close = re.compile(rf"^ {{0,3}}{marker[0]}{{{len(marker)},}}[ \t]*$")
        index += 1
        while index < len(lines) and not close.fullmatch(lines[index].rstrip("\r\n")):
            index += 1
        if line.startswith(marker) and info.rstrip(" \t") == "mi-excel-conditional" and index < len(lines):
            source = "".join(lines[start:index + 1]).rstrip("\r\n")
            try:
                payload = json.loads("".join(lines[start + 1:index]))
            except (ValueError, RecursionError):
                payload = None
            if isinstance(payload, dict) and isinstance(payload.get("tableId"), str):
                candidates.append((start, index + 1, payload, len(source.encode("utf-16-le", "surrogatepass")) <= 1024 * 1024 and _definition(payload)))
        index += 1
    counts = Counter(payload["tableId"] for _, _, payload, _ in candidates)
    for start, end, payload, valid in candidates:
        if valid and counts[payload["tableId"]] == 1:
            for index in range(start, end):
                lines[index] = re.sub(r"[^\r\n]", "", lines[index])
    return "".join(lines)
