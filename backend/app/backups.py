"""Online SQLite snapshots while the local application is running."""
import asyncio
import logging
import sqlite3
from contextlib import closing
from datetime import datetime, timezone
from threading import RLock

from . import main as m

lock = RLock()
last_error = ""


def snapshot(automatic=False):
    with lock:
        directory = m.ROOT / "backups"
        directory.mkdir(exist_ok=True)
        stamp = datetime.now()
        name = stamp.strftime("nexora-auto-%Y%m%d.db" if automatic else "nexora-%Y%m%d-%H%M%S-%f.db")
        target = directory / name
        if automatic and target.exists():
            return
        temp = target.with_suffix(".tmp")
        try:
            with m.engine.connect() as source, closing(sqlite3.connect(temp)) as dest:
                source.connection.driver_connection.backup(dest)
                dest.execute("DELETE FROM login_sessions")
                dest.execute("DELETE FROM login_failures")
                dest.commit()
                if dest.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
                    raise sqlite3.DatabaseError("Snapshot integrity check failed")
            temp.replace(target)
        finally:
            temp.unlink(missing_ok=True)
        with m.Session.begin() as db:
            m.record_audit(db, "auto_backup" if automatic else "backup", "backup", 0, name)
        return {"file": name, "created_at": datetime.now(timezone.utc).isoformat(), "size": target.stat().st_size}


def daily():
    global last_error
    try:
        with m.Session() as db:
            if not db.scalar(m.select(m.UserAccount.id).limit(1)):
                return
        snapshot(True)
        last_error = ""
    except Exception:
        logging.exception("Automatic local snapshot failed")
        last_error = "Не удалось создать автокопию. Проверьте место на диске и доступ к папке backups."


async def schedule():
    while True:
        await asyncio.sleep(900)
        await asyncio.to_thread(daily)
