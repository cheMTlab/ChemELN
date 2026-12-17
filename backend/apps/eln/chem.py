# ruff: noqa: E501, B905, S110 - ported from abspace (comments kept as written)
"""Structure helpers of the abspace lab book (port of app/chemistry/structures.py: the general RDKit
functions and the reading of a Ketcher KET drawing of a reaction scheme, no rendering)."""

import json
import math
import re
import statistics
from collections import Counter

from rdkit import Chem, RDLogger
from rdkit.Chem import Descriptors, rdAbbreviations, rdChemReactions, rdMolDescriptors
from rdkit.Geometry import Point3D

# Uno schema con molecole senza atomi pesanti ([H+], [H][H]) fa scrivere a RDKit un WARNING per molecola
# ("not removing hydrogen atom without neighbors"): migliaia di righe per richiesta riempiono i log
# ruotati del backend. Gli avvisi non servono: gli schemi non validi si scartano con None.
RDLogger.DisableLog("rdApp.warning")
_RDKIT_BOND = 1.5  # RDKit draws a bond 1.5 × fixedBondLength long

# Versione del codice di disegno: entra nell'ETag degli schemi (eln/service.scheme_version). Va alzata a
# ogni cambio che modifica le immagini e insieme a DEPICT_VERSION di renderStyle.js (un test li lega): senza,
# il browser tiene la vecchia immagine.
DEPICT_REVISION = "4"  # 4: le abbreviazioni chiuse del disegno restano etichette (Boc, OTs)

# ---------------------------------------------------------------------------
# Funzioni chimiche generali (basate su RDKit, indipendenti dal renderer)
# ---------------------------------------------------------------------------

# Lunghezza massima di uno SMILES (una molecola) e di uno schema di reazione scritti da un utente. RDKit tiene
# il GIL e il suo tempo cresce più che linearmente: un anello di 5000 atomi impiega ~3 s, 5000 benzeni separati
# da punti ~16 s, e intanto il backend (un solo worker) non risponde a nessuno. Il controllo va fatto prima di
# RDKit. Nei dati veri (11/2026) la molecola più lunga ha 228 caratteri, lo schema più lungo 316.
MAX_SMILES = 2000
MAX_REACTION_SMILES = 5000
# Molecole di uno schema, anche senza atomi pesanti ([H+]): ~1000 "[H+]" stanno in 5000 caratteri, non
# contano nei tetti sugli atomi pesanti e fanno durare lo SVG 3,5 s invece di 0,2-0,6. Il reagentario
# arriva a una decina di componenti; nei dati veri (11/2026) lo schema più lungo ne ha 6.
MAX_REACTION_MOLECULES = 50


def canonical_smiles(smiles: str) -> str | None:
    """Restituisce lo SMILES canonico, o None se la struttura non è valida."""
    mol = Chem.MolFromSmiles(smiles)
    if mol is None:
        return None
    return Chem.MolToSmiles(mol)


# A text typed in a search box read as a SMILES (2/12): a CAS number, an inventory code, a word are not one
_CAS_TEXT = re.compile(r"^\d{2,7}-\d{2}-\d$")


def smiles_in_text(text: str | None) -> str | None:
    """The canonical SMILES of a search text that is a structure ("c1ccccc1Br", "CC(=O)O", "CCO"), else None.

    No spaces, at most MAX_SMILES characters, not a CAS number, read by RDKit, with at least two heavy atoms (a
    single "Br" or "Cl" is more likely the start of a name) and at least one carbon, or a ring or a bond written
    out (=, #, brackets). A name, an inventory code ("C05-12") or a CAS is not a valid SMILES for RDKit."""
    if not text:
        return None
    t = text.strip()
    if len(t) < 2 or len(t) > MAX_SMILES or any(ch.isspace() for ch in t) or _CAS_TEXT.match(t):
        return None
    if not re.fullmatch(r"[A-Za-z0-9@+\-\[\]\(\)=#$/\\%.:*~]+", t):
        return None
    try:
        mol = Chem.MolFromSmiles(t)
    except (ValueError, RuntimeError):
        mol = None
    if mol is None or mol.GetNumHeavyAtoms() < 2:
        return None
    if not any(a.GetSymbol() == "C" for a in mol.GetAtoms()) and not re.search(r"[=#\[\]()]|\d", t):
        return None
    return Chem.MolToSmiles(mol)


def molecular_info(smiles: str) -> dict | None:
    """Formula bruta, peso molecolare, massa esatta, atomi pesanti, InChIKey e SMILES canonico.

    "mw" e "canonical_smiles" ripetono "molecular_weight" e "smiles" con i nomi usati dall'editor.
    """
    mol = Chem.MolFromSmiles(smiles)
    if mol is None:
        return None
    canonical = Chem.MolToSmiles(mol)
    weight = round(Descriptors.MolWt(mol), 3)
    return {
        "smiles": canonical,
        "canonical_smiles": canonical,
        "formula": rdMolDescriptors.CalcMolFormula(mol),
        "molecular_weight": weight,
        "mw": weight,
        "exact_mass": round(Descriptors.ExactMolWt(mol), 6),
        "heavy_atoms": mol.GetNumHeavyAtoms(),
        "inchikey": Chem.MolToInchiKey(mol) or None,
        "carbons": sum(1 for atom in mol.GetAtoms() if atom.GetSymbol() == "C"),
    }


def scheme_molecules_smiles(reaction_smiles: str | None) -> str | None:
    """Le molecole dello schema (reagenti, agenti, prodotti) in un solo SMILES con i punti, per la ricerca
    per sottostruttura negli esperimenti: "A.B>>C" -> "A.B.C". Legge anche i componenti raggruppati tra
    parentesi ("(A.B).C>>D"), che la cartuccia non sa leggere. None se lo schema manca o RDKit non lo legge."""
    if not reaction_smiles or not reaction_smiles.strip():
        return None
    try:
        rxn = rdChemReactions.ReactionFromSmarts(reaction_smiles.strip(), useSmiles=True)
    except ValueError:
        return None
    if rxn is None:
        return None
    parts = []
    for mol in (*rxn.GetReactants(), *rxn.GetAgents(), *rxn.GetProducts()):
        try:
            Chem.SanitizeMol(mol)
        except Exception:  # noqa: BLE001, S112 - an unreadable molecule is left out
            continue
        if smiles := Chem.MolToSmiles(mol):
            parts.append(smiles)
    return ".".join(parts) or None


def mapped_atoms(smiles: str) -> int:
    """Atomi con un numero di mappatura (es. [CH3:1]) nella molecola; 0 se non si legge."""
    mol = Chem.MolFromSmiles(smiles)
    return sum(1 for atom in mol.GetAtoms() if atom.GetAtomMapNum()) if mol is not None else 0


def inchikey(smiles: str) -> str | None:
    """InChIKey della struttura (per riconoscere la stessa molecola scritta in modi diversi)."""
    mol = Chem.MolFromSmiles(smiles)
    if mol is None:
        return None
    return Chem.MolToInchiKey(mol) or None


REACTION_ROLES = ("reactant", "agent", "product")


def _reaction_part_molecules(part: str) -> list[str]:
    """Molecole di una parte dello schema: si divide sui punti fuori dalle parentesi, così il
    raggruppamento dei componenti "(A.B)" (un sale disegnato in Ketcher) resta una molecola sola, "A.B"."""
    pieces, depth, start, in_atom = [], 0, 0, False
    for i, char in enumerate(part):
        if char == "[":
            in_atom = True
        elif char == "]":
            in_atom = False
        elif in_atom:
            continue
        elif char == "(":
            depth += 1
        elif char == ")":
            depth -= 1
        elif char == "." and depth == 0:
            pieces.append(part[start:i])
            start = i + 1
    pieces.append(part[start:])
    return [_ungroup(p.strip()) for p in pieces if p.strip()]


def _ungroup(piece: str) -> str:
    """ "(A.B)" -> "A.B" quando la prima parentesi si chiude proprio all'ultimo carattere."""
    if not (piece.startswith("(") and piece.endswith(")")):
        return piece
    depth = 0
    for i, char in enumerate(piece):
        depth += {"(": 1, ")": -1}.get(char, 0)
        if depth == 0:
            return piece[1:-1] if i == len(piece) - 1 else piece
    return piece


def split_reaction(reaction_smiles: str) -> dict[str, list[str]] | None:
    """ "A.B>>C" o "A.B>cat>C" -> {"reactant": [A, B], "agent": [cat], "product": [C]}.

    Il raggruppamento dei componenti si rispetta: "(A.B).C>>D" -> reagenti ["A.B", "C"].
    None se non è nella forma reagenti>agenti>prodotti. Le molecole restano come scritte: chi
    le usa controlla con RDKit se sono valide.
    """
    parts = (reaction_smiles or "").strip().split(">")
    if len(parts) != 3:
        return None
    return {role: _reaction_part_molecules(part) for role, part in zip(REACTION_ROLES, parts)}  # noqa: B905


def reaction_length_problem(reaction_smiles: str) -> str | None:
    """Perché lo schema è troppo lungo da dare a RDKit (testo per l'utente), o None. Senza RDKit."""
    if len(reaction_smiles) > MAX_REACTION_SMILES:
        return f"the scheme is longer than {MAX_REACTION_SMILES} characters"
    parts = split_reaction(reaction_smiles) or {}
    if any(len(smiles) > MAX_SMILES for molecules in parts.values() for smiles in molecules):
        return f"a molecule of the scheme is longer than {MAX_SMILES} characters"
    if sum(len(molecules) for molecules in parts.values()) > MAX_REACTION_MOLECULES:
        return f"the scheme has more than {MAX_REACTION_MOLECULES} molecules"
    return None


def reaction_problem(reaction_smiles: str) -> str | None:
    """Perché lo schema non va bene (testo per l'utente), o None se RDKit legge ogni molecola."""
    if problem := reaction_length_problem(reaction_smiles):
        return problem
    parts = split_reaction(reaction_smiles)
    if parts is None:
        return "the scheme must have the form reactants>>products"
    if not any(parts.values()):
        return "the scheme is empty"
    for role, label in (("reactant", "reactant"), ("agent", "agent"), ("product", "product")):
        for smiles in parts[role]:
            if Chem.MolFromSmiles(smiles) is None:
                return f"the {label} {smiles} is not a valid structure"
    return None


_ELEMENT_RE = re.compile(r"([A-Z][a-z]?)(\d*)")
_PART_RE = re.compile(r"^(\d*)(.*)$")


def formula_counts(formula: str) -> Counter | None:
    """ "C12H8N2·H2O" -> Counter({'C': 12, 'H': 10, 'N': 2, 'O': 1}). Il deuterio conta come H."""
    # Rimuove spazi e carica finale (es. "C2H3O2-", "C16H24Cl2Ir2-2")
    text = re.sub(r"[+-]\d*$", "", re.sub(r"\s", "", formula or ""))
    if not text:
        return None
    counts: Counter = Counter()
    for part in re.split(r"[·.*]", text):
        multiplier, body = _PART_RE.match(part).groups()
        factor = int(multiplier) if multiplier else 1
        if _ELEMENT_RE.sub("", body):  # caratteri non riconosciuti (parentesi, ecc.)
            return None
        for element, n in _ELEMENT_RE.findall(body):
            counts["H" if element == "D" else element] += factor * (int(n) if n else 1)
    return counts or None


def hill_formula(formula: str) -> str | None:
    """ "H2O·C2H6O" -> "C2H8O2": ordine di Hill (C, H, poi alfabetico; senza carbonio tutto alfabetico)."""
    counts = formula_counts(formula)
    if counts is None:
        return None
    first = ["C", "H"] if counts.get("C") else []
    order = first + sorted(e for e in counts if e not in first)
    return "".join(e + (str(counts[e]) if counts[e] > 1 else "") for e in order if counts[e])


def same_formula(smiles: str, formula: str | None) -> bool | None:
    """True/False se la struttura ha la formula indicata; None se non si può confrontare."""
    mol = Chem.MolFromSmiles(smiles)
    expected = formula_counts(formula) if formula else None
    if mol is None or expected is None:
        return None
    return formula_counts(rdMolDescriptors.CalcMolFormula(mol)) == expected


# Oltre questi atomi pesanti non si disegna: il tempo di RDKit cresce più che cubicamente (250 atomi
# 0,1-0,8 s, 1000 ~5 s, 2000 ~40 s) e intanto il backend non risponde a nessuno. Il reagentario arriva a 84.
MAX_DRAW_HEAVY_ATOMS = 250
MAX_REACTION_HEAVY_ATOMS = 500  # somma di reagenti, agenti e prodotti
MAX_REACTION_ATOMS = (
    1000  # tutti gli atomi (anche [H]) di uno schema: gli idrogeni soli non sono pesanti
)


# Non metalli: per RDKit un metallo senza legami ([Mg], [Zn], [Pd]) ha elettroni spaiati e lo disegna
# con i puntini ("Mg:"); in uno schema è il metallo e basta
_NON_METALS = frozenset(
    {1, 2, 5, 6, 7, 8, 9, 10, 14, 15, 16, 17, 18, 33, 34, 35, 36, 52, 53, 54, 85, 86}
)


def _without_metal_dots(mol):
    for atom in mol.GetAtoms():
        if atom.GetNumRadicalElectrons() and atom.GetAtomicNum() not in _NON_METALS:
            atom.SetNumRadicalElectrons(0)
            atom.SetNoImplicit(True)
    return mol


# Proprietà di una molecola con le posizioni del disegno dell'editor (_drawn_scheme_mols): i cunei si
# disegnano dove li ha messi chi ha disegnato, non dove li metterebbe RDKit
_AS_DRAWN = "_asDrawn"


def _drawable_mol(smiles: str):
    """Molecola da disegnare, o None se lo SMILES non è valido o la struttura è troppo grande."""
    mol = Chem.MolFromSmiles(smiles)
    if mol is None or mol.GetNumHeavyAtoms() > MAX_DRAW_HEAVY_ATOMS:
        return None
    return _without_metal_dots(mol)


# ---- SVG: corpo di un disegno di RDKit, documento, riquadro ----
def _loosely_sanitized(mol):
    """Una valenza fuori dal comune (disegnata apposta nell'editor) non scarta la molecola."""
    mol.UpdatePropertyCache(strict=False)
    Chem.SanitizeMol(mol, Chem.SANITIZE_ALL ^ Chem.SANITIZE_PROPERTIES, catchErrors=True)
    return mol


def _scheme_mol(smiles: str, explicit_hs: bool = False):
    """Molecola dello schema; una valenza fuori dal comune (disegnata apposta nell'editor) non la scarta.
    explicit_hs: gli idrogeni scritti come atomi ([H]) restano atomi, come nel disegno dell'editor."""
    params = Chem.SmilesParserParams()
    params.removeHs = not explicit_hs
    mol = Chem.MolFromSmiles(smiles, params)
    if mol is not None:
        return _without_metal_dots(mol)
    mol = Chem.MolFromSmiles(smiles, sanitize=False)
    if mol is None:
        return None
    return _without_metal_dots(_loosely_sanitized(mol))


def _scheme_mols(reaction_smiles: str, ket: str | None = None) -> dict[str, list] | None:
    """Le molecole dello schema per ruolo, o None se non è uno schema, una molecola non si legge o lo
    schema è troppo grande (MAX_REACTION_HEAVY_ATOMS). ket: il disegno dello schema salvato dall'editor;
    se è lo schema di reaction_smiles le molecole hanno le posizioni e l'ordine del disegno."""
    parts = split_reaction(reaction_smiles)
    if parts is None or not (parts["reactant"] or parts["product"]):
        return None
    mols: dict[str, list] = {role: [] for role in REACTION_ROLES}
    heavy = atoms = 0
    for role in REACTION_ROLES:
        for smiles in parts[role]:
            mol = _scheme_mol(smiles)
            if mol is None:
                return None
            heavy += mol.GetNumHeavyAtoms()
            atoms += mol.GetNumAtoms()
            if heavy > MAX_REACTION_HEAVY_ATOMS or atoms > MAX_REACTION_ATOMS:
                return None
            mols[role].append(mol)
    return (_drawn_scheme_mols(ket, parts) if ket else None) or mols


# ---- Lo schema com'è disegnato nell'editor ----
# Il KET di Ketcher (JSON) elenca in root.nodes le molecole ({"$ref": "mol0"}: atoms con label, location
# [x, y, z], charge…; bonds con type, atoms, stereo), le frecce e i più. L'asse y va verso l'alto, come nei
# molfile e nei conformeri di RDKit (sul canvas di Ketcher va verso il basso: lo gira quando salva).
# Dal disegno vengono la geometria (posizione degli atomi, cunei), l'ordine delle molecole e quali frammenti
# stanno insieme (un sale disegnato come due ioni: nello SMILES dell'editor sono due molecole); la chimica
# resta quella del reaction SMILES salvato: i frammenti del disegno devono essere quelli dello schema, ruolo
# per ruolo e atomo per atomo, altrimenti lo schema si disegna dallo SMILES come se il disegno non ci fosse.

_ELEMENT_NUMBERS = {
    Chem.GetPeriodicTable().GetElementSymbol(number): number for number in range(1, 119)
}
_HYDROGEN_ISOTOPES = {"D": 2, "T": 3}
_KET_BOND_TYPES = {
    1: Chem.BondType.SINGLE,
    2: Chem.BondType.DOUBLE,
    3: Chem.BondType.TRIPLE,
    4: Chem.BondType.AROMATIC,
    9: Chem.BondType.DATIVE,
}
# "stereo" di un legame del KET, come nei molfile: 1 cuneo pieno, 6 cuneo tratteggiato, 4 ondulato, 3 doppio
# legame incrociato; il cuneo parte dal primo atomo del legame. RDKit li ridisegna da questa proprietà.
_KET_BOND_STEREO = frozenset({1, 3, 4, 6})
_MOLFILE_STEREO = "_MolFileBondStereo"
# Atomi più vicini di così (in lunghezze di legame) non sono un disegno: un gruppo ripetuto o
# un'abbreviazione chiusa di Ketcher, che tiene i suoi atomi uno sull'altro o sopra quelli vicini
_MIN_ATOM_DISTANCE = 0.25
# Né un disegno più largo o più alto di (atomi + _SPAN_MARGIN) lunghezze di legame, o con un'area oltre
# _AREA_PER_ATOM volte tanto: è un atomo trascinato lontano, non una molecola (la tela del PNG, a 384 dpi,
# arrivava a 10.000 × 10.000 pixel e a più di un GB di memoria con un butano e un atomo a 130 legami)
_SPAN_MARGIN = 10
_AREA_PER_ATOM = 30
# Abbreviazioni chiuse del disegno (S-group SUP di Ketcher: Boc, OTs, Ph, CO2Me…): nell'immagine sono un
# atomo con l'etichetta, come nell'editor. Il nome finisce nell'etichetta: solo lettere, cifre, (, ), + e -.
_ABBREVIATION_NAME = re.compile(r"[A-Za-z0-9()+\-]{1,20}")
# Etichette di RDKit per le abbreviazioni che conosce (CO2Et: CO<sub>2</sub>Et, a sinistra EtO<sub>2</sub>C)
_KNOWN_ABBREVIATIONS = {
    abbreviation.label: (
        abbreviation.displayLabel,
        abbreviation.displayLabelW or abbreviation.displayLabel,
    )
    for abbreviation in rdAbbreviations.GetDefaultAbbreviations()
}
# Un atomo di attacco davanti a un gruppo (OTs, NHBoc, OTBS): con il legame a destra va in coda (TsO)
_ATTACHED_BY = re.compile(r"(NH|N|O|S)([A-Z][A-Za-z]*)")


def _finite(value) -> float:
    number = float(value)
    if not math.isfinite(number):
        raise ValueError("coordinate")
    return number


def _ket_abbreviations(molecule: dict, count: int, bonds: list) -> list[tuple[str, list[int], int]]:
    """Le abbreviazioni chiuse di una molecola del KET (S-group SUP non espansi): (nome, atomi, atomo
    dell'etichetta) sugli indici della molecola. L'atomo dell'etichetta è quello dove la scrive Ketcher
    (getContractedPosition di ketcher-core): il primo punto di attacco, altrimenti l'atomo legato al resto
    della molecola, altrimenti il primo. Un gruppo che non si legge, con un nome che non è un'etichetta o
    con atomi già in un altro si ignora: i suoi atomi restano atomi."""
    found, taken = [], set()
    for sgroup in molecule.get("sgroups") or ():
        if not isinstance(sgroup, dict) or sgroup.get("type") != "SUP" or sgroup.get("expanded"):
            continue
        name = str(sgroup.get("name") or "").strip()
        try:
            group = [int(index) for index in sgroup.get("atoms") or ()]
            points = [
                int(point["attachmentAtom"]) for point in sgroup.get("attachmentPoints") or ()
            ]
        except (ValueError, KeyError, TypeError):
            continue
        inside = set(group)
        if (
            not _ABBREVIATION_NAME.fullmatch(name)
            or not group
            or len(inside) != len(group)
            or inside & taken
            or not all(0 <= index < count for index in group)
        ):
            continue
        outward = [
            begin if begin in inside else end
            for begin, end, _, _ in bonds
            if (begin in inside) != (end in inside)
        ]
        anchor = (
            points[0] if points and points[0] in inside else outward[-1] if outward else group[0]
        )
        taken |= inside
        found.append((name, group, anchor))
    return found


def _hidden(fragment) -> set[int]:
    """Gli atomi del frammento nascosti nelle sue abbreviazioni chiuse (tutti tranne quello dell'etichetta):
    l'editor non li mostra, e dove stanno nel KET non conta (Ketcher li lascia anche uno sull'altro)."""
    return {index for _, group, anchor in fragment[2] for index in group if index != anchor}


def _ket_fragments(molecule: dict) -> list[tuple[list, list, list]]:
    """I frammenti connessi di una molecola del KET (per l'editor ognuno è un componente dello schema):
    (atomi, legami, abbreviazioni) con atomi (numero atomico, carica, isotopo, x, y), legami (inizio, fine,
    tipo, stereo) e abbreviazioni chiuse (nome, atomi, atomo dell'etichetta) sugli indici degli atomi del
    frammento. Un'etichetta che non è un elemento è un atomo qualsiasi (*)."""
    atoms = []
    for atom in molecule["atoms"]:
        label = atom.get("label")
        number = 1 if label in _HYDROGEN_ISOTOPES else _ELEMENT_NUMBERS.get(label, 0)
        charge, isotope = (
            int(atom.get("charge") or 0),
            _HYDROGEN_ISOTOPES.get(label) or int(atom.get("isotope") or 0),
        )
        if abs(charge) > 20 or not 0 <= isotope < 1000:
            raise ValueError("atom")
        atoms.append(
            (number, charge, isotope, _finite(atom["location"][0]), _finite(atom["location"][1]))
        )
    group = list(range(len(atoms)))  # di ogni atomo, un atomo dello stesso frammento (union-find)

    def root(index: int) -> int:
        while group[index] != index:
            group[index] = index = group[group[index]]
        return index

    bonds = []
    for bond in molecule.get("bonds") or ():
        begin, end = (int(index) for index in bond["atoms"])
        if begin == end or not (0 <= begin < len(atoms) and 0 <= end < len(atoms)):
            raise ValueError("bond")
        bonds.append((begin, end, int(bond["type"]), int(bond.get("stereo") or 0)))
        group[root(begin)] = root(end)
    members: dict[int, list[int]] = {}
    for index in range(len(atoms)):
        members.setdefault(root(index), []).append(index)
    bonds_of: dict[int, list] = {key: [] for key in members}
    for bond in bonds:
        bonds_of[root(bond[0])].append(bond)
    local = {
        index: position for indices in members.values() for position, index in enumerate(indices)
    }
    abbreviations_of: dict[int, list] = {key: [] for key in members}
    for name, hidden_in, anchor in _ket_abbreviations(molecule, len(atoms), bonds):
        key = root(anchor)
        if all(
            root(index) == key for index in hidden_in
        ):  # un'abbreviazione sta in un frammento solo
            abbreviations_of[key].append(
                (name, [local[index] for index in hidden_in], local[anchor])
            )
    return [
        (
            [atoms[index] for index in indices],
            [
                (local[begin], local[end], kind, stereo)
                for begin, end, kind, stereo in bonds_of[key]
            ],
            abbreviations_of[key],
        )
        for key, indices in members.items()
    ]


def _ket_drawing(ket: str) -> tuple[list, list[float], list[float]] | None:
    """Il disegno salvato: (frammenti, x degli estremi della prima freccia, x dei più), o None se il KET
    non si legge o non ha molecole e una freccia."""
    try:
        document = json.loads(ket)
        molecules, arrow, pluses = [], None, []
        for node in document["root"]["nodes"]:
            if "$ref" in node:
                molecule = document[node["$ref"]]
                if molecule.get("type") == "molecule":
                    molecules.append(molecule)
            elif node.get("type") == "arrow" and arrow is None:
                arrow = [_finite(point["x"]) for point in node["data"]["pos"]]
            elif node.get("type") == "plus":
                pluses.append(_finite(node["location"][0]))
        # Più atomi di qualsiasi schema (MAX_REACTION_ATOMS), o più legami di quanti ne abbiano tanti atomi: non è
        # il disegno dello SMILES, e le abbreviazioni costano gruppi × legami (16.000 atomi, ognuno in un S-group:
        # 70 s di backend occupato a ogni immagine). Si conta prima di leggere i frammenti
        if (
            sum(len(molecule["atoms"]) for molecule in molecules) > MAX_REACTION_ATOMS
            or sum(len(molecule.get("bonds") or ()) for molecule in molecules)
            > 2 * MAX_REACTION_ATOMS
        ):
            return None
        fragments = [fragment for molecule in molecules for fragment in _ket_fragments(molecule)]
    except (ValueError, KeyError, TypeError, IndexError, AttributeError, RecursionError):
        return None
    return (fragments, arrow, pluses) if fragments and arrow else None


def _drawn_molecules(
    fragments: list, arrow: list[float], pluses: list[float]
) -> dict[str, list[list]]:
    """Le molecole del disegno per ruolo, da sinistra a destra, come le vede l'editor (getLayout di
    ketcherBridge.js, groupSalts di ComponentLabels.jsx): a sinistra della freccia i reagenti, a destra i
    prodotti, in mezzo gli agenti; i frammenti di reagenti o di prodotti senza un più in mezzo sono una
    molecola sola (un sale disegnato come due ioni), come per Indigo. Due molecole neutre lontane senza il più
    l'editor le separa già nelle etichette e il più lo aggiunge quando salva (plusesBetweenMolecules di
    schemeMerge.js): nei disegni salvati da allora c'è. Ogni molecola è la lista dei suoi frammenti."""

    def center(fragment) -> float:
        hidden = _hidden(fragment)
        shown = [atom[3] for index, atom in enumerate(fragment[0]) if index not in hidden]
        return sum(shown) / len(shown)

    low, high = min(arrow), max(arrow)
    molecules: dict[str, list[list]] = {role: [] for role in REACTION_ROLES}
    salts: dict[tuple[str, int], list] = {}
    for fragment in sorted(fragments, key=center):
        x = center(fragment)
        role = "reactant" if x < low else "product" if x > high else "agent"
        slot = (role, sum(1 for plus in pluses if plus < x))
        if role != "agent" and slot in salts:
            salts[slot].append(fragment)
            continue
        molecule = [fragment]
        if role != "agent":
            salts[slot] = molecule
        molecules[role].append(molecule)
    return molecules


def _bond_lengths(fragments: list) -> list[float]:
    """Le lunghezze dei legami che si vedono (non quelli degli atomi nascosti nelle abbreviazioni)."""
    lengths = []
    for fragment in fragments:
        atoms, bonds, _ = fragment
        hidden = _hidden(fragment)
        lengths += [
            math.dist(atoms[begin][3:], atoms[end][3:])
            for begin, end, _, _ in bonds
            if begin not in hidden and end not in hidden
        ]
    return lengths


def _abbreviation_labels(name: str) -> tuple[str, str]:
    """L'etichetta di un'abbreviazione con il legame a sinistra e con il legame a destra, con i numeri in
    pedice (CO2Me, NO2): quelle di RDKit se la conosce, altrimenti l'atomo di attacco in testa passa in coda
    quando il legame arriva da destra (OTs -> TsO)."""
    if name in _KNOWN_ABBREVIATIONS:
        return _KNOWN_ABBREVIATIONS[name]
    label = re.sub(r"(\d+)", r"<sub>\1</sub>", name)
    if found := _ATTACHED_BY.fullmatch(name):
        return label, found.group(2) + found.group(1)
    return label, label


def _condense(mol: Chem.RWMol, abbreviations: list[tuple[str, list[int], int]]) -> None:
    """Ogni abbreviazione chiusa diventa l'atomo della sua etichetta (atomLabel), dove la scrive l'editor; gli
    altri suoi atomi si tolgono e i loro legami verso il resto della molecola passano a quell'atomo. Come
    CondenseAbbreviationSubstanceGroups di RDKit, che però sceglie lui l'atomo che resta e, senza i legami
    del gruppo segnati, stacca l'abbreviazione dalla molecola."""
    removed = set()
    for name, group, anchor in abbreviations:
        inside = set(group)
        links = [
            (bond.GetOtherAtomIdx(index), bond.GetBondType())
            for index in group
            if index != anchor
            for bond in mol.GetAtomWithIdx(index).GetBonds()
            if bond.GetOtherAtomIdx(index) not in inside
        ]
        for other, kind in links:
            if mol.GetBondBetweenAtoms(anchor, other) is None:
                mol.AddBond(
                    anchor, other, Chem.BondType.SINGLE if kind == Chem.BondType.AROMATIC else kind
                )
        atom = mol.GetAtomWithIdx(anchor)
        atom.SetAtomicNum(0)
        atom.SetFormalCharge(0)
        atom.SetIsotope(0)
        atom.SetIsAromatic(False)
        atom.SetNoImplicit(True)
        atom.SetNumExplicitHs(0)
        atom.SetNumRadicalElectrons(0)
        atom.SetAtomMapNum(0)
        atom.SetChiralTag(Chem.ChiralType.CHI_UNSPECIFIED)
        east, west = _abbreviation_labels(name)
        atom.SetProp("atomLabel", name)
        atom.SetProp("_displayLabel", east)
        atom.SetProp("_displayLabelW", west)
        for bond in atom.GetBonds():
            bond.SetIsAromatic(False)
        removed |= inside - {anchor}
    for index in sorted(removed, reverse=True):
        mol.RemoveAtom(index)


def _drawn_mol(molecule: list):
    """La molecola del disegno com'è nel KET (elementi, cariche, isotopi, legami con i loro cunei), ancora
    senza posizioni, o None se ha un legame che RDKit non conosce (legami di ricerca, a idrogeno)."""
    mol = Chem.RWMol()
    for atoms, bonds, _ in molecule:
        first = mol.GetNumAtoms()
        for number, charge, isotope, _, _ in atoms:
            atom = Chem.Atom(number)
            atom.SetFormalCharge(charge)
            atom.SetIsotope(isotope)
            mol.AddAtom(atom)
        for begin, end, kind, stereo in bonds:
            if kind not in _KET_BOND_TYPES:
                return None
            try:
                bond = mol.GetBondWithIdx(
                    mol.AddBond(first + begin, first + end, _KET_BOND_TYPES[kind]) - 1
                )
            except RuntimeError:  # due legami tra gli stessi due atomi
                return None
            if kind == 4:
                for part in (bond, bond.GetBeginAtom(), bond.GetEndAtom()):
                    part.SetIsAromatic(True)
            if stereo in _KET_BOND_STEREO:
                bond.SetIntProp(_MOLFILE_STEREO, stereo)
                if (
                    stereo == 4
                ):  # come fa RDKit leggendo un molfile: è da qui che ridisegna il legame ondulato
                    bond.SetIntProp("_UnknownStereo", 1)
    return mol


def _skeleton_order(mol) -> tuple[str, list[int]] | None:
    """Lo SMILES canonico dello scheletro di mol (elementi, cariche, isotopi, legami; senza idrogeni,
    radicali, mappatura e stereochimica) e l'ordine in cui vi compaiono i suoi atomi; None se RDKit non
    lo scrive."""
    skeleton = Chem.Mol(mol)
    for atom in skeleton.GetAtoms():
        atom.SetNoImplicit(True)
        atom.SetNumExplicitHs(0)
        atom.SetNumRadicalElectrons(0)
        atom.SetAtomMapNum(0)
        atom.SetChiralTag(Chem.ChiralType.CHI_UNSPECIFIED)
    for bond in skeleton.GetBonds():
        bond.SetStereo(Chem.BondStereo.STEREONONE)
        bond.SetBondDir(Chem.BondDir.NONE)
    try:
        skeleton.UpdatePropertyCache(strict=False)
        smiles = Chem.MolToSmiles(skeleton)
        order = list(skeleton.GetPropsAsDict(True, True)["_smilesAtomOutputOrder"])
    except (ValueError, RuntimeError, KeyError):
        return None
    return smiles, order


def _atom_mapping(drawn, mol) -> tuple[int, ...] | None:
    """Per ogni atomo della molecola disegnata l'atomo di mol (la molecola dello SMILES) che gli
    corrisponde, o None se non sono la stessa molecola: stessi elementi, cariche, isotopi e legami (gli
    idrogeni impliciti e i radicali li dice lo SMILES).

    Il confronto è tra gli SMILES canonici dei due scheletri: se coincidono, l'atomo k-esimo scritto
    nell'uno corrisponde al k-esimo dell'altro. Una ricerca di sottostruttura (VF2) tra due grafi grandi e
    regolari (n carboni con tre legami ciascuno) è esponenziale, anche quando sono la stessa molecola con
    gli atomi in un altro ordine: con un centinaio di atomi teneva il backend occupato per minuti."""
    if drawn.GetNumAtoms() != mol.GetNumAtoms() or drawn.GetNumBonds() != mol.GetNumBonds():
        return None
    probe = Chem.Mol(drawn)  # con gli anelli aromatici riconosciuti come in mol
    if Chem.SanitizeMol(probe, catchErrors=True) != Chem.SANITIZE_NONE:
        probe = _loosely_sanitized(Chem.Mol(drawn))
    drawn_order, twin_order = _skeleton_order(probe), _skeleton_order(mol)
    if drawn_order is None or twin_order is None or drawn_order[0] != twin_order[0]:
        return None
    match = [0] * probe.GetNumAtoms()
    for index, twin in zip(drawn_order[1], twin_order[1], strict=True):
        match[index] = twin
    return tuple(match)


def _overlapping(points: list[tuple[float, float]], limit: float) -> bool:
    """True se due punti sono più vicini di limit."""
    points = sorted(points)
    for index, (x, y) in enumerate(points):
        for other_x, other_y in points[index + 1 :]:
            if other_x - x > limit:
                break
            if math.hypot(other_x - x, other_y - y) <= limit:
                return True
    return False


def _placed(molecule: list, hydrogens: list[tuple[int, int, int]], unit: float):
    """La molecola disegnata pronta per RDKit: gli atomi dove sono nel disegno, alla scala dei disegni di
    RDKit (il suo legame tipico lungo 1,5; unit se non ha legami), con gli idrogeni, i radicali e la
    mappatura dello SMILES (hydrogens, atomo per atomo). I doppi legami degli anelli restano dove sono
    disegnati (non la si aromatizza). Le abbreviazioni chiuse restano un atomo con l'etichetta (_condense).
    None se le posizioni non sono un disegno (atomi uno sull'altro o sparsi lontano): degli atomi nascosti
    nelle abbreviazioni non si guarda la posizione."""
    points, shown, abbreviations = [], [], []
    for fragment in molecule:
        first, hidden = len(points), _hidden(fragment)
        points += [atom[3:] for atom in fragment[0]]
        shown += [atom[3:] for index, atom in enumerate(fragment[0]) if index not in hidden]
        abbreviations += [
            (name, [first + index for index in group], first + anchor)
            for name, group, anchor in fragment[2]
        ]
    lengths = _bond_lengths(molecule)
    unit = statistics.median(lengths) if lengths else unit
    if unit < 1e-6 or _overlapping(shown, _MIN_ATOM_DISTANCE * unit):
        return None
    span_x = (max(x for x, _ in shown) - min(x for x, _ in shown)) / unit
    span_y = (max(y for _, y in shown) - min(y for _, y in shown)) / unit
    allowed = len(shown) + _SPAN_MARGIN
    if max(span_x, span_y) > allowed or span_x * span_y > _AREA_PER_ATOM * allowed:
        return None
    drawn = _drawn_mol(molecule)
    conformer = Chem.Conformer(len(points))
    conformer.Set3D(False)
    for index, (x, y) in enumerate(points):
        conformer.SetAtomPosition(
            index, Point3D(x * _RDKIT_BOND / unit, y * _RDKIT_BOND / unit, 0.0)
        )
    drawn.AddConformer(conformer, assignId=True)
    for atom, (count, radicals, mapped) in zip(drawn.GetAtoms(), hydrogens):  # noqa: B905
        atom.SetNoImplicit(True)
        atom.SetNumExplicitHs(count)
        atom.SetNumRadicalElectrons(radicals)
        atom.SetAtomMapNum(mapped)
    _condense(drawn, abbreviations)
    placed = drawn.GetMol()
    placed.UpdatePropertyCache(strict=False)
    Chem.GetSymmSSSR(placed)  # gli anelli: da che parte va la seconda linea di un doppio legame
    placed.SetBoolProp(_AS_DRAWN, True)
    return placed


def _smiles_fragments(molecules: list[str]) -> list | None:
    """I frammenti connessi delle molecole di un ruolo dello schema, con gli idrogeni disegnati come atomi;
    None se una molecola non si legge."""
    fragments = []
    for smiles in molecules:
        mol = _scheme_mol(smiles, explicit_hs=True)
        if mol is None:
            return None
        for fragment in Chem.GetMolFrags(mol, asMols=True, sanitizeFrags=False):
            fragment.UpdatePropertyCache(strict=False)
            Chem.GetSymmSSSR(fragment)
            fragments.append(fragment)
    return fragments


def _drawn_scheme_mols(ket: str, parts: dict[str, list[str]]) -> dict[str, list] | None:
    """Le molecole dello schema come sono nel disegno dell'editor, per ruolo e da sinistra a destra; None
    se il disegno non si legge o non è lo schema di parts (le molecole del reaction SMILES): lo schema si
    disegna allora dallo SMILES. Una molecola le cui posizioni non sono un disegno la dispone RDKit."""
    drawing = _ket_drawing(ket)
    if drawing is None:
        return None
    fragments, arrow, pluses = drawing
    molecules = _drawn_molecules(fragments, arrow, pluses)
    lengths = _bond_lengths(fragments)
    unit = statistics.median(lengths) if lengths else 1.0  # il legame di Ketcher è lungo 1
    placed: dict[str, list] = {role: [] for role in REACTION_ROLES}
    for role in REACTION_ROLES:
        twins = _smiles_fragments(parts[role])
        if twins is None or len(twins) != sum(len(molecule) for molecule in molecules[role]):
            return None
        for molecule in molecules[role]:
            found, hydrogens = [], []
            for fragment in molecule:
                drawn = _drawn_mol([fragment])
                for position, twin in enumerate(twins if drawn is not None else ()):  # noqa: B007
                    if mapping := _atom_mapping(drawn, twin):
                        break
                else:
                    return None
                found.append(twins.pop(position))
                atoms = [twin.GetAtomWithIdx(index) for index in mapping]
                hydrogens += [
                    (atom.GetTotalNumHs(), atom.GetNumRadicalElectrons(), atom.GetAtomMapNum())
                    for atom in atoms
                ]
            mol = _placed(molecule, hydrogens, unit) or _scheme_mol(
                ".".join(Chem.MolToSmiles(twin) for twin in found)
            )
            if mol is None:
                return None
            placed[role].append(mol)
    return placed


def scheme_drawing_matches(ket: str, reaction_smiles: str) -> bool:
    """True se il disegno (KET) è lo schema di reaction_smiles: lo si legge, ogni molecola del reaction SMILES ha il
    suo frammento nel ruolo che dice il disegno e viceversa. Il controllo del disegno aggiornato dopo un'aggiunta."""
    parts = split_reaction(reaction_smiles)
    return parts is not None and _drawn_scheme_mols(ket, parts) is not None
