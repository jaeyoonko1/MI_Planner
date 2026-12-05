"""Short-lived, single-use consent for one exact manual publish snapshot."""
from __future__ import annotations

from secrets import token_urlsafe
from threading import Lock
from time import monotonic

from app.vault import VaultError


class PublishApprovals:
    def __init__(self) -> None:
        self._lock = Lock()
        self._pending: dict[str, tuple[str, float]] = {}

    def issue(self, fingerprint: str) -> str:
        with self._lock:
            now = monotonic()
            self._pending = {token: item for token, item in self._pending.items() if item[1] > now}
            if len(self._pending) >= 64:
                raise VaultError("열려 있는 게시 확인을 닫고 잠시 뒤 다시 시도해 주세요.", 429)
            token = token_urlsafe(32)
            self._pending[token] = (fingerprint, now + 180)
            return token

    def consume(self, token: str) -> str:
        with self._lock:
            expected = self._pending.pop(token, None)
        if expected is None or expected[1] <= monotonic():
            raise VaultError("게시 확인 시간이 지났거나 이미 사용됐어요. 다시 확인해 주세요.", 409)
        return expected[0]
