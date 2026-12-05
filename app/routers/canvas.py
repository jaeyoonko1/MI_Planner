from mimetypes import guess_type

from fastapi import APIRouter, Request
from fastapi.responses import Response

from app import canvas
from app.vault import IMAGE_EXTS, MAX_UPLOAD_BYTES, VaultError

router = APIRouter(prefix="/canvas")


@router.get("")
def read(request: Request, path: canvas.PagePath, page_uid: canvas.PageUid) -> dict:
    return canvas.read(request.app.state.vault, path, page_uid)


@router.put("")
def write(request: Request, path: canvas.PagePath, page_uid: canvas.PageUid, body: canvas.CanvasSave) -> dict:
    return canvas.write(request.app.state.vault, path, page_uid, body)


@router.get("/source")
def source(request: Request, path: canvas.PagePath, page_uid: canvas.PageUid) -> dict:
    vault = request.app.state.vault
    with vault.content_lock():
        return canvas.source_location(vault, path, page_uid)


@router.get("/images")
def images(request: Request, path: canvas.PagePath, page_uid: canvas.PageUid) -> dict:
    vault = request.app.state.vault
    with vault.content_lock():
        directory, _ = canvas.page_location(vault, path, page_uid)
        folder = directory / "files"
        if folder.resolve().parent != directory.resolve() or not folder.is_dir():
            return {"names": []}
        return {"names": sorted(file.name for file in folder.iterdir()
                                if file.is_file() and not file.is_symlink() and not file.name.startswith(".")
                                and file.suffix.lower() in IMAGE_EXTS and file.stat().st_size <= MAX_UPLOAD_BYTES)}


@router.get("/image")
def image(request: Request, path: canvas.PagePath, page_uid: canvas.PageUid, name: canvas.ImageName) -> Response:
    vault = request.app.state.vault
    with vault.content_lock():
        directory, _ = canvas.page_location(vault, path, page_uid)
        file = vault.file_path(path, name)
        if file.is_symlink() or file.resolve().parent != directory.resolve() / "files":
            raise VaultError("이미지를 찾을 수 없어요.", 404)
        with file.open("rb") as stream:
            data = stream.read(MAX_UPLOAD_BYTES + 1)
        if len(data) > MAX_UPLOAD_BYTES:
            raise VaultError("이미지가 너무 커요.", 413)
        return Response(data, media_type=guess_type(file.name)[0], headers={"X-Content-Type-Options": "nosniff"})
