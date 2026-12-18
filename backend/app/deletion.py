"""Reversible archiving without destroying historical records."""
from fastapi import Header, HTTPException, Query
from decimal import Decimal
from sqlalchemy import or_, select, text
from . import main as m

MODELS = {'products': m.Product, 'counterparties': m.Counterparty, 'locations': m.Location}


def authorize(authorization):
    actor = m.current_user(authorization)
    if actor['role'] not in ('admin', 'manager'):
        raise HTTPException(403, 'Архив доступен администратору и руководителю')


def document_references(data, kind, key):
    if not isinstance(data, dict): return False
    if kind == 'counterparties' and data.get('counterparty_id') == key: return True
    for row in data.get('lines', []):
        if not isinstance(row, dict): continue
        if kind == 'products' and row.get('product_id') == key: return True
        if kind == 'locations' and key in (row.get('source_location_id'), row.get('destination_location_id')): return True
    return False


def assert_archivable(db, obj):
    kind, key = obj.__tablename__, obj.id
    if kind == 'locations' and obj.code == 'MAIN-UNASSIGNED':
        raise HTTPException(409, 'Системный адрес без распределения нельзя архивировать')
    if kind == 'products' and obj.quantity != 0:
        raise HTTPException(409, 'У товара есть остаток. Сначала оформите его перемещение, отгрузку или списание')
    if kind == 'products' and db.scalar(select(m.Batch.id).where(m.Batch.product_id == key, m.Batch.quantity > 0).limit(1)):
        raise HTTPException(409, 'У товара есть остаток по партиям. Сначала выполните сверку')
    if kind == 'products' and db.scalar(select(m.SerialUnit.id).where(m.SerialUnit.product_id == key, m.SerialUnit.status == 'in_stock').limit(1)):
        raise HTTPException(409, 'У товара остались серийные единицы. Сначала выполните сверку')
    if kind in ('products', 'locations'):
        col = m.LocationStock.product_id if kind == 'products' else m.LocationStock.location_id
        if db.scalar(select(m.LocationStock.id).where(col == key, m.LocationStock.quantity != 0).limit(1)):
            raise HTTPException(409, 'Есть остатки по адресам. Сначала переместите или спишите их')
    if kind == 'products' and db.scalar(select(m.Reservation.id).where(m.Reservation.product_id == key, m.Reservation.status == 'active').limit(1)):
        raise HTTPException(409, 'У товара есть действующий резерв')
    for doc in db.scalars(select(m.documents.Document).where(m.documents.Document.status == 'draft')):
        if document_references(doc.data, kind, key):
            raise HTTPException(409, 'Запись используется в черновике документа. Сначала завершите его')
    orders = db.scalars(select(m.documents.Document).where(m.documents.Document.status == 'posted',
        m.documents.Document.kind.in_(('purchase_order', 'sales_order'))))
    for order in orders:
        remaining = [Decimal(str(row.get('quantity', '0'))) for row in order.data.get('lines', [])]
        for related in db.scalars(select(m.documents.Document).where(m.documents.Document.basis_id == order.id,
                                  m.documents.Document.status == 'posted')):
            for row in related.data.get('lines', []):
                index = row.get('basis_line')
                if isinstance(index, int) and 0 <= index < len(remaining):
                    remaining[index] -= Decimal(str(row.get('quantity', '0')))
        pending = [row for row, left in zip(order.data.get('lines', []), remaining) if left > 0]
        if pending and document_references({'counterparty_id': order.data.get('counterparty_id'), 'lines': pending}, kind, key):
            raise HTTPException(409, 'Запись используется в невыполненном заказе')
    from . import production as p, material_requests as r
    active_orders = list(db.scalars(select(p.ProductionOrder).where(p.ProductionOrder.status.in_(('draft', 'in_progress')))))
    for order in active_orders:
        if kind == 'products' and order.output_product_id == key:
            raise HTTPException(409, 'Товар используется в незавершённом производственном задании')
        if kind == 'locations' and order.output_location_id == key:
            raise HTTPException(409, 'Адрес используется в незавершённом производственном задании')
        lines = db.scalars(select(p.ProductionMaterial).where(p.ProductionMaterial.order_id == order.id))
        if any((kind == 'products' and line.product_id == key) or (kind == 'locations' and line.source_location_id == key) for line in lines):
            raise HTTPException(409, 'Запись используется в незавершённом производственном задании')
    if kind == 'products':
        active = ('pending', 'approved', 'ordered')
        if db.scalar(select(r.ProductionRequest.id).where(r.ProductionRequest.status.in_(active), r.ProductionRequest.output_product_id == key).limit(1)):
            raise HTTPException(409, 'Товар используется в активной производственной заявке')
        if db.scalar(select(r.RequestMaterial.id).join(r.ProductionRequest, r.ProductionRequest.id == r.RequestMaterial.request_id).where(
                r.ProductionRequest.status.in_(active), r.RequestMaterial.product_id == key).limit(1)):
            raise HTTPException(409, 'Материал используется в активной заявке')
        if db.scalar(select(r.ExpectedReceipt.id).join(r.RequestMaterial, r.RequestMaterial.id == r.ExpectedReceipt.material_id).where(
                r.ExpectedReceipt.status == 'open', r.RequestMaterial.product_id == key).limit(1)):
            raise HTTPException(409, 'Товар ожидает приёмки')


def archive_one(db, model, key):
    obj = db.get(model, key)
    if not obj or obj.archived: raise HTTPException(404, 'Активная запись не найдена')
    assert_archivable(db, obj)
    label = getattr(obj, 'name', None) or getattr(obj, 'code', str(key))
    obj.archived = True
    m.record_audit(db, 'archive', model.__tablename__, key, f'Перемещено в архив: {label}')
    db.flush()


@m.app.delete('/api/products/{key}')
def delete_product(key: int, authorization: str | None = Header(default=None)):
    authorize(authorization)
    with m.Session.begin() as db:
        db.execute(text('BEGIN IMMEDIATE')); archive_one(db, m.Product, key)
    return {'ok': True, 'archived': True}


@m.app.delete('/api/counterparties/{key}')
def delete_counterparty(key: int, authorization: str | None = Header(default=None)):
    authorize(authorization)
    with m.Session.begin() as db:
        db.execute(text('BEGIN IMMEDIATE')); archive_one(db, m.Counterparty, key)
    return {'ok': True, 'archived': True}


@m.app.delete('/api/locations/{key}')
def delete_location(key: int, authorization: str | None = Header(default=None)):
    authorize(authorization)
    with m.Session.begin() as db:
        db.execute(text('BEGIN IMMEDIATE')); archive_one(db, m.Location, key)
    return {'ok': True, 'archived': True}


@m.app.delete('/api/warehouses')
def delete_warehouse(name: str = Query(min_length=1, max_length=100), authorization: str | None = Header(default=None)):
    authorize(authorization)
    with m.Session.begin() as db:
        db.execute(text('BEGIN IMMEDIATE'))
        locations = list(db.scalars(select(m.Location).where(m.Location.warehouse == name, m.Location.archived.is_(False))))
        if not locations: raise HTTPException(404, 'Склад не найден')
        for location in locations: archive_one(db, m.Location, location.id)
        m.record_audit(db, 'archive', 'warehouse', 0, f'Склад перемещён в архив: {name}')
    return {'ok': True, 'archived': len(locations)}


@m.app.get('/api/archive')
def archive_list(authorization: str | None = Header(default=None)):
    authorize(authorization)
    with m.Session() as db:
        return [{'type': kind, 'id': obj.id, 'label': (obj.name if kind != 'locations' else obj.code)}
                for kind, model in MODELS.items() for obj in db.scalars(select(model).where(model.archived.is_(True)))]


@m.app.post('/api/archive/{kind}/{key}/restore')
def restore(kind: str, key: int, authorization: str | None = Header(default=None)):
    authorize(authorization)
    model = MODELS.get(kind)
    if not model: raise HTTPException(404, 'Неизвестный тип записи')
    with m.Session.begin() as db:
        db.execute(text('BEGIN IMMEDIATE'))
        obj = db.get(model, key)
        if not obj or not obj.archived: raise HTTPException(404, 'Запись не найдена в архиве')
        obj.archived = False
        m.record_audit(db, 'restore', kind, key, 'Запись восстановлена из архива')
    return {'ok': True}
