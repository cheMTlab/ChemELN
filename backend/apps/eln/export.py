"""Excel export of experiments (abspace eln/export.py, sheet "Experiments").

Written by hand (a minimal SpreadsheetML package with inline strings): no extra dependency.
Formula-looking cells stay text, control characters become spaces, a cell holds at most 32767
characters, dates are written as text "D MMM YYYY", the sheet is frozen at B2 with a filter.
"""

from __future__ import annotations

import io
import re
import zipfile
from xml.sax.saxutils import escape

from .labbook import best_yield
from .models import ComponentRole, ExperimentOutcome, ExperimentStatus
from .rich_text import html_to_text

HEADERS = [
    "Code",
    "Lab book",
    "Title",
    "Status",
    "Outcome",
    "Final",
    "Project",
    "Type",
    "Author",
    "Started on",
    "Signed by",
    "Signed on",
    "Countersigned by",
    "Countersigned on",
    "Reactants",
    "Products",
    "Yield (%)",
    "Reaction SMILES",
    "Note",
    "Procedure",
    "Notes",
    "Reference",
]
_MONTHS = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")
_CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f]")


def _date(d) -> str:
    if not d:
        return ""
    if hasattr(d, "date"):
        from django.utils import timezone

        d = timezone.localtime(d).date() if timezone.is_aware(d) else d.date()
    return f"{d.day} {_MONTHS[d.month - 1]} {d.year}"


def _text(v) -> str:
    return "" if v is None else str(v)


def _rich(v) -> str:
    return html_to_text(v) or "" if v and "<" in v else (v or "")


def _project(exp) -> str:
    if exp.project_id:
        return exp.project.name
    return "Exploratory" if exp.exploratory else ""


def row(exp) -> list:
    comps = list(exp.components.all())
    y = best_yield(comps)
    return [
        exp.code,
        exp.notebook.prefix if exp.notebook_id else "",
        exp.title,
        ExperimentStatus(exp.status).label if exp.status in ExperimentStatus.values else exp.status,
        ExperimentOutcome(exp.outcome).label if exp.outcome else "",
        "yes" if exp.is_final else "",
        _project(exp),
        exp.reaction_type,
        exp.owner.display_name,
        _date(exp.started_on),
        exp.signed_by.display_name if exp.signed_by_id else "",
        _date(exp.signed_at),
        exp.witnessed_by.display_name if exp.witnessed_by_id else "",
        _date(exp.witnessed_at),
        "; ".join(c.name for c in comps if c.role != ComponentRole.PRODUCT and c.name),
        "; ".join(c.name for c in comps if c.role == ComponentRole.PRODUCT and c.name),
        y,
        exp.reaction_smiles,
        exp.short_note,
        _rich(exp.procedure),
        _rich(exp.observations),
        _rich(exp.reference),
    ]


def _col(n: int) -> str:
    s = ""
    n += 1
    while n:
        n, r = divmod(n - 1, 26)
        s = chr(65 + r) + s
    return s


def _cell(ref: str, value) -> str:
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return f'<c r="{ref}"><v>{value}</v></c>'
    text = _CONTROL.sub(" ", _text(value))[:32767]
    if not text:
        return ""
    # inline strings are never evaluated as formulas: "=1+1" stays text
    return f'<c r="{ref}" t="inlineStr"><is><t xml:space="preserve">{escape(text)}</t></is></c>'


def build_xlsx(headers: list[str], rows: list[list], sheet: str = "Experiments") -> bytes:
    lines = []
    for r, values in enumerate([headers, *rows], start=1):
        cells = "".join(_cell(f"{_col(c)}{r}", v) for c, v in enumerate(values))
        lines.append(f'<row r="{r}">{cells}</row>')
    last = f"{_col(len(headers) - 1)}{len(rows) + 1}"
    sheet_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        '<sheetViews><sheetView workbookViewId="0">'
        '<pane xSplit="1" ySplit="1" topLeftCell="B2" activePane="bottomRight" state="frozen"/>'
        "</sheetView></sheetViews>"
        f"<sheetData>{''.join(lines)}</sheetData>"
        f'<autoFilter ref="A1:{last}"/>'
        "</worksheet>"
    )
    files = {
        "[Content_Types].xml": (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
            '<Default Extension="rels" '
            'ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
            '<Default Extension="xml" ContentType="application/xml"/>'
            '<Override PartName="/xl/workbook.xml" ContentType="application/'
            'vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
            '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/'
            'vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
            "</Types>"
        ),
        "_rels/.rels": (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/'
            'relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'
        ),
        "xl/workbook.xml": (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
            'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
            f'<sheets><sheet name="{escape(sheet)}" sheetId="1" r:id="rId1"/></sheets>'
            "<definedNames>"
            f'<definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">'
            f"'{escape(sheet)}'!$A$1:${_col(len(headers) - 1)}${len(rows) + 1}</definedName>"
            "</definedNames></workbook>"
        ),
        "xl/_rels/workbook.xml.rels": (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/'
            'relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>'
        ),
        "xl/worksheets/sheet1.xml": sheet_xml,
    }
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for name, content in files.items():
            z.writestr(name, content)
    return buf.getvalue()


def experiments_xlsx(experiments) -> bytes:
    return build_xlsx(HEADERS, [row(e) for e in experiments])
