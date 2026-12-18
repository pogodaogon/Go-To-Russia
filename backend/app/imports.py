"""Local two-step catalogue and opening balance import."""
import csv
import hashlib
import io
import json
from decimal import Decimal
from typing import Literal
from zipfile import ZipFile

from fastapi import Body, Header, HTTPException, Response
from openpyxl import Workbook, load_workbook
from openpyxl.utils import get_column_letter
from pydantic import ValidationError
from sqlalchemy import select, text

from . import main as m

SCHEMAS = {
    "products": ("sku name category barcode unit weight_kg minimum_quantity purchase_price sale_price track_expiry track_serial quantity location", "sku name"),
    "locations": ("warehouse rack shelf bin", "warehouse"),
    "parties": ("name kind inn kpp phone email address notes", "name kind"),
    "prices": ("sku purchase_price sale_price", "sku"),
    "stock": ("sku location quantity", "sku quantity"),
}
LABELS = dict(sku="Артикул", name="Наименование", category="Категория", barcode="Штрихкод",
              unit="Единица", weight_kg="Вес, кг", minimum_quantity="Минимальный остаток",
              purchase_price="Закупочная цена", sale_price="Цена продажи", quantity="Количество",
              location="Код адреса", warehouse="Склад", rack="Стеллаж", shelf="Полка", bin="Ячейка",
              kind="Тип", inn="ИНН", kpp="КПП", phone="Телефон", email="Email", address="Адрес",
              notes="Примечание", track_expiry="Учёт сроков", track_serial="Серийный учёт")
NUMBERS = {"weight_kg", "minimum_quantity", "quantity", "purchase_price", "sale_price"}
Format = Literal["xlsx", "csv"]


def schema(kind, authorization):
    actor = m.current_user(authorization)
    if actor["role"] not in ("admin", "manager"):
        raise HTTPException(403, "Импорт доступен администратору и руководителю")
    if kind not in SCHEMAS:
        raise HTTPException(404, "Неизвестный вид импорта")
    columns, required = SCHEMAS[kind]
    return columns.split(), required.split()


@m.app.get("/api/import/{kind}/template")
def template(kind: str, fmt: Format, authorization: str | None = Header(default=None)):
    columns, required = schema(kind, authorization)
    labels = [LABELS[k] for k in columns]
    if fmt == "csv":
        data = (";".join(labels)+"\r\n").encode("utf-8-sig")
        mime = "text/csv"
    else:
        book = Workbook()
        sheet = book.active
        sheet.title = "Данные"
        sheet.freeze_panes = "A2"
        sheet.append(labels)
        for i, key in enumerate(columns, 1):
            dim = sheet.column_dimensions[get_column_letter(i)]
            dim.width = max(20, len(LABELS[key])+5)
            if key not in NUMBERS:
                dim.number_format = "@"
            sheet.cell(1, i).font = m.Font(bold=True, color="FFFFFF")
            sheet.cell(1, i).fill = m.PatternFill("solid", fgColor="5146BD" if key in required else "485366")
        stream = io.BytesIO()
        book.save(stream)
        data = stream.getvalue()
        mime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    return Response(data, media_type=mime, headers={"Content-Disposition": f'attachment; filename="{kind}.{fmt}"'})


def read_rows(raw, fmt):
    if not raw or len(raw) > 10*1024*1024:
        raise HTTPException(422, "Выберите непустой файл до 10 МБ")
    try:
        if fmt == "csv":
            try:
                content = raw.decode("utf-8-sig")
            except UnicodeDecodeError:
                content = raw.decode("cp1251")
            header = next(line for line in content.splitlines() if line.strip())
            sep = "\t" if "\t" in header else ";" if ";" in header else ","
            yield from csv.reader(io.StringIO(content), delimiter=sep, strict=True)
        else:
            with ZipFile(io.BytesIO(raw)) as archive:
                if sum(x.file_size for x in archive.infolist()) > 60*1024*1024:
                    raise HTTPException(422, "Слишком большая книга. Разделите данные на несколько файлов.")
            book = load_workbook(io.BytesIO(raw), read_only=True, keep_links=False)
            try:
                sheet = book.worksheets[0]
                if (sheet.max_column or 0) > 64:
                    raise HTTPException(422, "Допустимо до 64 столбцов")
                for row in sheet.iter_rows():
                    if any(c.data_type in ("f", "e") for c in row):
                        raise HTTPException(422, "Замените формулы и ошибки Excel значениями")
                    yield [c.value for c in row]
            finally:
                book.close()
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(422, "Не удалось прочитать файл. Проверьте формат и кодировку.") from exc


def parse(raw, fmt, columns, required):
    names = {alias.casefold(): key for key in columns for alias in (LABELS[key], key)}
    names.update({"название": "name", "остаток": "quantity", "единица измерения": "unit",
                  "внутренний артикул": "sku", "закупочная стоимость": "purchase_price"})
    keys = None
    for n, cells in enumerate(read_rows(raw, fmt), 1):
        if n > 10001:
            raise HTTPException(422, "В файле больше 10 000 строк данных")
        values = [str(x).strip() if x is not None else "" for x in cells]
        while values and not values[-1]:
            values.pop()
        if not values:
            continue
        if keys is None:
            keys = [names.get(v.casefold()) for v in values]
            bad = [v for k, v in zip(keys, values) if k not in columns]
            if bad or len(set(keys)) != len(keys):
                raise HTTPException(422, "Неизвестные, пустые или повторные заголовки: "+", ".join(bad))
            missing = [LABELS[k] for k in required if k not in keys]
            if missing:
                raise HTTPException(422, "Отсутствуют столбцы: "+", ".join(missing))
            continue
        yield n, dict(zip(keys, values)), len(values) > len(keys)


def clean(row):
    fields = {k: v for k, v in row.items() if v}
    for key in NUMBERS & fields.keys():
        fields[key] = fields[key].replace(",", ".").replace(" ", "").replace("\xa0", "")
    for key in ("track_serial", "track_expiry"):
        if key in fields:
            value = fields[key].lower()
            if value not in ("да", "нет", "true", "false", "1", "0"):
                raise ValueError(f"{LABELS[key]}: укажите да или нет")
            fields[key] = value in ("да", "true", "1")
    return fields


def plan(db, kind, records, required):
    products = {p.sku.casefold(): p for p in db.scalars(select(m.Product))}
    barcodes = {p.barcode.casefold() for p in products.values() if p.barcode}
    locations = {loc.code.casefold(): loc for loc in db.scalars(select(m.Location))}
    parties = list(db.scalars(select(m.Counterparty)))
    inns = {p.inn for p in parties if p.inn}
    names = {p.name.casefold() for p in parties}
    moved = set(db.scalars(select(m.Movement.product_id).distinct())) if kind == "stock" else set()
    seen = {}
    totals = {}
    result, actions = [], []
    for n, row, extra in records:
        entry = dict(number=n, values=row, error="", action="Создать")
        result.append(entry)
        try:
            if extra:
                raise ValueError("Лишние значения после последнего столбца")
            for key in required:
                if not row.get(key):
                    raise ValueError("Не заполнено поле «"+LABELS[key]+"»")
            fields = clean(row)
            address = fields.pop("location", "")
            location = locations.get(address.casefold())
            if address and not location:
                raise ValueError("Неизвестный код адреса. Сначала загрузите адреса хранения")
            if location and location.archived:
                raise ValueError("Адрес находится в архиве. Сначала восстановите его")
            sku = fields.get("sku", "").casefold()
            product = products.get(sku)
            if product and product.archived and kind in ("prices", "stock"):
                raise ValueError("Товар находится в архиве. Сначала восстановите его")
            keys = []
            amount = Decimal(0)
            if kind == "parties":
                fields["kind"] = {"поставщик":"supplier", "покупатель":"customer", "заказчик":"customer",
                                  "оба":"both", "поставщик и заказчик":"both"}.get(fields["kind"].lower(), fields["kind"])
                data = m.CounterpartyIn(**fields)
                if data.inn and (not data.inn.isdecimal() or len(data.inn) not in (10,12)):
                    raise ValueError("ИНН должен содержать 10 или 12 цифр")
                if data.inn in inns or data.name.casefold() in names:
                    raise ValueError("Контрагент с таким именем или ИНН уже есть")
                keys = [("name", data.name.casefold())]
                if data.inn:
                    keys.append(("inn", data.inn))
                obj = m.Counterparty(**data.model_dump())
                label = data.name
            elif kind == "locations":
                data = m.LocationIn(**fields)
                label = "-".join(x for x in (data.warehouse, data.rack, data.shelf, data.bin) if x)
                if label.casefold() in locations:
                    raise ValueError("Адрес уже существует")
                keys = [("location", label.casefold())]
                obj = m.Location(code=label, **data.model_dump())
                entry["action"] = "Создать "+label
            elif kind == "products":
                if product:
                    raise ValueError("Артикул уже существует")
                fields["unit"] = {"шт":"шт.", "упак":"упак."}.get(fields.get("unit"), fields.get("unit","шт."))
                data = m.ProductIn(**fields)
                if data.unit not in ("кг","л","шт.","упак."):
                    raise ValueError("Единица: шт., кг, л или упак.")
                m.require_unit_quantity(data.unit, data.minimum_quantity)
                m.require_unit_quantity(data.unit, data.quantity)
                if data.quantity and (data.track_serial or data.track_expiry):
                    raise ValueError("Для серий и сроков оформите приёмку после создания карточки")
                if address and not data.quantity:
                    raise ValueError("Для размещения укажите количество")
                keys = [("sku",sku)]
                if data.barcode:
                    if data.barcode.casefold() in barcodes:
                        raise ValueError("Штрихкод уже используется")
                    keys.append(("barcode",data.barcode.casefold()))
                amount = data.quantity
                obj = m.Product(**data.model_dump(exclude={"quantity"}), quantity=Decimal(0))
                label = data.sku
            else:
                if not product:
                    raise ValueError("Артикул не найден в каталоге")
                label = product.sku
                obj = product
                if kind == "prices":
                    fields.pop("sku")
                    if not fields:
                        raise ValueError("Укажите хотя бы одну цену")
                    data = m.ProductPatch(**fields)
                    keys = [("sku",sku)]
                    entry["action"] = ", ".join(f"{LABELS[k]}: {getattr(product,k)} → {v}" for k,v in fields.items())
                    obj = (product, data.model_dump(exclude_unset=True))
                else:
                    if product.id in moved or product.quantity:
                        raise ValueError("У товара уже есть движения или остаток. Используйте приёмку или пересчёт")
                    if product.track_serial or product.track_expiry:
                        raise ValueError("Для серий и сроков оформите приёмку")
                    amount = m.ProductIn(name=product.name, **fields).quantity
                    if not amount:
                        raise ValueError("Начальное количество должно быть положительным")
                    m.require_unit_quantity(product.unit, amount)
                    totals[sku] = totals.get(sku, Decimal(0)) + amount
                    if totals[sku] >= Decimal("100000000000"):
                        raise ValueError("Суммарный остаток по артикулу слишком велик")
                    keys = [("stock",sku,address.casefold() or "main-unassigned")]
                    entry["action"] = "Начальный остаток"
            for key in keys:
                if key in seen:
                    raise ValueError(f"Дубликат строки {seen[key]}")
            seen.update(dict.fromkeys(keys,n))
            actions.append((obj,amount,location,label))
        except ValidationError as exc:
            field = exc.errors()[0]["loc"][0]
            entry["error"] = "Недопустимое значение или длина поля «"+LABELS.get(field,field)+"»"
        except (ValueError, HTTPException) as exc:
            entry["error"] = exc.detail if isinstance(exc,HTTPException) else str(exc)
    if not result:
        raise HTTPException(422, "Файл не содержит строк данных")
    return result, actions


def apply_rows(db, kind, actions, digest):
    for obj, amount, location, label in actions:
        if kind == "prices":
            obj, changes = obj
            for key, value in changes.items():
                setattr(obj, key, value)
        else:
            db.add(obj)
        db.flush()
        if amount:
            location = location or m.unassigned_location(db)
            obj.quantity += amount
            db.add(m.LocationStock(product_id=obj.id, location_id=location.id, quantity=amount))
            movement = m.Movement(product_id=obj.id, kind="opening", quantity=amount,
                                  quantity_delta=amount, purchase_price=obj.purchase_price,
                                  destination_location_id=location.id, reference="IMPORT-"+digest[:12],
                                  note="Импорт начального остатка")
            db.add(movement)
            db.flush()
            m.record_audit(db, "opening", "movement", movement.id, f"{label} · {amount} · {location.code}")
        m.record_audit(db, "import", kind, obj.id, f"{label} · {digest[:12]}")
    m.record_audit(db, "import_complete", kind, 0, f"Импорт {digest[:12]} · строк {len(actions)}")


@m.app.post("/api/import/{kind}/{step}")
def upload(kind: str, step: Literal["preview", "commit"], fmt: Format,
           raw: bytes = Body(media_type="application/octet-stream"),
           digest: str = "", authorization: str | None = Header(default=None)):
    columns, required = schema(kind, authorization)
    records = list(parse(raw, fmt, columns, required))
    with m.Session.begin() as db:
        if step == "commit":
            db.execute(text("BEGIN IMMEDIATE"))
        rows, actions = plan(db, kind, records, required)
        checksum = hashlib.sha256(json.dumps([kind, rows], ensure_ascii=False).encode()).hexdigest()
        errors = len(rows)-len(actions)
        if step == "preview":
            return {"rows": rows, "errors": errors, "digest": checksum,
                    "columns": {key: LABELS[key] for key in columns if any(key in row for _, row, _ in records)}}
        if errors or digest != checksum:
            raise HTTPException(409, "Данные изменились или есть ошибки. Повторите проверку файла.")
        apply_rows(db, kind, actions, checksum)
        return {"count": len(actions)}
