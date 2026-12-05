from __future__ import annotations

from datetime import date

from fastapi import APIRouter, Request

from app import db, journal, journal_links
from app.repositories import evaluations as eval_repo
from app.repositories import tasks as repo

router = APIRouter(prefix="/api/dashboard")

DUE_SOON_DAYS = 3
STALLED_TOP_N = 8


@router.get("/today")
def today(request: Request) -> dict:
    day = date.today()
    month = f"{day.year:04d}-{day.month:02d}"
    vault = request.app.state.vault
    current = journal.get_month(vault, month, include_identity=True)
    journal_body = current["days"].get(day.isoformat(), "")
    conn = db.connect(request.app.state.db_path)
    try:
        planned = repo.list_tasks(conn, planned_date=day.isoformat())
        due_soon = repo.list_tasks(conn, due_within=DUE_SOON_DAYS)
        overdue = repo.list_tasks(conn, overdue=True)
        marked = repo.list_tasks(conn, marked=True, open_only=True)
        planned_all = repo.list_tasks(conn, planned_date=day.isoformat())
        tasks = journal_links.task_map(conn, [journal_body])
        requesters = repo.requesters(conn)
        stalled = eval_repo.stalled_cells(conn, STALLED_TOP_N)
    finally:
        conn.close()
    return {
        "date": day.isoformat(),
        "month": month,
        "journal": journal_body,
        "revision": current["revisions"][day.isoformat()],
        "draft_source": journal.draft_source(vault, request.app.state.db_path),
        "journal_identity": current["identity"],
        "planned": [t for t in planned if t["status"] != "done"],
        "due_soon": due_soon,
        "overdue": overdue,
        "requesters": requesters,
        "marked": marked,
        "planned_all": planned_all,
        "tasks": tasks,
        "evaluations": stalled["items"],
        "evaluations_stalled": {"total": stalled["total"], "levels": stalled["levels"], "limit": STALLED_TOP_N}
    }
