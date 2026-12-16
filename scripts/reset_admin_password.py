from __future__ import annotations

import getpass
import hashlib
import secrets
import socket
import sqlite3
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATABASE = ROOT / "data" / "nexora.db"


def main() -> None:
    if not DATABASE.is_file():
        raise SystemExit(f"Локальная база не найдена: {DATABASE}")
    with sqlite3.connect(DATABASE) as db:
        names = [row[0] for row in db.execute("SELECT username FROM users ORDER BY username")]
        if not names:
            raise SystemExit("Пользователей нет. Запустите приложение и создайте администратора на первом экране.")
        print("Учетные записи:")
        for name in names:
            print(f"  {name}")
        username = input("Логин для сброса пароля: ").strip()
        if username not in names:
            raise SystemExit("Учетная запись не найдена.")
        password = getpass.getpass("Новый пароль (не менее 12 символов): ")
        confirmation = getpass.getpass("Повторите пароль: ")
        if len(password) < 12:
            raise SystemExit("Пароль должен содержать не менее 12 символов.")
        if password != confirmation:
            raise SystemExit("Пароли не совпадают.")
        salt = secrets.token_bytes(16).hex()
        digest = hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), 310000).hex()
        user_id = db.execute("SELECT id FROM users WHERE username=?", (username,)).fetchone()[0]
        with db:
            db.execute("UPDATE users SET password_salt=?, password_hash=?, active=1 WHERE id=?",
                       (salt, digest, user_id))
            db.execute("DELETE FROM login_sessions WHERE user_id=?", (user_id,))
            if db.execute("SELECT 1 FROM sqlite_master WHERE name='login_failures'").fetchone():
                db.execute("DELETE FROM login_failures WHERE key=?", (username,))
            if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='audit_log'").fetchone():
                db.execute("INSERT INTO audit_log(actor,device,action,entity,entity_id,details,created_at) VALUES(?,?,?,?,?,?,?)",
                           ("Локальное восстановление", socket.gethostname(), "password_reset", "user", user_id,
                            "Пароль учетной записи сброшен через локальную утилиту",
                            datetime.now(timezone.utc).isoformat()))
    print("Пароль обновлен. Войдите в приложение с новым паролем.")


if __name__ == "__main__":
    main()
