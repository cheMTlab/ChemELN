"""Structure search.

Uses the RDKit PostgreSQL cartridge when it is available (fast, index-backed), and falls back
to RDKit in Python otherwise (fine for development and small instances).
"""

from functools import cache

from django.db import connection
from django.db.models import Q, QuerySet
from rdkit import Chem

from . import rdkit_utils

SIMILARITY_LIMIT = 200


@cache
def cartridge_available() -> bool:
    if connection.vendor != "postgresql":
        return False
    with connection.cursor() as cur:
        cur.execute("SELECT 1 FROM pg_extension WHERE extname = 'rdkit'")
        return cur.fetchone() is not None


def text_filter(qs: QuerySet, q: str) -> QuerySet:
    """Name, synonym, CAS, formula or InChIKey."""
    q = q.strip()
    cond = (
        Q(name__icontains=q)
        | Q(cas=q)
        | Q(formula__iexact=q)
        | Q(inchikey=q.upper())
        | Q(synonyms__icontains=q)
    )
    return qs.filter(cond)


def exact_filter(qs: QuerySet, query_text: str) -> QuerySet:
    """The same molecule as the query: same InChIKey, or the same canonical SMILES (compounds
    without an InChIKey). Raises rdkit_utils.InvalidStructure."""
    info = rdkit_utils.analyse(query_text)
    cond = Q(smiles=info.smiles)
    if info.inchikey:
        cond |= Q(inchikey=info.inchikey)
    return qs.filter(cond)


def substructure_filter(qs: QuerySet, query_text: str) -> QuerySet:
    """Compounds containing the query substructure. `qs` must be a Compound queryset."""
    query = rdkit_utils.query_mol(query_text)
    if cartridge_available():
        table = qs.model._meta.db_table
        # Safe: only our own table name is interpolated; user input is a bound parameter.
        return qs.extra(  # noqa: S610
            where=[
                f'"{table}"."smiles" <> \'\' AND '
                f'mol_from_smiles("{table}"."smiles"::cstring) @> qmol_from_smarts(%s::cstring)'
            ],
            params=[Chem.MolToSmarts(query)],
        )
    ids = [
        pk
        for pk, smiles in qs.exclude(smiles="")
        .values_list("id", "smiles")
        .iterator(chunk_size=2000)
        if rdkit_utils.has_substructure(smiles, query)
    ]
    return qs.filter(id__in=ids)


def similarity_scores(qs: QuerySet, query_text: str, threshold: float = 0.5) -> dict:
    """{compound_id: score} for compounds at or above `threshold` (best first).

    The score is the Tanimoto similarity of Morgan fingerprints (radius 2), except when the
    drawn molecule is contained in the compound: then it is at least the share of the
    compound's heavy atoms the drawing covers. Tanimoto alone scores small queries badly
    (benzene has only 3 Morgan bits, so phenol scores 27 %); with the coverage, phenol scores
    6/7 = 86 %, benzaldehyde 75 %, while compounds without the drawn part keep their Tanimoto."""
    mol = rdkit_utils.mol_from_input(query_text)
    heavy = mol.GetNumHeavyAtoms()
    if cartridge_available():
        table = qs.model._meta.db_table
        m = f'mol_from_smiles("{table}"."smiles"::cstring)'
        q = "mol_from_smiles(%s::cstring)"
        expr = (
            f"GREATEST(tanimoto_sml(morganbv_fp({m}), morganbv_fp({q})), "
            f"CASE WHEN {m} @> {q} THEN LEAST({rdkit_utils.COVERAGE_CAP}, "
            f"%s::float / GREATEST(mol_numheavyatoms({m}), 1)) ELSE 0 END)"
        )
        smiles = Chem.MolToSmiles(mol)
        args = [smiles, smiles, heavy]
        # Safe: only our own table name is interpolated; user input is a bound parameter.
        rows = (
            qs.exclude(smiles="")
            .extra(select={"sim": expr}, select_params=args)  # noqa: S610
            .extra(where=[f"{expr} >= %s"], params=[*args, threshold])  # noqa: S610
            .order_by("-sim")
            .values_list("id", "sim")[:SIMILARITY_LIMIT]
        )
        return dict(rows)
    query_fp = rdkit_utils.fingerprint(mol)
    scored = (
        (pk, rdkit_utils.similarity(smiles, mol, query_fp))
        for pk, smiles in qs.exclude(smiles="")
        .values_list("id", "smiles")
        .iterator(chunk_size=2000)
    )
    hits = sorted((s for s in scored if s[1] >= threshold), key=lambda s: -s[1])
    return dict(hits[:SIMILARITY_LIMIT])
