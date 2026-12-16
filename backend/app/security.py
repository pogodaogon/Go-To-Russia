"""Local staff, password policy and session management."""
import hashlib
import secrets
from datetime import datetime, timedelta, timezone

from fastapi import Header, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import delete, select, text
from sqlalchemy.orm import Mapped, mapped_column

from . import main as m

ROLES = "^(admin|manager|warehouse|sales|observer)$"
WINDOW = timedelta(minutes=15)
LIMIT = 5


class LoginFailures(m.Base):
    __tablename__ = "login_failures"
    key: Mapped[str] = mapped_column(primary_key=True)
    attempts: Mapped[int]
    until: Mapped[datetime]


class StaffEdit(BaseModel):
    role: str = Field(pattern=ROLES)
    active: bool
    full_name: str = Field(default="", max_length=120)
    finance: bool = False


class StaffCreate(m.UserIn):
    full_name: str = Field(default="", max_length=120)
    finance: bool = False


class PasswordChange(BaseModel):
    current_password: str = Field(min_length=1, max_length=128)
    new_password: str = Field(min_length=12, max_length=128)


class PasswordReset(BaseModel):
    new_password: str = Field(min_length=12, max_length=128)


def profile(user):
    return {"id": user.id, "username": user.username, "role": user.role,
            "full_name": user.full_name, "active": user.active,
            "finance": user.role in ("admin", "manager") or (user.role == "sales" and user.finance)}


def require_finance(actor):
    if not actor["finance"]:
        raise HTTPException(403, "Нет доступа к финансовым данным")


def require_admin(authorization):
    actor = m.current_user(authorization)
    if actor["role"] != "admin":
        raise HTTPException(403, "Доступно только администратору")
    return actor


def lookup(db, key):
    user = db.get(m.UserAccount, key)
    if user is None:
        raise HTTPException(404, "Сотрудник не найден")
    return user


def invalidate(db, key):
    db.execute(delete(m.LoginSession).where(m.LoginSession.user_id == key))


def set_password(db, user, password):
    if not password.strip():
        raise HTTPException(422, "Пароль не может состоять из пробелов")
    if secrets.compare_digest(user.password_hash, m.password_digest(password, user.password_salt)):
        raise HTTPException(422, "Новый пароль совпадает с текущим")
    user.password_salt = secrets.token_hex(16)
    user.password_hash = m.password_digest(password, user.password_salt)
    invalidate(db, user.id)
    db.execute(delete(LoginFailures).where(LoginFailures.key == user.username))
    m.record_audit(db, "password_change", "user", user.id, f"Изменён пароль {user.username}, сессии завершены")


def now():
    return datetime.now(timezone.utc).replace(tzinfo=None)


def session_hash(authorization):
    return hashlib.sha256(authorization[7:].encode()).hexdigest()


@m.app.post("/api/auth/login")
def login(payload: m.LoginIn):
    name = payload.username.strip()
    if not name:
        raise HTTPException(401, "Неверный логин или пароль")
    with m.Session.begin() as db:
        db.execute(text("BEGIN IMMEDIATE"))
        stamp = now()
        db.execute(delete(LoginFailures).where(LoginFailures.until <= stamp))
        db.execute(delete(m.LoginSession).where(m.LoginSession.expires_at <= stamp))
        failures = db.get(LoginFailures, name)
        if failures and failures.attempts >= LIMIT:
            wait = int((failures.until - stamp).total_seconds()) + 1
            raise HTTPException(429, f"Слишком много попыток. Повторите через {(wait+59)//60} мин.",
                                headers={"Retry-After": str(wait)})
        user = db.scalar(select(m.UserAccount).where(m.UserAccount.username == name))
        digest = m.password_digest(payload.password, user.password_salt if user else "00"*16)
        m.audit_actor.set(name)
        if user and user.active and secrets.compare_digest(user.password_hash, digest):
            if failures:
                db.delete(failures)
            token = secrets.token_urlsafe(32)
            db.add(m.LoginSession(user_id=user.id, token_hash=hashlib.sha256(token.encode()).hexdigest(),
                                  device=m.audit_device.get(), started_at=stamp, expires_at=stamp+timedelta(hours=12)))
            m.record_audit(db, "login", "user", user.id, "Вход в систему")
            return {"access_token": token, "token_type": "bearer", "user": profile(user)}
        if not failures:
            failures = LoginFailures(key=name, attempts=0, until=stamp+WINDOW)
            db.add(failures)
        failures.attempts += 1
        locked = failures.attempts >= LIMIT
        if locked:
            failures.until = stamp + WINDOW
        m.record_audit(db, "login_locked" if locked else "login_failed", "user", user.id if user else 0,
                       "Вход ограничен на 15 минут" if locked else "Неудачная попытка входа")
    if locked:
        raise HTTPException(429, "Вход ограничен на 15 минут", headers={"Retry-After": "900"})
    raise HTTPException(401, "Неверный логин или пароль")


@m.app.post("/api/auth/logout")
def logout(authorization: str | None = Header(default=None)):
    actor = m.current_user(authorization)
    with m.Session.begin() as db:
        db.execute(delete(m.LoginSession).where(m.LoginSession.token_hash == session_hash(authorization)))
        m.record_audit(db, "logout", "user", actor["id"], "Выход из системы")
    return {"ok": True}


@m.app.post("/api/auth/password")
def change_password(payload: PasswordChange, authorization: str | None = Header(default=None)):
    actor = m.current_user(authorization)
    with m.Session.begin() as db:
        db.execute(text("BEGIN IMMEDIATE"))
        user = lookup(db, actor["id"])
        if not secrets.compare_digest(user.password_hash, m.password_digest(payload.current_password, user.password_salt)):
            raise HTTPException(403, "Текущий пароль введён неверно")
        set_password(db, user, payload.new_password)
    return {"ok": True}


@m.app.get("/api/users")
def users(authorization: str | None = Header(default=None)):
    require_admin(authorization)
    with m.Session() as db:
        locks = {f.key: f.until for f in db.scalars(select(LoginFailures).where(
            LoginFailures.attempts >= LIMIT, LoginFailures.until > now()))}
        return [{**profile(u), "locked_until": locks.get(u.username)}
                for u in db.scalars(select(m.UserAccount).order_by(m.UserAccount.username))]


@m.app.post("/api/users", status_code=201)
def create_staff(payload: StaffCreate, authorization: str | None = Header(default=None)):
    require_admin(authorization)
    with m.Session.begin() as db:
        db.execute(text("BEGIN IMMEDIATE"))
        name = payload.username.strip()
        if len(name) < 3 or not payload.password.strip():
            raise HTTPException(422, "Проверьте логин и пароль")
        if db.scalar(select(m.UserAccount).where(m.UserAccount.username == name)):
            raise HTTPException(409, "Логин уже занят")
        salt = secrets.token_hex(16)
        user = m.UserAccount(username=name, full_name=payload.full_name.strip(), role=payload.role,
                             finance=payload.role == "sales" and payload.finance, password_salt=salt,
                             password_hash=m.password_digest(payload.password, salt))
        db.add(user)
        db.flush()
        m.record_audit(db, "create", "user", user.id, f"Создан {name}, роль {user.role}, финансы: {profile(user)['finance']}")
        return profile(user)


@m.app.patch("/api/users/{key}")
def edit_staff(key: int, payload: StaffEdit, authorization: str | None = Header(default=None)):
    actor = require_admin(authorization)
    if key == actor["id"] and (not payload.active or payload.role != "admin"):
        raise HTTPException(409, "Нельзя заблокировать себя или снять собственные права администратора")
    with m.Session.begin() as db:
        db.execute(text("BEGIN IMMEDIATE"))
        user = lookup(db, key)
        before = profile(user)
        user.full_name = payload.full_name.strip()
        user.active = payload.active
        user.role = payload.role
        user.finance = user.role == "sales" and payload.finance
        after = profile(user)
        changes = [f"{k}: {before[k]} → {after[k]}" for k in after if before[k] != after[k]]
        if any(before[k] != after[k] for k in ("active", "role", "finance")):
            invalidate(db, key)
        if changes:
            m.record_audit(db, "update", "user", key, user.username + " · " + ", ".join(changes))
        return after


@m.app.post("/api/users/{key}/password")
def reset_password(key: int, payload: PasswordReset, authorization: str | None = Header(default=None)):
    actor = require_admin(authorization)
    if key == actor["id"]:
        raise HTTPException(409, "Используйте смену пароля в своём профиле")
    with m.Session.begin() as db:
        db.execute(text("BEGIN IMMEDIATE"))
        set_password(db, lookup(db, key), payload.new_password)
    return {"ok": True}


@m.app.post("/api/users/{key}/unlock")
def unlock(key: int, authorization: str | None = Header(default=None)):
    require_admin(authorization)
    with m.Session.begin() as db:
        user = lookup(db, key)
        db.execute(delete(LoginFailures).where(LoginFailures.key == user.username))
        m.record_audit(db, "unlock", "user", key, f"Снято ограничение входа для {user.username}")
    return {"ok": True}


@m.app.get("/api/sessions")
def sessions(authorization: str | None = Header(default=None)):
    actor = m.current_user(authorization)
    with m.Session() as db:
        query = select(m.LoginSession, m.UserAccount.username).join(m.UserAccount).where(
            m.LoginSession.expires_at > now(), m.UserAccount.active.is_(True))
        if actor["role"] != "admin":
            query = query.where(m.LoginSession.user_id == actor["id"])
        return [{"id": s.id, "user_id": s.user_id, "username": name, "device": s.device,
                 "started": s.started_at, "expires": s.expires_at, "current": s.token_hash == session_hash(authorization)}
                for s, name in db.execute(query.order_by(m.LoginSession.id.desc()))]


@m.app.delete("/api/sessions/{key}")
def end_session(key: int, authorization: str | None = Header(default=None)):
    actor = m.current_user(authorization)
    with m.Session.begin() as db:
        db.execute(text("BEGIN IMMEDIATE"))
        session = db.get(m.LoginSession, key)
        if not session or (session.user_id != actor["id"] and actor["role"] != "admin"):
            raise HTTPException(404, "Сессия не найдена")
        m.record_audit(db, "revoke", "user", session.user_id, f"Завершена сессия {key} · {session.device}")
        db.delete(session)
    return {"ok": True}
