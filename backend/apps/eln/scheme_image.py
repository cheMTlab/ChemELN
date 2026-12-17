"""The reaction scheme of an experiment as an image (RDKit's reaction drawing)."""

from __future__ import annotations

from rdkit.Chem import rdChemReactions
from rdkit.Chem.Draw import rdMolDraw2D

from .labbook import LabBookError

FORMATS = ("svg", "png", "pdf", "rxn")


def _reaction(reaction_smiles: str):
    try:
        rxn = rdChemReactions.ReactionFromSmarts(reaction_smiles, useSmiles=True)
    except ValueError:
        rxn = None
    if rxn is None:
        raise LabBookError(400, "The reaction scheme cannot be drawn")
    return rxn


def _pdf(png: bytes, width: int, height: int) -> bytes:
    """One page the size of the drawing (the PNG is drawn at twice the size)."""
    from io import BytesIO

    from reportlab.lib.utils import ImageReader
    from reportlab.pdfgen import canvas

    out = BytesIO()
    page = canvas.Canvas(out, pagesize=(width, height))
    page.setTitle("Reaction scheme")
    page.drawImage(ImageReader(BytesIO(png)), 0, 0, width=width, height=height, mask="auto")
    page.showPage()
    page.save()
    return out.getvalue()


def render(reaction_smiles: str, fmt: str, width: int, height: int) -> tuple[bytes, str]:
    """The scheme as svg, png, pdf (the PNG at double resolution on a page) or an MDL RXN file."""
    rxn = _reaction(reaction_smiles)
    if fmt == "rxn":
        return rdChemReactions.ReactionToRxnBlock(rxn).encode(), "chemical/x-mdl-rxnfile"
    if fmt == "pdf":
        png, _ = render(reaction_smiles, "png", width * 2, height * 2)
        return _pdf(png, width, height), "application/pdf"
    if fmt == "png":
        drawer = rdMolDraw2D.MolDraw2DCairo(width, height)
    else:
        drawer = rdMolDraw2D.MolDraw2DSVG(width, height)
    drawer.drawOptions().clearBackground = True
    try:
        drawer.DrawReaction(rxn)
    except (ValueError, RuntimeError) as e:
        raise LabBookError(400, "The reaction scheme cannot be drawn") from e
    drawer.FinishDrawing()
    data = drawer.GetDrawingText()
    if fmt == "png":
        return data, "image/png"
    return data.encode() if isinstance(data, str) else data, "image/svg+xml"
