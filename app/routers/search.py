from datetime import date
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Request

from app import search
from app.routers.tasks import get_conn

router = APIRouter(prefix="/api/search")


@router.get("")
def find(
    request: Request,
    q: Annotated[str, Query(max_length=250)] = "",
    limit: Annotated[int, Query(ge=1, le=60)] = 30,
    include_journal: bool = False,
    include_attachments: bool = False,
    include_page_identity: bool = False,
    include_task_identity: bool = False,
    conn=Depends(get_conn),
) -> dict:
    return search.search(request.app.state.vault, conn, q, limit,
                         include_journal=include_journal, include_attachments=include_attachments,
                         include_page_identity=include_page_identity, include_task_identity=include_task_identity)


@router.get("/backlinks")
def backlinks(request: Request, path: Annotated[str, Query(min_length=1)]) -> dict:
    return {"pages": search.backlinks(request.app.state.vault, path)}


@router.get("/references")
def references(
    request: Request,
    path: Annotated[str, Query(min_length=1)],
    page_uid: str | None = None,
    source: str | None = None,
    conn=Depends(get_conn),
) -> dict:
    return search.references(request.app.state.vault, conn, path, page_uid, source)


@router.get("/page-graph")
def page_graph(
    request: Request,
    path: Annotated[str, Query(min_length=1)],
    page_uid: str | None = None,
) -> dict:
    return search.page_graph(request.app.state.vault, path, page_uid)


@router.get("/recent-links")
def recent_links(request: Request) -> dict:
    """Pages linked from a journal day or edited in the last two weeks (orders the journal `[[` suggestions)."""
    return {"pages": search.recent_link_pages(request.app.state.vault, date.today())}
