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

from .models import (
    FINISHED_STATUSES,
    ComponentRole,
    Experiment,
    ExperimentKind,
    ExperimentOutcome,
    ExperimentStatus,
)
from .rich_text import html_to_text

GREY = colors.HexColor("#6e6e73")
LINE = colors.HexColor("#d2d2d7")
STATUS = dict(ExperimentStatus.choices)
OUTCOME = dict(ExperimentOutcome.choices)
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


def _rich(value) -> str:
    """Procedure, Notes and Reference are sanitised rich text: printed as plain lines."""
    return html_to_text(value) or ""


def _status(exp: Experiment) -> str:
    if exp.witnessed_at:
        return "Signed and countersigned"
    status = STATUS.get(exp.status, exp.status)
    if exp.outcome:
        status += f" ({OUTCOME.get(exp.outcome, exp.outcome).lower()})"
    return f"Signed · {status}" if exp.signed_at else status


def _steps(comps, solvents, conditions) -> list[int]:
    return sorted({r.step or 1 for r in [*comps, *solvents, *conditions]} or {1})


def _dec(x) -> str:
    return "" if x is None else _num(float(x))


def experiment_story(exp: Experiment, st) -> list:
    """Flowables for one experiment, the full record."""
    out = []
    head = f"{exp.code} · {exp.title or 'Untitled experiment'}"
    out.append(_p(head, st["title"]))
    meta = [
        f"Status: {_status(exp)}",
        f"Author: {exp.owner.display_name}",
        f"Group: {exp.group.name}",
    ]
    if exp.kind == ExperimentKind.SCREENING:
        meta.append("Screening")
    if exp.project_id:
        meta.append(f"Project: {exp.project.name}")
    elif exp.exploratory:
        meta.append("Exploratory (idea test, no project yet)")
    if exp.notebook_id:
        meta.append(f"Lab book: {exp.notebook.prefix} {exp.notebook.title}")
    meta.append(f"Created {timezone.localtime(exp.created_at):%Y-%m-%d}")
    if exp.started_on:
        meta.append(f"started {exp.started_on}")
    if exp.finished_on:
        meta.append(f"finished {exp.finished_on}")
    if exp.reaction_type:
        meta.append(f"Type: {exp.reaction_type}")
    if exp.rating:
        meta.append(f"Outcome: {'★' * exp.rating}{'☆' * (5 - exp.rating)}")
    if exp.previous_experiment_id:
        meta.append(f"Continues {exp.previous_experiment.code}")
    if exp.parent_id:
        meta.append(f"Duplicated from {exp.parent.code}")
    if exp.short_note:
        meta.append(f"Note: {exp.short_note}")
    out += [_p(" · ".join(meta), st["small"]), Spacer(1, 4)]
    if exp.aim:
        out += [_p("Goal", st["h2"]), _p(exp.aim, st["body"])]

    if img := _scheme(exp.reaction_smiles):
        out.append(_p("Scheme", st["h2"]))
        out.append(img)
        below = " · ".join(x for x in (exp.scheme_above_text, exp.scheme_below_text) if x)
        if below:
            out.append(_p(below, st["small"]))

    comps = list(
        exp.components.select_related("container", "registered_container").order_by(
            "step", "position"
        )
    )
    solvents = list(exp.solvents.all())
    conditions = list(exp.conditions.all())
    steps = _steps(comps, solvents, conditions)
    for n in steps:
        out.append(_p("Reaction" if len(steps) == 1 else f"Step {n}", st["h2"]))
        rows = [c for c in comps if (c.step or 1) == n and c.role != ComponentRole.PRODUCT]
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
        sol = [s for s in solvents if (s.step or 1) == n]
        if sol:
            data = [["Solvent", "Volume", "Ratio", "Concentration"]]
            for s in sol:
                vol = s.volume_text or (
                    f"{_dec(s.volume_value)} {s.volume_unit}" if s.volume_value is not None else ""
                )
                conc = (
                    f"{_dec(s.concentration_value)} {s.concentration_unit or 'M'}"
                    if s.concentration_value is not None
                    else s.concentration
                )
                data.append([_p(s.name, st["cell"]), vol, s.ratio, conc])
            out.append(_table(data, [x * mm for x in (70, 36, 30, 42)]))
        cond = [c for c in conditions if (c.step or 1) == n]
        if cond:
            data = [["Event", "Temperature", "Time", "Source", "Others"]]
            for c in cond:
                data.append(
                    [
                        _p(c.event, st["cell"]),
                        _p(c.temperature, st["cell"]),
                        _p(c.duration, st["cell"]),
                        _p(c.heat_cooling_source, st["cell"]),
                        _p(c.info, st["cell"]),
                    ]
                )
            out.append(_table(data, [x * mm for x in (34, 30, 26, 30, 58)]))

    for label, text in (
        ("Procedure", _rich(exp.procedure)),
        ("Work-up", exp.workup),
        ("Notes / Observations", _rich(exp.observations)),
        ("Conclusion", exp.conclusion),
        ("Reference", _rich(exp.reference)),
    ):
        if text:
            out += [_p(label, st["h2"]), _p(text, st["body"])]

    products = [c for c in comps if c.role == ComponentRole.PRODUCT]
    if products:
        out.append(_p("Products and yield", st["h2"]))
        data = [["Product", "Code", "Theoretical", "Isolated", "Purity", "Yield", "Inventory"]]
        for c in products:
            code = getattr(getattr(c, "synthesis_code", None), "code", "") or ""
            data.append(
                [
                    _p(c.name + (f" (step {c.step})" if len(steps) > 1 else ""), st["cell"]),
                    _p(code, st["cell"]),
                    f"{_num(c.mass_mg)} mg" if c.mass_mg else "",
                    f"{_num(c.actual_mass_mg)} mg" if c.actual_mass_mg else "",
                    f"{_num(c.product_purity)} %" if c.product_purity else "",
                    f"{c.yield_percent:.0f} %" if c.yield_percent is not None else "",
                    c.registered_container.barcode if c.registered_container_id else "",
                ]
            )
        out.append(_table(data, [x * mm for x in (54, 26, 20, 20, 14, 14, 30)]))
        for c in products:
            extra = [
                f"{o.get('label')}: {o.get('value')}"
                for o in (c.outcomes or [])
                if isinstance(o, dict) and o.get("label")
            ]
            if extra:
                out.append(_p(f"{c.name}: " + " · ".join(extra), st["small"]))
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

    if exp.kind == ExperimentKind.SCREENING:
        variants = list(exp.variants.order_by("letter"))
        if variants:
            cols = [str(c) for c in (exp.screening_columns or [])]
            result = exp.screening_result_label or "Result"
            out.append(_p("Screening", st["h2"]))
            data = [["", *cols, "Yield", result]]
            for v in variants:
                params = v.parameters or {}
                data.append(
                    [
                        f"{exp.code}{v.letter}" + (" ★" if v.is_best else ""),
                        *[_p(params.get(k, ""), st["cell"]) for k in cols],
                        f"{_dec(v.yield_percent)} %" if v.yield_percent is not None else "",
                        _p(v.result, st["cell"]),
                    ]
                )
            width = 178 / (len(cols) + 3)
            out.append(_table(data, [width * mm] * (len(cols) + 3)))

    analyses = list(exp.analyses.select_related("component"))
    if analyses:
        out.append(_p("Analyses", st["h2"]))
        data = [["Analysis", "Type", "Parameters", "Result", "Product"]]
        for a in analyses:
            result = ": ".join(x for x in (a.result_type, a.result_value) if x)
            data.append(
                [
                    _p(a.name, st["cell"]),
                    _p(a.document_type, st["cell"]),
                    _p(a.parameters, st["cell"]),
                    _p(result, st["cell"]),
                    _p(a.component.name if a.component_id else "", st["cell"]),
                ]
            )
        out.append(_table(data, [x * mm for x in (34, 22, 50, 44, 28)]))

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
            what = "Signed" if s.kind == "sign" else "Countersigned"
            out.append(_p(f"{what} by {s.user.display_name}, {when}. {s.meaning}", st["body"]))
            out.append(_p(f"Content hash {s.content_hash} · ledger hash {s.hash}", st["small"]))
    elif exp.status in FINISHED_STATUSES:
        out.append(_p("Not signed yet.", st["body"]))
    else:
        out.append(_p("Not signed yet: it can be signed once Completed or Discarded.", st["body"]))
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
        canvas.drawString(18 * mm, 10 * mm, f"{title or 'CheMTlab lab book'}")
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
                    f"Lab book {nb.prefix} · "
                    f"{nb.owner.display_name if nb.owner_id else nb.owner_name or 'shared'} · "
                    f"{nb.group.name}"
                    + ("" if nb.is_active and not nb.archived_at else " · archived"),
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
