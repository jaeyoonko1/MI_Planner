from fastapi import APIRouter, Depends, Response

from app.connectors import Discovery, SyntheticAccess, discover

router = APIRouter(prefix="/api/connectors/v1")


def synthetic_access() -> SyntheticAccess | None:
    # Only isolated app fixtures override this dependency. Production has no client-facing mode switch.
    return None


@router.get("/discover")
def discover_connectors(response: Response, access: SyntheticAccess | None = Depends(synthetic_access)) -> Discovery:
    response.headers["Cache-Control"] = "no-store"
    return discover(access)
