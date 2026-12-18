"""Warehouse documents. A draft and all of its postings share one SQLite transaction."""
from datetime import date as CalendarDate, datetime, timezone
from decimal import Decimal, ROUND_HALF_UP
from typing import Literal

from fastapi import Header, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import JSON, ForeignKey, select, text
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.orm.attributes import flag_modified

from . import main as m
from .document_pdf import render_pdf

TITLES = {
    "receipt": "Приходная накладная", "shipment": "Расходная накладная",
    "transfer": "Акт перемещения", "writeoff": "Акт списания",
    "customer_return": "Возврат от покупателя", "supplier_return": "Возврат поставщику",
    "purchase_order": "Заказ поставщику", "sales_order": "Заказ покупателя",
    "inventory": "Инвентаризационная ведомость",
}
ORDERS = {"purchase_order": "receipt", "sales_order": "shipment"}
RETURNS = {"customer_return": "shipment", "supplier_return": "receipt"}
PREFIXES = {
    "receipt": "ПН", "shipment": "РН", "transfer": "ПМ", "writeoff": "СП",
    "customer_return": "ВК", "supplier_return": "ВП", "purchase_order": "ЗП",
    "sales_order": "ЗК", "inventory": "ИНВ",
}
STATES = {"draft": "Черновик", "posted": "Проведён", "cancelled": "Отменён", "corrected": "Исправлен"}


class Document(m.Base):
    __tablename__ = "documents"
    id: Mapped[int] = mapped_column(primary_key=True)
    number: Mapped[str] = mapped_column(unique=True)
    kind: Mapped[str]
    status: Mapped[str]
    version: Mapped[int]
    author: Mapped[str]
    basis_id: Mapped[int | None] = mapped_column(ForeignKey("documents.id"), index=True)
    replaces_id: Mapped[int | None] = mapped_column(ForeignKey("documents.id"), index=True)
    data: Mapped[dict] = mapped_column(JSON)
    history: Mapped[list] = mapped_column(JSON)


class Line(BaseModel):
    product_id: int
    quantity: Decimal = Field(ge=0, max_digits=14, decimal_places=3)
    price: Decimal | None = Field(default=None, ge=0, max_digits=12, decimal_places=2)
    source_location_id: int | None = None
    destination_location_id: int | None = None
    batch_number: str = Field(default="", max_length=100)
    expires_at: CalendarDate | None = None
    serial_numbers: list[str] = Field(default_factory=list, max_length=10000)
    reservation_id: int | None = None
    basis_line: int | None = Field(default=None, ge=0)
    note: str = Field(default="", max_length=500)


class Draft(BaseModel):
    kind: Literal["receipt", "shipment", "transfer", "writeoff", "customer_return",
                  "supplier_return", "purchase_order", "sales_order", "inventory"]
    date: CalendarDate = Field(default_factory=CalendarDate.today)
    counterparty_id: int | None = None
    reference: str = Field(default="", max_length=100)
    note: str = Field(default="", max_length=500)
    basis_id: int | None = None
    replaces_id: int | None = None
    lines: list[Line] = Field(min_length=1, max_length=1000)


def allowed(actor, kind):
    role = actor["role"]
    if role in ("admin", "manager", "warehouse"):
        return
    if role == "sales" and kind in ("sales_order", "shipment", "customer_return"):
        return
    raise HTTPException(403, "Недостаточно прав для этого документа")


def find(db, key, version=None):
    doc = db.get(Document, key)
    if doc is None:
        raise HTTPException(404, "Документ не найден")
    if version is not None and doc.version != version:
        raise HTTPException(409, "Документ уже изменён. Откройте его заново.")
    return doc


def event(db, doc, actor, action):
    doc.version += 1
    doc.history = [*doc.history, dict(action=action, actor=actor["username"],
                                     time=datetime.now(timezone.utc).isoformat())]
    m.record_audit(db, "document", "document", doc.id, f"{doc.number} · {action}")


def view(doc, actor):
    data = dict(doc.data)
    if not actor["finance"]:
        data.pop("total", None)
        data["lines"] = [{k: v for k, v in row.items() if k not in
                          ("price", "amount", "previous_price", "previous_batch_price")}
                         for row in data["lines"]]
    return {**data, "id": doc.id, "number": doc.number, "title": TITLES[doc.kind],
            "author": doc.author, "version": doc.version, "status": doc.status,
            "state": STATES[doc.status], "history": doc.history}


def create(db, actor, draft):
    allowed(actor, draft.kind)
    doc = Document(kind=draft.kind, status="draft", number="pending", author=actor["username"],
                   version=0, data={}, history=[], basis_id=draft.basis_id, replaces_id=draft.replaces_id)
    db.add(doc)
    db.flush()
    doc.number = f"{PREFIXES[doc.kind]}-{doc.id:06d}"
    fill(db, doc, draft, actor)
    event(db, doc, actor, "Создан черновик")
    return doc


def fill(db, doc, draft, actor=None):
    if (doc.kind, doc.basis_id, doc.replaces_id) != (draft.kind, draft.basis_id, draft.replaces_id):
        raise HTTPException(409, "Тип и основание сохранённого документа менять нельзя")
    data = draft.model_dump(mode="json")
    if doc.replaces_id:
        original = find(db, doc.replaces_id)
        if original.status != "posted" or original.kind != doc.kind or original.basis_id != doc.basis_id:
            raise HTTPException(409, "Исходный документ недоступен для исправления")
        data["replaces_number"] = original.number
    if doc.basis_id:
        basis = find(db, doc.basis_id)
        if basis.status != "posted" or not (RETURNS.get(doc.kind) == basis.kind or ORDERS.get(basis.kind) == doc.kind):
            raise HTTPException(409, "Выберите подходящий проведённый документ-основание")
        if basis.data["counterparty_id"] != draft.counterparty_id:
            raise HTTPException(409, "Контрагент должен совпадать с документом-основанием")
        data["basis_number"] = basis.number
    elif doc.kind in RETURNS:
        raise HTTPException(422, "Оформите возврат из проведённой накладной")
    if draft.counterparty_id is not None:
        party = db.get(m.Counterparty, draft.counterparty_id)
        expected = "supplier" if doc.kind in ("purchase_order", "receipt", "supplier_return") else "customer"
        if not party or party.archived or party.kind not in (expected, "both") or doc.kind in ("transfer", "inventory", "writeoff"):
            raise HTTPException(422, "Проверьте контрагента")
        data.update(party=party.name, inn=party.inn, address=party.address, kpp=party.kpp)
    total = Decimal(0)
    for index, row in enumerate(data["lines"], 1):
        product = db.get(m.Product, row["product_id"])
        if not product or product.archived:
            raise HTTPException(422, f"Строка {index}: товар не найден")
        quantity = Decimal(row["quantity"])
        m.require_unit_quantity(product.unit, quantity)
        if not quantity and doc.kind != "inventory":
            raise HTTPException(422, f"Строка {index}: количество должно быть положительным")
        price = product.sale_price if doc.kind in ("shipment", "sales_order", "customer_return") else product.purchase_price
        if actor is not None and not actor["finance"]:
            if row["price"] is not None:
                m.security.require_finance(actor)
            if doc.basis_id and row["basis_line"] is not None and row["basis_line"] < len(basis.data["lines"]):
                price = Decimal(basis.data["lines"][row["basis_line"]]["price"])
            else:
                previous = doc.data.get("lines", []) or (original.data["lines"] if doc.replaces_id else [])
                if index <= len(previous) and previous[index-1]["product_id"] == product.id:
                    price = Decimal(previous[index-1]["price"])
        if row["price"] is not None:
            price = Decimal(row["price"])
        amount = (quantity * price).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        row.update(name=product.name, sku=product.sku, unit=product.unit, price=str(price), amount=str(amount))
        row["serial_numbers"] = [serial.strip() for serial in row["serial_numbers"] if serial.strip()]
        if any(len(serial) > 120 for serial in row["serial_numbers"]):
            raise HTTPException(422, f"Строка {index}: серийный номер длиннее 120 символов")
        if row["reservation_id"] and doc.kind != "shipment":
            raise HTTPException(422, "Резерв можно использовать только при отгрузке")
        total += amount
        addresses(db, row)
        if doc.kind == "inventory":
            row["snapshot"] = str(m.count_balance(db, product, row["source_location_id"]))
    data["total"] = str(total)
    doc.data = data


def addresses(db, row):
    for field in ("source", "destination"):
        key = row[field + "_location_id"]
        if key is not None:
            loc = db.get(m.Location, key)
            if not loc or loc.archived:
                raise HTTPException(422, "Адрес хранения не найден")
            row[field] = loc.code


def validate_basis(db, doc):
    if not doc.basis_id:
        return
    basis = find(db, doc.basis_id)
    lines = basis.data["lines"]
    remaining = [Decimal(r["quantity"]) for r in lines]
    available = [set(r["serial_numbers"]) for r in lines]
    related = db.scalars(select(Document).where(Document.basis_id == basis.id, Document.status == "posted"))
    for other in [*related, doc]:
        for row in other.data["lines"]:
            i = row["basis_line"]
            if i is None or i >= len(lines) or lines[i]["product_id"] != row["product_id"]:
                raise HTTPException(409, "Позиция отсутствует в документе-основании")
            remaining[i] -= Decimal(row["quantity"])
            if remaining[i] < 0:
                raise HTTPException(409, f"{row['sku']}: превышено количество по {basis.number}")
            if doc.kind in RETURNS:
                serials = set(row["serial_numbers"])
                if (row["batch_number"] != lines[i]["batch_number"] or not serials <= available[i]
                        or (lines[i]["serial_numbers"] and len(serials) != Decimal(row["quantity"]))
                        or Decimal(row["price"]) != Decimal(lines[i]["price"])):
                    raise HTTPException(409, f"{row['sku']}: проверьте партию, цену и серийные номера возврата")
                available[i] -= serials
                if other is doc:
                    row["expires_at"] = lines[i]["expires_at"]


def batch_for(db, row):
    if row["batch_number"]:
        return db.scalar(select(m.Batch).where(m.Batch.product_id == row["product_id"],
                                                m.Batch.batch_number == row["batch_number"]))


def run_line(db, doc, row):
    kind = doc.kind
    product = db.get(m.Product, row["product_id"])
    if kind in ORDERS:
        return
    if kind == "inventory":
        count = m.CountIn(product_id=product.id, location_id=row["source_location_id"],
                          actual=row["quantity"], note=row["note"] or doc.data["note"])
        result = m.apply_inventory_count(db, count)
        row.update(expected=str(result["expected"]), difference=str(result["difference"]), count_id=result["id"])
        if result["difference"]:
            movement = db.scalar(select(m.Movement).where(m.Movement.reference == f"INV-{result['id']}",
                                                         m.Movement.kind == "adjustment").order_by(m.Movement.id.desc()))
            row["movement_id"] = movement.id
            row["adjustment_address"] = movement.destination_location_id or movement.source_location_id
        return
    row["previous_price"] = str(product.purchase_price)
    batch = batch_for(db, row)
    if batch:
        row["previous_batch_price"] = str(batch.purchase_price)
        if kind == "receipt" and batch.quantity and row["expires_at"] and str(batch.expires_at) != row["expires_at"]:
            raise HTTPException(409, "Срок годности не совпадает с существующей партией")
        if kind != "receipt" or not row["expires_at"]:
            row["expires_at"] = batch.expires_at.isoformat() if batch.expires_at else None
    operation = {"customer_return": "receipt", "supplier_return": "writeoff"}.get(kind, kind)
    payload = m.MovementIn(product_id=product.id, kind=operation, quantity=row["quantity"],
                           reference=doc.number, note=row["note"] or doc.data["note"],
                           source_location_id=row["source_location_id"],
                           destination_location_id=row["destination_location_id"],
                           purchase_price=row["price"] if kind == "receipt" else product.purchase_price,
                           batch_number=row["batch_number"], expires_at=row["expires_at"],
                           serial_numbers=row["serial_numbers"], reservation_id=row["reservation_id"],
                           counterparty_id=None if kind in RETURNS else doc.data["counterparty_id"])
    movement = m.apply_movement(db, payload, kind if kind in RETURNS else None, document_row=row)
    if kind in RETURNS:
        movement.counterparty_id = doc.data["counterparty_id"]
    row.update(movement_id=movement.id, source_location_id=movement.source_location_id,
               destination_location_id=movement.destination_location_id)
    addresses(db, row)

def reverse_line(db, doc, row, reference):
    if not row.get("movement_id"):
        return
    move = db.get(m.Movement, row["movement_id"])
    product = db.get(m.Product, move.product_id)
    if not product or product.archived:
        raise HTTPException(409, "Товар в архиве. Сначала восстановите его")
    for location_id in (move.source_location_id, move.destination_location_id):
        if location_id:
            location = db.get(m.Location, location_id)
            if not location or location.archived:
                raise HTTPException(409, "Адрес в архиве. Сначала восстановите его")
    balances = m.stock_balances(db, product)
    if move.quantity_delta > 0 and product.quantity - move.quantity_delta < m.reserved_quantity(db, product.id):
        raise HTTPException(409, f"{product.sku}: недостаточно свободного товара для отмены")
    if move.destination_location_id:
        m.change_balance(db, balances, product.id, move.destination_location_id, -move.quantity)
    if move.source_location_id:
        m.change_balance(db, balances, product.id, move.source_location_id, move.quantity)
    product.quantity -= move.quantity_delta
    if move.reservation_id:
        reservation = db.get(m.Reservation, move.reservation_id)
        if reservation.status != "released":
            reservation.quantity += move.quantity
            reservation.status = "active"
    later = None
    if doc.kind == "receipt":
        later = db.scalar(select(m.Movement.id).where(m.Movement.product_id == product.id,
                          m.Movement.kind == "receipt", m.Movement.id > move.id))
        if not later and product.purchase_price == move.purchase_price:
            product.purchase_price = Decimal(row["previous_price"])
    batch = batch_for(db, row)
    if batch and move.quantity_delta:
        if batch.quantity < move.quantity_delta:
            raise HTTPException(409, f"{product.sku}: партия уже израсходована")
        batch.quantity -= move.quantity_delta
        if doc.kind == "receipt" and not later and "previous_batch_price" in row:
            batch.purchase_price = Decimal(row["previous_batch_price"])
    for debit in row.get("batch_debits", []):
        restored = db.get(m.Batch, debit["id"])
        if not restored or restored.product_id != product.id or move.quantity_delta >= 0:
            raise HTTPException(409, "Не удалось восстановить партию")
        restored.quantity += Decimal(debit["quantity"])
    if move.quantity_delta:
        m.check_batch_balance(db, product)
    if move.quantity_delta and row["serial_numbers"]:
        expected = {"shipment": "shipped", "writeoff": "written_off", "supplier_return": "written_off"}.get(doc.kind, "in_stock")
        units = list(db.scalars(select(m.SerialUnit).where(m.SerialUnit.product_id == product.id,
                        m.SerialUnit.serial_number.in_(row["serial_numbers"]), m.SerialUnit.status == expected)))
        if len(units) != len(row["serial_numbers"]):
            raise HTTPException(409, f"{product.sku}: состояние серийных номеров изменилось")
        for unit in units:
            if doc.kind == "receipt":
                db.delete(unit)
            else:
                unit.status = "shipped" if doc.kind == "customer_return" else "in_stock"
    reversal = m.Movement(kind="reversal", product_id=product.id, quantity=move.quantity,
                          quantity_delta=-move.quantity_delta, reference=reference,
                          source_location_id=move.destination_location_id,
                          destination_location_id=move.source_location_id,
                          purchase_price=move.purchase_price, counterparty_id=move.counterparty_id,
                          batch_number=move.batch_number, note=f"Сторно {doc.number}")
    db.add(reversal)
    db.flush()
    m.record_audit(db, "reversal", "movement", reversal.id, f"{doc.number} · {product.sku} · {-move.quantity_delta:+}")


def reverse(db, doc, actor, replacement=None):
    if doc.status != "posted":
        raise HTTPException(409, "Документ уже изменён")
    child = db.scalar(select(Document).where(Document.basis_id == doc.id, Document.status == "posted"))
    if child:
        raise HTTPException(409, f"Сначала отмените связанный документ {child.number}")
    for row in reversed(doc.data["lines"]):
        reverse_line(db, doc, row, replacement.number if replacement else doc.number)
    doc.status = "corrected" if replacement else "cancelled"
    event(db, doc, actor, f"Исправлен документом {replacement.number}" if replacement else "Отменён")
    db.flush()


def post(db, doc, actor):
    if doc.status != "draft":
        raise HTTPException(409, "Можно провести только черновик")
    if doc.kind in ORDERS and not doc.data["counterparty_id"]:
        raise HTTPException(422, "Для заказа выберите контрагента")
    if doc.kind == "inventory":
        for row in doc.data["lines"]:
            product = db.get(m.Product, row["product_id"])
            if not product:
                raise HTTPException(409, "Товар больше не существует")
            m.verify_count(db, product, row["source_location_id"], row.get("snapshot"))
    fill(db, doc, Draft.model_validate(doc.data))
    if doc.replaces_id:
        reverse(db, find(db, doc.replaces_id), actor, doc)
    validate_basis(db, doc)
    seen = set()
    for i, row in enumerate(doc.data["lines"], 1):
        try:
            if doc.kind == "inventory":
                key = (row["product_id"], row["source_location_id"])
                if key in seen:
                    raise HTTPException(422, "Повторная строка пересчёта")
                seen.add(key)
            run_line(db, doc, row)
            db.flush()
        except HTTPException as error:
            raise HTTPException(error.status_code, f"Строка {i} · {row['sku']}: {error.detail}") from error
    flag_modified(doc, "data")
    doc.status = "posted"
    event(db, doc, actor, "Проведён")


def quick_movement(db, actor, payload):
    row = Line(**payload.model_dump(), price=payload.purchase_price if payload.kind == "receipt" else None)
    draft = Draft(kind=payload.kind, reference=payload.reference, counterparty_id=payload.counterparty_id,
                  note=payload.note, lines=[row])
    doc = create(db, actor, draft)
    post(db, doc, actor)
    key = doc.data["lines"][0]["movement_id"]
    if payload.reference:
        db.get(m.Movement, key).reference = payload.reference
    return {"id": key, "status": "posted", "message": "Операция проведена", "document": doc.number}


def quick_inventory(db, actor, counts):
    # Validate the entire sheet under BEGIN IMMEDIATE before applying any line.
    for item in counts:
        product = db.get(m.Product, item.product_id)
        if not product:
            raise HTTPException(404, "Товар не найден")
        m.verify_count(db, product, item.location_id, item.expected)
    lines = [Line(product_id=item.product_id, quantity=item.actual, source_location_id=item.location_id,
                  note=item.note) for item in counts]
    doc = create(db, actor, Draft(kind="inventory", lines=lines))
    post(db, doc, actor)
    return [dict(id=row["count_id"], product_id=row["product_id"], expected=Decimal(row["expected"]),
                 actual=Decimal(row["quantity"]), difference=Decimal(row["difference"])) for row in doc.data["lines"]]


@m.app.get("/api/documents")
def register(authorization: str | None = Header(default=None)):
    actor = m.current_user(authorization)
    with m.Session() as db:
        return [view(doc, actor) for doc in db.scalars(select(Document).order_by(Document.id.desc()))]


@m.app.post("/api/documents", status_code=201)
def new_document(payload: Draft, authorization: str | None = Header(default=None)):
    actor = m.current_user(authorization)
    with m.Session.begin() as db:
        db.execute(text("BEGIN IMMEDIATE"))
        return view(create(db, actor, payload), actor)


@m.app.put("/api/documents/{key}")
def edit(key: int, version: int, payload: Draft, authorization: str | None = Header(default=None)):
    actor = m.current_user(authorization)
    with m.Session.begin() as db:
        db.execute(text("BEGIN IMMEDIATE"))
        doc = find(db, key, version)
        allowed(actor, doc.kind)
        if doc.status != "draft":
            raise HTTPException(409, "Редактировать можно только черновик")
        fill(db, doc, payload, actor)
        event(db, doc, actor, "Черновик изменён")
        return view(doc, actor)


@m.app.post("/api/documents/{key}/{action}")
def transition(key: int, action: Literal["post", "cancel"], version: int,
               authorization: str | None = Header(default=None)):
    actor = m.current_user(authorization)
    with m.Session.begin() as db:
        db.execute(text("BEGIN IMMEDIATE"))
        doc = find(db, key, version)
        allowed(actor, doc.kind)
        if action == "post":
            post(db, doc, actor)
        elif doc.status == "draft":
            doc.status = "cancelled"
            event(db, doc, actor, "Черновик отменён")
        else:
            reverse(db, doc, actor)
        return view(doc, actor)


@m.app.get("/api/documents/{key}/pdf")
def pdf(key: int, authorization: str | None = Header(default=None)):
    actor = m.current_user(authorization)
    with m.Session() as db:
        return render_pdf(view(find(db, key), actor))
