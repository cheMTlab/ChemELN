# ruff: noqa: E501 - ported from abspace
"""Automatic linking of lab-book reagents to their origin (abspace eln/reagent_links.py): an
inventory compound or the product of another experiment. Run by `manage.py link_reagents`;
never on an interactive add.

The rules are tried in order and the first that finds candidates decides:
1. alias: the name is in the alias file (alias,internal_code,note CSV) with a label code or a CAS
   number; the user's choice, linked even if the molecular weight differs (reported);
2. product: the lot names the product of another experiment, by product name ("ABS-118-4") or by
   experiment code ("ABS-017", "NM032-1" = NM-032);
3. lot_code: the first word of the lot is a label code ("C00-167 12-R02" -> C00-167);
4. name: the name equals the compound's name or a synonym (case and spaces aside);
5. normalized_name: equal once trailing notes in brackets ("(NMR STD)"), purities and loadings
   ("99+%", "5% mol"), words like "anhydrous" and punctuation are removed;
6. formula: the name is a formula ("K2CO3") equal to the compound's; isotope-labelled compounds
   are left out;
7. product, by the reagent's name instead of the lot ("Draft-10-2" without a lot).

A link is made only when exactly one candidate has a consistent molecular weight (±0.5 g/mol);
rules 5 and 6 need it on both sides. A product of an experiment started after the one using the
reagent is never its origin. Trashed experiments are not touched, their products are not
candidates; signed ones are counted and left alone.

ChemELN: the compound's "internal code" is any label code of its bottles; alternate names are the
compound's synonyms.
"""

import csv
import re
from bisect import bisect_left, bisect_right
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from datetime import date
from decimal import Decimal
from pathlib import Path

from apps.chemistry.models import Compound

from .models import Experiment, Notebook, ReactionComponent

MANUAL = "manual"
RULE_LABELS = {
    "alias": "alias file",
    "product": "product of another experiment",
    "lot_code": "label code in the lot",
    "name": "exact name",
    "normalized_name": "normalized name",
    "formula": "formula",
}
MW_TOLERANCE = Decimal("0.5")
# Per i suggerimenti nel report: composti con quasi lo stesso peso molecolare
SUGGESTION_MW_TOLERANCE = Decimal("0.05")
# Prefissi di lotto che indicano un prodotto dell'ELN, oltre ai codici dei quaderni
EXPERIMENT_LOT_PREFIXES = {"DRAFT"}

_LOT_PREFIX = re.compile(r"^([A-Za-z]+)[-\d]")
_TRAILING_NOTE = re.compile(r"\s*\([^()]*\)\s*$")
_PURITY = re.compile(r",?\s*\d+(?:[.,]\d+)?\s*\+?\s*%(?:\s*mol\b)?")
_FILLER_WORDS = re.compile(r"\b(?:anhydrous|dry|powder|pulver|catalytic)\b")
_FORMULA = re.compile(r"(?:[A-Z][a-z]?\d*)+")
_ELEMENT = re.compile(r"([A-Z][a-z]?)(\d*)")
_ISOTOPE_IN_SMILES = re.compile(r"\[\d+[A-Z]")  # [2H], [13C], [18OH2]
_CODE_TOKEN = re.compile(r"[A-Za-z]+|\d+")


# ---------- Chiavi di confronto ----------


def name_key(name: str) -> str:
    return " ".join(name.split()).casefold()


def normalized_key(name: str) -> str:
    """'Dibromomethane (NMR STD)' -> 'dibromomethane', 'C2 5% mol' -> 'c2'.

    Le parentesi iniziali (stereochimica) restano.
    """
    text = name
    while (stripped := _TRAILING_NOTE.sub("", text)) != text:
        text = stripped
    text = _FILLER_WORDS.sub(" ", _PURITY.sub(" ", text.casefold()))
    return re.sub(r"[\W_]", "", text)


def formula_key(text: str) -> frozenset | None:
    """'K2CO3' -> {K: 2, C: 1, O: 3}, così 'CK2O3' (ordine di Hill) è uguale; None se non è una formula."""
    text = text.strip()
    if not _FORMULA.fullmatch(text):
        return None
    counts = Counter()
    for element, n in _ELEMENT.findall(text):
        counts[element] += int(n or 1)
    return frozenset(counts.items())


def code_tokens(text: str) -> tuple[str, ...]:
    """'NM-032' e 'NM032' -> ('NM', '32'): lettere e numeri, senza separatori né zeri iniziali."""
    return tuple(t.upper() if t.isalpha() else str(int(t)) for t in _CODE_TOKEN.findall(text))


def is_experiment_lot(lot: str, prefixes: set[str]) -> bool:
    """'ABS-079-2', 'NM032-1', 'Draft-45-1': prodotti di esperimenti, non flaconi dell'inventario."""
    m = _LOT_PREFIX.match(lot.strip())
    return bool(m) and m.group(1).upper() in prefixes


def read_aliases(path: Path) -> dict[str, str]:
    """File CSV alias,internal_code,note -> {alias: codice interno o CAS}; le righe senza codice non contano."""
    if not path.is_file():
        return {}
    with path.open(encoding="utf-8-sig", newline="") as f:
        return {
            row["alias"].strip(): row["internal_code"].strip()
            for row in csv.DictReader(f)
            if (row.get("alias") or "").strip() and (row.get("internal_code") or "").strip()
        }


def _as_decimal(value) -> Decimal | None:
    if value is None:
        return None
    value = value if isinstance(value, Decimal) else Decimal(str(value))
    return None if value.is_nan() else value


def _mw_matches(candidate_mw: Decimal | None, reagent_mw: Decimal | None, required: bool) -> bool:
    if candidate_mw is None or reagent_mw is None:
        return not required
    return abs(candidate_mw - reagent_mw) <= MW_TOLERANCE


def _mw_label(mw: Decimal | None) -> str:
    return f" (MW {mw:.2f})" if mw else ""


@dataclass
class Match:
    rule: str
    target_id: (
        int | None
    )  # composto o prodotto; None: candidati ambigui o con peso molecolare diverso
    candidates: list[int]


# ---------- Inventario ----------


class CompoundIndex:
    def __init__(self):
        self.by_code: dict[str, set[int]] = defaultdict(set)
        self.by_cas: dict[str, set[int]] = defaultdict(set)
        self.by_name: dict[str, set[int]] = defaultdict(set)
        self.by_normalized: dict[str, set[int]] = defaultdict(set)
        self.by_formula: dict[frozenset, set[int]] = defaultdict(set)
        self.aliases: dict[str, int] = {}  # chiave normalizzata del nome -> composto
        self.mw: dict[int, Decimal | None] = {}
        self.labels: dict[int, str] = {}
        self._by_mw: list[tuple[Decimal, int]] = []

    def add(
        self,
        compound_id: int,
        internal_code: str | None,
        name: str,
        alternate_names: list[str] | None,
        formula: str | None,
        molecular_weight,
        smiles: str | None = None,
        cas: str | None = None,
    ) -> None:
        mw = _as_decimal(molecular_weight)
        self.mw[compound_id] = mw
        # Senza codice interno l'etichetta mostra il CAS: è quello da scrivere nel file di alias
        ref = internal_code or (f"CAS {cas}" if cas else f"#{compound_id}")
        self.labels[compound_id] = f"{ref} {name}" + _mw_label(mw)
        if mw:
            self._by_mw.append((mw, compound_id))  # ordinata alla prima ricerca (near_mw)
        if internal_code and internal_code.strip():
            self.by_code[internal_code.strip().upper()].add(compound_id)
        if cas and cas.strip():
            self.by_cas[cas.strip()].add(compound_id)
        for n in [name, *(alternate_names or [])]:
            if key := name_key(n):
                self.by_name[key].add(compound_id)
            if key := normalized_key(n):
                self.by_normalized[key].add(compound_id)
        labelled = bool(smiles and _ISOTOPE_IN_SMILES.search(smiles))
        if formula and not labelled and (key := formula_key(formula.replace(" ", ""))):
            self.by_formula[key].add(compound_id)

    def set_aliases(self, aliases: dict[str, str]) -> list[str]:
        """Collega ogni alias al composto del suo codice (o CAS); restituisce gli alias sbagliati."""
        errors = []
        for alias, code in aliases.items():
            ids = self.by_code.get(code.strip().upper()) or self.by_cas.get(code.strip(), set())
            if len(ids) == 1 and (key := normalized_key(alias)):
                self.aliases[key] = next(iter(ids))
            else:
                problem = "unknown" if not ids else "of several compounds"
                errors.append(f"{alias} → {code}: label code or CAS {problem}")
        return errors

    def alias(self, name: str) -> int | None:
        return self.aliases.get(normalized_key(name))

    def near_mw(self, mw: Decimal | None, limit: int = 3) -> list[int]:
        """Composti con quasi lo stesso peso molecolare, per suggerire un alias."""
        if not mw:
            return []
        self._by_mw.sort()
        lo = bisect_left(self._by_mw, (mw - SUGGESTION_MW_TOLERANCE, -1))
        hi = bisect_right(self._by_mw, (mw + SUGGESTION_MW_TOLERANCE, float("inf")))
        return [cid for _, cid in sorted(self._by_mw[lo:hi], key=lambda x: abs(x[0] - mw))[:limit]]

    def match(self, name: str, molecular_weight, lot: str | None) -> Match | None:
        """Prima regola d'inventario con candidati; None se nessuna ne trova."""
        reagent_mw = _as_decimal(molecular_weight)
        lot_code = lot.split()[0].upper() if lot and lot.strip() else None
        formula = formula_key(name)
        lookups = (
            ("lot_code", self.by_code.get(lot_code) if lot_code else None, False),
            ("name", self.by_name.get(name_key(name)), False),
            ("normalized_name", self.by_normalized.get(normalized_key(name)), True),
            ("formula", self.by_formula.get(formula) if formula else None, True),
        )
        for rule, candidates, mw_required in lookups:
            if not candidates:
                continue
            candidates = sorted(candidates)
            good = [c for c in candidates if _mw_matches(self.mw[c], reagent_mw, mw_required)]
            return Match(rule, good[0] if len(good) == 1 else None, candidates)
        return None


# ---------- Prodotti di altri esperimenti ----------


@dataclass
class _Product:
    experiment_id: int
    started_on: date | None
    mw: Decimal | None
    label: str


class ProductIndex:
    def __init__(self):
        self.by_name: dict[str, set[int]] = defaultdict(set)
        self.by_experiment: dict[tuple[str, ...], int] = {}
        self.products_of: dict[int, set[int]] = defaultdict(set)
        self.codes: dict[int, str] = {}
        self.started_on: dict[int, date | None] = {}
        self.products: dict[int, _Product] = {}

    def add_experiment(self, experiment_id: int, code: str, started_on: date | None) -> None:
        self.by_experiment[code_tokens(code)] = experiment_id
        self.codes[experiment_id] = code
        self.started_on[experiment_id] = started_on

    def add_product(
        self,
        component_id: int,
        experiment_id: int,
        name: str,
        alternate_name: str | None,
        molecular_weight,
    ) -> None:
        mw = _as_decimal(molecular_weight)
        code = self.codes.get(experiment_id, f"#{experiment_id}")
        started_on = self.started_on.get(experiment_id)
        label = (
            f"{code}"
            + (f" of {started_on:%d/%m/%Y}" if started_on else "")
            + f": {name}"
            + _mw_label(mw)
        )
        self.products[component_id] = _Product(experiment_id, started_on, mw, label)
        self.products_of[experiment_id].add(component_id)
        for n in (name, alternate_name):
            if n and (key := name_key(n)):
                self.by_name[key].add(component_id)

    def _experiment_for(self, text: str) -> int | None:
        """'ABS-079-2' -> esperimento ABS-079: il codice più lungo con cui il testo comincia."""
        tokens = code_tokens(text)
        for k in range(len(tokens), 1, -1):
            if (exp_id := self.by_experiment.get(tokens[:k])) is not None:
                return exp_id
        return None

    def match(self, text: str, molecular_weight, experiment_id: int) -> Match | None:
        """Prodotto indicato da un lotto o da un nome; mai dello stesso esperimento."""
        candidates = self.by_name.get(name_key(text), set())
        if not candidates and (source_exp := self._experiment_for(text)) is not None:
            candidates = self.products_of.get(source_exp, set())
        candidates = sorted(
            c for c in candidates if self.products[c].experiment_id != experiment_id
        )
        if not candidates:
            return None
        reagent_mw = _as_decimal(molecular_weight)
        used_on = self.started_on.get(experiment_id)
        good = [
            c
            for c in candidates
            if _mw_matches(self.products[c].mw, reagent_mw, False)
            and not (used_on and (made_on := self.products[c].started_on) and made_on > used_on)
        ]
        return Match("product", good[0] if len(good) == 1 else None, candidates)


# ---------- Collegamento ----------


@dataclass
class _NotFound:
    names: Counter = field(default_factory=Counter)
    mws: Counter = field(default_factory=Counter)

    @property
    def mw(self) -> Decimal | None:
        """Il peso molecolare scritto più spesso ("C2 5% mol": 515.38, a volte 516 o 529)."""
        return self.mws.most_common(1)[0][0] if self.mws else None


@dataclass
class LinkReport:
    linked: Counter = field(default_factory=Counter)  # regola -> reagenti collegati
    unresolved: list[str] = field(
        default_factory=list
    )  # ambigui, peso molecolare diverso, prodotto successivo
    not_found: dict[str, _NotFound] = field(
        default_factory=lambda: defaultdict(_NotFound)
    )  # per nome normalizzato
    alias_errors: list[str] = field(default_factory=list)
    alias_mw_differs: list[str] = field(default_factory=list)
    suggestions: dict[str, list[str]] = field(default_factory=dict)  # nome normalizzato -> composti
    signed: int = 0

    def not_found_rows(self) -> list[tuple[str, int, Decimal | None, list[str]]]:
        """(nome più usato, reagenti, MW, suggerimenti per peso molecolare), dal più frequente."""
        rows = [
            (
                nf.names.most_common(1)[0][0],
                sum(nf.names.values()),
                nf.mw,
                self.suggestions.get(key, []),
            )
            for key, nf in self.not_found.items()
        ]
        return sorted(rows, key=lambda r: (-r[1], r[0].casefold()))

    def counts(self) -> dict[str, int]:
        counts = {
            f"Reagents linked now ({label})": self.linked[rule]
            for rule, label in RULE_LABELS.items()
            if self.linked[rule]
        }
        counts[
            "Reagents not linked: ambiguous candidates, different molecular weight or later product"
        ] = len(self.unresolved)
        counts["Reagents not linked: no compound or product found"] = sum(
            sum(nf.names.values()) for nf in self.not_found.values()
        )
        if self.signed:
            counts["Reagents of signed experiments (not touched)"] = self.signed
        return counts

    def lists(self) -> dict[str, list[str]]:
        not_found = []
        for name, n, mw, suggestions in self.not_found_rows():
            line = f"{name}: {n}" + _mw_label(mw)
            if suggestions:
                line += " — same molecular weight: " + "; ".join(suggestions)
            not_found.append(line)
        lists = {
            "Aliases with a wrong label code": self.alias_errors,
            "Linked by an alias but with a different molecular weight: check them": self.alias_mw_differs,
            "Reagents not linked: ambiguous candidates, different molecular weight or later product": self.unresolved,
            "Reagents not linked: no compound or product found (name: how many times)": not_found,
        }
        return {section: items for section, items in lists.items() if items}


def _load_compounds() -> CompoundIndex:
    from apps.inventory.models import Container

    index = CompoundIndex()
    codes = defaultdict(list)
    for compound_id, code in Container.objects.exclude(label_code="").values_list(
        "compound_id", "label_code"
    ):
        codes[compound_id].append(code)
    for c in Compound.objects.all().only(
        "id", "name", "synonyms", "formula", "mw", "smiles", "cas"
    ):
        own = codes.get(c.id) or [None]
        index.add(c.id, own[0], c.name, list(c.synonyms or []), c.formula, c.mw, c.smiles, c.cas)
        for code in own[1:]:  # every bottle's label code names the compound
            index.by_code[code.strip().upper()].add(c.id)
    return index


def _load_products() -> ProductIndex:
    index = ProductIndex()
    for exp_id, code, started_on in Experiment.objects.filter(deleted_at__isnull=True).values_list(
        "id", "code", "started_on"
    ):
        index.add_experiment(exp_id, code, started_on)
    rows = ReactionComponent.objects.filter(
        role="product", experiment__deleted_at__isnull=True
    ).values_list("id", "experiment_id", "name", "alternate_name", "mw")
    for row in rows:
        index.add_product(*row)
    return index


def link_reagents(redo: bool = False, aliases: dict[str, str] | None = None) -> LinkReport:
    """Link the reagents still without an origin and not decided by hand. With redo=True the
    automatic links made before are cleared and made again (manual ones stay). Does not change
    the experiments' updated_at."""
    open_experiments = Experiment.objects.filter(signed_at__isnull=True, deleted_at__isnull=True)
    if redo:
        ReactionComponent.objects.filter(
            link_rule__in=list(RULE_LABELS), experiment__in=open_experiments
        ).update(compound=None, container=None, source_component=None, link_rule="")
    compounds = _load_compounds()
    products = _load_products()
    report = LinkReport(alias_errors=compounds.set_aliases(aliases or {}))
    prefixes = EXPERIMENT_LOT_PREFIXES | {
        p.upper() for p in Notebook.objects.values_list("prefix", flat=True)
    }
    rows = (
        ReactionComponent.objects.filter(
            experiment__deleted_at__isnull=True,
            role="reactant",
            compound__isnull=True,
            container__isnull=True,
            source_component__isnull=True,
        )
        .exclude(link_rule=MANUAL)
        .select_related("experiment")
        .order_by("experiment__code", "id")
    )
    for comp in rows:
        exp_code = comp.experiment.code
        if comp.experiment.signed_at is not None:
            report.signed += 1
            continue
        comp.link_rule = ""  # a rule left without an origin is evaluated again
        lot = (comp.source_lot_number or "").strip()
        mw = _as_decimal(comp.mw)
        match = None
        if (alias_id := compounds.alias(comp.name)) is not None:
            match = Match("alias", alias_id, [alias_id])
            if not _mw_matches(compounds.mw[alias_id], mw, False):
                report.alias_mw_differs.append(
                    f"{exp_code}: {comp.name}{_mw_label(mw)} → {compounds.labels[alias_id]}"
                )
        if match is None and lot and is_experiment_lot(lot, prefixes):
            match = products.match(lot, mw, comp.experiment_id)
        if match is None:
            match = compounds.match(comp.name, mw, lot)
        if match is None and is_experiment_lot(comp.name, prefixes):
            match = products.match(comp.name, mw, comp.experiment_id)

        if match is None:
            entry = report.not_found[normalized_key(comp.name) or name_key(comp.name)]
            entry.names[comp.name] += 1
            if mw:
                entry.mws[mw] += 1
        elif match.target_id is None:
            labels = products.products if match.rule == "product" else None
            report.unresolved.append(
                f"{exp_code}: {comp.name}{_mw_label(mw)}"
                + (f", lot {lot}" if lot else "")
                + f" — {RULE_LABELS[match.rule]}: "
                + "; ".join(
                    labels[c].label if labels else compounds.labels[c] for c in match.candidates
                )
            )
        else:
            if match.rule == "product":
                comp.source_component_id = match.target_id
            else:
                comp.compound_id = match.target_id
            comp.link_rule = match.rule
            report.linked[match.rule] += 1
        # updated_at stays: an automatic link is not an edit
        ReactionComponent.objects.filter(pk=comp.pk).update(
            link_rule=comp.link_rule,
            compound_id=comp.compound_id,
            source_component_id=comp.source_component_id,
        )

    for key, entry in report.not_found.items():
        report.suggestions[key] = [compounds.labels[c] for c in compounds.near_mw(entry.mw)]
    return report
