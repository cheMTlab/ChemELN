"""Start a calculation from a CAS number (or a compound name) instead of a drawing.

Your own inventory is searched first: nothing leaves the server. PubChem is asked only when
the administrator allowed external lookups, and then only the CAS number or name is sent."""

from __future__ import annotations

import re

from rdkit import Chem

from .rdkit_utils import InvalidStructure
from .safety import is_valid_cas

CAS = re.compile(r"^\s*(\d{2,7})-(\d{2})-(\d)\s*$")
NAME = re.compile(r"^[A-Za-z][A-Za-z0-9 ,()\[\]'’+\-]{2,120}$")


def looks_like_cas(text: str) -> bool:
    return bool(CAS.match(text or ""))


def resolve(text: str) -> dict | None:
    """{structure, name, cas, source} for a CAS number or a name; None if `text` is neither
    (then it is read as SMILES, molfile, CDXML or InChI as usual)."""
    t = (text or "").strip()
    if "\n" in t or not t:
        return None
    if looks_like_cas(t):
        if not is_valid_cas(t):
            raise InvalidStructure(
                f"{t} is not a valid CAS number (the check digit does not match)."
            )
        return _local(t, cas=True) or _pubchem(t, cas=t)
    # a name: only when it is not also a valid SMILES (e.g. "CCO", "CN")
    if NAME.match(t) and Chem.MolFromSmiles(t) is None:
        return _local(t, cas=False) or _pubchem(t, cas="")
    return None


def _local(q: str, cas: bool) -> dict | None:
    from .models import Compound

    qs = Compound.objects.filter(cas=q) if cas else Compound.objects.filter(name__iexact=q)
    c = qs.exclude(smiles="").first() or qs.exclude(molfile="").first()
    if c is None:
        return None
    return {
        "structure": c.molfile or c.smiles,
        "name": c.name,
        "cas": c.cas or "",
        "source": "your inventory",
    }


def _pubchem(q: str, cas: str) -> dict:
    from . import pubchem

    try:
        hit = pubchem.structure_for(q)
    except pubchem.LookupDisabled as e:
        what = "CAS number" if cas else "name"
        raise InvalidStructure(
            f"This {what} is not in your inventory, and looking it up in PubChem is switched "
            "off on this server (CHEMTLAB_ALLOW_EXTERNAL_LOOKUPS)."
        ) from e
    except pubchem.NotFound as e:
        raise InvalidStructure(f"PubChem does not know {q}.") from e
    except Exception as e:  # noqa: BLE001 - network
        raise InvalidStructure("PubChem could not be reached.") from e
    return {
        "structure": hit["smiles"],
        "name": hit["name"],
        "cas": cas,
        "source": f"PubChem CID {hit['cid']}",
    }
