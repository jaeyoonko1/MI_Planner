from __future__ import annotations

from contextlib import asynccontextmanager
from os import PathLike, stat_result
from pathlib import Path

from fastapi import FastAPI
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from starlette.datastructures import Headers
from starlette.staticfiles import NotModifiedResponse
from starlette.types import Scope
from starlette.concurrency import run_in_threadpool

from app import build_info, db, issue_pages, journal, memo, rcp_collect
from app.confluence_import import ConfluencePreview
from app.confluence_import_advice import ApprovedConfluenceAdvice
from app.launcher import LaunchTickets
from app.pulse_bridge import BrowserBridge
from app.pulse_control import PulseControl
from fastapi.exceptions import RequestValidationError

from app.repositories.eval_templates import TemplateError
from app.repositories.evaluations import EvaluationError
from app.repositories.doi import DoiError
from app.repositories.plans import PlanError
from app.repositories.recipes import RecipeError
from app.repositories.tasks import TaskError
from app.routers import dashboard as dashboard_router
from app.routers import connectors as connectors_router
from app.routers import eval_templates, evaluations
from app.routers import doi as doi_router
from app.routers import doi_import as doi_import_router
from app.routers import doi_package as doi_package_router
from app.routers import confluence_publish, html_pages
from app.routers import launcher
from app.routers import plans as plans_router
from app.routers import recipes as recipes_router
from app.routers import review_followups
from app.routers import search as search_router
from app.routers import settings as settings_router
from app.routers import skills as skills_router
from app.routers import journal as journal_router
from app.routers import confluence_import, pages
from app.routers import ppt as ppt_router
from app.routers import pulse
from app.routers import structure as structure_router
from app.routers import task_pages
from app.routers import task_fields as task_fields_router
from app.routers import tasks as tasks_router
from app.vault import DEFAULT_VAULT_PATH, Vault, VaultError
from app.vault_content import ContentLockBusy

APP_VERSION = "0.1.0"
BUILD_ID = build_info.read_build_id()  # read once at server start (V-034)
WEB_DIR = Path(__file__).resolve().parent.parent / "web"


class WebStaticFiles(StaticFiles):
    def file_response(
        self, full_path: str | PathLike[str], stat_result: stat_result, scope: Scope, status_code: int = 200
    ) -> Response:
        if Path(full_path).suffix.lower() != ".js":
            return super().file_response(full_path, stat_result, scope, status_code)
        response = FileResponse(
            full_path, status_code=status_code, stat_result=stat_result, media_type="text/javascript"
        )
        # Revalidate with a new ETag so cached scripts with the old MIME are replaced even when bytes are unchanged.
        response.headers["etag"] = '"js-' + response.headers["etag"].lstrip('"')
        etag = Headers(scope=scope).get("if-none-match")
        if etag and self.is_not_modified(response.headers, Headers({"if-none-match": etag})):
            return NotModifiedResponse(response.headers)
        return response


def create_app(
    db_path: Path = db.DEFAULT_DB_PATH,
    vault_path: Path = DEFAULT_VAULT_PATH,
    *,
    confluence_preview: ConfluencePreview | None = None,
    confluence_advice: ApprovedConfluenceAdvice | None = None,
) -> FastAPI:
    @asynccontextmanager
    async def lifespan(_: FastAPI):
        db.init_db(db_path)  # apply pending migrations on startup
        conn = db.connect(db_path)
        try:
            # Resolve any interrupted day PUT before startup reads or moves vault content.
            with app.state.vault.content_lock():
                pass
            issue_pages.initialize(conn, app.state.vault)
            memo.sweep(conn, app.state.vault)  # unify issue memos with their page bodies (P2B-10)
            rcp_collect.reap_stale(conn)  # a run left running by a restart can never finish (P6-02)
        finally:
            conn.close()
        stop_publish = confluence_publish.start_publish_worker(app)
        try:
            config = app.state.pulse_start
            if config is not None:
                await run_in_threadpool(app.state.pulse_control.start, *config)
            yield
        finally:
            try:
                await run_in_threadpool(app.state.pulse_control.close)
            finally:
                stop_publish()

    app = FastAPI(title="MI_Planner", version=APP_VERSION, lifespan=lifespan)
    app.state.db_path = db_path
    app.state.vault = Vault(vault_path, db_path=db_path)
    app.state.launcher_tickets = LaunchTickets()
    app.state.pulse_bridge = BrowserBridge()
    app.state.pulse_control = PulseControl(db_path, vault_path)
    app.state.pulse_start = None
    app.include_router(launcher.router)
    app.include_router(pulse.router)
    app.include_router(ppt_router.router)
    app.include_router(html_pages.router)  # before pages.router (/state vs "")
    app.include_router(pages.router)
    app.state.confluence_preview = confluence_preview
    app.state.confluence_advice = confluence_advice
    app.include_router(confluence_import.router)
    app.include_router(confluence_publish.router)
    app.include_router(journal_router.router)
    app.include_router(task_pages.router)  # before tasks (/page-preview, /{id}/page)
    app.include_router(task_fields_router.router)  # before tasks (/fields vs /{task_id})
    app.include_router(review_followups.router)
    app.include_router(tasks_router.router)
    app.include_router(structure_router.router)
    app.include_router(settings_router.router)
    app.include_router(skills_router.router)
    app.include_router(connectors_router.router)
    app.include_router(dashboard_router.router)
    app.include_router(eval_templates.router)
    app.include_router(search_router.router)
    app.include_router(evaluations.router)
    app.include_router(evaluations.cell_router)
    app.include_router(plans_router.router)
    app.include_router(recipes_router.router)
    app.include_router(doi_import_router.router)
    app.include_router(doi_package_router.router)
    app.include_router(doi_router.router)
    app.include_router(doi_router.image_router)

    @app.middleware("http")
    async def revalidate_static(request, call_next):
        # Local app: always revalidate UI files so an updated css/js is never served stale from cache.
        response = await call_next(request)
        if not request.url.path.startswith("/api/"):
            response.headers["Cache-Control"] = "no-cache"
        if request.url.path in {"/", "/index.html"}:
            response.headers["Content-Security-Policy"] = "frame-ancestors 'none'"
            response.headers["X-Frame-Options"] = "DENY"
        return response

    @app.get("/api/health")
    def health() -> dict:
        return {"status": "ok", "version": APP_VERSION, "build": BUILD_ID}

    @app.exception_handler(VaultError)
    async def on_vault_error(_, exc: VaultError) -> JSONResponse:
        body = {"error": str(exc)}
        if isinstance(exc, journal.DayConflict):
            body["latest"] = exc.latest
        return JSONResponse(body, status_code=exc.status)

    @app.exception_handler(ContentLockBusy)
    async def on_content_busy(_, exc: ContentLockBusy) -> JSONResponse:
        return JSONResponse({"error": str(exc)}, status_code=503, headers={"Retry-After": "2"})

    @app.exception_handler(TemplateError)
    async def on_template_error(_, exc: TemplateError) -> JSONResponse:
        return JSONResponse({"error": str(exc)}, status_code=exc.status)

    @app.exception_handler(EvaluationError)
    async def on_evaluation_error(_, exc: EvaluationError) -> JSONResponse:
        return JSONResponse({"error": str(exc)}, status_code=exc.status)

    @app.exception_handler(PlanError)
    async def on_plan_error(_, exc: PlanError) -> JSONResponse:
        return JSONResponse({"error": str(exc)}, status_code=exc.status)

    @app.exception_handler(RecipeError)
    async def on_recipe_error(_, exc: RecipeError) -> JSONResponse:
        return JSONResponse({"error": str(exc)}, status_code=exc.status)

    @app.exception_handler(DoiError)
    async def on_doi_error(_, exc: DoiError) -> JSONResponse:
        return JSONResponse({"error": str(exc)}, status_code=exc.status)

    @app.exception_handler(TaskError)
    async def on_task_error(_, exc: TaskError) -> JSONResponse:
        return JSONResponse({"error": str(exc)}, status_code=exc.status)

    @app.exception_handler(RequestValidationError)
    async def on_validation_error(_, exc: RequestValidationError) -> JSONResponse:
        return JSONResponse({"error": "잘못된 요청입니다.", "detail": str(exc.errors())}, status_code=422)

    @app.exception_handler(Exception)
    async def on_error(_, exc: Exception) -> JSONResponse:
        return JSONResponse({"error": str(exc)}, status_code=500)

    if WEB_DIR.is_dir():
        app.mount("/", WebStaticFiles(directory=WEB_DIR, html=True), name="web")
    return app


app = create_app()
