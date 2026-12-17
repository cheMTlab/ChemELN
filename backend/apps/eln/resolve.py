"""Name or CAS number → structure for the structure editor (abspace chemistry/resolve.py).

1. The inventory: a compound with that CAS number, or that name / synonym, that has a structure.
   Nothing leaves the server.
2. Only when the administrator allowed external lookups (CHEMTLAB_ALLOW_EXTERNAL_LOOKUPS, off by
   default): PubChem, sending only the name or CAS number (answers cached a day by
   apps.chemistry.pubchem). OPSIN (offline IUPAC names, Java) is not available in ChemELN.
"""

from __future__ import annotations

from django.db.models import Q, TextField
from django.db.models.functions import Cast

from apps.chemistry import pubchem
from apps.chemistry.models import Compound
from apps.chemistry.safety import is_valid_cas

from .labbook import LabBookError


def _not_found(q: str) -> LabBookError:
    return LabBookError(404, f"No structure found for “{q}”")


def resolve(query: str) -> dict:
    """{smiles, name, source: inventory | pubchem}; 404 when nothing is found."""
    q = (query or "").strip()
    if not q or len(q) > 300:
        raise _not_found(q)
    is_cas = is_valid_cas(q)
    qs = Compound.objects.exclude(smiles="")
    hit = (
        qs.filter(cas=q).first()
        if is_cas
        else qs.filter(Q(name__iexact=q)).first()
        or next(
            (
                c
                for c in qs.annotate(syn=Cast("synonyms", TextField())).filter(syn__icontains=q)
                if _has_synonym(c, q)
            ),
            None,
        )
    )
    if hit is not None:
        return {"smiles": hit.smiles, "name": hit.name, "source": "inventory"}
    try:
        found = pubchem.structure_for(q)
    except (pubchem.LookupDisabled, pubchem.NotFound) as e:
        raise _not_found(q) from e
    except Exception as e:  # noqa: BLE001 - network
        raise LabBookError(
            503, "PubChem is not responding: try again later or draw the structure"
        ) from e
    return {"smiles": found["smiles"], "name": found["name"], "source": "pubchem"}


def _has_synonym(compound: Compound, q: str) -> bool:
    return any(str(s).strip().lower() == q.lower() for s in compound.synonyms or [])
