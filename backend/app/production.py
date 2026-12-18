"""Production orders and material allocations."""
from datetime import datetime, timezone, date
from decimal import Decimal

from fastapi import Header, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import DateTime, ForeignKey, Numeric, String, select, text
from sqlalchemy.orm import Mapped, mapped_column

from . import main as m
from .main import Base
from .production_calculations import completion_amounts


class ProductionOrder(Base):
    __tablename__ = "production_orders"
    id: Mapped[int] = mapped_column(primary_key=True)
    output_product_id: Mapped[int] = mapped_column(ForeignKey("products.id"))
    output_location_id: Mapped[int] = mapped_column(ForeignKey("locations.id"))
    output_quantity: Mapped[Decimal] = mapped_column(Numeric(14, 3))
    output_batch_number: Mapped[str] = mapped_column(String(100), default="")
    status: Mapped[str] = mapped_column(String(20), default="draft")
    created_by: Mapped[str] = mapped_column(String(100))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class ProductionMaterial(Base):
    __tablename__ = "production_materials"
    id: Mapped[int] = mapped_column(primary_key=True)
    order_id: Mapped[int] = mapped_column(ForeignKey("production_orders.id"), index=True)
    product_id: Mapped[int] = mapped_column(ForeignKey("products.id"))
    source_location_id: Mapped[int] = mapped_column(ForeignKey("locations.id"))
    batch_id: Mapped[int | None] = mapped_column(ForeignKey("batches.id"), nullable=True)
    planned_quantity: Mapped[Decimal] = mapped_column(Numeric(14, 3))
    transferred_quantity: Mapped[Decimal] = mapped_column(Numeric(14, 3), default=0)
    consumed_quantity: Mapped[Decimal] = mapped_column(Numeric(14, 3), default=0)


class MaterialInput(BaseModel):
    product_id: int
    source_location_id: int
    batch_id: int | None = None
    quantity: Decimal = Field(gt=0, max_digits=14, decimal_places=3)


class OrderInput(BaseModel):
    output_product_id: int
    output_location_id: int
    output_quantity: Decimal = Field(gt=0, max_digits=14, decimal_places=3)
    materials: list[MaterialInput] = Field(min_length=1, max_length=100)


class ConsumptionInput(BaseModel):
    material_id: int
    quantity: Decimal = Field(ge=0, max_digits=14, decimal_places=3)


class CompletionInput(BaseModel):
    materials: list[ConsumptionInput] = Field(min_length=1, max_length=100)
    output_batch_number: str = Field(default="", max_length=100)
    output_expires_at: date | None = None


def authorize(authorization):
    actor = m.current_user(authorization)
    if actor["role"] not in ("admin", "manager", "warehouse"):
        raise HTTPException(403, "Недостаточно прав для работы с производством")
    return actor


def order_view(db, order):
    lines = db.scalars(select(ProductionMaterial).where(ProductionMaterial.order_id == order.id).order_by(ProductionMaterial.id))
    output = db.get(m.Product, order.output_product_id)
    location = db.get(m.Location, order.output_location_id)
    return {"id": order.id, "status": order.status, "output_product_id": order.output_product_id,
            "output_location_id": order.output_location_id, "output_quantity": order.output_quantity, "output_batch_number": order.output_batch_number,
            "output_name": output.name if output else None, "output_location_code": location.code if location else None,
            "created_by": order.created_by, "created_at": order.created_at, "completed_at": order.completed_at,
            "materials": [{"id": x.id, "product_id": x.product_id, "source_location_id": x.source_location_id,
                           "product_name": db.get(m.Product, x.product_id).name if db.get(m.Product, x.product_id) else None,
                           "source_code": db.get(m.Location, x.source_location_id).code if db.get(m.Location, x.source_location_id) else None,
                           "batch_id": x.batch_id, "planned_quantity": x.planned_quantity,
                           "transferred_quantity": x.transferred_quantity, "consumed_quantity": x.consumed_quantity}
                          for x in lines]}


@m.app.get("/api/production/orders")
def list_orders(authorization: str | None = Header(default=None)):
    authorize(authorization)
    with m.Session() as db:
        return [order_view(db, order) for order in db.scalars(select(ProductionOrder).order_by(ProductionOrder.id.desc()))]


@m.app.post("/api/production/orders", status_code=201)
def create_order(payload: OrderInput, authorization: str | None = Header(default=None)):
    actor = authorize(authorization)
    with m.Session.begin() as db:
        db.execute(text("BEGIN IMMEDIATE"))
        output = db.get(m.Product, payload.output_product_id)
        output_location = db.get(m.Location, payload.output_location_id)
        if not output or output.archived or not output_location or output_location.archived:
            raise HTTPException(404, "Готовый товар или адрес не найдены")
        m.require_unit_quantity(output.unit, payload.output_quantity)
        for item in payload.materials:
            product = db.get(m.Product, item.product_id)
            source = db.get(m.Location, item.source_location_id)
            if not product or product.archived or not source or source.archived:
                raise HTTPException(404, "Материал или исходный адрес не найдены")
            m.require_unit_quantity(product.unit, item.quantity)
            if item.batch_id is not None:
                batch = db.get(m.Batch, item.batch_id)
                if not batch or batch.product_id != product.id:
                    raise HTTPException(422, "Партия не принадлежит выбранному материалу")
        order = ProductionOrder(output_product_id=output.id, output_location_id=payload.output_location_id,
                                output_quantity=payload.output_quantity, created_by=actor["username"])
        db.add(order)
        db.flush()
        for item in payload.materials:
            db.add(ProductionMaterial(order_id=order.id, product_id=item.product_id,
                                      source_location_id=item.source_location_id, batch_id=item.batch_id,
                                      planned_quantity=item.quantity))
        db.flush()
        m.record_audit(db, "create", "production_order", order.id, "Создан черновик производственного задания")
        return order_view(db, order)


def start_in_transaction(db, order):
    if order.status != "draft":
        raise HTTPException(409, "Передать материалы можно только для черновика")
    lines = list(db.scalars(select(ProductionMaterial).where(ProductionMaterial.order_id == order.id).order_by(ProductionMaterial.id)))
    if not lines:
        raise HTTPException(422, "В задании нет материалов")
    for line in lines:
        product = db.get(m.Product, line.product_id)
        if not product or product.track_serial:
            raise HTTPException(422, "Материалы с серийным учётом пока не поддерживаются")
        batch = db.get(m.Batch, line.batch_id) if line.batch_id else None
        existing_batch = db.scalar(select(m.Batch.id).where(m.Batch.product_id == product.id, m.Batch.quantity > 0).limit(1))
        if existing_batch and not batch:
            raise HTTPException(422, f"{product.sku}: выберите партию материала")
        if batch:
            if batch.product_id != product.id or batch.quantity < line.planned_quantity:
                raise HTTPException(409, "Недостаточно материала в выбранной партии")
            occupied = [a for a, balance in m.stock_balances(db, product).items() if balance.quantity > 0]
            if occupied != [line.source_location_id]:
                raise HTTPException(409, f"{product.sku}: нельзя определить партию по ячейкам; требуется сверка")
            if batch.expires_at and batch.expires_at < date.today():
                raise HTTPException(409, "Нельзя передать просроченную партию")
        movement = m.apply_movement(db, m.MovementIn(product_id=product.id, kind="writeoff", quantity=line.planned_quantity,
            source_location_id=line.source_location_id, batch_number=batch.batch_number if batch else "",
            reference=f"PROD-{order.id}", note="Передача материалов в производство"))
        movement.kind = "production_transfer"
        line.transferred_quantity = line.planned_quantity
    order.status = "in_progress"
    m.record_audit(db, "start", "production_order", order.id, "Материалы переданы в производство")
    db.flush()
    return order_view(db, order)


@m.app.post("/api/production/orders/{order_id}/start")
def start_order(order_id: int, authorization: str | None = Header(default=None)):
    authorize(authorization)
    with m.Session.begin() as db:
        db.execute(text("BEGIN IMMEDIATE"))
        order = db.get(ProductionOrder, order_id)
        if not order:
            raise HTTPException(404, "Задание не найдено")
        return start_in_transaction(db, order)


@m.app.post("/api/production/orders/{order_id}/complete")
def complete_order(order_id: int, payload: CompletionInput, authorization: str | None = Header(default=None)):
    authorize(authorization)
    with m.Session.begin() as db:
        db.execute(text("BEGIN IMMEDIATE"))
        order = db.get(ProductionOrder, order_id)
        if not order:
            raise HTTPException(404, "Задание не найдено")
        if order.status != "in_progress":
            raise HTTPException(409, "Завершить можно только задание в работе")
        lines = list(db.scalars(select(ProductionMaterial).where(ProductionMaterial.order_id == order.id).order_by(ProductionMaterial.id)))
        actual = {x.material_id: x.quantity for x in payload.materials}
        if len(actual) != len(payload.materials) or set(actual) != {x.id for x in lines}:
            raise HTTPException(422, "Укажите расход для каждой строки задания")
        output = db.get(m.Product, order.output_product_id)
        if not output or output.track_serial:
            raise HTTPException(422, "Выпуск товара с серийным учётом пока не поддерживается")
        if payload.output_batch_number:
            previous = db.scalar(select(m.Batch).where(m.Batch.product_id == output.id,
                                 m.Batch.batch_number == payload.output_batch_number))
            if previous and payload.output_expires_at and previous.expires_at != payload.output_expires_at:
                raise HTTPException(409, "У существующей партии другой срок годности")
        for line in lines:
            product = db.get(m.Product, line.product_id)
            m.require_unit_quantity(product.unit, actual[line.id])
            try:
                consumed, returned = completion_amounts(line.transferred_quantity, actual[line.id])
            except ValueError as exc:
                raise HTTPException(422, "Расход не может превышать переданное количество") from exc
            if returned:
                batch = db.get(m.Batch, line.batch_id) if line.batch_id else None
                movement = m.apply_movement(db, m.MovementIn(product_id=product.id, kind="receipt", quantity=returned,
                    destination_location_id=line.source_location_id, batch_number=batch.batch_number if batch else "",
                    reference=f"PROD-{order.id}", note="Возврат излишков из производства"), returning="production_return")
            line.consumed_quantity = consumed
        movement = m.apply_movement(db, m.MovementIn(product_id=output.id, kind="receipt", quantity=order.output_quantity,
            destination_location_id=order.output_location_id, batch_number=payload.output_batch_number,
            expires_at=payload.output_expires_at, reference=f"PROD-{order.id}", note="Выпуск готовой продукции"))
        movement.kind = "production_output"
        order.output_batch_number = payload.output_batch_number
        order.status = "completed"
        order.completed_at = datetime.now(timezone.utc)
        m.record_audit(db, "complete", "production_order", order.id, "Задание выполнено, излишки возвращены")
        db.flush()
        return order_view(db, order)


@m.app.post("/api/production/orders/{order_id}/cancel")
def cancel_order(order_id: int, authorization: str | None = Header(default=None)):
    authorize(authorization)
    with m.Session.begin() as db:
        db.execute(text("BEGIN IMMEDIATE"))
        order = db.get(ProductionOrder, order_id)
        if not order:
            raise HTTPException(404, "Задание не найдено")
        if order.status not in ("draft", "in_progress"):
            raise HTTPException(409, "Отменить можно только черновик или задание в работе")
        lines = list(db.scalars(select(ProductionMaterial).where(ProductionMaterial.order_id == order.id).order_by(ProductionMaterial.id)))
        if order.status == "in_progress":
            for line in lines:
                if line.transferred_quantity <= 0:
                    raise HTTPException(409, "Количество переданных материалов некорректно; требуется сверка")
                product = db.get(m.Product, line.product_id)
                batch = db.get(m.Batch, line.batch_id) if line.batch_id else None
                if not product or (line.batch_id and (not batch or batch.product_id != product.id)):
                    raise HTTPException(409, "Материал или его партия не найдены; требуется сверка")
                m.apply_movement(db, m.MovementIn(product_id=product.id, kind="receipt", quantity=line.transferred_quantity,
                    destination_location_id=line.source_location_id, batch_number=batch.batch_number if batch else "",
                    reference=f"PROD-{order.id}", note="Возврат материалов при отмене задания"), returning="production_return")
        from . import material_requests as requests
        linked = list(db.scalars(select(requests.ProductionRequest).where(requests.ProductionRequest.production_order_id == order.id)))
        for req in linked:
            req.status = "cancelled"
            for receipt in db.scalars(select(requests.ExpectedReceipt).where(requests.ExpectedReceipt.request_id == req.id,
                                      requests.ExpectedReceipt.status == "open")):
                receipt.status = "cancelled"
        order.status = "cancelled"
        order.completed_at = datetime.now(timezone.utc)
        m.record_audit(db, "cancel", "production_order", order.id, "Задание отменено; переданные материалы возвращены")
        db.flush()
        return order_view(db, order)
