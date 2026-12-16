"""Local label generation for thermal printers and A4 sheets."""
from io import BytesIO
from pathlib import Path
from secrets import randbelow
from typing import Literal

from fastapi import Header, HTTPException, Response
from pydantic import BaseModel, Field
from reportlab.graphics import renderPDF
from reportlab.graphics.barcode.code128 import Code128
from reportlab.graphics.barcode.qr import QrCodeWidget
from reportlab.graphics.shapes import Drawing
from reportlab.lib.pagesizes import A4
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen.canvas import Canvas
from sqlalchemy import select, text

from . import main as m


class Selection(BaseModel):
    ids: list[int] = Field(min_length=1, max_length=500)


class Labels(Selection):
    kind: Literal["product", "location"]
    paper: Literal["A4", "58x40"] = "A4"
    copies: int = Field(default=1, ge=1, le=500)


def authorize(token):
    actor = m.current_user(token)
    if actor["role"] not in ("admin", "manager", "warehouse"):
        raise HTTPException(403, "Требуются права на работу с каталогом")


def selected(db, model, ids):
    records = {row.id: row for row in db.scalars(select(model).where(model.id.in_(ids)))}
    if len(records) != len(set(ids)):
        raise HTTPException(409, "Список изменился. Обновите страницу.")
    return [records[key] for key in dict.fromkeys(ids)]


@m.app.post("/api/barcodes/generate")
def generate(payload: Selection, authorization: str | None = Header(default=None)):
    authorize(authorization)
    with m.Session.begin() as db:
        db.execute(text("BEGIN IMMEDIATE"))
        products = selected(db, m.Product, payload.ids)
        used = {value.strip() for pair in db.execute(select(m.Product.barcode, m.Product.sku))
                for value in pair if value}
        count = 0
        for product in products:
            if product.barcode and product.barcode.strip():
                continue
            while True:
                code = f"29{randbelow(10**10):010d}"
                if code not in used:
                    break
            used.add(code)
            product.barcode = code
            count += 1
            m.record_audit(db, "barcode", "product", product.id, f"{product.sku} · присвоен код {code}")
        return {"created": count}


def caption(canvas, value, x, y, width, size):
    value = " ".join(value.split())
    while size > 7 and pdfmetrics.stringWidth(value, "LabelFont", size) > width:
        size -= 1
    if pdfmetrics.stringWidth(value, "LabelFont", size) > width:
        while value and pdfmetrics.stringWidth(value+"…", "LabelFont", size) > width:
            value = value[:-1]
        value += "…"
    canvas.setFont("LabelFont", size)
    canvas.drawCentredString(x, y, value)


def draw_label(canvas, row, kind):
    center = 29*mm
    if kind == "location":
        size = 26*mm
        caption(canvas, row.code, center, 34*mm, 54*mm, 11)
        qr = QrCodeWidget(f"NXLOC{row.id}", barWidth=size, barHeight=size, barBorder=4)
        drawing = Drawing(size, size)
        drawing.add(qr)
        renderPDF.draw(drawing, canvas, center-size/2, 7*mm)
        caption(canvas, f"Ячейка № {row.id} · {row.warehouse}", center, 4*mm, 54*mm, 9)
        return
    code = (row.barcode or "").strip()
    if not code:
        raise HTTPException(422, f"{row.sku}: сначала присвойте штрихкод")
    caption(canvas, row.name, center, 33*mm, 53*mm, 11)
    caption(canvas, f"{row.sku} · {row.unit}", center, 27.5*mm, 53*mm, 9)
    if not code.isascii() or not code.isprintable():
        raise HTTPException(422, f"{row.sku}: Code 128 поддерживает печатные символы ASCII")
    symbol = Code128(code, barWidth=1, barHeight=15*mm, quiet=False)
    scale = min(0.38*mm, 49*mm/symbol.width)
    if scale < 0.19*mm:
        raise HTTPException(422, f"{row.sku}: код слишком длинный для этикетки шириной 58 мм")
    canvas.saveState()
    canvas.translate(center-symbol.width*scale/2, 9*mm)
    canvas.scale(scale, 1)
    symbol.drawOn(canvas, 0, 0)
    canvas.restoreState()
    caption(canvas, code, center, 4*mm, 51*mm, 10)


@m.app.post("/api/labels/pdf")
def labels(payload: Labels, authorization: str | None = Header(default=None)):
    authorize(authorization)
    if len(payload.ids)*payload.copies > 500:
        raise HTTPException(422, "За один раз можно напечатать до 500 этикеток")
    for path in ("C:/Windows/Fonts/arial.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"):
        if Path(path).exists():
            pdfmetrics.registerFont(TTFont("LabelFont", path))
            break
    else:
        raise HTTPException(500, "Для печати установите Arial или DejaVu Sans")
    sheet = payload.paper == "A4"
    output = BytesIO()
    canvas = Canvas(output, pagesize=A4 if sheet else (58*mm, 40*mm))
    canvas.setTitle("NEXORA · Этикетки")
    with m.Session() as db:
        rows = selected(db, m.Product if payload.kind == "product" else m.Location, payload.ids)
        for i, row in enumerate(rows):
            for copy in range(payload.copies):
                index = i*payload.copies + copy
                if index and index % (21 if sheet else 1) == 0:
                    canvas.showPage()
                canvas.saveState()
                if sheet:
                    canvas.translate((18+58*(index%3))*mm, (248.5-40*((index%21)//3))*mm)
                    canvas.setStrokeGray(.8)
                    canvas.setLineWidth(.3)
                    canvas.rect(0, 0, 58*mm, 40*mm)
                draw_label(canvas, row, payload.kind)
                canvas.restoreState()
        canvas.save()
        m.record_audit(db, "labels", payload.kind, 0, f"PDF · {len(rows)*payload.copies} этикеток")
        db.commit()
    return Response(output.getvalue(), media_type="application/pdf")
