"""One structure search across the whole site: inventory, lab books, screening campaigns,
plates & assays and the comp-chem studio. Every area is filtered to what the user may see.

Modes
    exact         same compound (InChIKey); "stereo differs" when only the skeleton matches
    similar       Tanimoto similarity (Morgan, radius 2) at or above a threshold, best first;
                  a compound containing the drawing scores at least the share it covers
    substructure  contains the drawn fragment (SMILES or SMARTS)

Each structure is checked once (cached by SMILES), so a structure used in many places costs
one comparison.
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass, field

from django.db.models import Q
from rdkit import Chem

from . import rdkit_utils

MAX_PER_AREA = 50
SCAN_LIMIT = 5000  # records read per area (newest first)


@dataclass
class Matcher:
    query: str
    mode: str = "similar"
    threshold: float = 0.6
    _cache: dict = field(default_factory=dict)

    def __post_init__(self):
        if self.mode == "substructure":
            self.qmol = rdkit_utils.query_mol(self.query)
        else:
            self.qmol = rdkit_utils.mol_from_input(self.query)
        self.smiles = Chem.MolToSmiles(self.qmol) if self.mode != "substructure" else self.query
        inchi = Chem.MolToInchi(self.qmol) if self.mode != "substructure" else ""
        self.inchikey = Chem.InchiToInchiKey(inchi) if inchi else ""
        self.fp = rdkit_utils.fingerprint(self.qmol) if self.mode == "similar" else None

    def score(self, smiles: str) -> dict | None:
        """{score, exact, stereo_differs} for a match, else None."""
        if not smiles:
            return None
        if smiles in self._cache:
            return self._cache[smiles]
        out = None
        mol = Chem.MolFromSmiles(smiles)
        if mol is not None:
            if self.mode == "substructure":
                if mol.HasSubstructMatch(self.qmol):
                    out = {"score": 1.0, "exact": False}
            else:
                inchi = Chem.MolToInchi(mol) or ""
                key = Chem.InchiToInchiKey(inchi) if inchi else ""
                if key and key == self.inchikey:
                    out = {"score": 1.0, "exact": True}
                elif key and key[:14] == self.inchikey[:14]:
                    out = {"score": 0.99, "exact": True, "stereo_differs": True}
                elif self.mode == "similar":
                    s = rdkit_utils.similarity(smiles, self.qmol, self.fp)
                    if s >= self.threshold:
                        out = {"score": round(s, 3), "exact": False}
        self._cache[smiles] = out
        return out

    def best(self, smiles_list: Iterable[str]) -> tuple[str, dict] | None:
        hits = [(s, m) for s in smiles_list if (m := self.score(s))]
        return max(hits, key=lambda h: h[1]["score"]) if hits else None


def _molecules(reaction_smiles: str) -> list[str]:
    parts = (reaction_smiles or "").replace(">", ".").split(".")
    return [p for p in parts if p.strip()]


def _area(key: str, label: str, items: list[dict]) -> dict:
    items.sort(key=lambda i: -i["score"])
    return {"area": key, "label": label, "count": len(items), "items": items[:MAX_PER_AREA]}


def inventory(m: Matcher, user) -> dict:
    from apps.inventory.models import USABLE_STATUSES, Container
    from apps.orgs.permissions import visible_group_ids

    from .models import Compound

    bottles = Container.objects.filter(status__in=USABLE_STATUSES, trashed_at__isnull=True)
    if not user.is_staff:
        groups = visible_group_ids(user)
        bottles = bottles.filter(Q(group__in=groups) | Q(group__isnull=True))
    # (compounds are shared reference data; bottles are counted only where the user can see them)
    items = []
    for c in Compound.objects.exclude(smiles="").only("id", "name", "cas", "smiles")[:SCAN_LIMIT]:
        hit = m.score(c.smiles)
        if not hit:
            continue
        mine = bottles.filter(compound=c)
        n = mine.count()
        codes = [x for x in mine.values_list("label_code", flat=True)[:4] if x]
        items.append(
            {
                "title": c.name,
                "subtitle": " · ".join(
                    filter(
                        None,
                        [
                            c.cas,
                            f"{n} bottle{'s' if n != 1 else ''}" if n else "no bottle in stock",
                            ", ".join(codes),
                        ],
                    )
                ),
                "link": f"/inventory?q={c.cas or c.name}",
                "smiles": c.smiles,
                **hit,
            }
        )
    return _area("inventory", "Inventory", items)


def labbooks(m: Matcher, user) -> dict:
    from apps.eln.models import Experiment, Notebook, ReactionComponent
    from apps.eln.permissions import readable_notebook_filter
    from apps.orgs.permissions import visible_group_ids

    exps = Experiment.objects.all()
    if not user.is_staff:
        exps = exps.filter(group__in=visible_group_ids(user)).filter(
            Q(notebook__isnull=True)
            | Q(notebook__in=readable_notebook_filter(Notebook.objects.all(), user))
        )
    exps = exps.order_by("-created_at")[:SCAN_LIMIT]
    roles: dict = {}
    for comp in (
        ReactionComponent.objects.filter(experiment__in=exps)
        .select_related("compound")
        .only("experiment_id", "role", "smiles", "name", "compound__smiles")
    ):
        smi = comp.smiles or (comp.compound.smiles if comp.compound_id else "")
        hit = m.score(smi)
        if hit:
            best = roles.get(comp.experiment_id)
            if not best or hit["score"] > best[1]["score"]:
                roles[comp.experiment_id] = (comp.get_role_display(), hit, smi)
    items = []
    for e in Experiment.objects.filter(id__in=[x.id for x in exps]).only(
        "id", "code", "title", "reaction_smiles", "status"
    ):
        found = roles.get(e.id)
        if not found:
            b = m.best(_molecules(e.reaction_smiles))
            if b:
                found = ("in the scheme", b[1], b[0])
        if found:
            role, hit, smi = found
            items.append(
                {
                    "title": f"{e.code} · {e.title}",
                    "subtitle": f"{role} · {e.get_status_display()}",
                    "link": f"/eln/{e.id}",
                    "smiles": smi,
                    **hit,
                }
            )
    return _area("labbooks", "Lab books", items)


def screening(m: Matcher, user) -> dict:
    from apps.orgs.permissions import visible_group_ids
    from apps.screening.models import Campaign

    qs = Campaign.objects.all()
    if not user.is_staff:
        qs = qs.filter(group__in=visible_group_ids(user))
    items = []
    for c in qs.select_related("source_experiment").order_by("-created_at")[:SCAN_LIMIT]:
        smiles = _molecules(c.reaction_smiles)
        if c.source_experiment_id:
            smiles += _molecules(getattr(c.source_experiment, "reaction_smiles", ""))
        b = m.best(smiles)
        if b:
            items.append(
                {
                    "title": c.title,
                    "subtitle": "screening campaign",
                    "link": f"/screening/{c.id}",
                    "smiles": b[0],
                    **b[1],
                }
            )
    return _area("screening", "Screening", items)


def plates(m: Matcher, user) -> dict:
    from apps.bio.models import Well
    from apps.orgs.permissions import visible_group_ids

    wells = Well.objects.filter(compound__isnull=False).select_related("plate", "compound")
    if not user.is_staff:
        wells = wells.filter(plate__group__in=visible_group_ids(user))
    by_plate: dict = {}
    for w in wells.order_by("-plate__created_at")[:SCAN_LIMIT]:
        hit = m.score(w.compound.smiles)
        if hit:
            by_plate.setdefault(w.plate, (hit, w.compound, []))[2].append(w.name)
    items = [
        {
            "title": f"{p.name}",
            "subtitle": f"{comp.name} in {', '.join(pos[:6])}{'…' if len(pos) > 6 else ''}",
            "link": f"/plates?plate={p.id}",
            "smiles": comp.smiles,
            **hit,
        }
        for p, (hit, comp, pos) in by_plate.items()
    ]
    return _area("plates", "Plates & assays", items)


def studio(m: Matcher, user) -> dict:
    from .models import ComputeJob

    seen: dict = {}
    for j in (
        ComputeJob.objects.filter(user=user, deleted_at__isnull=True)
        .exclude(smiles="")
        .order_by("-created_at")
        .only("id", "smiles", "title", "kind", "status")[:SCAN_LIMIT]
    ):
        hit = m.score(j.smiles)
        if hit and j.smiles not in seen:
            seen[j.smiles] = {
                "title": j.title or j.smiles,
                "subtitle": f"{j.get_kind_display()} · {j.status}",
                "link": f"/studio?job={j.id}",
                "smiles": j.smiles,
                **hit,
            }
    return _area("studio", "Comp-chem studio", list(seen.values()))


AREAS = {
    "inventory": inventory,
    "labbooks": labbooks,
    "screening": screening,
    "plates": plates,
    "studio": studio,
}


def search(
    query: str, mode: str, user, threshold: float = 0.6, areas: Iterable[str] | None = None
) -> dict:
    m = Matcher(query, mode, threshold)
    groups = [AREAS[a](m, user) for a in (areas or AREAS) if a in AREAS]
    return {
        "query": {"smiles": m.smiles, "inchikey": m.inchikey},
        "mode": mode,
        "threshold": threshold,
        "total": sum(g["count"] for g in groups),
        "areas": groups,
    }
