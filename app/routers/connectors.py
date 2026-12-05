from fastapi import APIRouter, Depends, Response
from fastapi.responses import JSONResponse

from app.connectors import Discovery, SyntheticAccess, discover
from app.connectors.read import Citation, Grants, ReadResult, SyntheticReadScope

router = APIRouter(prefix="/api/connectors/v1")
NO_STORE = {"Cache-Control": "no-store"}


def synthetic_access() -> SyntheticAccess | None:
    # Only isolated app fixtures override this dependency. Production has no client-facing mode switch.
    return None


def synthetic_read_scope() -> SyntheticReadScope | None:
    return None


def _read_context(
    access: SyntheticAccess | None = Depends(synthetic_access),
    scope: SyntheticReadScope | None = Depends(synthetic_read_scope),
) -> tuple[SyntheticReadScope, Grants] | None:
    if scope is None or access is None or access.actor is None or access.status(scope.adapter, "read") != "available":
        return None
    grants = scope.grants.get(access.actor)
    return (scope, grants) if grants is not None else None


def _read_error(status_code: int, message: str) -> JSONResponse:
    return JSONResponse({"error": message}, status_code=status_code, headers=NO_STORE)


@router.get("/discover")
def discover_connectors(
    response: Response, access: SyntheticAccess | None = Depends(synthetic_access),
    scope: SyntheticReadScope | None = Depends(synthetic_read_scope),
) -> Discovery:
    response.headers.update(NO_STORE)
    return discover(access, scope.adapter if scope is not None else None)


@router.get("/read", response_model=ReadResult)
def read_connectors(
    response: Response, context: tuple[SyntheticReadScope, Grants] | None = Depends(_read_context),
) -> ReadResult | JSONResponse:
    if context is None:
        return _read_error(403, "읽기 권한을 확인할 수 없습니다.")
    scope, grants = context
    response.headers.update(NO_STORE)
    return scope.read(grants)


@router.get("/read/{instance}/{source_id}/citation", response_model=Citation)
def cite_connector(
    instance: str, source_id: str, response: Response,
    context: tuple[SyntheticReadScope, Grants] | None = Depends(_read_context),
) -> Citation | JSONResponse:
    if context is None:
        return _read_error(403, "읽기 권한을 확인할 수 없습니다.")
    scope, grants = context
    citation = scope.cite(grants, instance, source_id)
    if citation is None:
        return _read_error(404, "인용을 찾을 수 없습니다.")
    response.headers.update(NO_STORE)
    return citation
