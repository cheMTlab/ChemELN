"""Experiments as a PDF file (always the full record), for archiving or sending.

One experiment per page group: header, scheme per step, conditions, reagent table, procedure
and the other texts, products with yields and characterisation, literature, files (with
their SHA-256), comments and addenda, signatures with their hashes.
"""

from __future__ import annotations

import io
from functools import lru_cache
from pathlib import Path
from xml.sax.saxutils import escape

from django.utils import timezone
from reportlab.lib import colors
from reportlab.lib.enums import TA_LEFT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.platypus import (
    Image,
    KeepTogether,
    PageBreak,
    Paragraph,
    SimpleDocTemplate,
    Spacer,
    Table,
    TableStyle,
)

from .models import ComponentRole, Experiment

GREY = colors.HexColor("#6e6e73")
LINE = colors.HexColor("#d2d2d7")
STATUS = {
    "planned": "Planned",
    "in_progress": "In progress",
    "completed": "Completed",
    "failed": "Failed",
}
ROLE = {
    ComponentRole.REACTANT: "Starting material",
    ComponentRole.REAGENT: "Reagent",
    ComponentRole.CATALYST: "Catalyst",
    ComponentRole.SOLVENT: "Solvent",
    ComponentRole.PRODUCT: "Product",
}


@lru_cache(maxsize=1)
def _fonts() -> tuple[str, str]:
    """A font that has Greek, super/subscripts and degree signs (FreeSans, shipped with
    RDKit), with a bold face for headings. Falls back to Helvetica."""
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.ttfonts import TTFont

    try:
        import rdkit
        import reportlab

        regular = Path(rdkit.__file__).parent / "Chem" / "Draw" / "FreeSans.ttf"
        bold = Path(reportlab.__file__).parent / "fonts" / "VeraBd.ttf"
        pdfmetrics.registerFont(TTFont("CT", str(regular)))
        pdfmetrics.registerFont(TTFont("CT-Bold", str(bold)))
        pdfmetrics.registerFontFamily("CT", normal="CT", bold="CT-Bold", italic="CT")
        return "CT", "CT-Bold"
    except Exception:  # noqa: BLE001 - any missing file: plain Helvetica
        return "Helvetica", "Helvetica-Bold"


def _styles():
    reg, bold = _fonts()
    base = ParagraphStyle("base", fontName=reg, fontSize=9.5, leading=12.5, alignment=TA_LEFT)
    return {
        "body": base,
        "small": ParagraphStyle("small", parent=base, fontSize=8, leading=10, textColor=GREY),
        "cell": ParagraphStyle("cell", parent=base, fontSize=8.5, leading=10.5),
        "title": ParagraphStyle("title", parent=base, fontName=bold, fontSize=16, leading=20),
        "h2": ParagraphStyle(
            "h2", parent=base, fontName=bold, fontSize=11, leading=14, spaceBefore=8, spaceAfter=3
        ),
        "book": ParagraphStyle("book", parent=base, fontName=bold, fontSize=22, leading=28),
    }


def _p(text, style) -> Paragraph:
    """Plain text (never markup from the record) with line breaks kept."""
    return Paragraph(escape(str(text or "")).replace("\n", "<br/>"), style)


def _num(x, nd=3) -> str:
    if x is None:
        return ""
    return f"{x:.{nd}g}" if abs(x) < 10**nd else f"{x:.0f}"


def _amount(c) -> str:
    parts = []
    if c.mass_mg:
        parts.append(f"{_num(c.mass_mg)} mg")
    if c.volume_ml:
        parts.append(f"{_num(c.volume_ml)} mL")
    return ", ".join(parts)


def _scheme(smiles: str, width_mm: float = 170):
    """The step's reaction drawn by RDKit, or None when it cannot be drawn here."""
    if not smiles or ">" not in smiles:
        return None
    try:
        from rdkit.Chem import AllChem
        from rdkit.Chem.Draw import rdMolDraw2D

        rxn = AllChem.ReactionFromSmarts(smiles, useSmiles=True)
        n = rxn.GetNumReactantTemplates() + rxn.GetNumProductTemplates()
        w, h = max(600, 260 * n), 260
        d = rdMolDraw2D.MolDraw2DCairo(w, h)
        d.drawOptions().clearBackground = True
        d.DrawReaction(rxn)
        d.FinishDrawing()
        img = Image(io.BytesIO(d.GetDrawingText()))
        scale = min(width_mm * mm / w, 45 * mm / h)
        img.drawWidth, img.drawHeight = w * scale, h * scale
        img.hAlign = "LEFT"
        return img
    except Exception:  # noqa: BLE001 - drawing is a nicety; the table has the data
        return None


def _table(rows, widths, header=True):
    reg, bold = _fonts()
    t = Table(rows, colWidths=widths, repeatRows=1 if header else 0, hAlign="LEFT")
    style = [
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LINEBELOW", (0, 0), (-1, -1), 0.3, LINE),
        ("TOPPADDING", (0, 0), (-1, -1), 2),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 2),
        ("LEFTPADDING", (0, 0), (-1, -1), 3),
        ("RIGHTPADDING", (0, 0), (-1, -1), 3),
    ]
    if header:
        style += [("FONTNAME", (0, 0), (-1, 0), bold), ("TEXTCOLOR", (0, 0), (-1, 0), GREY)]
    t.setStyle(TableStyle(style))
    return t


def _step(exp: Experiment, n: int) -> dict:
    if n == 1:
        return {
            "title": "",
            "reaction_smiles": exp.reaction_smiles,
            "temperature": exp.temperature,
            "duration": exp.duration,
            "atmosphere": exp.atmosphere,
            "solvent": exp.solvent,
            "procedure": exp.procedure,
        }
    return (exp.steps or [])[n - 2] if n - 2 < len(exp.steps or []) else {}


def experiment_story(exp: Experiment, st) -> list:
    """Flowables for one experiment, the full record."""
    out = []
    head = f"{exp.code} · {exp.title or 'Untitled experiment'}"
    out.append(_p(head, st["title"]))
    status = "Signed" if exp.signed_at else STATUS.get(exp.status, exp.status)
    if exp.witnessed_at:
        status = "Signed and witnessed"
    meta = [
        f"Status: {status}",
        f"Author: {exp.owner.display_name}",
        f"Group: {exp.group.name}",
    ]
    if exp.project_id:
        meta.append(f"Project: {exp.project.name}")
    if exp.notebook_id:
        meta.append(f"Lab book: {exp.notebook.title}")
    meta.append(f"Created {timezone.localtime(exp.created_at):%Y-%m-%d}")
    if exp.started_on:
        meta.append(f"started {exp.started_on}")
    if exp.completed_on:
        meta.append(f"completed {exp.completed_on}")
    if exp.reaction_type:
        meta.append(f"Reaction type: {exp.reaction_type}")
    if exp.rating:
        meta.append(f"Outcome: {'★' * exp.rating}{'☆' * (5 - exp.rating)}")
    if exp.parent_id:
        meta.append(f"Cloned from {exp.parent.code}")
    out += [_p(" · ".join(meta), st["small"]), Spacer(1, 4)]
    if exp.aim:
        out += [_p("Aim", st["h2"]), _p(exp.aim, st["body"])]

    comps = list(exp.components.select_related("container").order_by("step", "position"))
    n_steps = 1 + len(exp.steps or [])
    for n in range(1, n_steps + 1):
        d = _step(exp, n)
        title = (
            "Reaction"
            if n_steps == 1
            else f"Step {n}" + (f": {d['title']}" if d.get("title") else "")
        )
        out.append(_p(title, st["h2"]))
        if img := _scheme(d.get("reaction_smiles", "")):
            out.append(img)
        cond = [
            f"{k}: {d[f]}"
            for k, f in (
                ("Solvent", "solvent"),
                ("Temperature", "temperature"),
                ("Time", "duration"),
                ("Atmosphere", "atmosphere"),
            )
            if d.get(f)
        ]
        if cond:
            out.append(_p(" · ".join(cond), st["body"]))
        rows = [c for c in comps if c.step == n and c.role != ComponentRole.PRODUCT]
        if rows:
            data = [["", "Compound", "MW", "equiv", "mmol", "Amount", "Used", "Bottle"]]
            for c in rows:
                used = ", ".join(
                    x
                    for x in (
                        f"{_num(c.used_mass_mg)} mg" if c.used_mass_mg else "",
                        f"{_num(c.used_volume_ml)} mL" if c.used_volume_ml else "",
                        c.addition,
                    )
                    if x
                )
                name = c.name + (" (limiting)" if c.is_limiting else "")
                if c.molarity:
                    name += f", {_num(c.molarity)} M"
                data.append(
                    [
                        _p(ROLE.get(c.role, c.role), st["cell"]),
                        _p(name, st["cell"]),
                        _num(c.mw, 5),
                        "" if c.role == ComponentRole.SOLVENT else _num(c.equivalents),
                        _num(c.mmol),
                        _amount(c),
                        _p(used, st["cell"]),
                        _p(c.container.barcode if c.container else "", st["cell"]),
                    ]
                )
            w = [22, 46, 14, 12, 14, 22, 26, 22]
            out.append(_table(data, [x * mm for x in w]))
        if d.get("procedure"):
            out += [_p("Procedure", st["h2"]), _p(d["procedure"], st["body"])]

    for label, text in (
        ("Observations", exp.observations),
        ("Work-up", exp.workup),
        ("Conclusion", exp.conclusion),
    ):
        if text:
            out += [_p(label, st["h2"]), _p(text, st["body"])]

    products = [c for c in comps if c.role == ComponentRole.PRODUCT]
    if products:
        out.append(_p("Products", st["h2"]))
        data = [["Product", "Theoretical", "Isolated", "Purity", "Yield", "In inventory"]]
        for c in products:
            data.append(
                [
                    _p(c.name + (f" (step {c.step})" if n_steps > 1 else ""), st["cell"]),
                    f"{_num(c.mass_mg)} mg" if c.mass_mg else "",
                    f"{_num(c.actual_mass_mg)} mg" if c.actual_mass_mg else "",
                    f"{_num(c.product_purity)} %" if c.product_purity else "",
                    f"{c.yield_percent:.0f} %" if c.yield_percent is not None else "",
                    c.registered_container.barcode if c.registered_container_id else "",
                ]
            )
        out.append(_table(data, [x * mm for x in (66, 22, 22, 16, 14, 38)]))
        for c in products:
            ch = {k: v for k, v in (c.characterization or {}).items() if v}
            if ch:
                rows = [
                    [_p(k.replace("_", " "), st["cell"]), _p(v, st["cell"])] for k, v in ch.items()
                ]
                out.append(
                    KeepTogether(
                        [
                            _p(f"Characterisation: {c.name}", st["body"]),
                            _table(rows, [40 * mm, 138 * mm], header=False),
                        ]
                    )
                )

    if exp.literature:
        out.append(_p("Literature", st["h2"]))
        for ref in exp.literature:
            line = " · ".join(
                x for x in (ref.get("citation"), ref.get("doi"), ref.get("note")) if x
            )
            out.append(_p(line, st["body"]))

    atts = list(exp.attachments.all())
    if atts:
        out.append(_p("Files", st["h2"]))
        data = [["File", "Kind", "SHA-256"]] + [
            [_p(a.name, st["cell"]), a.kind, _p(a.sha256 or a.link, st["small"])] for a in atts
        ]
        out.append(_table(data, [70 * mm, 22 * mm, 86 * mm]))

    notes = list(exp.comments.select_related("author"))
    if notes:
        out.append(_p("Comments and addenda", st["h2"]))
        for c in notes:
            tag = "Addendum" if c.is_addendum else "Comment"
            when = f"{timezone.localtime(c.created_at):%Y-%m-%d %H:%M}"
            out.append(_p(f"{tag} by {c.author.display_name}, {when}: {c.text}", st["body"]))

    sigs = list(exp.signatures.select_related("user").order_by("seq"))
    out.append(_p("Signatures", st["h2"]))
    if sigs:
        for s in sigs:
            when = f"{timezone.localtime(s.created_at):%Y-%m-%d %H:%M}"
            what = "Signed" if s.kind == "sign" else "Witnessed"
            out.append(_p(f"{what} by {s.user.display_name}, {when}. {s.meaning}", st["body"]))
            out.append(_p(f"Content hash {s.content_hash} · ledger hash {s.hash}", st["small"]))
    else:
        out.append(_p("Not signed yet.", st["body"]))
    return out


def build(experiments, title: str = "", books=None) -> bytes:
    """A PDF of these experiments (in the order given). With `books`, a cover page per lab
    book precedes its entries: books is a list of (notebook, [experiments])."""
    st = _styles()
    reg, _ = _fonts()
    buf = io.BytesIO()
    printed = timezone.localtime()

    def footer(canvas, doc):
        canvas.saveState()
        canvas.setFont(reg, 7.5)
        canvas.setFillColor(GREY)
        canvas.drawString(18 * mm, 10 * mm, f"{title or 'CheMTlab lab notebook'}")
        canvas.drawRightString(
            A4[0] - 18 * mm, 10 * mm, f"Printed {printed:%Y-%m-%d %H:%M} · page {doc.page}"
        )
        canvas.restoreState()

    doc = SimpleDocTemplate(
        buf,
        pagesize=A4,
        leftMargin=16 * mm,
        rightMargin=16 * mm,
        topMargin=15 * mm,
        bottomMargin=17 * mm,
        title=title or "Experiments",
        author="CheMTlab",
    )
    story: list = []
    groups = books if books is not None else [(None, list(experiments))]
    for nb, exps in groups:
        if nb is not None:
            if story:
                story.append(PageBreak())
            story += [
                _p(nb.title, st["book"]),
                Spacer(1, 6),
                _p(
                    f"Lab book {nb.prefix} · {nb.owner.display_name} · {nb.group.name}"
                    + ("" if nb.is_active else " · archived"),
                    st["body"],
                ),
                _p(f"{len(exps)} entries", st["small"]),
            ]
            if nb.description:
                story += [Spacer(1, 6), _p(nb.description, st["body"])]
        for exp in exps:
            if story:
                story.append(PageBreak())
            story += experiment_story(exp, st)
    if not story:
        story.append(_p("No experiments.", st["body"]))
    doc.build(story, onFirstPage=footer, onLaterPages=footer)
    return buf.getvalue()
