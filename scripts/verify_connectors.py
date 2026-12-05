"""Offline, synthetic acceptance entry point shared by connector and publishing work."""

from __future__ import annotations

import argparse
from collections.abc import Callable
from dataclasses import replace
import json
from pathlib import Path
from tempfile import TemporaryDirectory, mkdtemp

from app.connectors.read import Document, SyntheticReadScope
from app.connectors.write import Intent, WriteError, WriteFlow, WriteOutcome

INSTANCE = "sample"
SOURCE_A, SOURCE_B = "case-a", "case-b"
ACTOR_A, ACTOR_B = "profile-a", "profile-b"
TARGET = "sample-target"


class CheckFailed(RuntimeError):
    pass


def require(condition: bool) -> None:
    if not condition:
        raise CheckFailed()


def rejects(action: Callable[[], object], cause: str) -> None:
    try:
        action()
    except WriteError as error:
        require(str(error) == cause)
        return
    raise CheckFailed()


class Fixture:
    def __init__(self) -> None:
        records = {
            (INSTANCE, SOURCE_A): Document("Sample A", "Yield 82", "Yield 82", "https://example.invalid/a", "v1"),
            (INSTANCE, SOURCE_B): Document("Sample B", "Yield 67", "Yield 67", "https://example.invalid/b", "v1"),
        }
        self.grants = {actor: frozenset({("read", INSTANCE, source), ("cite", INSTANCE, source)})
                       for actor, source in [(ACTOR_A, SOURCE_A), (ACTOR_B, SOURCE_B)]}
        self.scope = SyntheticReadScope(records, self.grants)
        self.online = True
        self.llm_calls = 0

    def draft(self, actor: str, *, approved_llm: bool) -> str:
        if not self.online:
            raise WriteError("offline")
        items = self.scope.read(self.grants.get(actor, frozenset())).items
        if not items or not approved_llm:
            raise WriteError("denied")
        self.llm_calls += 1
        return "Sample summary\n\n" + items[0].snippet


def verify_read(work: Path, results: dict[str, str]) -> str:
    fixture = Fixture()
    rejects(lambda: fixture.draft(ACTOR_A, approved_llm=False), "denied")
    require(fixture.llm_calls == 0)
    results["llm_requires_approval"] = "pass"

    draft = fixture.draft(ACTOR_A, approved_llm=True)
    path = work / "draft.md"
    path.write_text(draft, encoding="utf-8")
    require(fixture.llm_calls == 1 and path.read_text(encoding="utf-8") == draft)
    results["read_llm_scratch"] = "pass"

    grants_b = fixture.grants[ACTOR_B]
    items_b = fixture.scope.read(grants_b).items
    require(len(items_b) == 1 and items_b[0].source.source_id == SOURCE_B)
    require(fixture.scope.cite(grants_b, INSTANCE, SOURCE_A) is None)
    results["profile_isolation"] = "pass"

    fixture.grants[ACTOR_A] = frozenset()
    rejects(lambda: fixture.draft(ACTOR_A, approved_llm=True), "denied")
    require(fixture.scope.cite(fixture.grants[ACTOR_A], INSTANCE, SOURCE_A) is None)
    results["read_revocation"] = "pass"
    fixture.online = False
    rejects(lambda: fixture.draft(ACTOR_B, approved_llm=True), "offline")
    require(fixture.llm_calls == 1)
    results["offline_read"] = "pass"
    return path.read_text(encoding="utf-8")


def verify_write(work: Path, draft: str, results: dict[str, str]) -> None:
    # Import the reviewed publisher contract only for the approved synthetic write phase.
    from app.confluence_publish_executor import ApprovedMcpWriteAdapter, McpBinding, WriteCommand

    class FixtureTarget:
        def __init__(self, *, lose_reply: bool = False) -> None:
            self.version = 1
            self.online = True
            self.allowed = True
            self.calls = 0
            self.applied_body: str | None = None
            self.lose_reply = lose_reply
            host = ApprovedMcpWriteAdapter({TARGET: McpBinding("fixture", "replace", TARGET)}, self.call_tool)
            self.target = host.target(TARGET)
            if self.target is None:
                raise CheckFailed()
            self.identity = self.target.identity

        def authorized(self, actor: str, effect: str, target: str) -> bool:
            return self.online and self.allowed and (actor, effect, target) == (ACTOR_A, "replace", TARGET)

        def current_version(self, target: str) -> str:
            return str(self.version)

        def call_tool(self, tool: str, args: dict) -> dict:
            self.calls += 1
            if not self.online or not self.allowed or tool != "replace" or args["destination"] != TARGET:
                return {"status": "denied"}
            if args["expected_version"] != self.version:
                return {"status": "conflict"}
            self.applied_body = args["markdown"]
            self.version += 1
            if self.lose_reply:
                raise OSError("fixture response loss")
            return {"status": "ok", "receipt": {"remote_id": TARGET, "version": self.version}}

        def execute(self, actor: str, intent: Intent, key: str) -> WriteOutcome:
            if not self.authorized(actor, intent.effect, intent.target):
                return WriteOutcome("denied")
            receipt = self.target.write(WriteCommand(SOURCE_A, key, "Sample", intent.body, TARGET,
                                                     int(intent.expected_version)))
            require(receipt.remote_id == TARGET)
            return WriteOutcome("applied", str(receipt.version))

    adapter = FixtureTarget()
    flow = WriteFlow(work / "write.db", adapter)
    intent = Intent("replace", TARGET, draft, "1")
    approval = flow.preview(ACTOR_A, intent)
    rejects(lambda: flow.commit(ACTOR_A, intent, ""), "approval mismatch")
    rejects(lambda: flow.commit(ACTOR_B, intent, approval.id), "denied")
    require(adapter.calls == 0)
    results["cancelled_and_cross_profile_write"] = "pass"

    adapter.online = False
    rejects(lambda: flow.commit(ACTOR_A, intent, approval.id), "denied")
    require(adapter.calls == 0)
    results["offline_write"] = "pass"
    adapter.online = True
    adapter.allowed = False
    rejects(lambda: flow.commit(ACTOR_A, intent, approval.id), "denied")
    require(adapter.calls == 0)
    results["write_revocation"] = "pass"

    adapter.allowed = True
    fresh = flow.preview(ACTOR_A, intent)
    receipt = flow.commit(ACTOR_A, intent, fresh.id)
    require(receipt.status == "applied" and receipt.version == "2" and adapter.applied_body == draft)
    require(flow.receipt(ACTOR_A, receipt.key) == receipt)
    require(flow.commit(ACTOR_A, intent, fresh.id) == receipt and adapter.calls == 1)
    rejects(lambda: flow.receipt(ACTOR_B, receipt.key), "receipt missing")
    results["approved_write_and_receipt"] = "pass"

    loss = FixtureTarget(lose_reply=True)
    ledger = work / "loss.db"
    flow = WriteFlow(ledger, loss)
    approval = flow.preview(ACTOR_A, intent)
    unknown = flow.commit(ACTOR_A, intent, approval.id)
    require(unknown.status == "unknown" and loss.version == 2 and loss.applied_body == draft)
    restarted = WriteFlow(ledger, loss)
    require(restarted.receipt(ACTOR_A, unknown.key) == unknown)
    require(restarted.commit(ACTOR_A, intent, approval.id) == unknown)
    changed = replace(intent, body=draft + "\nNext", expected_version="2")
    new_approval = restarted.preview(ACTOR_A, changed)
    rejects(lambda: restarted.commit(ACTOR_A, changed, new_approval.id), "reconcile before retry")
    require(loss.calls == 1)
    results["unknown_no_resend"] = "pass"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--approve-write", action="store_true", help="Include the synthetic write cases")
    args = parser.parse_args()
    results: dict[str, str] = {}
    outcome = "pass"
    try:
        with TemporaryDirectory(prefix="planner-fixture-") as temporary:
            work = Path(temporary)
            draft = verify_read(work, results)
            if args.approve_write:
                verify_write(work, draft, results)
            else:
                results["approved_write_and_receipt"] = "skipped"
    except ModuleNotFoundError as error:
        outcome = "integration_missing" if error.name == "app.confluence_publish_executor" else "failed"
    except Exception:
        # The report is safe to share even when the underlying adapter raises with request details.
        outcome = "failed"
    report = Path(mkdtemp(prefix="planner-validation-")) / "result.json"
    report.write_text(json.dumps({"mode": "synthetic", "outcome": outcome, "checks": results}, indent=2) + "\n",
                      encoding="utf-8")
    print(report)
    return 0 if outcome == "pass" else 1


if __name__ == "__main__":
    raise SystemExit(main())
