from io import BytesIO
from pathlib import Path
from xml.sax.saxutils import escape

from fastapi import HTTPException, Response
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle


def render_pdf(doc):
    for font in ("C:/Windows/Fonts/arial.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"):
        if Path(font).exists():
            pdfmetrics.registerFont(TTFont("DocumentFont", font))
            break
    else:
        raise HTTPException(500, "Для печати установите Arial или DejaVu Sans")

    def paragraph(value, size=9):
        style = ParagraphStyle("doc", fontName="DocumentFont", fontSize=size, leading=size * 1.35)
        return Paragraph(escape(str(value)).replace("\n", "<br/>"), style)

    def footer(canvas, pdf):
        canvas.setFont("DocumentFont", 8)
        canvas.drawString(35, 22, f"NEXORA   /   {doc['number']}   /   {doc['state']}")
        canvas.drawRightString(560, 22, f"Страница {pdf.page}")

    stream = BytesIO()
    pdf = SimpleDocTemplate(stream, pagesize=A4, leftMargin=35, rightMargin=35,
                            bottomMargin=42, topMargin=36, title=doc["number"])
    story = [paragraph(f"{doc['title']} № {doc['number']}", 16), Spacer(1, 8),
             paragraph(f"Дата {doc['date']}     •     {doc['state']}     •     Ответственный: {doc['author']}")]
    for field, label in (("party", "Контрагент"), ("inn", "ИНН"), ("kpp", "КПП"), ("address", "Адрес"),
                         ("reference", "Внешний номер"), ("basis_number", "Основание"),
                         ("replaces_number", "Исправление"), ("note", "Примечание")):
        if doc.get(field):
            story.append(paragraph(f"{label}: {doc[field]}"))
    inventory = doc["kind"] == "inventory"
    financial = "total" in doc
    headings = ["№", "Товар / артикул", "Ед."] + (["Учёт", "Факт", "Разница"] if inventory else ["Кол-во", "Цена, ₽", "Сумма, ₽"])
    if not inventory and not financial:
        headings = headings[:4]
    rows = [[paragraph(label) for label in headings]]
    for i, row in enumerate(doc["lines"], 1):
        info = [f"{row['name']} · {row['sku']}"]
        for field, label in (("source", "Ячейка" if inventory else "Откуда"), ("destination", "Куда"),
                             ("batch_number", "Партия"), ("expires_at", "Годен до"), ("note", "Примечание")):
            if row.get(field):
                info.append(f"{label}: {row[field]}")
        values = ([row.get("expected", "—"), row["quantity"], row.get("difference", "—")] if inventory
                  else [row["quantity"], row["price"], row["amount"]] if financial else [row["quantity"]])
        rows.append([paragraph(item) for item in [i, "\n".join(info), row["unit"], *values]])
        serials = row["serial_numbers"]
        for offset in range(0, len(serials), 8):
            rows.append(["", paragraph("С/н: " + ", ".join(serials[offset:offset+8]), 8), *([""] * (len(headings)-2))])
    widths = [30, 218, 40, 65, 75, 96] if len(headings) == 6 else [30, 340, 60, 94]
    table = Table(rows, colWidths=widths, repeatRows=1, splitInRow=1)
    table.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#E8EAF5")),
                               ("GRID", (0, 0), (-1, -1), 0.4, colors.lightgrey),
                               ("VALIGN", (0, 0), (-1, -1), "TOP")]))
    story.extend([Spacer(1, 14), table, Spacer(1, 12)])
    if not inventory and financial:
        story.append(paragraph(f"Итого: {doc['total']} ₽", 12))
    for entry in doc["history"]:
        story.append(paragraph(f"{entry['time'][:19]} UTC · {entry['actor']} · {entry['action']}", 8))
    story.extend([Spacer(1, 24), paragraph("Оформил _______________________          Принял _______________________")])
    pdf.build(story, onFirstPage=footer, onLaterPages=footer)
    return Response(stream.getvalue(), media_type="application/pdf",
                    headers={"Content-Disposition": f'inline; filename="document-{doc["id"]}.pdf"'})
