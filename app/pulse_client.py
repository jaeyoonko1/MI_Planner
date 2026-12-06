"""Durable, source-bound quick memo drafts and direct loopback transport."""
from __future__ import annotations

import json
from dataclasses import asdict, dataclass, replace
from datetime import datetime
from http.client import HTTPConnection
from pathlib import Path
from urllib.parse import urlencode
from uuid import uuid4

from app.vault import content_revision
from app.vault_content import replace_content


@dataclass(frozen=True)
class Draft:
    source: str
    request_id: str
    captured_at: str
    text: str = ""
    pending: bool = False

    @classmethod
    def new(cls, source: str, now: datetime) -> Draft:
        return cls(source, str(uuid4()), now.isoformat())

    @property
    def day(self) -> str:
        return self.captured_at[:10]

    def matches(self, receipt: dict) -> bool:
        fingerprint = content_revision(json.dumps([self.source, self.captured_at, self.text]))
        return (receipt.get("request_id") == self.request_id and receipt.get("fingerprint") == fingerprint
                and receipt.get("date") == self.day and bool(receipt.get("revision")))


class DraftStore:
    def __init__(self, root: Path, source: str) -> None:
        self.path = root / source / "memo.json"
        self.source = source

    def load(self, now: datetime) -> Draft:
        try:
            draft = Draft(**json.loads(self.path.read_bytes()))
        except FileNotFoundError:
            return Draft.new(self.source, now)
        if draft.source != self.source:
            raise ValueError("draft source mismatch")
        return draft

    def save(self, draft: Draft) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        replace_content(self.path, json.dumps(asdict(draft), ensure_ascii=False).encode("utf-8"))

    def clear(self) -> None:
        self.path.unlink(missing_ok=True)


class SubmitError(Exception):
    def __init__(self, status: int, detail: dict) -> None:
        super().__init__(detail.get("error", ""))
        self.status = status
        self.detail = detail


class PulseClient:
    def __init__(self, port: int) -> None:
        self.port = port

    def _request(self, method: str, path: str, body: dict | None = None, *, namespace="/api/journal/pulse") -> dict:
        conn = HTTPConnection("127.0.0.1", self.port, timeout=3)
        try:
            conn.request(method, namespace + path, json.dumps(body) if body else None,
                         {"X-MI-Pulse": "1", "Content-Type": "application/json"})
            response = conn.getresponse()
            data = json.loads(response.read())
        finally:
            conn.close()
        if response.status != 200:
            raise SubmitError(response.status, data)
        return data

    def preview(self, draft: Draft) -> dict:
        return self._request("GET", f"/preview/{draft.day}?source={draft.source}")

    def receipt(self, draft: Draft) -> dict | None:
        return self._request("GET", f"/receipt/{draft.request_id}?source={draft.source}")["receipt"]

    def append(self, draft: Draft, revision: str | None) -> dict:
        return self._request("POST", "", {"source": draft.source, "request_id": draft.request_id,
                                         "captured_at": draft.captured_at, "text": draft.text,
                                         "expected_revision": revision})

    def catalog(self, source: str, profile: str, alerts: bool) -> dict:
        query = urlencode({"source": source, "profile": profile, "alerts": str(alerts).lower()})
        return self._request("GET", "/catalog?" + query, namespace="/api/pulse")

    def search(self, source: str, query: str) -> list[dict]:
        args = urlencode({"source": source, "q": query})
        return self._request("GET", "/search?" + args, namespace="/api/pulse")["items"]

    def browser_target(self, source: str, profile: str, target: dict) -> str:
        response = self._request("POST", "/open", {"source": source, "profile": profile, "target": target},
                                 namespace="/api/pulse")
        return f"http://127.0.0.1:{self.port}/#/pulse/{response['ticket']}"


def mark_pending(store: DraftStore, draft: Draft, pending: bool) -> Draft:
    updated = replace(draft, pending=pending)
    store.save(updated)
    return updated
