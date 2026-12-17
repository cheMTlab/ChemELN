# ruff: noqa: E501 - long XML literals of the Office files
"""abspace screenings inside the lab book (spec_screening.md): variants A, B, C… of one reaction,
their parameters, reagent cells and results, the best conditions written back to the products,
and the exports (Excel, Word, PDF; chart data as Excel).

Word and Excel are written by hand (zip of XML files); PDF with reportlab.
"""

from __future__ import annotations

import io
import re
import zipfile
from dataclasses import dataclass
from xml.sax.saxutils import escape

from django.db import transaction
from django.utils import timezone

from apps.chemistry.models import Compound
from apps.inventory.models import Container

from . import labbook
from .labbook import LabBookError
from .models import ComponentRole, Experiment, ScreeningVariant, row_order

_NUMBER = re.compile(r"-?\d+(?:[.,]\d+)?")
CELL_LIMITS = {
    "name": 300,
    "label": 100,
    "smiles": 2000,
    "internal_code": 100,
    "location_code": 200,
}
CELL_FIELDS = (
    "name",
    "label",
    "smiles",
    "compound_id",
    "container_id",
    "internal_code",
    "location_code",
    "molecular_weight",
    "density",
    "equivalents",
)


# --- letters and increments ---------------------------------------------------------------------


def increment_value(value: str | None, step: str | None) -> str | None:
    """The value of a parameter in the next variant: its first number plus the column's
    increment ("60 °C" + 5 → "65 °C"). Unchanged without an increment or a number."""
    if not value or not step:
        return value
    try:
        delta = float(step.replace(",", "."))
    except ValueError:
        return value
    match = _NUMBER.search(value)
    if not match:
        return value
    text = match.group(0).replace(",", ".")
    step_text = step.replace(",", ".")
    decimals = max(
        len(text.split(".")[1]) if "." in text else 0,
        len(step_text.split(".")[1]) if "." in step_text else 0,
    )
    new = round(float(text) + delta, decimals)
    formatted = f"{new:.{decimals}f}" if decimals else str(int(new))
    return value[: match.start()] + formatted + value[match.end() :]


def next_variant_letter(letters: list[str]) -> str:
    """A, B … Z, then AA, AB …: the letter after the highest one used."""
    if not letters:
        return "A"
    chars = list(max(letters, key=lambda x: (len(x), x)))
    i = len(chars) - 1
    while i >= 0:
        if chars[i] != "Z":
            chars[i] = chr(ord(chars[i]) + 1)
            return "".join(chars)
        chars[i] = "A"
        i -= 1
    return "A" + "".join(chars)


def sorted_variants(exp: Experiment) -> list[ScreeningVariant]:
    return sorted(exp.variants.all(), key=lambda v: (len(v.letter), v.letter))


# --- reagent cells ------------------------------------------------------------------------------


def cell_problems(cell: dict) -> set[str]:
    """The fields of a reagent cell outside the limits of abspace ReagentCell."""
    wrong = set()
    for key, value in cell.items():
        if key not in CELL_FIELDS:
            wrong.add(key)
        elif key in CELL_LIMITS:
            if value is not None and (not isinstance(value, str) or len(value) > CELL_LIMITS[key]):
                wrong.add(key)
        elif key in ("compound_id", "container_id"):
            if value is not None and not isinstance(value, str | int):
                wrong.add(key)
        elif value is not None:
            limits = {
                "molecular_weight": (0, 99_999_999, False),
                "density": (0, 100, False),
                "equivalents": (0, 100_000, True),
            }[key]
            low, high, inclusive = limits
            if isinstance(value, bool) or not isinstance(value, int | float):
                wrong.add(key)
            elif not ((value >= low if inclusive else value > low) and value <= high):
                wrong.add(key)
    return wrong


def stored_cell(cell: dict) -> dict | None:
    """A saved cell read back: invalid fields are left out (a density of 500 from an old import)."""
    if not isinstance(cell, dict):
        return None
    wrong = cell_problems(cell)
    clean = {k: v for k, v in cell.items() if k not in wrong}
    return clean if not cell_problems(clean) else None


def reagent_cell(cell: dict) -> dict:
    """A reagent of a variant as stored: from the inventory compound when there is one (name,
    code, MW, density), with the location of the chosen bottle."""
    data = {k: v for k, v in cell.items() if v is not None and k in CELL_FIELDS}
    if data.get("compound_id"):
        compound = Compound.objects.filter(pk=data["compound_id"]).first()
        if compound is None:
            raise LabBookError(400, f"Compound {data['compound_id']} is not in the inventory")
        from .scheme import internal_code

        data["compound_id"] = str(compound.id)
        data["name"] = data.get("name") or compound.name
        container = None
        data.pop("location_code", None)
        if data.get("container_id"):
            container = Container.objects.filter(pk=data["container_id"]).first()
            if container is None or container.compound_id != compound.id:
                raise LabBookError(400, "The bottle is not of that compound")
            data["container_id"] = str(container.id)
            if container.location_id:
                data["location_code"] = container.location.name
        code = internal_code(compound, container)
        if code:
            data["internal_code"] = code
        else:
            data.pop("internal_code", None)
        if compound.smiles:
            data["smiles"] = compound.smiles
        if compound.mw is not None and not cell_problems({"molecular_weight": compound.mw}):
            data["molecular_weight"] = compound.mw
        if (
            compound.density is not None
            and "density" not in data
            and not cell_problems({"density": compound.density})
        ):
            data["density"] = compound.density
    else:
        for k in ("compound_id", "container_id", "internal_code", "location_code"):
            data.pop(k, None)
    if data.get("name"):
        data["name"] = str(data["name"]).strip()[:300]
    if "label" in data:
        data["label"] = str(data["label"] or "").strip()[:100]
        if not data["label"]:
            data.pop("label")
    if wrong := cell_problems(data):
        raise LabBookError(
            400,
            f"{data.get('name') or 'The reagent'} cannot go in the cell: "
            f"{', '.join(sorted(wrong))} not valid",
        )
    return data


def _key(name) -> str:
    return " ".join(str(name).split())[:50]


# --- variants -----------------------------------------------------------------------------------


def editable_screening(user, pk) -> Experiment:
    exp = labbook.editable_experiment(user, pk)  # 404, 409 trashed / signed, 403
    if exp.kind != "screening":
        raise LabBookError(409, f"{exp.code} is an experiment, not a screening: it has no variants")
    return exp


def _touch(exp: Experiment) -> None:
    exp.updated_at = timezone.now()
    exp.save(update_fields=["updated_at"])


@transaction.atomic
def add_variant(user, pk) -> ScreeningVariant:
    """The next letter, with the parameters of the last variant (plus the increments) and its
    reagent cells."""
    exp = editable_screening(user, pk)
    existing = sorted_variants(exp)
    last = existing[-1] if existing else None
    steps = exp.screening_increments or {}
    parameters = {
        k: increment_value(v, steps.get(k))
        for k, v in ((last.parameters or {}) if last else {}).items()
    }
    variant = ScreeningVariant.objects.create(
        experiment=exp,
        letter=next_variant_letter([v.letter for v in existing]),
        parameters=parameters,
        reagents={k: dict(c) for k, c in (last.reagents or {}).items()} if last else {},
    )
    _touch(exp)
    return variant


def _variant(exp: Experiment, vid) -> ScreeningVariant:
    try:
        v = ScreeningVariant.objects.select_for_update().filter(pk=vid, experiment=exp).first()
    except Exception:  # noqa: BLE001 - a malformed id
        v = None
    if v is None:
        raise LabBookError(404, "Variant not found")
    return v


@transaction.atomic
def update_variant(user, pk, vid, data: dict) -> ScreeningVariant:
    """Only the fields sent change (abspace update_variant)."""
    exp = editable_screening(user, pk)
    variant = _variant(exp, vid)
    if data.get("parameters") is not None:
        merged = dict(variant.parameters or {})
        for name, value in data["parameters"].items():
            name = _key(name)
            value = ("" if value is None else str(value)).strip()[:200]
            if not name:
                continue
            if value:
                merged[name] = value
            else:
                merged.pop(name, None)
        variant.parameters = merged
    if "yield_percent" in data:
        y = data["yield_percent"]
        variant.yield_percent = None if y is None else round(float(y), 2)
    if "result" in data:
        variant.result = (data["result"] or "").strip()[:100]
    if data.get("reagents") is not None:
        cells = dict(variant.reagents or {})
        for name, cell in data["reagents"].items():
            name = _key(name)
            if not name:
                continue
            if cell is None or (
                not cell.get("compound_id") and not (cell.get("name") or "").strip()
            ):
                cells.pop(name, None)
            else:
                cells[name] = reagent_cell(cell)
        variant.reagents = cells
    if data.get("product_results") is not None:
        products = {str(c.id) for c in exp.components.all() if c.role == ComponentRole.PRODUCT}
        results = dict(variant.product_results or {})
        for key, value in data["product_results"].items():
            if key not in products:
                raise LabBookError(400, f"{key} is not a product of {exp.code}")
            if value is None or (
                value.get("yield_percent") is None and not (value.get("result") or "").strip()
            ):
                results.pop(key, None)
            else:
                results[key] = {
                    "yield_percent": value.get("yield_percent"),
                    "result": (value.get("result") or "").strip() or None,
                }
        variant.product_results = results
    if data.get("is_best") is not None:
        ScreeningVariant.objects.filter(experiment=exp).exclude(pk=variant.pk).update(is_best=False)
        variant.is_best = bool(data["is_best"])
    variant.save()
    if variant.is_best:
        best_results_to_products(exp, variant)
    _touch(exp)
    return variant


def best_results_to_products(exp: Experiment, variant: ScreeningVariant) -> None:
    """The results of the best conditions written in the product rows: the yield, and the result
    as an other result named like the result column; with several products each its own."""
    products = sorted(
        (c for c in exp.components.all() if c.role == ComponentRole.PRODUCT), key=row_order
    )
    label = (exp.screening_result_label or "").strip() or "Result"
    for index, product in enumerate(products):
        own = (variant.product_results or {}).get(str(product.id))
        if own:
            yield_value, result = own.get("yield_percent"), own.get("result")
        elif index == 0:
            yield_value, result = variant.yield_percent, variant.result
        else:
            continue
        product.yield_percent = float(yield_value) if yield_value is not None else None
        outcomes = [
            o for o in (product.outcomes or []) if isinstance(o, dict) and o.get("label") != label
        ]
        if result:
            outcomes.append({"label": label[:20], "value": str(result)[:40]})
        product.outcomes = outcomes[:12]
        product.save(update_fields=["yield_percent", "outcomes", "updated_at"])


@transaction.atomic
def delete_variant(user, pk, vid) -> None:
    exp = editable_screening(user, pk)
    _variant(exp, vid).delete()
    _touch(exp)


def screening_for_export(user, pk) -> Experiment:
    exp = labbook.visible_experiment(user, pk)
    if exp.kind != "screening":
        raise LabBookError(409, f"{exp.code} is not a screening")
    return exp


# --- exports ------------------------------------------------------------------------------------

FORMATS = {
    "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "pdf": "application/pdf",
}
STATUS_LABELS = {
    "draft": "Draft",
    "in_progress": "In progress",
    "completed": "Completed",
    "discarded": "Discarded",
}
_XML_ILLEGAL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f]")


def _num(value, unit: str | None = None) -> str:
    if value is None:
        return ""
    text = value if isinstance(value, str) else f"{float(value):f}".rstrip("0").rstrip(".")
    return f"{text} {unit}" if unit else text


def limiting_mmol_of(components) -> float | None:
    for c in components:
        if c.is_limiting and c.role != ComponentRole.PRODUCT:
            if c.mmol is not None:
                return float(c.mmol)
            if c.mass_mg is not None and c.mw:
                return float(c.mass_mg) / float(c.mw)
    return None


def reagent_text(cell: dict | None, limiting_mmol: float | None) -> str:
    """ "K2CO3 (C08-123) · 2 eq · 1 mmol · 138.2 mg"."""
    if not cell:
        return ""
    parts = [cell.get("name") or ""]
    if cell.get("internal_code"):
        parts[0] += f" ({cell['internal_code']})"
    eq = cell.get("equivalents")
    if eq is not None:
        parts.append(f"{_num(round(eq, 4))} eq")
        if limiting_mmol:
            mmol = limiting_mmol * eq
            parts.append(f"{_num(round(mmol, 4))} mmol")
            if cell.get("molecular_weight"):
                mass = mmol * cell["molecular_weight"]
                parts.append(f"{_num(round(mass, 2))} mg")
                if cell.get("density"):
                    parts.append(f"{_num(round(mass / cell['density'], 1))} µL")
    return " · ".join(p for p in parts if p)


@dataclass
class ScreeningData:
    title: str
    info: list[tuple[str, str]]
    reaction_header: list[str]
    reaction_rows: list[list[str]]
    variants_header: list[str]
    variants_rows: list[list[str]]


def collect(exp: Experiment) -> ScreeningData:
    from .rows import MASS_TO_MG, VOLUME_TO_ML, shown_amount

    info = [
        ("Lab book", exp.notebook.prefix if exp.notebook_id else ""),
        ("Status", STATUS_LABELS.get(exp.status, exp.status)),
        ("Project", exp.project.name if exp.project_id else ""),
        ("Author", exp.owner.display_name if exp.owner_id else ""),
        ("Started on", exp.started_on.isoformat() if exp.started_on else ""),
        ("Signed by", exp.signed_by.display_name if exp.signed_by_id else ""),
        ("Exported on", labbook.today().isoformat()),
    ]
    header = ["Role", "Name", "MW (g/mol)", "Equiv", "mmol", "Mass", "Volume", "Purity / Conc."]
    roles = {"reactant": "Reactant", "catalyst": "Catalyst", "product": "Product"}
    comps = sorted(exp.components.all(), key=lambda c: (c.role == "product", *row_order(c)))
    reaction_rows = [
        [
            roles.get(c.role, c.role),
            c.name or "",
            _num(c.mw),
            _num(c.equivalents),
            _num(c.mmol),
            _num(shown_amount(c.mass_mg, c.mass_unit, MASS_TO_MG), c.mass_unit),
            _num(shown_amount(c.volume_ml, c.volume_unit, VOLUME_TO_ML), c.volume_unit),
            c.purity_or_concentration or "",
        ]
        for c in comps
    ]
    columns = list(exp.screening_columns or [])
    reagent_columns = [
        c.get("name")
        for c in (exp.screening_reagents or [])
        if isinstance(c, dict) and c.get("name")
    ]
    result_label = exp.screening_result_label or "Result"
    products = [c for c in comps if c.role == "product"]
    limiting = limiting_mmol_of(comps)
    if len(products) > 1:
        outcome_header = [
            h
            for i, p in enumerate(products, 1)
            for h in (f"Yield P{i} {p.name} (%)", f"{result_label} P{i}")
        ]
    else:
        outcome_header = ["Yield (%)", result_label]

    def outcome(v):
        if len(products) > 1:
            out = []
            for p in products:
                r = (v.product_results or {}).get(str(p.id)) or {}
                out += [_num(r.get("yield_percent")), r.get("result") or ""]
            return out
        return [_num(v.yield_percent), v.result or ""]

    rows = [
        [
            f"{exp.code}{v.letter}",
            *[str((v.parameters or {}).get(col, "")) for col in columns],
            *[
                reagent_text(stored_cell((v.reagents or {}).get(col)), limiting)
                for col in reagent_columns
            ],
            *outcome(v),
        ]
        for v in sorted_variants(exp)
    ]
    return ScreeningData(
        title=f"{exp.code}  {exp.title or ''}".strip(),
        info=[(k, v) for k, v in info if v],
        reaction_header=header,
        reaction_rows=reaction_rows,
        variants_header=["Code", *columns, *reagent_columns, *outcome_header],
        variants_rows=rows,
    )


# Excel: a minimal SpreadsheetML package; every text is an inline string (never a formula)
_STYLES = (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
    '<fonts count="4"><font><sz val="11"/><name val="Calibri"/></font>'
    '<font><b/><sz val="11"/><name val="Calibri"/></font>'
    '<font><b/><sz val="14"/><name val="Calibri"/></font>'
    '<font><b/><sz val="12"/><name val="Calibri"/></font></fonts>'
    '<fills count="3"><fill><patternFill patternType="none"/></fill>'
    '<fill><patternFill patternType="gray125"/></fill>'
    '<fill><patternFill patternType="solid"><fgColor rgb="FFEEF2F6"/></patternFill></fill></fills>'
    '<borders count="1"><border/></borders>'
    '<cellStyleXfs count="1"><xf/></cellStyleXfs>'
    '<cellXfs count="5"><xf fontId="0"/><xf fontId="1" applyFont="1"/>'
    '<xf fontId="2" applyFont="1"/><xf fontId="3" applyFont="1"/>'
    '<xf fontId="1" fillId="2" applyFont="1" applyFill="1"/></cellXfs>'
    "</styleSheet>"
)
NORMAL, BOLD, TITLE, HEADING, HEADER = range(5)


def _col(n: int) -> str:
    out = ""
    n += 1
    while n:
        n, r = divmod(n - 1, 26)
        out = chr(65 + r) + out
    return out


def _clean(value) -> str:
    return _XML_ILLEGAL.sub("", "" if value is None else str(value))[:32767]


def _sheet_xml(rows: list[tuple[int, list]]) -> str:
    """rows: (style, values); a number is written as a number, anything else as text."""
    widths: dict[int, int] = {}
    body = []
    for r, (style, values) in enumerate(rows, start=1):
        cells = []
        for c, value in enumerate(values):
            ref = f"{_col(c)}{r}"
            if r > 1:
                widths[c] = max(widths.get(c, 0), len(_clean(value)))
            if isinstance(value, int | float) and not isinstance(value, bool):
                cells.append(f'<c r="{ref}" s="{style}"><v>{value}</v></c>')
            else:
                text = escape(_clean(value))
                cells.append(
                    f'<c r="{ref}" s="{style}" t="inlineStr"><is><t xml:space="preserve">'
                    f"{text}</t></is></c>"
                )
        body.append(f'<row r="{r}">{"".join(cells)}</row>')
    cols = "".join(
        f'<col min="{c + 1}" max="{c + 1}" width="{min(max(w + 2, 10), 45)}" customWidth="1"/>'
        for c, w in sorted(widths.items())
    )
    return (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        + (f"<cols>{cols}</cols>" if cols else "")
        + f"<sheetData>{''.join(body)}</sheetData></worksheet>"
    )


def _xlsx(sheets: list[tuple[str, list[tuple[int, list]]]]) -> bytes:
    out = io.BytesIO()
    names = [escape(n) for n, _ in sheets]
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr(
            "[Content_Types].xml",
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
            '<Default Extension="xml" ContentType="application/xml"/>'
            '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
            '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
            + "".join(
                f'<Override PartName="/xl/worksheets/sheet{i}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
                for i in range(1, len(sheets) + 1)
            )
            + "</Types>",
        )
        z.writestr(
            "_rels/.rels",
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
            "</Relationships>",
        )
        z.writestr(
            "xl/workbook.xml",
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
            'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>'
            + "".join(
                f'<sheet name="{n}" sheetId="{i}" r:id="rId{i}"/>' for i, n in enumerate(names, 1)
            )
            + "</sheets></workbook>",
        )
        z.writestr(
            "xl/_rels/workbook.xml.rels",
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            + "".join(
                f'<Relationship Id="rId{i}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet{i}.xml"/>'
                for i in range(1, len(sheets) + 1)
            )
            + f'<Relationship Id="rId{len(sheets) + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
            "</Relationships>",
        )
        z.writestr("xl/styles.xml", _STYLES)
        for i, (_, rows) in enumerate(sheets, 1):
            z.writestr(f"xl/worksheets/sheet{i}.xml", _sheet_xml(rows))
    return out.getvalue()


def _screening_rows(data: ScreeningData) -> list[tuple[int, list]]:
    rows: list[tuple[int, list]] = [(TITLE, [data.title])]
    rows += [(NORMAL, [k, v]) for k, v in data.info]
    rows.append((NORMAL, []))
    for title, header, body in (
        ("Reaction", data.reaction_header, data.reaction_rows),
        ("Variants", data.variants_header, data.variants_rows),
    ):
        rows += [(HEADING, [title]), (HEADER, header), *[(NORMAL, r) for r in body], (NORMAL, [])]
    return rows


def build_xlsx(data: ScreeningData) -> bytes:
    return _xlsx([("Screening", _screening_rows(data))])


def build_pdf(data: ScreeningData) -> bytes:
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4, landscape
    from reportlab.lib.styles import getSampleStyleSheet
    from reportlab.lib.units import cm
    from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

    styles = getSampleStyleSheet()
    small = styles["BodyText"].clone("small", fontSize=8, leading=10)
    page = landscape(A4)
    width = page[0] - 3 * cm
    story = [Paragraph(escape(data.title), styles["Title"])]
    if data.info:
        story += [
            Paragraph(" · ".join(f"<b>{escape(k)}</b> {escape(v)}" for k, v in data.info), small),
            Spacer(1, 0.3 * cm),
        ]

    def table(title, header, rows):
        if not rows:
            return []
        cells = [[Paragraph(f"<b>{escape(h)}</b>", small) for h in header]] + [
            [Paragraph(escape(_clean(v)), small) for v in row] for row in rows
        ]
        t = Table(cells, colWidths=[width / len(header)] * len(header), repeatRows=1)
        t.setStyle(
            TableStyle(
                [
                    ("GRID", (0, 0), (-1, -1), 0.25, colors.grey),
                    ("BACKGROUND", (0, 0), (-1, 0), colors.whitesmoke),
                    ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ]
            )
        )
        return [Paragraph(escape(title), styles["Heading3"]), t, Spacer(1, 0.4 * cm)]

    story += table("Reaction", data.reaction_header, data.reaction_rows)
    story += table("Variants", data.variants_header, data.variants_rows)
    out = io.BytesIO()
    SimpleDocTemplate(
        out,
        pagesize=page,
        title=data.title,
        leftMargin=1.5 * cm,
        rightMargin=1.5 * cm,
        topMargin=1.5 * cm,
        bottomMargin=1.5 * cm,
    ).build(story)
    return out.getvalue()


_W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'


def _p(text: str, bold: bool = False, size: int | None = None) -> str:
    props = ("<w:b/>" if bold else "") + (f'<w:sz w:val="{size}"/>' if size else "")
    run_props = f"<w:rPr>{props}</w:rPr>" if props else ""
    return (
        f'<w:p><w:r>{run_props}<w:t xml:space="preserve">'
        f"{escape(_XML_ILLEGAL.sub('', text))}</w:t></w:r></w:p>"
    )


def _table(header: list[str], rows: list[list[str]]) -> str:
    def cell(text, bold=False):
        shade = '<w:shd w:val="clear" w:color="auto" w:fill="EEF2F6"/>' if bold else ""
        return f"<w:tc><w:tcPr>{shade}</w:tcPr>{_p(str(text), bold=bold, size=18)}</w:tc>"

    borders = "".join(
        f'<w:{side} w:val="single" w:sz="4" w:space="0" w:color="999999"/>'
        for side in ("top", "left", "bottom", "right", "insideH", "insideV")
    )
    head = "<w:tr>" + "".join(cell(h, True) for h in header) + "</w:tr>"
    body = "".join("<w:tr>" + "".join(cell(v) for v in row) + "</w:tr>" for row in rows)
    return (
        f'<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:tblBorders>{borders}'
        f"</w:tblBorders></w:tblPr>{head}{body}</w:tbl>"
    )


def build_docx(data: ScreeningData) -> bytes:
    parts = [_p(data.title, bold=True, size=32)]
    if data.info:
        parts.append(_p(" · ".join(f"{k}: {v}" for k, v in data.info), size=18))
    for title, header, rows in (
        ("Reaction", data.reaction_header, data.reaction_rows),
        ("Variants", data.variants_header, data.variants_rows),
    ):
        if rows:
            parts += [_p(title, bold=True, size=24), _table(header, rows), _p("")]
    section = (
        '<w:sectPr><w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/>'
        '<w:pgMar w:top="850" w:right="850" w:bottom="850" w:left="850" w:header="0" '
        'w:footer="0" w:gutter="0"/></w:sectPr>'
    )
    document = (
        f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document {_W}><w:body>'
        + "".join(parts)
        + section
        + "</w:body></w:document>"
    )
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr(
            "[Content_Types].xml",
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
            '<Default Extension="xml" ContentType="application/xml"/>'
            '<Override PartName="/word/document.xml" '
            'ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
            "</Types>",
        )
        z.writestr(
            "_rels/.rels",
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/'
            'relationships/officeDocument" Target="word/document.xml"/></Relationships>',
        )
        z.writestr("word/document.xml", document)
    return out.getvalue()


BUILDERS = {"xlsx": build_xlsx, "docx": build_docx, "pdf": build_pdf}


def build(exp: Experiment, fmt: str) -> bytes:
    return BUILDERS[fmt](collect(exp))


def build_chart_xlsx(exp: Experiment, spec: dict) -> bytes:
    """Sheet "Chart": the chart's data (x then one column per series; numeric x sorted), and
    sheet "Screening" with the reaction and the variants. No native chart object."""
    x = spec.get("x") or []
    series = spec.get("series") or []
    numeric = spec.get("kind") != "bar" and x and all(_as_float(v) is not None for v in x)
    rows = [
        [
            v,
            *[
                (s.get("values") or [])[i] if i < len(s.get("values") or []) else None
                for s in series
            ],
        ]
        for i, v in enumerate(x)
    ]
    if numeric:
        rows = sorted(([_as_float(r[0]), *r[1:]] for r in rows), key=lambda r: r[0])
    chart = [(BOLD, [spec.get("x_label") or "", *[s.get("label") or "" for s in series]])]
    chart += [(NORMAL, ["" if v is None else v for v in r]) for r in rows]
    if spec.get("title"):
        chart.insert(0, (HEADING, [spec["title"]]))
    return _xlsx([("Chart", chart), ("Screening", _screening_rows(collect(exp)))])


def _as_float(v) -> float | None:
    if isinstance(v, int | float) and not isinstance(v, bool):
        return float(v)
    try:
        return float(str(v).replace(",", "."))
    except (TypeError, ValueError):
        return None
