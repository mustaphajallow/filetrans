from __future__ import annotations

import os
import socket
import sqlite3
import uuid
from contextlib import closing
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Annotated, Any, Literal

from fastapi import Depends, FastAPI, File, Header, HTTPException, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = Path(os.getenv("FILETRANS_DATA_DIR", BASE_DIR / "storage")).resolve()
FILES_DIR = DATA_DIR / "files"
DATABASE_PATH = DATA_DIR / "filetrans.sqlite3"
FILES_DIR.mkdir(parents=True, exist_ok=True)

NETWORK_PORT = int(os.getenv("FILETRANS_PORT", "8000"))
DEVICE_TTL_SECONDS = int(os.getenv("FILETRANS_DEVICE_TTL_SECONDS", "90"))
MAX_FILE_SIZE_BYTES = int(os.getenv("FILETRANS_MAX_FILE_SIZE_BYTES", str(20 * 1024 * 1024 * 1024)))
ACCESS_KEY = os.getenv("FILETRANS_ACCESS_KEY", "")

app = FastAPI(title="FileTrans Gateway", version="2.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=[origin.strip() for origin in os.getenv("FILETRANS_ALLOWED_ORIGINS", "*").split(",")],
    allow_methods=["*"],
    allow_headers=["*"],
)


class DeviceRegistration(BaseModel):
    id: str = Field(min_length=8, max_length=128)
    name: str = Field(min_length=1, max_length=80)
    role: Literal["client", "server"] = "client"


class CreateTransferRequest(BaseModel):
    targetDeviceId: str = Field(min_length=8, max_length=128)
    requesterDeviceId: str = Field(min_length=8, max_length=128)
    requesterName: str = Field(min_length=1, max_length=80)
    fileName: str = Field(min_length=1, max_length=255)
    fileSizeBytes: int = Field(ge=0, le=MAX_FILE_SIZE_BYTES)
    note: str = Field(default="", max_length=500)


class RespondTransferRequest(BaseModel):
    decision: Literal["accept", "reject"]
    message: str = Field(default="", max_length=500)


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def current_local_ip() -> str:
    """Return the LAN address when available without failing offline installs."""
    with closing(socket.socket(socket.AF_INET, socket.SOCK_DGRAM)) as sock:
        try:
            sock.connect(("192.0.2.1", 80))
            return sock.getsockname()[0]
        except OSError:
            return "127.0.0.1"


def database() -> sqlite3.Connection:
    connection = sqlite3.connect(DATABASE_PATH)
    connection.row_factory = sqlite3.Row
    return connection


def initialize_database() -> None:
    with database() as connection:
        connection.executescript(
            """
            PRAGMA journal_mode = WAL;

            CREATE TABLE IF NOT EXISTS devices (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                role TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'online',
                last_seen TEXT NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS transfers (
                id TEXT PRIMARY KEY,
                target_device_id TEXT NOT NULL,
                requester_device_id TEXT NOT NULL,
                requester_name TEXT NOT NULL,
                file_name TEXT NOT NULL,
                file_size_bytes INTEGER NOT NULL,
                note TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL,
                message TEXT NOT NULL DEFAULT '',
                stored_name TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS workspace_meta (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS transfers_target_idx ON transfers(target_device_id, updated_at DESC);
            CREATE INDEX IF NOT EXISTS transfers_requester_idx ON transfers(requester_device_id, updated_at DESC);
            """
        )
        connection.execute(
            "INSERT OR IGNORE INTO workspace_meta (key, value) VALUES ('workspace_id', ?)",
            (str(uuid.uuid4()),),
        )


initialize_database()


def workspace_id() -> str:
    with database() as connection:
        row = connection.execute("SELECT value FROM workspace_meta WHERE key = 'workspace_id'").fetchone()
    if row is None:
        raise RuntimeError("The FileTrans workspace identifier could not be created.")
    return str(row["value"])


def verify_access_key(x_filetrans_key: Annotated[str | None, Header()] = None) -> None:
    if ACCESS_KEY and x_filetrans_key != ACCESS_KEY:
        raise HTTPException(status_code=401, detail="A valid FileTrans workspace key is required.")


def transfer_from_row(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "targetDeviceId": row["target_device_id"],
        "requesterDeviceId": row["requester_device_id"],
        "requesterName": row["requester_name"],
        "fileName": row["file_name"],
        "fileSizeBytes": row["file_size_bytes"],
        "note": row["note"],
        "status": row["status"],
        "message": row["message"],
        "hasFile": bool(row["stored_name"]),
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
    }


def get_transfer_or_404(connection: sqlite3.Connection, transfer_id: str) -> sqlite3.Row:
    row = connection.execute("SELECT * FROM transfers WHERE id = ?", (transfer_id,)).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Transfer not found.")
    return row


@app.get("/api/health")
def health() -> dict[str, str]:
    return {"status": "ok", "version": app.version}


@app.get("/api/server", dependencies=[Depends(verify_access_key)])
def server_details() -> dict[str, Any]:
    return {
        "workspaceId": workspace_id(),
        "name": socket.gethostname(),
        "ip": current_local_ip(),
        "port": NETWORK_PORT,
        "storage": str(DATA_DIR),
        "accessKeyRequired": bool(ACCESS_KEY),
    }


@app.post("/api/devices/heartbeat", dependencies=[Depends(verify_access_key)])
def heartbeat(payload: DeviceRegistration) -> dict[str, Any]:
    now = utc_now()
    with database() as connection:
        connection.execute(
            """
            INSERT INTO devices (id, name, role, status, last_seen, created_at)
            VALUES (?, ?, ?, 'online', ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                role = excluded.role,
                status = 'online',
                last_seen = excluded.last_seen
            """,
            (payload.id, payload.name.strip(), payload.role, now, now),
        )
    return {"ok": True, "lastSeen": now}


@app.get("/api/devices", dependencies=[Depends(verify_access_key)])
def list_devices() -> dict[str, list[dict[str, str]]]:
    cutoff = (datetime.now(timezone.utc) - timedelta(seconds=DEVICE_TTL_SECONDS)).isoformat()
    with database() as connection:
        connection.execute("UPDATE devices SET status = 'offline' WHERE last_seen < ?", (cutoff,))
        rows = connection.execute(
            "SELECT id, name, role, status, last_seen FROM devices ORDER BY status = 'online' DESC, name COLLATE NOCASE"
        ).fetchall()
    return {
        "devices": [
            {
                "id": row["id"],
                "name": row["name"],
                "role": row["role"],
                "status": row["status"],
                "lastSeen": row["last_seen"],
            }
            for row in rows
        ]
    }


@app.post("/api/transfers", dependencies=[Depends(verify_access_key)])
def create_transfer(payload: CreateTransferRequest) -> dict[str, Any]:
    if payload.targetDeviceId == payload.requesterDeviceId:
        raise HTTPException(status_code=400, detail="Choose another device to share with.")

    now = utc_now()
    transfer_id = str(uuid.uuid4())
    with database() as connection:
        target = connection.execute("SELECT status FROM devices WHERE id = ?", (payload.targetDeviceId,)).fetchone()
        if target is None:
            raise HTTPException(status_code=404, detail="The selected device is no longer in this workspace.")
        connection.execute(
            """
            INSERT INTO transfers (
                id, target_device_id, requester_device_id, requester_name,
                file_name, file_size_bytes, note, status, message, stored_name, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', '', NULL, ?, ?)
            """,
            (
                transfer_id,
                payload.targetDeviceId,
                payload.requesterDeviceId,
                payload.requesterName.strip(),
                Path(payload.fileName).name,
                payload.fileSizeBytes,
                payload.note.strip(),
                now,
                now,
            ),
        )
        row = get_transfer_or_404(connection, transfer_id)
    return transfer_from_row(row)


@app.get("/api/transfers", dependencies=[Depends(verify_access_key)])
def list_transfers(device_id: str | None = Query(default=None, alias="deviceId")) -> list[dict[str, Any]]:
    with database() as connection:
        if device_id:
            rows = connection.execute(
                """
                SELECT * FROM transfers
                WHERE target_device_id = ? OR requester_device_id = ?
                ORDER BY updated_at DESC
                """,
                (device_id, device_id),
            ).fetchall()
        else:
            rows = connection.execute("SELECT * FROM transfers ORDER BY updated_at DESC").fetchall()
    return [transfer_from_row(row) for row in rows]


@app.post("/api/transfers/{transfer_id}/file", dependencies=[Depends(verify_access_key)])
async def upload_transfer_file(
    transfer_id: str,
    file: UploadFile = File(...),
    x_file_offset: Annotated[str | None, Header(alias="X-File-Offset")] = None,
) -> dict[str, Any]:
    with database() as connection:
        existing_transfer = get_transfer_or_404(connection, transfer_id)
    if existing_transfer["status"] in {"rejected", "cancelled"}:
        raise HTTPException(status_code=409, detail="This transfer is no longer available for upload.")

    safe_name = Path(file.filename or existing_transfer["file_name"] or "shared-file").name
    stored_name = existing_transfer["stored_name"] or f"{transfer_id}-{safe_name}"
    destination_path = FILES_DIR / stored_name
    offset = max(0, int(x_file_offset or "0"))
    if offset == 0 and destination_path.exists():
        destination_path.unlink(missing_ok=True)

    bytes_written = 0
    try:
        with destination_path.open("ab") as destination:
            while chunk := await file.read(1024 * 1024):
                if destination_path.exists():
                    current_size = destination_path.stat().st_size
                    if current_size > offset:
                        overlap = min(current_size - offset, len(chunk))
                        with destination_path.open("rb") as source:
                            source.seek(offset)
                            existing_prefix = source.read(overlap)
                        if existing_prefix == chunk[:overlap]:
                            chunk = chunk[overlap:]
                if not chunk:
                    break
                bytes_written += len(chunk)
                if (offset + bytes_written) > MAX_FILE_SIZE_BYTES:
                    raise HTTPException(status_code=413, detail="The selected file exceeds the server size limit.")
                destination.write(chunk)
                destination.flush()
    except Exception:
        if not destination_path.exists() or destination_path.stat().st_size == 0:
            destination_path.unlink(missing_ok=True)
        raise
    finally:
        await file.close()

    final_size = destination_path.stat().st_size if destination_path.exists() else 0
    now = utc_now()
    with database() as connection:
        transfer = get_transfer_or_404(connection, transfer_id)
        if transfer["status"] in {"rejected", "cancelled"}:
            destination_path.unlink(missing_ok=True)
            raise HTTPException(status_code=409, detail="This transfer is no longer available for upload.")
        previous_file = transfer["stored_name"]
        connection.execute(
            "UPDATE transfers SET stored_name = ?, file_name = ?, file_size_bytes = ?, updated_at = ? WHERE id = ?",
            (stored_name, safe_name, max(transfer["file_size_bytes"], final_size), now, transfer_id),
        )
        row = get_transfer_or_404(connection, transfer_id)

    if previous_file and previous_file != stored_name:
        (FILES_DIR / previous_file).unlink(missing_ok=True)
    response = transfer_from_row(row)
    response["uploadedBytes"] = final_size
    response["complete"] = final_size >= max(transfer["file_size_bytes"], final_size)
    return response


@app.post("/api/transfers/{transfer_id}/respond", dependencies=[Depends(verify_access_key)])
def respond_to_transfer(transfer_id: str, payload: RespondTransferRequest) -> dict[str, Any]:
    now = utc_now()
    with database() as connection:
        transfer = get_transfer_or_404(connection, transfer_id)
        if transfer["status"] != "pending":
            raise HTTPException(status_code=409, detail="This transfer has already been handled.")
        status = "accepted" if payload.decision == "accept" else "rejected"
        connection.execute(
            "UPDATE transfers SET status = ?, message = ?, updated_at = ? WHERE id = ?",
            (status, payload.message.strip(), now, transfer_id),
        )
        row = get_transfer_or_404(connection, transfer_id)
    return transfer_from_row(row)


@app.get("/api/transfers/{transfer_id}/download", dependencies=[Depends(verify_access_key)])
def download_file(transfer_id: str) -> FileResponse:
    with database() as connection:
        transfer = get_transfer_or_404(connection, transfer_id)

    if transfer["status"] != "accepted":
        raise HTTPException(status_code=403, detail="This file is available after the recipient accepts it.")
    if not transfer["stored_name"]:
        raise HTTPException(status_code=404, detail="The sender has not uploaded the file yet.")

    saved_path = FILES_DIR / transfer["stored_name"]
    if not saved_path.is_file():
        raise HTTPException(status_code=404, detail="The shared file is no longer on the server.")
    return FileResponse(path=saved_path, filename=transfer["file_name"])


FRONTEND_DIST = BASE_DIR.parent / "frontend" / "dist"
if FRONTEND_DIST.is_dir():
    app.mount("/", StaticFiles(directory=FRONTEND_DIST, html=True), name="frontend")


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("main:app", host="0.0.0.0", port=NETWORK_PORT, reload=False)
