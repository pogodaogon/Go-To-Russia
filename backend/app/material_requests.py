"""Internal production requests and purchase workflow."""
from datetime import datetime, timezone, date
from contextvars import ContextVar
from decimal import Decimal
from fastapi import Header, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import DateTime, ForeignKey, Numeric, String, select, text
from sqlalchemy.orm import Mapped, mapped_column
from . import main as m
from . import production

receipt_priority: ContextVar[int | None] = ContextVar('receipt_priority', default=None)


class ProductionRequest(m.Base):
    __tablename__ = 'production_requests'
    id: Mapped[int] = mapped_column(primary_key=True)
    output_name: Mapped[str] = mapped_column(String(200))
    output_product_id: Mapped[int | None] = mapped_column(ForeignKey('products.id'), nullable=True)
    output_quantity: Mapped[Decimal] = mapped_column(Numeric(14, 3))
    output_unit: Mapped[str] = mapped_column(String(16))
    status: Mapped[str] = mapped_column(String(20), default='pending')
    created_by: Mapped[str] = mapped_column(String(100))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))
    comment: Mapped[str] = mapped_column(String(500), default='')
    production_order_id: Mapped[int | None] = mapped_column(ForeignKey('production_orders.id'), nullable=True)


class RequestMaterial(m.Base):
    __tablename__ = 'production_request_materials'
    id: Mapped[int] = mapped_column(primary_key=True)
    request_id: Mapped[int] = mapped_column(ForeignKey('production_requests.id'), index=True)
    name: Mapped[str] = mapped_column(String(200))
    product_id: Mapped[int | None] = mapped_column(ForeignKey('products.id'), nullable=True)
    quantity: Mapped[Decimal] = mapped_column(Numeric(14, 3))
    unit: Mapped[str] = mapped_column(String(16))


class RequestReservation(m.Base):
    __tablename__ = 'production_request_reservations'
    id: Mapped[int] = mapped_column(primary_key=True)
    request_id: Mapped[int] = mapped_column(ForeignKey('production_requests.id'), index=True)
    product_id: Mapped[int] = mapped_column(ForeignKey('products.id'))
    reservation_id: Mapped[int] = mapped_column(ForeignKey('reservations.id'), unique=True)


class ExpectedReceipt(m.Base):
    __tablename__ = 'production_expected_receipts'
    id: Mapped[int] = mapped_column(primary_key=True)
    request_id: Mapped[int] = mapped_column(ForeignKey('production_requests.id'), index=True)
    material_id: Mapped[int] = mapped_column(ForeignKey('production_request_materials.id'), index=True)
    quantity: Mapped[Decimal] = mapped_column(Numeric(14, 3))
    received: Mapped[Decimal] = mapped_column(Numeric(14, 3), default=Decimal(0))
    status: Mapped[str] = mapped_column(String(20), default='open')
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))


class MaterialIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    product_id: int | None = None
    quantity: Decimal = Field(gt=0, max_digits=14, decimal_places=3)
    unit: str = Field(min_length=1, max_length=16)


class RequestIn(BaseModel):
    output_name: str = Field(min_length=1, max_length=200)
    output_product_id: int | None = None
    output_quantity: Decimal = Field(gt=0, max_digits=14, decimal_places=3)
    output_unit: str = Field(min_length=1, max_length=16)
    materials: list[MaterialIn] = Field(min_length=1, max_length=100)


class BindingIn(BaseModel):
    output_product_id: int | None = None
    materials: dict[int, int] = Field(default_factory=dict)


class DecisionIn(BaseModel):
    action: str = Field(pattern='^(approve|order|reject|refresh|prepare)$')
    comment: str = Field(default='', max_length=500)


class AllocationIn(BaseModel):
    line_id: int
    source_location_id: int
    batch_id: int | None = None


class StartRequestIn(BaseModel):
    output_location_id: int
    materials: list[AllocationIn] = Field(min_length=1, max_length=100)


class ReceiptIn(BaseModel):
    quantity: Decimal = Field(gt=0, max_digits=14, decimal_places=3)
    destination_location_id: int
    batch_number: str = Field(default='', max_length=100)
    expires_at: date | None = None
    serial_numbers: list[str] = Field(default_factory=list, max_length=1000)


def get_request(db, key):
    req = db.get(ProductionRequest, key)
    if not req:
        raise HTTPException(404, 'Заявка не найдена')
    return req


def manager(authorization):
    actor = m.current_user(authorization)
    if actor['role'] not in ('admin', 'manager'):
        raise HTTPException(403, 'Согласование доступно руководителю и администратору')
    return actor


def active_holds(db, request_id):
    rows = db.execute(select(RequestReservation, m.Reservation).join(m.Reservation,
        RequestReservation.reservation_id == m.Reservation.id).where(RequestReservation.request_id == request_id,
        m.Reservation.status == 'active')).all()
    return rows


def availability(db, req, lines):
    totals = {}
    for line in lines:
        if line.product_id:
            totals[line.product_id] = totals.get(line.product_id, Decimal(0)) + line.quantity
    owned = {}
    for link, reserve in active_holds(db, req.id):
        owned[link.product_id] = owned.get(link.product_id, Decimal(0)) + reserve.quantity
    remaining = {}
    for pid in totals:
        product = db.get(m.Product, pid)
        remaining[pid] = max(Decimal(0), product.quantity - m.reserved_quantity(db, pid) + owned.get(pid, Decimal(0))) if product else Decimal(0)
    result = []
    for line in lines:
        available = min(line.quantity, remaining.get(line.product_id, Decimal(0))) if line.product_id else Decimal(0)
        if line.product_id:
            remaining[line.product_id] -= available
        result.append({'id': line.id, 'name': line.name, 'product_id': line.product_id, 'unit': line.unit,
                       'quantity': line.quantity, 'available': available, 'shortage': line.quantity - available})
    return result


def view(db, req):
    lines = list(db.scalars(select(RequestMaterial).where(RequestMaterial.request_id == req.id).order_by(RequestMaterial.id)))
    materials = availability(db, req, lines)
    order = db.get(production.ProductionOrder, req.production_order_id) if req.production_order_id else None
    return {'id': req.id, 'output_name': req.output_name, 'output_product_id': req.output_product_id,
            'output_quantity': req.output_quantity, 'output_unit': req.output_unit, 'status': req.status,
            'comment': req.comment, 'created_by': req.created_by, 'created_at': req.created_at,
            'production_order_id': req.production_order_id, 'production_status': order.status if order else None,
            'has_expected_receipts': bool(db.scalar(select(ExpectedReceipt.id).where(ExpectedReceipt.request_id == req.id).limit(1))), 'materials': materials,
            'has_shortage': any(x['shortage'] > 0 for x in materials)}


def reserve_available(db, req):
    lines = list(db.scalars(select(RequestMaterial).where(RequestMaterial.request_id == req.id)))
    totals = {}
    for line in lines:
        if line.product_id:
            totals[line.product_id] = totals.get(line.product_id, Decimal(0)) + line.quantity
    held = {}
    for link, res in active_holds(db, req.id):
        held[link.product_id] = held.get(link.product_id, Decimal(0)) + res.quantity
    for pid, needed in totals.items():
        product = db.get(m.Product, pid)
        if not product:
            continue
        amount = min(max(Decimal(0), needed - held.get(pid, Decimal(0))), max(Decimal(0), product.quantity - m.reserved_quantity(db, pid)))
        if amount > 0:
            r = m.Reservation(product_id=pid, quantity=amount, order_reference=f'PROD-REQUEST-{req.id}', status='active')
            db.add(r); db.flush()
            db.add(RequestReservation(request_id=req.id, product_id=pid, reservation_id=r.id)); db.flush()


def reserve_waiting_for_product(db, product_id):
    request_ids = db.scalars(select(ProductionRequest.id).join(RequestMaterial,
        RequestMaterial.request_id == ProductionRequest.id).where(RequestMaterial.product_id == product_id,
        ProductionRequest.status.in_(('approved', 'ordered'))).distinct().order_by(ProductionRequest.id)).all()
    priority = receipt_priority.get()
    if priority in request_ids:
        request_ids.remove(priority)
        request_ids.insert(0, priority)
    for request_id in request_ids:
        reserve_available(db, db.get(ProductionRequest, request_id))


def prepare_receipts(db, req):
    if db.scalar(select(ExpectedReceipt.id).where(ExpectedReceipt.request_id == req.id).limit(1)):
        raise HTTPException(409, 'Ожидаемые приёмки для этой заявки уже созданы')
    lines = list(db.scalars(select(RequestMaterial).where(RequestMaterial.request_id == req.id).order_by(RequestMaterial.id)))
    missing = [line for line in availability(db, req, lines) if line['shortage'] > 0]
    if not missing:
        raise HTTPException(409, 'Недостающих материалов нет')
    for line in missing:
        db.add(ExpectedReceipt(request_id=req.id, material_id=line['id'], quantity=line['shortage']))
    db.flush()


@m.app.get('/api/production/requests')
def list_requests(authorization: str | None = Header(default=None)):
    production.authorize(authorization)
    with m.Session() as db:
        return [view(db, x) for x in db.scalars(select(ProductionRequest).order_by(ProductionRequest.id.desc()))]


@m.app.post('/api/production/requests', status_code=201)
def create_request(payload: RequestIn, authorization: str | None = Header(default=None)):
    actor = production.authorize(authorization)
    with m.Session.begin() as db:
        db.execute(text('BEGIN IMMEDIATE'))
        if not payload.output_name.strip(): raise HTTPException(422, 'Укажите изделие')
        if payload.output_product_id:
            product = db.get(m.Product, payload.output_product_id)
            if not product or product.archived or product.unit != payload.output_unit: raise HTTPException(422, 'Проверьте изделие и единицу')
        m.require_unit_quantity(payload.output_unit, payload.output_quantity)
        for line in payload.materials:
            if not line.name.strip(): raise HTTPException(422, 'Укажите материал')
            if line.unit not in ('шт.', 'кг', 'л', 'упак.'): raise HTTPException(422, 'Неверная единица')
            if line.product_id:
                product = db.get(m.Product, line.product_id)
                if not product or product.archived or product.unit != line.unit: raise HTTPException(422, 'Проверьте материал и единицу')
            m.require_unit_quantity(line.unit, line.quantity)
        if payload.output_unit not in ('шт.', 'кг', 'л', 'упак.'): raise HTTPException(422, 'Неверная единица изделия')
        req = ProductionRequest(output_name=payload.output_name.strip(), output_product_id=payload.output_product_id,
            output_quantity=payload.output_quantity, output_unit=payload.output_unit, created_by=actor['username'])
        db.add(req); db.flush()
        for item in payload.materials:
            db.add(RequestMaterial(request_id=req.id, name=item.name.strip(), product_id=item.product_id, quantity=item.quantity, unit=item.unit))
        db.flush(); m.record_audit(db, 'create', 'production_request', req.id, 'Создана заявка на производство')
        return view(db, req)


@m.app.post('/api/production/requests/{key}/bind')
def bind_request(key: int, payload: BindingIn, authorization: str | None = Header(default=None)):
    manager(authorization)
    with m.Session.begin() as db:
        db.execute(text('BEGIN IMMEDIATE'))
        req = get_request(db, key)
        if req.status not in ('pending', 'approved', 'ordered'): raise HTTPException(409, 'Заявка закрыта')
        if payload.output_product_id is not None:
            p = db.get(m.Product, payload.output_product_id)
            if not p or p.archived or p.unit != req.output_unit: raise HTTPException(422, 'Единица изделия не совпадает')
            req.output_product_id = p.id
        for line_id, product_id in payload.materials.items():
            line = db.get(RequestMaterial, line_id); p = db.get(m.Product, product_id)
            if not line or line.request_id != req.id or not p or p.archived or p.unit != line.unit: raise HTTPException(422, 'Проверьте материал и единицу')
            if line.product_id and line.product_id != p.id and req.status != 'pending': raise HTTPException(409, 'Нельзя заменить материал после согласования')
            line.product_id = p.id
        db.flush()
        if req.status in ('approved','ordered'): reserve_available(db, req)
        m.record_audit(db, 'bind', 'production_request', req.id, 'Привязаны позиции каталога')
        return view(db, req)


@m.app.post('/api/production/requests/{key}/decision')
def decide_request(key: int, payload: DecisionIn, authorization: str | None = Header(default=None)):
    manager(authorization)
    with m.Session.begin() as db:
        db.execute(text('BEGIN IMMEDIATE'))
        req = get_request(db, key)
        allowed = {'approve': ('pending',), 'order': ('approved',), 'prepare': ('ordered',), 'reject': ('pending','approved','ordered'), 'refresh': ('approved','ordered')}
        if req.status not in allowed[payload.action]: raise HTTPException(409, 'Действие недоступно для этого статуса')
        if payload.action == 'approve': req.status = 'approved'
        if payload.action == 'order':
            reserve_available(db, req)
            prepare_receipts(db, req)
            req.status = 'ordered'
        if payload.action == 'prepare': prepare_receipts(db, req)
        if payload.action == 'reject':
            req.status = 'rejected'
            for _, reserve in active_holds(db, req.id): reserve.status = 'released'
            for receipt in db.scalars(select(ExpectedReceipt).where(ExpectedReceipt.request_id == req.id, ExpectedReceipt.status == 'open')):
                receipt.status = 'cancelled'
        if payload.action in ('approve','order','refresh'):
            reserve_available(db, req)
        req.comment = payload.comment.strip()
        db.flush(); m.record_audit(db, payload.action, 'production_request', req.id, 'Изменён статус заявки')
        return view(db, req)


@m.app.get('/api/production/expected-receipts')
def list_expected_receipts(authorization: str | None = Header(default=None)):
    production.authorize(authorization)
    with m.Session() as db:
        rows = db.execute(select(ExpectedReceipt, RequestMaterial, ProductionRequest).join(RequestMaterial,
            RequestMaterial.id == ExpectedReceipt.material_id).join(ProductionRequest,
            ProductionRequest.id == ExpectedReceipt.request_id).order_by(ExpectedReceipt.id.desc())).all()
        return [{'id': receipt.id, 'request_id': req.id, 'request_name': req.output_name,
                 'material_id': line.id, 'name': line.name, 'product_id': line.product_id,
                 'unit': line.unit, 'quantity': receipt.quantity, 'received': receipt.received,
                 'remaining': receipt.quantity - receipt.received, 'status': receipt.status}
                for receipt, line, req in rows]


@m.app.post('/api/production/expected-receipts/{key}/receive')
def receive_expected(key: int, payload: ReceiptIn, authorization: str | None = Header(default=None)):
    actor = production.authorize(authorization)
    with m.Session.begin() as db:
        db.execute(text('BEGIN IMMEDIATE'))
        receipt = db.get(ExpectedReceipt, key)
        if not receipt: raise HTTPException(404, 'Ожидаемая приёмка не найдена')
        if receipt.status != 'open': raise HTTPException(409, 'Приёмка уже завершена или отменена')
        line = db.get(RequestMaterial, receipt.material_id)
        if not line or not line.product_id: raise HTTPException(422, 'Сначала привяжите материал к карточке товара в заявке')
        if payload.quantity > receipt.quantity - receipt.received: raise HTTPException(409, 'Количество превышает ожидаемый остаток')
        if not db.get(m.Location, payload.destination_location_id): raise HTTPException(404, 'Ячейка не найдена')
        priority_token = receipt_priority.set(receipt.request_id)
        try:
            result = m.documents.quick_movement(db, actor, m.MovementIn(product_id=line.product_id, kind='receipt',
                quantity=payload.quantity, destination_location_id=payload.destination_location_id,
                batch_number=payload.batch_number, expires_at=payload.expires_at, serial_numbers=payload.serial_numbers,
                reference=f'PROD-REQUEST-{receipt.request_id}', note=f'Ожидаемая приёмка #{receipt.id}'))
        finally:
            receipt_priority.reset(priority_token)
        receipt.received += payload.quantity
        if receipt.received == receipt.quantity: receipt.status = 'received'
        m.record_audit(db, 'receive', 'expected_receipt', receipt.id, f'Принято {payload.quantity}')
        return {'id': receipt.id, 'status': receipt.status, 'remaining': receipt.quantity - receipt.received, 'document': result['document']}


@m.app.post('/api/production/requests/{key}/start')
def start_request(key: int, payload: StartRequestIn, authorization: str | None = Header(default=None)):
    actor = production.authorize(authorization)
    with m.Session.begin() as db:
        db.execute(text('BEGIN IMMEDIATE'))
        req = get_request(db, key)
        if req.status not in ('approved','ordered'): raise HTTPException(409, 'Сначала согласуйте заявку')
        lines = list(db.scalars(select(RequestMaterial).where(RequestMaterial.request_id == req.id).order_by(RequestMaterial.id)))
        allocations = {x.line_id: x for x in payload.materials}
        if len(allocations) != len(payload.materials) or set(allocations) != {x.id for x in lines}:
            raise HTTPException(422, 'Укажите ячейку и партию для каждого материала')
        if not req.output_product_id or not db.get(m.Product, req.output_product_id):
            raise HTTPException(422, 'Привяжите готовое изделие к карточке товара')
        if not db.get(m.Location, payload.output_location_id): raise HTTPException(404, 'Адрес готовой продукции не найден')
        if any(not x.product_id for x in lines): raise HTTPException(422, 'Привяжите все материалы к карточкам товаров')
        if any(x['shortage'] > 0 for x in availability(db, req, lines)): raise HTTPException(409, 'Недостаточно материалов')
        for _, hold in active_holds(db, req.id): hold.status = 'released'
        db.flush()
        order = production.ProductionOrder(output_product_id=req.output_product_id, output_location_id=payload.output_location_id,
                    output_quantity=req.output_quantity, created_by=actor['username'])
        db.add(order); db.flush()
        for line in lines:
            choice = allocations[line.id]
            if not db.get(m.Location, choice.source_location_id): raise HTTPException(404, 'Исходная ячейка не найдена')
            if choice.batch_id:
                batch = db.get(m.Batch, choice.batch_id)
                if not batch or batch.product_id != line.product_id: raise HTTPException(422, 'Партия не принадлежит материалу')
            db.add(production.ProductionMaterial(order_id=order.id, product_id=line.product_id,
                source_location_id=choice.source_location_id, batch_id=choice.batch_id, planned_quantity=line.quantity))
        db.flush()
        result = production.start_in_transaction(db, order)
        req.status = 'converted'; req.production_order_id = order.id
        m.record_audit(db, 'start', 'production_request', req.id, 'Материалы переданы в производство')
        return result
