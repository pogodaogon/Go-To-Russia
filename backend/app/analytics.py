"""Read-only inventory analytics derived from effective warehouse movements."""
from collections import defaultdict
from datetime import date, timedelta, timezone
from decimal import Decimal, ROUND_CEILING, ROUND_HALF_UP

from fastapi import Header, HTTPException, Query
from sqlalchemy import select

from . import main as m
from .documents import Document

ZERO = Decimal(0)
MOSCOW = timezone(timedelta(hours=3))


def money(value):
    return value.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def day_of(move):
    return move.created_at.replace(tzinfo=timezone.utc).astimezone(MOSCOW).date()


def ledger(db):
    """Match posted rows to their movements, including returns against original lines."""
    documents = {doc.id: doc for doc in db.scalars(select(Document).where(Document.status != "draft"))}
    excluded, lines, basis, pending = set(), {}, {}, defaultdict(Decimal)
    for doc in documents.values():
        for row in doc.data["lines"]:
            key = row.get("movement_id")
            if doc.status != "posted":
                if key:
                    excluded.add(key)
                continue
            if doc.kind == "purchase_order":
                pending[row["product_id"]] += Decimal(row["quantity"])
            if not key:
                continue
            lines[key] = row
            parent = documents.get(doc.basis_id)
            if parent and parent.kind == "purchase_order" and doc.kind == "receipt":
                pending[row["product_id"]] -= Decimal(row["quantity"])
            if parent and row.get("basis_line") is not None:
                basis[key] = parent.data["lines"][row["basis_line"]].get("movement_id")
    entries = defaultdict(list)
    for move in db.scalars(select(m.Movement).order_by(m.Movement.id)):
        if move.id not in excluded and move.kind not in ("reversal", "transfer"):
            entries[move.product_id].append(move)
    return entries, lines, basis, pending


def costing(product, entries, basis):
    balance = average = ZERO
    costs = {}
    for move in entries:
        delta = move.quantity_delta
        if move.kind in ("opening", "receipt"):
            price = move.purchase_price
        elif move.kind == "customer_return":
            price = costs.get(basis.get(move.id), average)
        else:
            price = average
        if delta > 0:
            if move.kind == "adjustment" and not balance:
                price = move.purchase_price or product.purchase_price
            average = (average * balance + price * delta) / (balance + delta) if balance > 0 else price
        costs[move.id] = price
        balance += delta
    return (average if balance else product.purchase_price), costs


def stock_values(db, products):
    entries, _, basis, _ = ledger(db)
    return {p.id: money(p.quantity * costing(p, entries[p.id], basis)[0]) for p in products}


def classify(rows):
    rows.sort(key=lambda r: r["sales"], reverse=True)
    total = sum(max(ZERO, r["sales"]) for r in rows)
    running = ZERO
    for row in rows:
        value = max(ZERO, row["sales"])
        row["share"] = round(100 * value / total, 2) if total else 0
        row["abc"] = ("—" if not value else "A" if running < total * Decimal(".80")
                      else "B" if running < total * Decimal(".95") else "C")
        running += value


@m.app.get("/api/analytics")
def analytics(date_from: date | None = None, date_to: date | None = None,
              lead: int = Query(7, ge=0, le=365), cover: int = Query(14, ge=1, le=365),
              idle: int = Query(90, ge=1, le=3650), category: str = "",
              authorization: str | None = Header(default=None)):
    m.security.require_finance(m.current_user(authorization))
    today = m.datetime.now(MOSCOW).date()
    end = date_to or today
    if end > today or end.year < 1900:
        raise HTTPException(422, "Выберите прошедший период или сегодняшний день")
    start = date_from or end - timedelta(days=29)
    days = (end - start).days + 1
    if not 1 <= days <= 3660:
        raise HTTPException(422, "Допустимый период — от 1 до 3660 дней")
    with m.Session() as db:
        products = list(db.scalars(select(m.Product).order_by(m.Product.sku)))
        entries, lines, basis, pending = ledger(db)
        reserved = defaultdict(Decimal)
        for reservation in db.scalars(select(m.Reservation).where(m.Reservation.status == "active")):
            reserved[reservation.product_id] += reservation.quantity
        suppliers = {p.id: p.name for p in db.scalars(select(m.Counterparty))}
        by_location = defaultdict(list)
        for stock, warehouse in db.execute(select(m.LocationStock, m.Location.warehouse).join(m.Location)):
            by_location[stock.product_id].append((warehouse, stock.quantity))
        categories = sorted({p.category for p in products})
        warehouses = defaultdict(Decimal)
        vendors = defaultdict(lambda: {"received": ZERO, "returned": ZERO, "receipts": 0})
        bucket = 1 if days <= 45 else 7 if days <= 280 else 30 if days <= 1350 else 90
        trend = [dict(date=start+timedelta(days=i), incoming=ZERO, outgoing=ZERO, loss=ZERO)
                 for i in range(0, days, bucket)]
        rows = []
        estimated = 0
        for p in products:
            if category and p.category != category:
                continue
            moves = entries[p.id]
            cost, costs = costing(p, moves, basis)
            allocated = ZERO
            for name, count in by_location[p.id]:
                warehouses[name] += count * cost
                allocated += count
            if allocated != p.quantity:
                warehouses["Без адреса"] += (p.quantity-allocated)*cost
            first = last = None
            sales = demand = losses = written = stock_days = ZERO
            for move in moves:
                day = day_of(move)
                if move.quantity_delta > 0 and not first:
                    first = day
                if move.kind == "shipment":
                    last = day
                if day > end:
                    continue
                # Each delta contributes to every subsequent closing balance.
                stock_days += move.quantity_delta * min(days, (end-day).days+1)
                if day < start:
                    continue
                group = trend[(day-start).days//bucket]
                quantity = move.quantity
                price = lines.get(move.id, {}).get("price")
                if move.kind in ("shipment", "customer_return"):
                    if price is None:
                        estimated += 1
                    sales -= move.quantity_delta * (Decimal(price) if price is not None else p.sale_price)
                    demand -= move.quantity_delta
                    group["outgoing"] -= move.quantity_delta * costs[move.id]
                elif move.kind == "writeoff":
                    written += quantity
                    losses += quantity * costs[move.id]
                    group["loss"] += quantity * costs[move.id]
                elif move.kind in ("receipt", "supplier_return"):
                    vendor = vendors[move.counterparty_id]
                    if move.kind == "receipt":
                        amount = quantity * move.purchase_price
                        vendor["received"] += amount
                        vendor["receipts"] += 1
                        group["incoming"] += amount
                    else:
                        amount = quantity * (Decimal(price) if price is not None else move.purchase_price)
                        vendor["returned"] += amount
                        group["incoming"] -= amount
            mean = stock_days / days
            daily = max(ZERO, demand) / days
            free = p.quantity - reserved[p.id]
            incoming = max(ZERO, pending[p.id])
            remaining = max(ZERO, free)/daily if daily else None
            depletion = None
            if free <= 0:
                remaining = ZERO
            if remaining is not None and remaining <= (date.max-today).days:
                depletion = today + timedelta(days=int(remaining))
            inactive = (today-(last or first)).days if last or first else 0
            step = Decimal(".001") if p.unit in ("кг","л") else Decimal(1)
            target = p.minimum_quantity + daily*(lead+cover)
            order = max(ZERO, target-free-incoming).quantize(step, rounding=ROUND_CEILING)
            rows.append(dict(sku=p.sku, name=p.name, unit=p.unit, category=p.category,
                             stock=p.quantity, cost=money(cost), value=money(cost*p.quantity),
                             reserved=reserved[p.id], free=free, pending=incoming, minimum=p.minimum_quantity,
                             sales=money(sales), demand=demand, daily=round(daily,6), average=round(mean,3),
                             turnover=round(max(ZERO,demand)/mean,2) if mean>0 else None,
                             last=last, inactive=inactive, stagnant=p.quantity>0 and inactive>=idle,
                             loss=money(losses), written=written, order=order, budget=money(order*p.purchase_price),
                             urgent=order>0 and free+incoming<=p.minimum_quantity+daily*lead,
                             depletion=depletion, remaining=round(remaining,1) if remaining is not None else None))
        classify(rows)
        suppliers_list = [dict(name=suppliers.get(key,"Без поставщика"), received=money(v["received"]),
                               returned=money(v["returned"]), receipts=v["receipts"],
                               net=money(v["received"]-v["returned"])) for key,v in vendors.items()]
        for period in trend:
            for field in ("incoming","outgoing","loss"):
                period[field] = money(period[field])
        return dict(rows=rows, categories=categories, suppliers=sorted(suppliers_list,key=lambda v:-v["net"]),
                    warehouses=[dict(name=k,value=money(v)) for k,v in sorted(warehouses.items(),key=lambda x:-x[1])],
                    today=today, start=start, end=end, days=days, bucket=bucket, trend=trend, estimated=estimated)
