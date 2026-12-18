import asyncio
import sqlite3
from contextlib import asynccontextmanager
from contextvars import ContextVar
import csv
import io
import shutil
from datetime import date, datetime, time, timezone
from decimal import Decimal
from pathlib import Path
import os
import hashlib
import secrets
import socket

from fastapi import FastAPI, Response, HTTPException, Header, Query
from fastapi.exceptions import RequestValidationError
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.responses import JSONResponse
from fastapi.responses import StreamingResponse
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4, landscape
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import SimpleDocTemplate, Table, TableStyle
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
from sqlalchemy import DateTime, ForeignKey, Integer, Numeric, String, case, create_engine, event, func, inspect, select, text
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, sessionmaker

ROOT = Path(__file__).resolve().parents[2]
DB_PATH = ROOT / "data" / "nexora.db"
DB_PATH.parent.mkdir(parents=True, exist_ok=True)
engine = create_engine(f"sqlite:///{DB_PATH.as_posix()}", connect_args={"check_same_thread": False})

@event.listens_for(engine, "connect")
def register_casefold(connection, _):
    connection.create_function("unicode_casefold", 1, lambda value: str(value or "").casefold(), deterministic=True)
Session = sessionmaker(engine, expire_on_commit=False)
audit_actor: ContextVar[str] = ContextVar("audit_actor", default="Локальный пользователь")
audit_device: ContextVar[str] = ContextVar("audit_device", default=socket.gethostname())


class Base(DeclarativeBase):
    pass


class Product(Base):
    __tablename__ = "products"
    id: Mapped[int] = mapped_column(primary_key=True)
    sku: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    name: Mapped[str] = mapped_column(String(200), index=True)
    category: Mapped[str] = mapped_column(String(120), default="Без категории")
    unit: Mapped[str] = mapped_column(String(16), default="шт.")
    weight_kg: Mapped[Decimal] = mapped_column(Numeric(12, 3), default=Decimal("0"))
    barcode: Mapped[str | None] = mapped_column(String(64), unique=True, nullable=True)
    quantity: Mapped[Decimal] = mapped_column(Numeric(14, 3), default=Decimal("0"))
    minimum_quantity: Mapped[Decimal] = mapped_column(Numeric(14, 3), default=Decimal("0"))
    purchase_price: Mapped[Decimal] = mapped_column(Numeric(12, 2), default=Decimal("0"))
    sale_price: Mapped[Decimal] = mapped_column(Numeric(12, 2), default=Decimal("0"))
    track_serial: Mapped[bool] = mapped_column(default=False)
    track_expiry: Mapped[bool] = mapped_column(default=False)
    archived: Mapped[bool] = mapped_column(default=False, server_default=text('0'))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))


class Location(Base):
    __tablename__ = "locations"
    id: Mapped[int] = mapped_column(primary_key=True)
    warehouse: Mapped[str] = mapped_column(String(100))
    rack: Mapped[str] = mapped_column(String(50), default="")
    shelf: Mapped[str] = mapped_column(String(50), default="")
    bin: Mapped[str] = mapped_column(String(50), default="")
    code: Mapped[str] = mapped_column(String(220), unique=True, index=True)
    archived: Mapped[bool] = mapped_column(default=False, server_default=text('0'))


class Movement(Base):
    __tablename__ = "movements"
    id: Mapped[int] = mapped_column(primary_key=True)
    product_id: Mapped[int] = mapped_column(ForeignKey("products.id"))
    counterparty_id: Mapped[int | None] = mapped_column(ForeignKey("counterparties.id"), nullable=True)
    reservation_id: Mapped[int | None] = mapped_column(ForeignKey("reservations.id"), nullable=True)
    source_location_id: Mapped[int | None] = mapped_column(ForeignKey("locations.id"), nullable=True)
    kind: Mapped[str] = mapped_column(String(20))
    quantity: Mapped[Decimal] = mapped_column(Numeric(14, 3))
    quantity_delta: Mapped[Decimal] = mapped_column(Numeric(14, 3), default=Decimal("0"))
    purchase_price: Mapped[Decimal] = mapped_column(Numeric(12, 2), default=0)
    reference: Mapped[str] = mapped_column(String(100), default="")
    batch_number: Mapped[str] = mapped_column(String(100), default="")
    note: Mapped[str] = mapped_column(String(500), default="")
    destination_location_id: Mapped[int | None] = mapped_column(ForeignKey("locations.id"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))


class Reservation(Base):
    __tablename__ = "reservations"
    id: Mapped[int] = mapped_column(primary_key=True)
    product_id: Mapped[int] = mapped_column(ForeignKey("products.id"), index=True)
    order_reference: Mapped[str] = mapped_column(String(100), index=True)
    quantity: Mapped[Decimal] = mapped_column(Numeric(14, 3))
    status: Mapped[str] = mapped_column(String(16), default="active")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))


class LocationStock(Base):
    __tablename__ = "location_stock"
    id: Mapped[int] = mapped_column(primary_key=True)
    product_id: Mapped[int] = mapped_column(ForeignKey("products.id"), index=True)
    location_id: Mapped[int] = mapped_column(ForeignKey("locations.id"), index=True)
    quantity: Mapped[Decimal] = mapped_column(Numeric(14, 3), default=Decimal("0"))


class Counterparty(Base):
    __tablename__ = "counterparties"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(200), index=True)
    kind: Mapped[str] = mapped_column(String(20), index=True)
    inn: Mapped[str] = mapped_column(String(12), default="")
    kpp: Mapped[str] = mapped_column(String(9), default="")
    phone: Mapped[str] = mapped_column(String(40), default="")
    email: Mapped[str] = mapped_column(String(200), default="")
    address: Mapped[str] = mapped_column(String(300), default="")
    notes: Mapped[str] = mapped_column(String(1000), default="")
    archived: Mapped[bool] = mapped_column(default=False, server_default=text('0'))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))


class AuditLog(Base):
    __tablename__ = "audit_log"
    id: Mapped[int] = mapped_column(primary_key=True)
    actor: Mapped[str] = mapped_column(String(100), default="Локальный пользователь")
    device: Mapped[str] = mapped_column(String(100), default="local-workstation")
    action: Mapped[str] = mapped_column(String(40))
    entity: Mapped[str] = mapped_column(String(40))
    entity_id: Mapped[int] = mapped_column(Integer)
    details: Mapped[str] = mapped_column(String(1000), default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))


class InventoryCount(Base):
    __tablename__ = "inventory_counts"
    id: Mapped[int] = mapped_column(primary_key=True)
    product_id: Mapped[int] = mapped_column(ForeignKey("products.id"), index=True)
    location_id: Mapped[int | None] = mapped_column(ForeignKey("locations.id"), nullable=True)
    expected: Mapped[Decimal] = mapped_column(Numeric(14, 3))
    actual: Mapped[Decimal] = mapped_column(Numeric(14, 3))
    difference: Mapped[Decimal] = mapped_column(Numeric(14, 3))
    note: Mapped[str] = mapped_column(String(500), default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))


class Batch(Base):
    __tablename__ = "batches"
    id: Mapped[int] = mapped_column(primary_key=True)
    product_id: Mapped[int] = mapped_column(ForeignKey("products.id"), index=True)
    batch_number: Mapped[str] = mapped_column(String(100), index=True)
    quantity: Mapped[Decimal] = mapped_column(Numeric(14, 3))
    purchase_price: Mapped[Decimal] = mapped_column(Numeric(12, 2), default=0)
    received_at: Mapped[date] = mapped_column()
    expires_at: Mapped[date | None] = mapped_column(nullable=True)


class SerialUnit(Base):
    __tablename__ = "serial_units"
    id: Mapped[int] = mapped_column(primary_key=True)
    product_id: Mapped[int] = mapped_column(ForeignKey("products.id"), index=True)
    serial_number: Mapped[str] = mapped_column(String(120), unique=True, index=True)
    status: Mapped[str] = mapped_column(String(20), default="in_stock")


class UserAccount(Base):
    __tablename__ = "users"
    id: Mapped[int] = mapped_column(primary_key=True)
    username: Mapped[str] = mapped_column(String(80), unique=True, index=True)
    password_salt: Mapped[str] = mapped_column(String(64))
    password_hash: Mapped[str] = mapped_column(String(128))
    role: Mapped[str] = mapped_column(String(24), default="observer")
    active: Mapped[bool] = mapped_column(default=True)
    full_name: Mapped[str] = mapped_column(String(120), default="")
    finance: Mapped[bool] = mapped_column(default=False)


class LoginSession(Base):
    __tablename__ = "login_sessions"
    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    device: Mapped[str] = mapped_column(String(100), default="")
    started_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    token_hash: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class UserIn(BaseModel):
    username: str = Field(min_length=3, max_length=80)
    password: str = Field(min_length=12, max_length=128)
    role: str = Field(pattern="^(admin|manager|warehouse|sales|observer)$")


class LoginIn(BaseModel):
    username: str = Field(min_length=1, max_length=80)
    password: str = Field(min_length=1, max_length=128)


class SetupIn(BaseModel):
    username: str = Field(min_length=3, max_length=80)
    password: str = Field(min_length=12, max_length=128)


def password_digest(password: str, salt: str) -> str:
    return hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), 310000).hex()


def unit_quantity_valid(unit: str, quantity: Decimal) -> bool:
    return unit in ("кг", "л") or quantity == quantity.to_integral_value()


def require_unit_quantity(unit: str, quantity: Decimal):
    if not unit_quantity_valid(unit, quantity):
        raise HTTPException(422, f"Для единицы «{unit}» количество должно быть целым")


def as_decimal(value) -> Decimal:
    return value if isinstance(value, Decimal) else Decimal(str(value or 0))


class CountIn(BaseModel):
    expected: Decimal | None = Field(default=None, ge=0, max_digits=14, decimal_places=3)
    product_id: int
    location_id: int | None = None
    actual: Decimal = Field(ge=0, max_digits=14, decimal_places=3)
    note: str = Field(default="", max_length=500)


class CountSheetIn(BaseModel):
    counts: list[CountIn] = Field(min_length=1, max_length=1000)


app = FastAPI(title="NEXORA API", version="0.1.0")
database_gate = asyncio.Lock()


@app.exception_handler(RequestValidationError)
async def validation_error(request, exc):
    if request.url.path.startswith(("/api/auth/", "/api/users")):
        return JSONResponse(status_code=422, content={"detail": "Проверьте логин, роль и длину пароля."})
    return await request_validation_exception_handler(request, exc)


@app.middleware("http")
async def identify_device(request, call_next):
    device_id = request.headers.get("x-device-id", "").strip()
    if not device_id or len(device_id) > 100:
        device_id = socket.gethostname()
    device_token = audit_device.set(device_id)
    try:
        # A restore replaces the entire SQLite file, including the list of valid sessions.
        async with database_gate:
            response = await call_next(request)
        response.headers["Cache-Control"] = "no-store"
        return response
    finally:
        audit_device.reset(device_token)


@app.get("/api/batches")
def batches(expiring_days: int | None = None, include_empty: bool = False, authorization: str | None = Header(default=None)):
    actor = current_user(authorization)
    with Session() as db:
        query = select(Batch, Product.name, Product.sku).join(Product).order_by(Batch.expires_at)
        if not include_empty:
            query = query.where(Batch.quantity > 0)
        rows = db.execute(query).all()
        today = date.today()
        result = [{"id": b.id, "product_id": b.product_id, "product": name, "sku": sku, "batch_number": b.batch_number,
                   "quantity": b.quantity, "purchase_price": str(b.purchase_price) if actor["finance"] else None,
                   "received_at": b.received_at, "expires_at": b.expires_at} for b, name, sku in rows]
        if expiring_days is not None:
            limit = today + __import__("datetime").timedelta(days=max(0, expiring_days))
            result = [b for b in result if b["expires_at"] and b["expires_at"] <= limit]
        return result


@app.get("/api/serials")
def serials(product_id: int | None = None, authorization: str | None = Header(default=None)):
    current_user(authorization)
    with Session() as db:
        query = select(SerialUnit).order_by(SerialUnit.serial_number)
        if product_id is not None:
            query = query.where(SerialUnit.product_id == product_id)
        return [{"id": s.id, "product_id": s.product_id, "serial_number": s.serial_number, "status": s.status}
                for s in db.scalars(query)]


class CounterpartyIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    kind: str = Field(pattern="^(supplier|customer|both)$")
    inn: str = Field(default="", max_length=12)
    kpp: str = Field(default="", max_length=9)
    phone: str = Field(default="", max_length=40)
    email: str = Field(default="", max_length=200)
    address: str = Field(default="", max_length=300)
    notes: str = Field(default="", max_length=1000)


class CounterpartyPatch(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=200)
    kind: str | None = Field(default=None, pattern="^(supplier|customer|both)$")
    inn: str | None = Field(default=None, max_length=12)
    kpp: str | None = Field(default=None, max_length=9)
    phone: str | None = Field(default=None, max_length=40)
    email: str | None = Field(default=None, max_length=200)
    address: str | None = Field(default=None, max_length=300)
    notes: str | None = Field(default=None, max_length=1000)


class MovementIn(BaseModel):
    product_id: int
    kind: str = Field(pattern="^(receipt|shipment|writeoff|transfer)$")
    quantity: Decimal = Field(gt=0, max_digits=14, decimal_places=3)
    purchase_price: Decimal | None = Field(default=None, ge=0, max_digits=12, decimal_places=2)
    reference: str = Field(default="", max_length=100)
    note: str = Field(default="", max_length=500)
    destination_location_id: int | None = None
    source_location_id: int | None = None
    counterparty_id: int | None = None
    reservation_id: int | None = None
    batch_number: str = Field(default="", max_length=100)
    expires_at: date | None = None
    serial_numbers: list[str] = Field(default_factory=list)


class LocationIn(BaseModel):
    warehouse: str = Field(min_length=1, max_length=100)
    rack: str = ""
    shelf: str = ""
    bin: str = ""


class ReservationIn(BaseModel):
    product_id: int
    order_reference: str = Field(min_length=1, max_length=100)
    quantity: Decimal = Field(gt=0, max_digits=14, decimal_places=3)


class ProductIn(BaseModel):
    sku: str = Field(min_length=1, max_length=64)
    name: str = Field(min_length=1, max_length=200)
    category: str = "Без категории"
    unit: str = "шт."
    weight_kg: Decimal = Field(default=Decimal("0"), ge=0, max_digits=12, decimal_places=3)
    barcode: str | None = None
    quantity: Decimal = Field(default=Decimal("0"), ge=0, max_digits=14, decimal_places=3)
    minimum_quantity: Decimal = Field(default=Decimal("0"), ge=0, max_digits=14, decimal_places=3)
    purchase_price: Decimal = Field(default=Decimal("0"), ge=0, max_digits=12, decimal_places=2)
    sale_price: Decimal = Field(default=Decimal("0"), ge=0, max_digits=12, decimal_places=2)
    track_serial: bool = False
    track_expiry: bool = False


class ProductOut(ProductIn):
    stock_cost: Decimal | None = None
    purchase_price: Decimal | None = None
    sale_price: Decimal | None = None
    id: int

    model_config = {"from_attributes": True}


class ProductPatch(BaseModel):
    sku: str | None = Field(default=None, min_length=1, max_length=64)
    name: str | None = Field(default=None, min_length=1, max_length=200)
    category: str | None = Field(default=None, max_length=120)
    unit: str | None = Field(default=None, max_length=16)
    weight_kg: Decimal | None = Field(default=None, ge=0, max_digits=12, decimal_places=3)
    barcode: str | None = Field(default=None, max_length=64)
    minimum_quantity: Decimal | None = Field(default=None, ge=0, max_digits=14, decimal_places=3)
    purchase_price: Decimal | None = Field(default=None, ge=0, max_digits=12, decimal_places=2)
    sale_price: Decimal | None = Field(default=None, ge=0, max_digits=12, decimal_places=2)
    track_serial: bool | None = None
    track_expiry: bool | None = None


def run_schema_migrations():
        Base.metadata.create_all(engine)
        # SQLite create_all creates new tables but does not add columns to existing tables.
        with engine.begin() as connection:
            inspector = inspect(connection)
            for table, definitions in {
                "users": {"full_name": "VARCHAR(120) NOT NULL DEFAULT ''", "finance": "BOOLEAN NOT NULL DEFAULT 0"},
                "login_sessions": {"device": "VARCHAR(100) NOT NULL DEFAULT ''", "started_at": "DATETIME"},
                "products": {"archived": "BOOLEAN NOT NULL DEFAULT 0"},
                "locations": {"archived": "BOOLEAN NOT NULL DEFAULT 0"},
                "counterparties": {"archived": "BOOLEAN NOT NULL DEFAULT 0"},
            }.items():
                existing = {column["name"] for column in inspector.get_columns(table)}
                for field, definition in definitions.items():
                    if field not in existing:
                        connection.execute(text(f"ALTER TABLE {table} ADD COLUMN {field} {definition}"))
            if "products" in inspector.get_table_names():
                columns = {column["name"] for column in inspector.get_columns("products")}
                for name in ("track_serial", "track_expiry"):
                    if name not in columns:
                        connection.execute(text(f"ALTER TABLE products ADD COLUMN {name} BOOLEAN NOT NULL DEFAULT 0"))
                if "weight_kg" not in columns:
                    connection.execute(text("ALTER TABLE products ADD COLUMN weight_kg NUMERIC(12, 3) NOT NULL DEFAULT 0"))
            if "movements" in inspector.get_table_names():
                columns = {column["name"] for column in inspector.get_columns("movements")}
                if "counterparty_id" not in columns:
                    connection.execute(text("ALTER TABLE movements ADD COLUMN counterparty_id INTEGER REFERENCES counterparties(id)"))
                if "source_location_id" not in columns:
                    connection.execute(text("ALTER TABLE movements ADD COLUMN source_location_id INTEGER REFERENCES locations(id)"))
                if "batch_number" not in columns:
                    connection.execute(text("ALTER TABLE movements ADD COLUMN batch_number VARCHAR(100) NOT NULL DEFAULT ''"))
                if "purchase_price" not in columns:
                    connection.execute(text("ALTER TABLE movements ADD COLUMN purchase_price NUMERIC(12, 2) NOT NULL DEFAULT 0"))
                if "quantity_delta" not in columns:
                    connection.execute(text("ALTER TABLE movements ADD COLUMN quantity_delta NUMERIC(14, 3) NOT NULL DEFAULT 0"))
                    connection.execute(text("UPDATE movements SET quantity_delta = CASE WHEN kind='receipt' THEN quantity WHEN kind IN ('shipment','writeoff') THEN -quantity ELSE 0 END"))
                if "reservation_id" not in columns:
                    connection.execute(text("ALTER TABLE movements ADD COLUMN reservation_id INTEGER REFERENCES reservations(id)"))
            if "inventory_counts" in inspector.get_table_names():
                columns = {column["name"] for column in inspector.get_columns("inventory_counts")}
                if "location_id" not in columns:
                    connection.execute(text("ALTER TABLE inventory_counts ADD COLUMN location_id INTEGER REFERENCES locations(id)"))
        # Bring pre-ledger catalog balances into the turnover ledger once.
        with Session.begin() as db:
            for product in list(db.scalars(select(Product))):
                movement_net = db.scalar(select(func.coalesce(func.sum(Movement.quantity_delta), 0))
                                          .where(Movement.product_id == product.id)) or 0
                difference = product.quantity - as_decimal(movement_net)
                if difference:
                    db.add(Movement(product_id=product.id, kind="opening", quantity=abs(difference),
                                    quantity_delta=difference, purchase_price=product.purchase_price,
                                    reference=f"MIG-{product.id}", note="Сверка начального баланса при обновлении"))


@asynccontextmanager
async def lifespan(_: FastAPI):
    global database_gate
    database_gate = asyncio.Lock()
    if DB_PATH.exists():
        inspector = inspect(engine)
        existing_tables = set(inspector.get_table_names())
        missing_schema = set(Base.metadata.tables) - existing_tables
        required_columns = {
            "users": {"full_name", "finance"},
            "login_sessions": {"device", "started_at"},
            "products": {"track_serial", "track_expiry", "weight_kg"},
            "movements": {"counterparty_id", "reservation_id", "source_location_id", "batch_number", "purchase_price", "quantity_delta"},
            "inventory_counts": {"location_id"},
        }
        for table, required in required_columns.items():
            if table in existing_tables:
                missing_schema.update(required - {column["name"] for column in inspector.get_columns(table)})
        if missing_schema:
            backup_dir = ROOT / "backups"
            backup_dir.mkdir(exist_ok=True)
            stamp = datetime.now()
            target = backup_dir / f"nexora-{stamp.strftime('%Y%m%d-%H%M%S')}.db"
            offset = 1
            while target.exists():
                target = backup_dir / f"nexora-{(stamp + __import__('datetime').timedelta(seconds=offset)).strftime('%Y%m%d-%H%M%S')}.db"
                offset += 1
            shutil.copy2(DB_PATH, target)
    run_schema_migrations()
    bootstrap_password = os.getenv("NEXORA_ADMIN_PASSWORD")
    if bootstrap_password:
        with Session.begin() as db:
            if db.scalar(select(UserAccount).where(UserAccount.username == "admin")) is None:
                salt = secrets.token_bytes(16).hex()
                db.add(UserAccount(username="admin", password_salt=salt,
                                   password_hash=password_digest(bootstrap_password, salt), role="admin"))
    await asyncio.to_thread(backups.daily)
    worker = asyncio.create_task(backups.schedule())
    try:
        yield
    finally:
        worker.cancel()
        await asyncio.gather(worker, return_exceptions=True)


app.router.lifespan_context = lifespan
app.add_middleware(CORSMiddleware, allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"], allow_methods=["*"], allow_headers=["*"])


@app.get("/api/health")
def health():
    return {"status": "ok", "application": "NEXORA"}


@app.get("/api/auth/setup-status")
def setup_status():
    with Session() as db:
        return {"setup_required": db.scalar(select(UserAccount.id).limit(1)) is None}


@app.post("/api/auth/setup", status_code=201)
def setup_admin(payload: SetupIn):
    payload.username = payload.username.strip()
    if len(payload.username) < 3 or not payload.password.strip():
        raise HTTPException(422, "Проверьте логин и пароль")
    with Session.begin() as db:
        db.execute(text("BEGIN IMMEDIATE"))
        if db.scalar(select(UserAccount.id).limit(1)) is not None:
            raise HTTPException(409, "Первоначальная настройка уже выполнена")
        salt = secrets.token_bytes(16).hex()
        user = UserAccount(username=payload.username, role="admin", password_salt=salt,
                           password_hash=password_digest(payload.password, salt))
        db.add(user)
        db.flush()
        audit_actor.set(payload.username)
        record_audit(db, "setup", "user", user.id, "Создан администратор при первом запуске")
        profile = security.profile(user)
    backups.daily()
    return profile


@app.get("/api/auth/me")
def current_user(authorization: str | None = Header(default=None)):
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(401, "Требуется авторизация")
    token_hash = hashlib.sha256(authorization[7:].encode()).hexdigest()
    with Session() as db:
        session = db.scalar(select(LoginSession).where(LoginSession.token_hash == token_hash))
        expiry = session.expires_at.replace(tzinfo=timezone.utc) if session and session.expires_at.tzinfo is None else (session.expires_at if session else None)
        if session is None or expiry <= datetime.now(timezone.utc):
            raise HTTPException(401, "Сессия истекла или недействительна")
        user = db.get(UserAccount, session.user_id)
        if user is None or not user.active:
            raise HTTPException(401, "Учетная запись отключена")
        audit_actor.set(user.username)
        return security.profile(user)


@app.post("/api/backups")
def create_backup(authorization: str | None = Header(default=None)):
    actor = current_user(authorization)
    if actor["role"] != "admin":
        raise HTTPException(403, "Создание резервных копий доступно только администратору")
    return backups.snapshot()


@app.get("/api/backups/status")
def backup_status(authorization: str | None = Header(default=None)):
    security.require_admin(authorization)
    return {"error": backups.last_error}


@app.get("/api/backups")
def list_backups(authorization: str | None = Header(default=None)):
    actor = current_user(authorization)
    if actor["role"] != "admin":
        raise HTTPException(403, "Просмотр резервных копий доступен только администратору")
    folder = ROOT / "backups"
    folder.mkdir(exist_ok=True)
    return [{"file": p.name, "size": p.stat().st_size,
             "modified_at": datetime.fromtimestamp(p.stat().st_mtime, timezone.utc).isoformat()}
            for p in sorted(folder.glob("nexora-*.db"), key=lambda item: item.stat().st_mtime, reverse=True)]


class RestoreIn(BaseModel):
    file: str = Field(pattern=r"^nexora-(?:auto-[0-9]{8}|(?:before-restore-)?[0-9]{8}-[0-9]{6}(?:-[0-9]{6})?)\.db$")


@app.post("/api/backups/restore")
def restore_backup(payload: RestoreIn, authorization: str | None = Header(default=None)):
    actor = current_user(authorization)
    if actor["role"] != "admin":
        raise HTTPException(403, "Восстановление базы доступно только администратору")
    with backups.lock:
        return restore_snapshot(payload)


def restore_snapshot(payload):
    source = ROOT / "backups" / payload.file
    if not source.is_file():
        raise HTTPException(404, "Резервная копия не найдена")
    check = sqlite3.connect(str(source))
    try:
        tables = {r[0] for r in check.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        if not {"users", "products", "movements"} <= tables or check.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
            raise HTTPException(422, "Резервная копия повреждена")
    except sqlite3.DatabaseError as exc:
        raise HTTPException(422, "Невозможно открыть резервную копию") from exc
    finally:
        check.close()
    temp = DB_PATH.with_suffix(".restore.tmp")
    shutil.copy2(source, temp)
    # Keep a recoverable snapshot before replacing the active database.
    current_copy = (ROOT / "backups" / f"nexora-before-restore-{datetime.now().strftime('%Y%m%d-%H%M%S-%f')}.db")
    engine.dispose()
    if DB_PATH.exists():
        shutil.copy2(DB_PATH, current_copy)
    temp.replace(DB_PATH)
    try:
        run_schema_migrations()
        with Session.begin() as db:
            db.query(LoginSession).delete()
            db.query(security.LoginFailures).delete()
            record_audit(db, "restore", "backup", 0, f"Восстановлена копия {payload.file}")
    except Exception as exc:
        engine.dispose()
        shutil.copy2(current_copy, DB_PATH)
        raise HTTPException(422, "Не удалось восстановить копию. Возвращена предыдущая база.") from exc
    return {"restored": payload.file}


def record_audit(db, action: str, entity: str, entity_id: int, details: str = ""):
    db.add(AuditLog(actor=audit_actor.get(), device=audit_device.get(), action=action,
                    entity=entity, entity_id=entity_id, details=details))


@app.get("/api/audit")
def audit_log(authorization: str | None = Header(default=None), q: str = Query(default="", max_length=200),
              offset: int = Query(default=0, ge=0), limit: int = Query(default=500, ge=1, le=500)):
    actor = current_user(authorization)
    if actor["role"] not in ("admin", "manager"):
        raise HTTPException(403, "Недостаточно прав для просмотра журнала")
    with Session() as db:
        query = select(AuditLog)
        if q.strip():
            term = q.strip()
            query = query.where(
                func.unicode_casefold(AuditLog.actor).contains(term.casefold(), autoescape=True) |
                func.unicode_casefold(AuditLog.device).contains(term.casefold(), autoescape=True) |
                func.unicode_casefold(AuditLog.action).contains(term.casefold(), autoescape=True) |
                func.unicode_casefold(AuditLog.entity).contains(term.casefold(), autoescape=True) |
                func.unicode_casefold(AuditLog.details).contains(term.casefold(), autoescape=True))
        rows = db.scalars(query.order_by(AuditLog.created_at.desc(), AuditLog.id.desc()).offset(offset).limit(limit))
        return [{"id": r.id, "actor": r.actor, "device": r.device, "action": r.action,
                 "entity": r.entity, "entity_id": r.entity_id, "details": r.details, "created_at": r.created_at}
                for r in rows]


@app.get("/api/inventory")
def inventory_history(authorization: str | None = Header(default=None)):
    current_user(authorization)
    with Session() as db:
        rows = db.execute(select(InventoryCount, Product.name, Product.sku, Location.code)
                          .join(Product).outerjoin(Location, InventoryCount.location_id == Location.id)
                          .order_by(InventoryCount.created_at.desc())).all()
        return [{"id": r.id, "product": name, "sku": sku, "location_id": r.location_id,
                 "location": location, "expected": r.expected, "actual": r.actual,
                 "difference": r.difference, "note": r.note, "created_at": r.created_at}
                for r, name, sku, location in rows]


def unassigned_location(db):
    location = db.scalar(select(Location).where(Location.code == "MAIN-UNASSIGNED"))
    if location is None:
        location = Location(warehouse="Основной склад", code="MAIN-UNASSIGNED")
        db.add(location)
        db.flush()
    return location


def change_balance(db, balances, product_id, address, delta):
    product = db.get(Product, product_id)
    location = db.get(Location, address)
    if not product or product.archived:
        raise HTTPException(409, 'Товар в архиве. Сначала восстановите его')
    if not location or location.archived:
        raise HTTPException(409, 'Адрес в архиве. Сначала восстановите его')
    balance = balances.get(address)
    if balance is None:
        balance = LocationStock(product_id=product_id, location_id=address, quantity=Decimal(0))
        balances[address] = balance
        db.add(balance)
    if balance.quantity + delta < 0:
        raise HTTPException(409, "В выбранной ячейке недостаточно товара")
    balance.quantity += delta


def stock_balances(db, product):
    rows = db.scalars(select(LocationStock).where(LocationStock.product_id == product.id))
    balances = {row.location_id: row for row in rows}
    # Старые приёмки без адреса увеличивали только общий остаток.
    gap = product.quantity - sum(row.quantity for row in balances.values())
    if gap < 0:
        raise HTTPException(409, f"{product.sku}: сумма по ячейкам превышает общий остаток. Требуется сверка.")
    if gap > 0:
        change_balance(db, balances, product.id, unassigned_location(db).id, gap)
    return balances


def single_address(db, balances, product):
    occupied = [address for address, row in balances.items() if row.quantity > 0]
    if len(occupied) > 1:
        raise HTTPException(409, f"{product.sku}: товар хранится в нескольких ячейках. Укажите ячейку.")
    return occupied[0] if occupied else unassigned_location(db).id


def reserved_quantity(db, product_id):
    return sum(db.scalars(select(Reservation.quantity).where(
        Reservation.product_id == product_id, Reservation.status == "active")))


def count_balance(db, product, location_id):
    if location_id is None:
        return product.quantity
    return db.scalar(select(LocationStock.quantity).where(
        LocationStock.product_id == product.id, LocationStock.location_id == location_id)) or Decimal(0)


def verify_count(db, product, location_id, expected):
    if expected is None or count_balance(db, product, location_id) != Decimal(expected):
        raise HTTPException(409, f"{product.sku}: остаток изменился или устарел. Обновите данные и повторите пересчёт.")


def active_batches(db, product):
    return list(db.scalars(select(Batch).where(Batch.product_id == product.id,
                                               Batch.quantity > 0).order_by(Batch.id)))


def check_batch_balance(db, product):
    if sum(b.quantity for b in active_batches(db, product)) > product.quantity:
        raise HTTPException(409, f"{product.sku}: остаток по партиям превышает общий. "
                                 "Укажите партию при расходе или выполните сверку.")


def debit_without_batch(db, product, amount, kind, row):
    batches = active_batches(db, product)
    tracked = sum(b.quantity for b in batches)
    if amount <= product.quantity - tracked:
        return
    if tracked > product.quantity:
        raise HTTPException(409, "Остатки по партиям требуют сверки")
    if amount != product.quantity or row is None:
        raise HTTPException(409, f"Без партии доступно {product.quantity - tracked:g}. "
                                 "Выберите партию или разделите расход на строки.")
    if kind == "shipment" and any(b.expires_at and b.expires_at < date.today() for b in batches):
        raise HTTPException(409, "Среди партий есть просроченная, отгрузка невозможна")
    # Only a complete withdrawal gives an unambiguous split without a batch number.
    row["batch_debits"] = [{"id": b.id, "quantity": str(b.quantity)} for b in batches]
    for b in batches:
        b.quantity = Decimal(0)


def apply_inventory_count(db, payload: CountIn):
    product = db.get(Product, payload.product_id)
    if product is None or product.archived:
        raise HTTPException(404, "Товар не найден")
    require_unit_quantity(product.unit, payload.actual)
    balances = stock_balances(db, product)
    expected = product.quantity
    if payload.location_id is not None:
        location = db.get(Location, payload.location_id)
        if location is None or location.archived:
            raise HTTPException(404, "Адрес хранения не найден")
        balance = balances.get(payload.location_id)
        expected = balance.quantity if balance else Decimal(0)
    delta = payload.actual - expected
    if delta < 0:
        debit_without_batch(db, product, -delta, "inventory", None)
        reserved = reserved_quantity(db, product.id)
        if product.quantity + delta < reserved:
            raise HTTPException(409, f"{product.sku}: после пересчёта останется {product.quantity + delta} "
                                     f"{product.unit}, в резерве {reserved}. Сначала уточните резервы заказов.")
    row = InventoryCount(product_id=product.id, location_id=payload.location_id,
                         expected=expected, actual=payload.actual,
                         difference=payload.actual-expected, note=payload.note)
    db.add(row)
    db.flush()
    if delta:
        address = payload.location_id or single_address(db, balances, product)
        change_balance(db, balances, product.id, address, delta)
        product.quantity += delta
        movement = Movement(product_id=product.id, kind="adjustment", quantity=abs(delta),
                            quantity_delta=delta, purchase_price=product.purchase_price,
                            source_location_id=address if delta < 0 else None,
                            destination_location_id=address if delta > 0 else None,
                            reference=f"INV-{row.id}", note=payload.note)
        db.add(movement)
        db.flush()
        record_audit(db, "adjustment", "movement", movement.id,
                     f"Инвентаризация {row.id}: {delta:+} ед. товара {product.sku}")
    record_audit(db, "count", "inventory", row.id, f"{product.sku}: расхождение {row.difference}")
    return {"id": row.id, "product_id": product.id, "expected": row.expected,
            "actual": row.actual, "difference": row.difference}


@app.get("/api/inventory/sheet")
def inventory_sheet(category: str | None = None, location_id: int | None = None, product_id: int | None = None,
                    authorization: str | None = Header(default=None)):
    current_user(authorization)
    with Session() as db:
        location = db.get(Location, location_id) if location_id is not None else None
        if location_id is not None and (location is None or location.archived):
            raise HTTPException(404, "Адрес хранения не найден")
        query = select(Product).where(Product.archived.is_(False)).order_by(Product.category, Product.name)
        if product_id is not None:
            query = query.where(Product.id == product_id)
        if category:
            query = query.where(Product.category == category)
        products = list(db.scalars(query))
        balances = {}
        if location_id is not None:
            balances = {row.product_id: row.quantity for row in db.scalars(select(LocationStock).where(
                LocationStock.location_id == location_id, LocationStock.quantity > 0))}
        return [{"product_id": product.id, "sku": product.sku, "name": product.name,
                 "category": product.category, "unit": product.unit,
                 "location_id": location_id, "location": location.code if location else None,
                 "expected": balances.get(product.id, Decimal("0")) if location else product.quantity}
                for product in products if product_id is not None or location is None or product.id in balances]


@app.post("/api/inventory", status_code=201)
def inventory_count(payload: CountIn, authorization: str | None = Header(default=None)):
    actor = current_user(authorization)
    if actor["role"] not in ("admin", "warehouse", "manager"):
        raise HTTPException(403, "Недостаточно прав для инвентаризации")
    with Session.begin() as db:
        db.execute(text("BEGIN IMMEDIATE"))
        return documents.quick_inventory(db, actor, [payload])[0]


@app.post("/api/inventory/sheet", status_code=201)
def inventory_sheet_submit(payload: CountSheetIn, authorization: str | None = Header(default=None)):
    actor = current_user(authorization)
    if actor["role"] not in ("admin", "warehouse", "manager"):
        raise HTTPException(403, "Недостаточно прав для инвентаризации")
    keys = [(item.product_id, item.location_id) for item in payload.counts]
    if len(keys) != len(set(keys)):
        raise HTTPException(422, "В ведомости есть повторяющиеся товары для одной зоны")
    with Session.begin() as db:
        db.execute(text("BEGIN IMMEDIATE"))
        results = documents.quick_inventory(db, actor, payload.counts)
        record_audit(db, "count_sheet", "inventory", results[0]["id"],
                     f"Проведена ведомость пересчета: {len(results)} строк")
        return {"counted": len(results), "items": results}


@app.get("/api/counterparties")
def counterparties(kind: str | None = None, authorization: str | None = Header(default=None)):
    current_user(authorization)
    with Session() as db:
        query = select(Counterparty).where(Counterparty.archived.is_(False)).order_by(Counterparty.name)
        if kind in ("supplier", "customer"):
            query = query.where(Counterparty.kind.in_((kind, "both")))
        return [{"id": c.id, "name": c.name, "kind": c.kind, "inn": c.inn, "kpp": c.kpp,
                 "phone": c.phone, "email": c.email, "address": c.address, "notes": c.notes,
                 "created_at": c.created_at} for c in db.scalars(query)]


@app.post("/api/counterparties", status_code=201)
def create_counterparty(payload: CounterpartyIn, authorization: str | None = Header(default=None)):
    actor = current_user(authorization)
    if actor["role"] not in ("admin", "manager", "sales"):
        raise HTTPException(403, "Недостаточно прав для изменения контрагентов")
    with Session.begin() as db:
        db.execute(text("BEGIN IMMEDIATE"))
        if payload.inn and db.scalar(select(Counterparty).where(Counterparty.inn == payload.inn)):
            raise HTTPException(409, "Контрагент с таким ИНН уже существует")
        c = Counterparty(**payload.model_dump())
        db.add(c)
        db.flush()
        record_audit(db, "create", "counterparty", c.id, f"Создан контрагент {c.name}")
        return {"id": c.id, **payload.model_dump()}


@app.patch("/api/counterparties/{counterparty_id}")
def update_counterparty(counterparty_id: int, payload: CounterpartyPatch,
                        authorization: str | None = Header(default=None)):
    actor = current_user(authorization)
    if actor["role"] not in ("admin", "manager", "sales"):
        raise HTTPException(403, "Недостаточно прав для изменения контрагентов")
    changes = {key: value for key, value in payload.model_dump(exclude_unset=True).items()
               if value is not None}
    if not changes:
        raise HTTPException(422, "Нет полей для изменения")
    with Session.begin() as db:
        db.execute(text("BEGIN IMMEDIATE"))
        counterparty = db.get(Counterparty, counterparty_id)
        if counterparty is None or counterparty.archived:
            raise HTTPException(404, "Контрагент не найден")
        if changes.get("inn") and db.scalar(select(Counterparty.id).where(
                Counterparty.inn == changes["inn"], Counterparty.id != counterparty_id)):
            raise HTTPException(409, "Контрагент с таким ИНН уже существует")
        for field, value in changes.items():
            setattr(counterparty, field, value)
        record_audit(db, "update", "counterparty", counterparty.id,
                     f"Обновлен контрагент {counterparty.name}; поля: {', '.join(sorted(changes))}")
        db.flush()
        return {"id": counterparty.id, "name": counterparty.name, "kind": counterparty.kind,
                "inn": counterparty.inn, "kpp": counterparty.kpp, "phone": counterparty.phone,
                "email": counterparty.email, "address": counterparty.address, "notes": counterparty.notes}


def product_view(product, actor):
    result = ProductOut.model_validate(product)
    if not actor["finance"]:
        result.purchase_price = result.sale_price = None
    return result


@app.get("/api/products", response_model=list[ProductOut])
def products(authorization: str | None = Header(default=None)):
    actor = current_user(authorization)
    with Session() as db:
        items = list(db.scalars(select(Product).where(Product.archived.is_(False)).order_by(Product.name)))
        values = analytics.stock_values(db, items) if actor["finance"] else {}
        rows = [product_view(item, actor) for item in items]
        for row in rows:
            row.stock_cost = values.get(row.id)
        return rows


@app.post("/api/products", response_model=ProductOut, status_code=201)
def create_product(payload: ProductIn, authorization: str | None = Header(default=None)):
    actor = current_user(authorization)
    if actor["role"] not in ("admin", "manager", "warehouse"):
        raise HTTPException(403, "Недостаточно прав для изменения каталога")
    if not actor["finance"] and (payload.purchase_price or payload.sale_price):
        security.require_finance(actor)
    require_unit_quantity(payload.unit, payload.quantity)
    require_unit_quantity(payload.unit, payload.minimum_quantity)
    if payload.quantity and (payload.track_expiry or payload.track_serial):
        raise HTTPException(422, "Для учета партий или серий сначала создайте товар с нулевым остатком, затем оформите приемку")
    if payload.barcode == "":
        payload.barcode = None
    with Session() as db:
        db.execute(text("BEGIN IMMEDIATE"))
        if db.scalar(select(Product).where(Product.sku == payload.sku)):
            raise HTTPException(409, "Артикул уже существует")
        if payload.barcode and db.scalar(select(Product).where(Product.barcode == payload.barcode)):
            raise HTTPException(409, "Штрихкод уже используется")
        product = Product(**payload.model_dump())
        db.add(product)
        db.flush()
        record_audit(db, "create", "product", product.id, f"Создан товар {product.sku}")
        if product.quantity:
            location = unassigned_location(db)
            db.add(LocationStock(product_id=product.id, location_id=location.id, quantity=product.quantity))
            movement = Movement(product_id=product.id, kind="opening", quantity=product.quantity,
                                quantity_delta=product.quantity, purchase_price=product.purchase_price,
                                destination_location_id=location.id, reference=f"OPEN-{product.id}",
                                note="Начальный остаток при создании карточки")
            db.add(movement)
            db.flush()
            record_audit(db, "opening", "movement", movement.id,
                         f"Начальный остаток {product.sku}: {product.quantity}")
        db.commit()
        db.refresh(product)
        return product_view(product, actor)


@app.patch("/api/products/{product_id}", response_model=ProductOut)
def update_product(product_id: int, payload: ProductPatch, authorization: str | None = Header(default=None)):
    actor = current_user(authorization)
    if actor["role"] not in ("admin", "manager", "warehouse"):
        raise HTTPException(403, "Недостаточно прав для изменения каталога")
    changes = {key: value for key, value in payload.model_dump(exclude_unset=True).items()
               if value is not None or key == "barcode"}
    if not changes:
        raise HTTPException(422, "Нет полей для изменения")
    if not actor["finance"] and {"purchase_price", "sale_price"} & changes.keys():
        security.require_finance(actor)
    with Session.begin() as db:
        db.execute(text("BEGIN IMMEDIATE"))
        product = db.get(Product, product_id)
        if product is None or product.archived:
            raise HTTPException(404, "Товар не найден")
        unit = changes.get("unit", product.unit)
        require_unit_quantity(unit, product.quantity)
        if "minimum_quantity" in changes:
            require_unit_quantity(unit, changes["minimum_quantity"])
        if "sku" in changes and db.scalar(select(Product.id).where(Product.sku == changes["sku"], Product.id != product_id)):
            raise HTTPException(409, "Артикул уже используется")
        if changes.get("barcode") and db.scalar(select(Product.id).where(Product.barcode == changes["barcode"], Product.id != product_id)):
            raise HTTPException(409, "Штрихкод уже используется")
        if changes.get("barcode") == "":
            changes["barcode"] = None
        previous_sku = product.sku
        for field, value in changes.items():
            setattr(product, field, value)
        record_audit(db, "update", "product", product.id,
                     f"Обновлен товар {previous_sku}; поля: {', '.join(sorted(changes))}")
        db.flush()
        return product_view(product, actor)


@app.get("/api/stock/by-location")
def stock_by_location(response: Response, authorization: str | None = Header(default=None)):
    current_user(authorization)
    with Session() as db:
        db.execute(text("BEGIN"))
        last = db.scalar(select(Movement.id).order_by(Movement.id.desc()).limit(1))
        response.headers["X-Last-Movement"] = str(last or 0)
        rows = db.execute(select(LocationStock, Product.name, Product.sku, Location.code)
                          .join(Product, Product.id == LocationStock.product_id)
                          .join(Location, Location.id == LocationStock.location_id)
                          .where(Product.archived.is_(False), Location.archived.is_(False))
                          .order_by(Location.code, Product.name)).all()
        return [{"product_id": row.product_id, "product": name, "sku": sku, "location_id": row.location_id,
                 "location": code, "quantity": row.quantity} for row, name, sku, code in rows]


@app.get("/api/locations")
def locations(authorization: str | None = Header(default=None)):
    current_user(authorization)
    with Session() as db:
        return [{"id": x.id, "warehouse": x.warehouse, "rack": x.rack, "shelf": x.shelf, "bin": x.bin, "code": x.code}
                for x in db.scalars(select(Location).where(Location.archived.is_(False)).order_by(Location.code))]


@app.post("/api/locations", status_code=201)
def create_location(payload: LocationIn, authorization: str | None = Header(default=None)):
    actor = current_user(authorization)
    if actor["role"] not in ("admin", "manager", "warehouse"):
        raise HTTPException(403, "Недостаточно прав для изменения адресов хранения")
    code = "-".join(part for part in (payload.warehouse, payload.rack, payload.shelf, payload.bin) if part)
    with Session() as db:
        db.execute(text("BEGIN IMMEDIATE"))
        if db.scalar(select(Location).where(Location.code == code)):
            raise HTTPException(409, "Такой адрес хранения уже существует")
        location = Location(**payload.model_dump(), code=code)
        db.add(location)
        db.flush()
        record_audit(db, "create", "location", location.id, f"Создан адрес хранения {code}")
        db.commit()
        return {"id": location.id, "warehouse": location.warehouse, "rack": location.rack, "shelf": location.shelf, "bin": location.bin, "code": code}


@app.get("/api/movements")
def movements(authorization: str | None = Header(default=None)):
    actor = current_user(authorization)
    with Session() as db:
        actors = {}
        if actor["role"] in ("admin", "manager"):
            actors = dict(db.execute(select(AuditLog.entity_id, AuditLog.actor)
                                     .where(AuditLog.entity == "movement")).all())
        rows = db.execute(select(Movement, Product.name, Product.sku, Counterparty.name)
                          .join(Product).outerjoin(Counterparty, Movement.counterparty_id == Counterparty.id)
                          .order_by(Movement.created_at.desc())).all()
        return [{"id": m.id, "actor": actors.get(m.id), "product_id": m.product_id, "product": name, "sku": sku,
                 "counterparty_id": m.counterparty_id, "counterparty": counterparty,
                 "reservation_id": m.reservation_id, "source_location_id": m.source_location_id,
                 "destination_location_id": m.destination_location_id, "batch_number": m.batch_number,
                 "purchase_price": m.purchase_price if actor["finance"] else None, "quantity_delta": m.quantity_delta,
                 "kind": m.kind, "quantity": m.quantity, "reference": m.reference,
                 "note": m.note, "created_at": m.created_at}
                for m, name, sku, counterparty in rows]


@app.get("/api/reservations")
def reservations(authorization: str | None = Header(default=None)):
    current_user(authorization)
    with Session() as db:
        rows = db.execute(select(Reservation, Product.name, Product.sku).join(Product).order_by(Reservation.created_at.desc())).all()
        production_ids = set(db.scalars(select(material_requests.RequestReservation.reservation_id)))
        return [{"id": r.id, "product_id": r.product_id, "product": name, "sku": sku,
                 "order_reference": r.order_reference, "quantity": r.quantity, "status": r.status, "created_at": r.created_at,
                 "is_production": r.id in production_ids}
                for r, name, sku in rows]


@app.post("/api/reservations", status_code=201)
def create_reservation(payload: ReservationIn, authorization: str | None = Header(default=None)):
    actor = current_user(authorization)
    if actor["role"] not in ("admin", "manager", "warehouse", "sales"):
        raise HTTPException(403, "Недостаточно прав для резервирования")
    with Session.begin() as db:
        db.execute(text("BEGIN IMMEDIATE"))
        product = db.get(Product, payload.product_id)
        if product is None or product.archived:
            raise HTTPException(404, "Товар не найден")
        require_unit_quantity(product.unit, payload.quantity)
        already_reserved = reserved_quantity(db, product.id)
        if product.quantity - already_reserved < payload.quantity:
            raise HTTPException(409, "Недостаточно свободного остатка для резерва")
        reservation = Reservation(**payload.model_dump())
        db.add(reservation)
        db.flush()
        record_audit(db, "reserve", "reservation", reservation.id, f"Заказ {payload.order_reference}, количество {payload.quantity}")
        result = {"id": reservation.id, "status": "active"}
    return result


@app.post("/api/reservations/{reservation_id}/release")
def release_reservation(reservation_id: int, authorization: str | None = Header(default=None)):
    actor = current_user(authorization)
    if actor["role"] not in ("admin", "manager", "warehouse", "sales"):
        raise HTTPException(403, "Недостаточно прав для изменения резервов")
    with Session.begin() as db:
        db.execute(text("BEGIN IMMEDIATE"))
        reservation = db.get(Reservation, reservation_id)
        if reservation is None:
            raise HTTPException(404, "Резерв не найден")
        if db.scalar(select(material_requests.RequestReservation.id).where(material_requests.RequestReservation.reservation_id == reservation.id)):
            raise HTTPException(409, "Резерв производственной заявки снимается через её отклонение или передачу материалов")
        if reservation.status != "active":
            raise HTTPException(409, "Резерв уже завершен")
        reservation.status = "released"
        record_audit(db, "release", "reservation", reservation.id, "Резерв освобожден")
    return {"id": reservation_id, "status": "released"}


@app.post("/api/movements", status_code=201)
def create_movement(payload: MovementIn, authorization: str | None = Header(default=None)):
    actor = current_user(authorization)
    if actor["role"] == "sales" and payload.kind == "shipment":
        pass
    elif actor["role"] not in ("admin", "warehouse", "manager"):
        raise HTTPException(403, "Недостаточно прав для складской операции")
    with Session.begin() as db:
        db.execute(text("BEGIN IMMEDIATE"))
        if payload.purchase_price is not None:
            security.require_finance(actor)
        return documents.quick_movement(db, actor, payload)


def apply_movement(db, payload: MovementIn, returning: str | None = None, *, document_row=None):
    product = db.get(Product, payload.product_id)
    if product is None:
        raise HTTPException(404, "Товар не найден")
    if product.archived:
        raise HTTPException(409, "Товар находится в архиве. Сначала восстановите его")
    require_unit_quantity(product.unit, payload.quantity)
    if payload.purchase_price is None:
        payload.purchase_price = product.purchase_price
    if not returning and payload.kind == "receipt" and product.track_expiry and (not payload.batch_number or payload.expires_at is None):
        raise HTTPException(422, "Для этого товара укажите партию и срок годности")
    if not returning and payload.kind == "receipt" and payload.expires_at is not None and payload.expires_at < date.today():
        raise HTTPException(422, "Нельзя принять уже просроченную партию")
    if payload.serial_numbers:
        payload.serial_numbers = [number.strip() for number in payload.serial_numbers]
        if not all(payload.serial_numbers):
            raise HTTPException(422, "Пустой серийный номер")
        if len(set(payload.serial_numbers)) != len(payload.serial_numbers):
            raise HTTPException(409, "В списке есть повторяющиеся серийные номера")
        if len(payload.serial_numbers) != payload.quantity:
            raise HTTPException(422, "Число серийных номеров должно совпадать с количеством операции")
    if payload.kind in ("receipt", "shipment", "writeoff") and product.track_serial and not payload.serial_numbers:
        raise HTTPException(422, "Для этого товара требуется указать серийные номера")
    if payload.kind in ("shipment", "writeoff") and product.track_expiry and not payload.batch_number:
        raise HTTPException(422, "Для списания или отгрузки товара по сроку укажите партию")
    if payload.counterparty_id is not None:
        counterparty = db.get(Counterparty, payload.counterparty_id)
        if counterparty is None or counterparty.archived:
            raise HTTPException(404, "Контрагент не найден")
        allowed = ("supplier", "both") if payload.kind == "receipt" else ("customer", "both") if payload.kind == "shipment" else ()
        if counterparty.kind not in allowed:
            raise HTTPException(422, "Тип контрагента не подходит для этой операции")
    reservation = None
    if payload.reservation_id is not None:
        if payload.kind != "shipment":
            raise HTTPException(422, "Резерв можно использовать только при отгрузке")
        reservation = db.get(Reservation, payload.reservation_id)
        if reservation is None or reservation.status != "active" or reservation.product_id != product.id:
            raise HTTPException(409, "Активный резерв для этого товара не найден")
        if db.scalar(select(material_requests.RequestReservation.id).where(material_requests.RequestReservation.reservation_id == reservation.id)):
            raise HTTPException(409, "Резерв производственной заявки нельзя отгрузить покупателю")
        if payload.quantity > reservation.quantity:
            raise HTTPException(409, "Количество отгрузки превышает резерв")
    balances = stock_balances(db, product)
    if payload.kind == "transfer":
        if not payload.source_location_id or not payload.destination_location_id:
            raise HTTPException(422, "Укажите исходную и целевую ячейки")
        if payload.source_location_id == payload.destination_location_id:
            raise HTTPException(422, "Выберите разные ячейки для перемещения")
    elif payload.kind == "receipt":
        payload.source_location_id = None
        if payload.destination_location_id is None:
            payload.destination_location_id = unassigned_location(db).id
        if not returning:
            product.purchase_price = payload.purchase_price
    else:
        payload.destination_location_id = None
        if payload.source_location_id is None:
            payload.source_location_id = single_address(db, balances, product)

    for address, delta in ((payload.source_location_id, -payload.quantity),
                           (payload.destination_location_id, payload.quantity)):
        if address is not None:
            location = db.get(Location, address)
            if location is None:
                raise HTTPException(404, "Адрес хранения не найден")
            if location.archived:
                raise HTTPException(409, "Адрес находится в архиве. Сначала восстановите его")
            change_balance(db, balances, product.id, address, delta)

    if payload.kind == "receipt" and payload.batch_number:
        batch = db.scalar(select(Batch).where(Batch.product_id == product.id,
                                               Batch.batch_number == payload.batch_number))
        if batch:
            batch.quantity += payload.quantity
            if not returning:
                batch.purchase_price = payload.purchase_price
            if payload.expires_at is not None:
                batch.expires_at = payload.expires_at
        else:
            db.add(Batch(product_id=product.id, batch_number=payload.batch_number, quantity=payload.quantity,
                         purchase_price=payload.purchase_price, received_at=date.today(), expires_at=payload.expires_at))
    if payload.kind == "receipt" and payload.serial_numbers:
        if returning:
            units = list(db.scalars(select(SerialUnit).where(
                SerialUnit.product_id == product.id, SerialUnit.status == "shipped",
                SerialUnit.serial_number.in_(payload.serial_numbers))))
            if len(units) != len(payload.serial_numbers):
                raise HTTPException(409, "Серийный номер уже возвращён или не был отгружен")
            for unit in units:
                unit.status = "in_stock"
        else:
            existing = db.scalar(select(SerialUnit).where(SerialUnit.serial_number.in_(payload.serial_numbers)))
            if existing:
                raise HTTPException(409, f"Серийный номер {existing.serial_number} уже зарегистрирован")
            db.add_all(SerialUnit(product_id=product.id, serial_number=serial, status="in_stock") for serial in payload.serial_numbers)
    if payload.kind in ("shipment", "writeoff"):
        if payload.serial_numbers:
            units = list(db.scalars(select(SerialUnit).where(
                SerialUnit.product_id == product.id,
                SerialUnit.serial_number.in_(payload.serial_numbers),
                SerialUnit.status == "in_stock")))
            if len(units) != len(payload.serial_numbers):
                raise HTTPException(409, "Один или несколько серийных номеров недоступны")
            for unit in units:
                unit.status = "shipped" if payload.kind == "shipment" else "written_off"
        if payload.batch_number:
            batch = db.scalar(select(Batch).where(Batch.product_id == product.id, Batch.batch_number == payload.batch_number))
            if batch is None or batch.quantity < payload.quantity:
                raise HTTPException(409, "В партии недостаточно товара")
            if payload.kind == "shipment" and batch.expires_at and batch.expires_at < date.today():
                raise HTTPException(409, "Срок годности партии истек")
            batch.quantity -= payload.quantity
        else:
            debit_without_batch(db, product, payload.quantity, payload.kind, document_row)
        active_reservations = select(Reservation.quantity).where(
            Reservation.product_id == product.id, Reservation.status == "active")
        if reservation is not None:
            active_reservations = active_reservations.where(Reservation.id != reservation.id)
        reserved = sum(db.scalars(active_reservations))
        if product.quantity - reserved < payload.quantity:
            raise HTTPException(409, "Недостаточно свободного остатка для операции")
        if reservation is not None:
            reservation.quantity -= payload.quantity
            if reservation.quantity == 0:
                reservation.status = "fulfilled"
            record_audit(db, "fulfill", "reservation", reservation.id,
                         f"Отгружено по заказу {reservation.order_reference}: {payload.quantity}")
    delta = Decimal(0) if payload.kind == "transfer" else payload.quantity
    if payload.kind in ("shipment", "writeoff"):
        delta = -payload.quantity
    product.quantity += delta
    movement = Movement(**payload.model_dump(exclude={"expires_at", "serial_numbers"}), quantity_delta=delta)
    if returning:
        movement.kind = returning
    db.add(movement)
    db.flush()
    details = f"Товар {product.sku}, количество {payload.quantity}"
    if payload.source_location_id is not None:
        details += f", из ячейки {payload.source_location_id}"
    if payload.destination_location_id is not None:
        details += f", в ячейку {payload.destination_location_id}"
    if payload.reference:
        details += f", документ {payload.reference}"
    if payload.counterparty_id is not None:
        details += f", контрагент {counterparty.name}"
    if payload.batch_number:
        details += f", партия {payload.batch_number}"
    if payload.expires_at:
        details += f", годен до {payload.expires_at}"
    if payload.serial_numbers:
        details += f", серийные номера: {', '.join(payload.serial_numbers)}"
    if payload.purchase_price is not None and payload.kind == "receipt":
        details += f", закупочная цена {payload.purchase_price}"
    record_audit(db, movement.kind, "movement", movement.id, details)
    if payload.kind == "receipt":
        db.flush()
        material_requests.reserve_waiting_for_product(db, product.id)
    return movement


@app.get("/api/dashboard")
def dashboard(authorization: str | None = Header(default=None)):
    actor = current_user(authorization)
    with Session() as db:
        items = list(db.scalars(select(Product)))
        reserved = sum(db.scalars(select(Reservation.quantity).where(Reservation.status == "active")))
        return {"product_count": len(items), "stock_units": sum(p.quantity for p in items),
                "critical_count": sum(p.quantity <= p.minimum_quantity for p in items),
                "reserved_units": reserved,
                "stock_value": str(sum(analytics.stock_values(db, items).values(), Decimal(0))) if actor["finance"] else None}


@app.get("/api/reports/stock")
def stock_report(authorization: str | None = Header(default=None)):
    security.require_finance(current_user(authorization))
    with Session() as db:
        products = list(db.scalars(select(Product).order_by(Product.category, Product.name)))
        values = analytics.stock_values(db, products)
        rows = [{"sku": p.sku, "name": p.name, "category": p.category, "quantity": p.quantity,
                 "unit": p.unit, "purchase_price": str(p.purchase_price), "sale_price": str(p.sale_price),
                 "stock_cost": str(values[p.id]),
                 "potential_revenue": str(p.sale_price * p.quantity),
                 "potential_gross_profit": str(p.sale_price*p.quantity-values[p.id])} for p in products]
        return {"items": rows, "totals": {key: str(sum((Decimal(r[key]) for r in rows), Decimal(0)))
                for key in ("stock_cost", "potential_revenue", "potential_gross_profit")}}


def build_turnover_report(db, date_from: date | None, date_to: date | None):
    start_date = date_from or date.min
    end_date = date_to or date.today()
    if start_date > end_date:
        raise HTTPException(422, "Дата начала периода позже даты окончания")
    start = datetime.combine(start_date, time.min, tzinfo=timezone.utc)
    end = datetime.combine(end_date, time.max, tzinfo=timezone.utc)
    products = list(db.scalars(select(Product).order_by(Product.category, Product.name)))
    opening = dict(db.execute(select(Movement.product_id, func.sum(Movement.quantity_delta))
                              .where(Movement.created_at < start).group_by(Movement.product_id)).all())
    period = db.execute(select(Movement.product_id,
                               func.sum(case((Movement.quantity_delta > 0, Movement.quantity_delta), else_=0)),
                               func.sum(case((Movement.quantity_delta < 0, -Movement.quantity_delta), else_=0)))
                         .where(Movement.created_at >= start, Movement.created_at <= end)
                         .group_by(Movement.product_id)).all()
    incoming_outgoing = {product_id: (as_decimal(incoming), as_decimal(outgoing))
                         for product_id, incoming, outgoing in period}
    rows = []
    for product in products:
        opening_qty = as_decimal(opening.get(product.id))
        incoming, outgoing = incoming_outgoing.get(product.id, (0, 0))
        rows.append({"product_id": product.id, "sku": product.sku, "name": product.name,
                     "unit": product.unit, "opening": opening_qty, "incoming": incoming,
                     "outgoing": outgoing, "closing": opening_qty + incoming - outgoing})
    return {"date_from": start_date, "date_to": end_date, "items": rows}


@app.get("/api/reports/turnover")
def turnover_report(date_from: date | None = None, date_to: date | None = None,
                    authorization: str | None = Header(default=None)):
    current_user(authorization)
    with Session() as db:
        return build_turnover_report(db, date_from, date_to)


@app.get("/api/reports/turnover.csv")
def turnover_report_csv(date_from: date | None = None, date_to: date | None = None,
                        authorization: str | None = Header(default=None)):
    current_user(authorization)
    with Session() as db:
        report = build_turnover_report(db, date_from, date_to)
    stream = io.StringIO(newline="")
    writer = csv.writer(stream, delimiter=";")
    writer.writerow(["Артикул", "Наименование", "Ед.", "Остаток на начало", "Приход", "Расход", "Остаток на конец"])
    for row in report["items"]:
        writer.writerow([row["sku"], row["name"], row["unit"], row["opening"], row["incoming"], row["outgoing"], row["closing"]])
    return StreamingResponse(iter(["\ufeff" + stream.getvalue()]), media_type="text/csv; charset=utf-8",
                             headers={"Content-Disposition": "attachment; filename=turnover-report.csv"})


@app.get("/api/reports/stock.csv")
def stock_report_csv(authorization: str | None = Header(default=None)):
    security.require_finance(current_user(authorization))
    with Session() as db:
        products = list(db.scalars(select(Product).order_by(Product.category, Product.name)))
        values = analytics.stock_values(db, products)
    stream = io.StringIO(newline="")
    writer = csv.writer(stream, delimiter=";")
    writer.writerow(["Артикул", "Наименование", "Категория", "Остаток", "Ед.", "Закупочная цена", "Цена продажи", "Стоимость остатка"])
    for p in products:
        writer.writerow([p.sku, p.name, p.category, p.quantity, p.unit, p.purchase_price, p.sale_price, values[p.id]])
    return StreamingResponse(iter(["\ufeff" + stream.getvalue()]), media_type="text/csv; charset=utf-8",
                             headers={"Content-Disposition": "attachment; filename=stock-report.csv"})


@app.get("/api/reports/stock.xlsx")
def stock_report_xlsx(authorization: str | None = Header(default=None)):
    security.require_finance(current_user(authorization))
    with Session() as db:
        products = list(db.scalars(select(Product).order_by(Product.category, Product.name)))
        values = analytics.stock_values(db, products)
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Остатки"
    sheet.append(["Артикул", "Наименование", "Категория", "Остаток", "Ед.", "Закупочная цена", "Цена продажи", "Стоимость остатка"])
    for cell in sheet[1]:
        cell.font = Font(bold=True, color="FFFFFF")
        cell.fill = PatternFill("solid", fgColor="5147A8")
    for p in products:
        sheet.append([p.sku, p.name, p.category, p.quantity, p.unit, float(p.purchase_price), float(p.sale_price), float(values[p.id])])
    for col, width in enumerate((18, 34, 24, 12, 10, 20, 18, 22), 1):
        sheet.column_dimensions[chr(64+col)].width = width
    stream = io.BytesIO()
    workbook.save(stream)
    stream.seek(0)
    return StreamingResponse(stream, media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                             headers={"Content-Disposition": "attachment; filename=stock-report.xlsx"})


@app.get("/api/reports/stock.pdf")
def stock_report_pdf(authorization: str | None = Header(default=None)):
    security.require_finance(current_user(authorization))
    with Session() as db:
        products = list(db.scalars(select(Product).order_by(Product.category, Product.name)))
        values = analytics.stock_values(db, products)
    output = io.BytesIO()
    doc = SimpleDocTemplate(output, pagesize=landscape(A4), title="Отчет по остаткам NEXORA")
    font_name = "Helvetica"
    cyrillic_font = Path("C:/Windows/Fonts/arial.ttf")
    if not cyrillic_font.exists():
        cyrillic_font = Path("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf")
    if cyrillic_font.exists():
        pdfmetrics.registerFont(TTFont("NexoraArial", str(cyrillic_font)))
        font_name = "NexoraArial"
    data = [["Артикул", "Наименование", "Категория", "Остаток", "Ед.", "Закупка", "Продажа", "Стоимость"]]
    data += [[p.sku, p.name, p.category, p.quantity, p.unit, str(p.purchase_price), str(p.sale_price), str(values[p.id])] for p in products]
    table = Table(data, repeatRows=1)
    table.setStyle(TableStyle([("BACKGROUND",(0,0),(-1,0),colors.HexColor("#5147A8")),("TEXTCOLOR",(0,0),(-1,0),colors.white),
                               ("GRID",(0,0),(-1,-1),0.35,colors.HexColor("#D8D8E0")),("FONTSIZE",(0,0),(-1,-1),8),
                               ("FONTNAME",(0,0),(-1,-1),font_name),
                               ("ROWBACKGROUNDS",(0,1),(-1,-1),[colors.white,colors.HexColor("#F3F3F7")])]))
    doc.build([table])
    output.seek(0)
    return StreamingResponse(output, media_type="application/pdf", headers={"Content-Disposition":"attachment; filename=stock-report.pdf"})


# Register document models and routes before the application lifespan starts.
from . import backups, documents, imports, labels, security, analytics, production, material_requests, deletion
