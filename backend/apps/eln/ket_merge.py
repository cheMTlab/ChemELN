# ruff: noqa: E501, B905, S110 - ported from abspace (comments kept as written)
"""Una molecola aggiunta allo schema di reazione, nel reaction SMILES e nel disegno (KET di Ketcher).

add_to_reaction_ket è il porting di addToReactionKet (src/frontend/src/shared/structure-editor/schemeMerge.js),
con le stesse regole e le stesse costanti: le molecole entrano nell'ordine della tabella, i reagenti a destra
dell'ultimo reagente (la freccia e quello che la segue si spostano a destra quanto serve) e i prodotti a destra
dell'ultimo, ognuno con il suo più; gli agenti (catalizzatori) sopra la freccia, uno sopra l'altro. Se un agente è più largo della freccia, la freccia si allunga e si sposta a
destra quello che sta oltre la sua punta. Senza freccia se ne disegna una a destra del disegno (quello che c'è
diventa i reagenti), o da sola se il disegno è vuoto.

I ruoli seguono la regola dell'editor e del server (_drawn_molecules di structures.py): centro degli atomi a
sinistra della freccia = reagente, a destra = prodotto, in mezzo = agente. Le coordinate del KET sono quelle
della chimica (y verso l'alto), le stesse per atomi, freccia e più.

molecule_ket disegna la molecola da uno SMILES con le coordinate 2D di RDKit, alla lunghezza di legame di Ketcher.
"""

import copy
import json
import statistics

from rdkit import Chem
from rdkit.Chem import rdDepictor

from .chem import REACTION_ROLES, scheme_drawing_matches, split_reaction

PLUS_GAP = 0.8  # dal bordo di una molecola al centro del più, in lunghezze di legame
ARROW_GAP = 1.0  # dal bordo di una molecola alla punta della freccia
AGENT_GAP = 0.5  # tra la freccia e il primo agente, e tra un agente e l'altro
AGENT_MARGIN = 0.5  # tra un agente e le punte della freccia
ARROW_LENGTH = 4.0  # freccia nuova
SALT_GAP = 1.5  # tra i bordi dei frammenti di un sale (acetato di palladio: acetato, acetato, Pd)

# Dove va nello schema una riga della stechiometria (solventi e condizioni non si disegnano)
ROW_SCHEME_ROLES = {"reactant": "reactant", "catalyst": "agent", "product": "product"}


# ---------------------------------------------------------------------------
# Porting di schemeMerge.js
# ---------------------------------------------------------------------------


def _molecules_of(doc: dict) -> list[dict]:
    found = []
    for node in (doc.get("root") or {}).get("nodes") or []:
        ref = node.get("$ref") if isinstance(node, dict) else None
        molecule = doc.get(ref) if ref else None
        if isinstance(molecule, dict) and molecule.get("type") == "molecule":
            found.append(molecule)
    return found


def _points_of(mols: list[dict]) -> list[list[float]]:
    return [
        atom["location"]
        for mol in mols
        for atom in mol.get("atoms") or []
        if isinstance(atom.get("location"), list)
    ]


def _box_of(points: list[list[float]]):
    if not points:
        return None
    xs, ys = [p[0] for p in points], [p[1] for p in points]
    return min(xs), max(xs), min(ys), max(ys)  # min x, max x, min y, max y


def _center_of(mol: dict) -> tuple[float, float]:
    points = _points_of([mol])
    return sum(p[0] for p in points) / len(points), sum(p[1] for p in points) / len(points)


def _median_bond(mols: list[dict]) -> float | None:
    lengths = []
    for mol in mols:
        atoms = mol.get("atoms") or []
        for bond in mol.get("bonds") or []:
            ends = [
                atoms[i].get("location") if isinstance(i, int) and 0 <= i < len(atoms) else None
                for i in bond.get("atoms") or []
            ]
            if len(ends) >= 2 and isinstance(ends[0], list) and isinstance(ends[1], list):
                lengths.append(
                    ((ends[0][0] - ends[1][0]) ** 2 + (ends[0][1] - ends[1][1]) ** 2) ** 0.5
                )
    valid = sorted(length for length in lengths if length > 1e-6)
    return valid[len(valid) // 2] if valid else None


def _moved(mol: dict, scale: float, dx: float, dy: float, selected: bool = False) -> dict:
    """La molecola scalata attorno all'origine e poi spostata; selected: atomi e legami selezionati."""
    copy_ = copy.deepcopy(mol)
    for atom in copy_.get("atoms") or []:
        location = atom.get("location")
        if isinstance(location, list):
            x, y = location[0], location[1]
            z = location[2] if len(location) > 2 else 0
            atom["location"] = [x * scale + dx, y * scale + dy, z]
        if selected:
            atom["selected"] = True
    if selected:
        for bond in copy_.get("bonds") or []:
            bond["selected"] = True
    flag = copy_.get("stereoFlagPosition")
    if (
        isinstance(flag, dict)
        and isinstance(flag.get("x"), (int, float))
        and isinstance(flag.get("y"), (int, float))
    ):
        copy_["stereoFlagPosition"] = {
            **flag,
            "x": flag["x"] * scale + dx,
            "y": flag["y"] * scale + dy,
        }
    return copy_


def _unselect(doc: dict) -> None:
    """Toglie la selezione di adesso: alla fine restano selezionate solo le molecole aggiunte."""
    for node in doc["root"]["nodes"]:
        if isinstance(node, dict):
            node.pop("selected", None)
    for mol in _molecules_of(doc):
        for atom in mol.get("atoms") or []:
            atom.pop("selected", None)
        for bond in mol.get("bonds") or []:
            bond.pop("selected", None)


def _free_key(doc: dict) -> str:
    index = 0
    while doc.get(f"mol{index}") is not None:
        index += 1
    return f"mol{index}"


def _shift_right(doc: dict, x: float, delta: float, except_node) -> None:
    """Sposta a destra di delta tutto quello che sta oltre x (molecole per il centro degli atomi, come i ruoli)."""
    for node in doc["root"]["nodes"]:
        if node is except_node or not isinstance(node, dict):
            continue
        ref = node.get("$ref")
        if ref:
            mol = doc.get(ref)
            if (
                isinstance(mol, dict)
                and mol.get("type") == "molecule"
                and _points_of([mol])
                and _center_of(mol)[0] > x
            ):
                doc[ref] = _moved(mol, 1, delta, 0)
            continue
        data = node.get("data") if isinstance(node.get("data"), dict) else {}
        kind = node.get("type")
        if kind == "plus":
            location = node.get("location")
            if isinstance(location, list) and location[0] > x:
                node["location"] = [location[0] + delta, *location[1:]]
        elif kind == "text":
            position = data.get("position")
            if (
                isinstance(position, dict)
                and isinstance(position.get("x"), (int, float))
                and position["x"] > x
            ):
                data["position"] = {**position, "x": position["x"] + delta}
                if isinstance(data.get("pos"), list):
                    data["pos"] = [{**p, "x": p["x"] + delta} for p in data["pos"]]
        elif kind in ("arrow", "simpleObject") and isinstance(data.get("pos"), list):
            if min(p["x"] for p in data["pos"]) > x:
                data["pos"] = [{**p, "x": p["x"] + delta} for p in data["pos"]]


def add_to_reaction_ket(drawing: dict | None, additions: list[dict]) -> dict:
    """drawing: il KET del disegno (dict, None se vuoto); additions: [{"role": "reactant" | "agent" | "product",
    "ket": KET della molecola}] (le sue coordinate, anche più frammenti: un sale resta insieme). Restituisce il
    KET nuovo; il disegno di partenza non cambia."""
    doc = copy.deepcopy(drawing) if drawing else {}
    doc["root"] = {**(doc.get("root") or {})}
    doc["root"]["nodes"] = list(doc["root"].get("nodes") or [])
    nodes = doc["root"]["nodes"]
    _unselect(doc)

    existing = [mol for mol in _molecules_of(doc) if _points_of([mol])]
    unit = _median_bond(existing) or 1.0  # la lunghezza dei legami del disegno (in Ketcher è 1)

    arrow = next(
        (
            n
            for n in nodes
            if isinstance(n, dict)
            and n.get("type") == "arrow"
            and len((n.get("data") or {}).get("pos") or []) >= 2
        ),
        None,
    )
    if arrow is None:
        box = _box_of(_points_of(existing))
        y = (box[2] + box[3]) / 2 if box else 0.0
        x = box[1] + ARROW_GAP * unit if box else 0.0
        arrow = {
            "type": "arrow",
            "data": {
                "mode": "open-angle",
                "pos": [{"x": x, "y": y, "z": 0}, {"x": x + ARROW_LENGTH * unit, "y": y, "z": 0}],
            },
        }
        nodes.append(arrow)
    ends = arrow["data"]["pos"]
    low = min(ends[0]["x"], ends[1]["x"])
    high = max(ends[0]["x"], ends[1]["x"])
    axis = (ends[0]["y"] + ends[1]["y"]) / 2

    placed: dict[str, list[dict]] = {"reactant": [], "agent": [], "product": []}
    for mol in existing:
        x = _center_of(mol)[0]
        placed["reactant" if x < low else "product" if x > high else "agent"].append(mol)

    # Ogni molecola alla scala del disegno, ancora attorno all'origine
    blocks = []
    for addition in additions:
        mols = [mol for mol in _molecules_of(addition["ket"]) if _points_of([mol])]
        own = _median_bond(mols)
        scale = unit / own if own else 1.0
        scaled = [_moved(mol, scale, 0, 0) for mol in mols]
        role = addition["role"] if addition["role"] in placed else "reactant"
        box = _box_of(_points_of(scaled))
        if box:
            blocks.append({"role": role, "mols": scaled, "box": box})

    def put(block: dict, dx: float, dy: float) -> None:
        added = [_moved(mol, 1, dx, dy, True) for mol in block["mols"]]
        for mol in added:
            key = _free_key(doc)
            doc[key] = mol
            nodes.append({"$ref": key})
        placed[block["role"]].extend(added)

    def plus(x: float) -> None:
        nodes.append({"type": "plus", "location": [x, axis, 0], "prop": {}, "selected": True})

    def middle_y(box) -> float:
        return (box[2] + box[3]) / 2

    for block in (b for b in blocks if b["role"] == "agent"):
        box = block["box"]
        needed = box[1] - box[0] + 2 * AGENT_MARGIN * unit
        if high - low < needed:
            delta = needed - (high - low)
            _shift_right(doc, high, delta, arrow)
            head = 0 if ends[0]["x"] > ends[1]["x"] else 1
            ends[head] = {**ends[head], "x": ends[head]["x"] + delta}
            high += delta
            placed["product"] = [
                mol for mol in _molecules_of(doc) if _points_of([mol]) and _center_of(mol)[0] > high
            ]
        above = [mol for mol in placed["agent"] if _center_of(mol)[1] >= axis]
        top = max([axis, *(_box_of(_points_of([mol]))[3] for mol in above)])
        put(block, (low + high) / 2 - (box[0] + box[1]) / 2, top + AGENT_GAP * unit - box[2])

    # Un reagente va dopo l'ultimo, nell'ordine della tabella: la freccia e quello che la segue si spostano a
    # destra quanto serve alla molecola nuova
    for block in (b for b in blocks if b["role"] == "reactant"):
        box = block["box"]
        rights = [_box_of(_points_of([mol]))[1] for mol in placed["reactant"]]
        if not rights:
            put(block, low - ARROW_GAP * unit - box[1], axis - middle_y(box))
            continue
        last = max(rights)
        x = last + PLUS_GAP * unit
        left = x + PLUS_GAP * unit
        delta = left + (box[1] - box[0]) + ARROW_GAP * unit - low
        if delta > 0:
            _shift_right(doc, last, delta, arrow)
            for i in (0, 1):
                ends[i] = {**ends[i], "x": ends[i]["x"] + delta}
            low += delta
            high += delta
            others = [
                mol for mol in _molecules_of(doc) if _points_of([mol]) and _center_of(mol)[0] > last
            ]
            placed["agent"] = [mol for mol in others if _center_of(mol)[0] <= high]
            placed["product"] = [mol for mol in others if _center_of(mol)[0] > high]
        plus(x)
        put(block, left - box[0], axis - middle_y(box))

    for block in (b for b in blocks if b["role"] == "product"):
        box = block["box"]
        rights = [_box_of(_points_of([mol]))[1] for mol in placed["product"]]
        left = high + ARROW_GAP * unit
        if rights:
            x = max(rights) + PLUS_GAP * unit
            plus(x)
            left = x + PLUS_GAP * unit
        put(block, left - box[0], axis - middle_y(box))

    return doc


# ---------------------------------------------------------------------------
# La molecola come KET, dalle coordinate 2D di RDKit
# ---------------------------------------------------------------------------

_BOND_TYPES = {
    Chem.BondType.SINGLE: 1,
    Chem.BondType.DOUBLE: 2,
    Chem.BondType.TRIPLE: 3,
    Chem.BondType.DATIVE: 9,
}
_HYDROGEN_LABELS = {2: "D", 3: "T"}
_PERIODIC_TABLE = Chem.GetPeriodicTable()


def _default_hydrogens(atom: Chem.Atom, bond_sum: int) -> int:
    """Gli idrogeni che Ketcher aggiunge da solo a un atomo con questi legami: la valenza normale più bassa che
    li contiene, per l'elemento isoelettronico se l'atomo è carico (N+ come C); nessuno dove la valenza è libera
    (metalli)."""
    number = atom.GetAtomicNum() - atom.GetFormalCharge()
    valences = list(
        _PERIODIC_TABLE.GetValenceList(number if 1 <= number <= 118 else atom.GetAtomicNum())
    )
    if not valences or -1 in valences:
        return 0
    fitting = [value for value in valences if value >= bond_sum]
    return min(fitting) - bond_sum if fitting else 0


def _salt_in_a_row(
    mol: Chem.Mol, points: list[tuple[float, float]], gap: float
) -> list[tuple[float, float]]:
    """I frammenti di un sale (più parti non legate) uno accanto all'altro, alla stessa altezza e a distanza
    `gap` tra i bordi. RDKit li mette vicini, anche sovrapposti in altezza, a 0,6 lunghezze di legame: a quelle
    distanze Indigo (il lettore dei KET di Ketcher) non riconosce più il sale e assegna male i ruoli delle
    altre molecole dello schema."""
    frags = Chem.GetMolFrags(mol)
    if len(frags) < 2:
        return points
    boxes = []
    for atoms in frags:
        xs = [points[i][0] for i in atoms]
        ys = [points[i][1] for i in atoms]
        boxes.append((min(xs), max(xs), (min(ys) + max(ys)) / 2))
    all_y = [y for _, _, y in boxes]
    axis = (min(all_y) + max(all_y)) / 2
    moved = list(points)
    cursor = boxes[0][0]
    for atoms, (low, high, middle) in zip(frags, boxes):
        dx, dy = cursor - low, axis - middle
        for i in atoms:
            moved[i] = (points[i][0] + dx, points[i][1] + dy)
        cursor += (high - low) + gap
    return moved


def molecule_ket(smiles: str) -> dict:
    """Il KET di una molecola (un documento con la sola molecola mol0), dalle coordinate 2D di RDKit scalate alla
    lunghezza di legame 1 di Ketcher, y verso l'alto. Gli atomi hanno etichetta, posizione, carica, isotopo e
    mappatura; la valenza esplicita solo dove gli idrogeni dello SMILES non sono quelli che Ketcher calcola da
    solo. Legami 1, 2, 3 (dopo Kekulize) e dativi; i cunei (stereo 1 pieno, 6 tratteggiato) dalla stereochimica.
    ValueError se la molecola non si può disegnare (struttura non valida, atomi generici, legami speciali)."""
    mol = Chem.MolFromSmiles(smiles)
    if mol is None or mol.GetNumAtoms() == 0:
        raise ValueError("structure")
    rdDepictor.Compute2DCoords(mol)
    conformer = mol.GetConformer()
    Chem.WedgeMolBonds(mol, conformer)
    Chem.Kekulize(mol, clearAromaticFlags=True)

    points = [
        (conformer.GetAtomPosition(i).x, conformer.GetAtomPosition(i).y)
        for i in range(mol.GetNumAtoms())
    ]
    lengths = [
        (
            (points[b.GetBeginAtomIdx()][0] - points[b.GetEndAtomIdx()][0]) ** 2
            + (points[b.GetBeginAtomIdx()][1] - points[b.GetEndAtomIdx()][1]) ** 2
        )
        ** 0.5
        for b in mol.GetBonds()
    ]
    lengths = [length for length in lengths if length > 1e-6]
    scale = 1 / statistics.median(lengths) if lengths else 1.0
    points = _salt_in_a_row(mol, points, SALT_GAP / scale)

    atoms = []
    for atom, (x, y) in zip(mol.GetAtoms(), points):
        number, isotope = atom.GetAtomicNum(), atom.GetIsotope()
        if number == 0:
            raise ValueError("atom")
        ket_atom: dict = {
            "label": _HYDROGEN_LABELS.get(isotope, "H")
            if number == 1 and isotope in _HYDROGEN_LABELS
            else atom.GetSymbol()
        }
        ket_atom["location"] = [round(x * scale, 6) + 0.0, round(y * scale, 6) + 0.0, 0]
        if atom.GetFormalCharge():
            ket_atom["charge"] = atom.GetFormalCharge()
        if isotope and not (number == 1 and isotope in _HYDROGEN_LABELS):
            ket_atom["isotope"] = isotope
        if atom.GetAtomMapNum():
            ket_atom["mapping"] = atom.GetAtomMapNum()
        bond_sum = 0
        for bond in atom.GetBonds():
            if bond.GetBondType() not in _BOND_TYPES:
                raise ValueError("bond")
            bond_sum += (
                _BOND_TYPES[bond.GetBondType()] if bond.GetBondType() != Chem.BondType.DATIVE else 0
            )
        hydrogens = atom.GetTotalNumHs()
        if hydrogens != _default_hydrogens(atom, bond_sum):
            ket_atom["explicitValence"] = bond_sum + hydrogens
        atoms.append(ket_atom)

    bonds = []
    for bond in mol.GetBonds():
        if bond.GetBondType() not in _BOND_TYPES:
            raise ValueError("bond")
        ket_bond: dict = {
            "type": _BOND_TYPES[bond.GetBondType()],
            "atoms": [bond.GetBeginAtomIdx(), bond.GetEndAtomIdx()],
        }
        if bond.GetBondDir() == Chem.BondDir.BEGINWEDGE:
            ket_bond["stereo"] = 1
        elif bond.GetBondDir() == Chem.BondDir.BEGINDASH:
            ket_bond["stereo"] = 6
        bonds.append(ket_bond)

    body: dict = {"type": "molecule", "atoms": atoms}
    if bonds:
        body["bonds"] = bonds
    return {"root": {"nodes": [{"$ref": "mol0"}]}, "mol0": body}


# ---------------------------------------------------------------------------
# Reaction SMILES e disegno insieme
# ---------------------------------------------------------------------------


def reaction_with_molecule(reaction_smiles: str | None, smiles: str, role: str) -> str:
    """Il reaction SMILES con la molecola in coda alla sua parte, nell'ordine della tabella (come il disegno: i
    reagenti dopo l'ultimo); senza schema "CCO>>" o ">>c1ccccc1". Una molecola con più frammenti (un sale) si
    raggruppa tra parentesi, come la scrive Ketcher. ValueError se lo schema che c'è non è nella forma
    reagenti>agenti>prodotti."""
    parts = (
        split_reaction(reaction_smiles)
        if reaction_smiles and reaction_smiles.strip()
        else {r: [] for r in REACTION_ROLES}
    )
    if parts is None:
        raise ValueError("scheme")
    parts[role].append(smiles)
    return ">".join(
        ".".join(f"({m})" if "." in m else m for m in parts[role_]) for role_ in REACTION_ROLES
    )


# ---------------------------------------------------------------------------
# Clean up (29/11): arrangeKet of the editor (schemeMerge.js), after a row of the table enters the drawing
# ---------------------------------------------------------------------------

SALT_MAX_GAP = 2  # sameEntity of ComponentLabels.jsx, in bond lengths
ION_MAX_GAP = 4
ROW_GAP = 3
CLEAN_PLUS_GAP = 1.6
CLEAN_ARROW_GAP = 2
CLEAN_AGENT_GAP = 0.9
CLEAN_AGENT_MARGIN = 1
CLEAN_ARROW_LENGTH = 5.5


def _same_entity(a: dict, b: dict, unit: float) -> bool:
    gap_x = max(a["minX"], b["minX"]) - min(a["maxX"], b["maxX"])
    if a["charged"] and b["charged"]:
        return gap_x <= ION_MAX_GAP * unit
    if gap_x > SALT_MAX_GAP * unit:
        return False
    return min(a["maxY"], b["maxY"]) - max(a["minY"], b["minY"]) >= -0.5 * unit


def arrange_ket(drawing: dict) -> dict:
    """The drawing cleaned up as Clean up of the editor does: every molecule keeps its geometry, reactants in a row
    on the arrow's line with a "+" between them, agents stacked over the arrow (as long as the widest), products
    after it; a salt or a catalyst with its ligands stays together. The input does not change."""
    if not isinstance(drawing, dict) or not isinstance(drawing.get("root"), dict):
        return drawing
    doc = copy.deepcopy(drawing)
    doc["root"]["nodes"] = list(doc["root"].get("nodes") or [])
    _unselect(doc)
    nodes = doc["root"]["nodes"]
    refs = [
        n
        for n in nodes
        if isinstance(n, dict)
        and n.get("$ref")
        and isinstance(doc.get(n["$ref"]), dict)
        and doc[n["$ref"]].get("type") == "molecule"
        and _points_of([doc[n["$ref"]]])
    ]
    if not refs:
        return doc
    unit = _median_bond([doc[n["$ref"]] for n in refs]) or 1
    arrow = next(
        (
            n
            for n in nodes
            if isinstance(n, dict)
            and n.get("type") == "arrow"
            and len(((n.get("data") or {}).get("pos")) or []) >= 2
        ),
        None,
    )
    old_pluses = [
        n["location"][0]
        for n in nodes
        if isinstance(n, dict) and n.get("type") == "plus" and isinstance(n.get("location"), list)
    ]
    doc["root"]["nodes"] = nodes = [
        n for n in nodes if not (isinstance(n, dict) and n.get("type") == "plus")
    ]

    def item(node: dict) -> dict:
        mol = doc[node["$ref"]]
        min_x, max_x, min_y, max_y = _box_of(_points_of([mol]))
        charge = sum(float(a.get("charge") or 0) for a in mol.get("atoms") or [])
        return {
            "node": node,
            "x": _center_of(mol)[0],
            "charged": charge != 0,
            "box": {"minX": min_x, "maxX": max_x, "minY": min_y, "maxY": max_y},
        }

    items = sorted((item(n) for n in refs), key=lambda it: it["x"])

    def slot(x: float) -> int:
        return sum(1 for p in old_pluses if p < x)

    def blocks_of(group: list[dict]) -> list[dict]:
        blocks: list[dict] = []
        for it in group:
            last = blocks[-1] if blocks else None
            if (
                last
                and slot(it["x"]) == slot(last["items"][-1]["x"])
                and _same_entity(
                    {**last["box"], "charged": last["charged"]},
                    {**it["box"], "charged": it["charged"]},
                    unit,
                )
            ):
                last["items"].append(it)
                box = last["box"]
                last["box"] = {
                    "minX": min(box["minX"], it["box"]["minX"]),
                    "maxX": max(box["maxX"], it["box"]["maxX"]),
                    "minY": min(box["minY"], it["box"]["minY"]),
                    "maxY": max(box["maxY"], it["box"]["maxY"]),
                }
            else:
                blocks.append({"items": [it], "box": dict(it["box"]), "charged": it["charged"]})
        return blocks

    def shift(block: dict, dx: float, dy: float) -> None:
        for it in block["items"]:
            ref = it["node"]["$ref"]
            doc[ref] = _moved(doc[ref], 1, dx, dy)

    def width(box: dict) -> float:
        return box["maxX"] - box["minX"]

    def middle_y(box: dict) -> float:
        return (box["minY"] + box["maxY"]) / 2

    if arrow is None:
        axis = sum(middle_y(it["box"]) for it in items) / len(items)
        cursor = items[0]["box"]["minX"]
        for block in blocks_of(items):
            shift(block, cursor - block["box"]["minX"], axis - middle_y(block["box"]))
            cursor += width(block["box"]) + ROW_GAP * unit
        return doc

    ends = arrow["data"]["pos"]
    low, high = min(ends[0]["x"], ends[1]["x"]), max(ends[0]["x"], ends[1]["x"])
    axis = (ends[0]["y"] + ends[1]["y"]) / 2
    points_right = ends[1]["x"] >= ends[0]["x"]
    reactants = blocks_of([it for it in items if it["x"] < low])
    agents = blocks_of([it for it in items if low <= it["x"] <= high])
    products = blocks_of([it for it in items if it["x"] > high])

    def row(blocks: list[dict], x: float) -> float:
        cursor = x
        for i, block in enumerate(blocks):
            if i > 0:
                nodes.append(
                    {
                        "type": "plus",
                        "location": [cursor + CLEAN_PLUS_GAP * unit, axis, 0],
                        "prop": {},
                    }
                )
                cursor += 2 * CLEAN_PLUS_GAP * unit
            shift(block, cursor - block["box"]["minX"], axis - middle_y(block["box"]))
            cursor += width(block["box"])
        return cursor

    start = min(b["box"]["minX"] for b in reactants) if reactants else low - CLEAN_ARROW_GAP * unit
    tail = row(reactants, start) + CLEAN_ARROW_GAP * unit if reactants else low
    widest = max([0.0, *(width(b["box"]) for b in agents)])
    head = tail + max(CLEAN_ARROW_LENGTH * unit, widest + 2 * CLEAN_AGENT_MARGIN * unit)
    tail_end, head_end = {**ends[0], "x": tail, "y": axis}, {**ends[1], "x": head, "y": axis}
    arrow["data"]["pos"] = (
        [tail_end, head_end]
        if points_right
        else [{**ends[0], "x": head, "y": axis}, {**ends[1], "x": tail, "y": axis}]
    )
    top = axis
    for block in agents:
        box = block["box"]
        shift(
            block,
            (tail + head) / 2 - (box["minX"] + box["maxX"]) / 2,
            top + CLEAN_AGENT_GAP * unit - box["minY"],
        )
        top += CLEAN_AGENT_GAP * unit + (box["maxY"] - box["minY"])
    row(products, head + CLEAN_ARROW_GAP * unit)
    return doc


def add_molecule_to_scheme(
    reaction_smiles: str | None, scheme_ket: str | None, smiles: str, role: str
) -> tuple[str, str | None]:
    """(reaction SMILES nuovo, KET nuovo) con la molecola (SMILES valido) nel ruolo reactant, agent o product.

    Il KET c'è solo se c'era e il disegno nuovo si legge come lo schema nuovo (scheme_drawing_matches): la molecola
    nel ruolo giusto, le altre com'erano. Se il KET non si legge, non gli corrispondeva già o l'aggiunta non
    riesce, il disegno si azzera (None) e lo schema si dispone dal reaction SMILES; il reaction SMILES
    nuovo c'è comunque. ValueError solo se il reaction SMILES che c'è non si legge."""
    new_smiles = reaction_with_molecule(reaction_smiles, smiles, role)
    if not scheme_ket:
        return new_smiles, None
    try:
        # cleaned up at once (29/11), as the editor does after a row of the table enters the drawing
        merged = arrange_ket(
            add_to_reaction_ket(
                json.loads(scheme_ket), [{"role": role, "ket": molecule_ket(smiles)}]
            )
        )
        ket = json.dumps(merged, separators=(",", ":"), ensure_ascii=False)
        if scheme_drawing_matches(ket, new_smiles):
            return new_smiles, ket
    except Exception:  # noqa: BLE001 - qualunque errore: il disegno non si tiene, la molecola entra lo stesso
        pass
    return new_smiles, None


# ---------------------------------------------------------------------------
# A molecule out of the scheme (28/11: its row deleted from the table)
# ---------------------------------------------------------------------------


def _joined(parts: dict[str, list[str]]) -> str:
    return ">".join(
        ".".join(f"({m})" if "." in m else m for m in parts[role]) for role in REACTION_ROLES
    )


def _skeletons(smiles: str) -> list[str]:
    """The skeleton SMILES of each piece of a molecule (a salt has two), as _skeleton_order writes them."""
    from app.chemistry.structures import _skeleton_order, _smiles_fragments

    fragments = _smiles_fragments([smiles]) or []
    return [order[0] for fragment in fragments if (order := _skeleton_order(fragment))]


def _fragment_indices(molecule: dict) -> list[list[int]]:
    """The atoms of each connected piece of a KET molecule, in the order of _ket_fragments (by first atom)."""
    atoms = molecule.get("atoms") or []
    group = list(range(len(atoms)))

    def root(index: int) -> int:
        while group[index] != index:
            group[index] = index = group[group[index]]
        return index

    for bond in molecule.get("bonds") or ():
        begin, end = (int(i) for i in bond["atoms"])
        group[root(begin)] = root(end)
    members: dict[int, list[int]] = {}
    for index in range(len(atoms)):
        members.setdefault(root(index), []).append(index)
    return list(members.values())


def _without_atoms(molecule: dict, removed: set[int]) -> dict:
    """The KET molecule without those atoms (their bonds and the S-groups that touch them go too)."""
    kept = [i for i in range(len(molecule.get("atoms") or [])) if i not in removed]
    new_index = {old: new for new, old in enumerate(kept)}
    result = copy.deepcopy(molecule)
    result["atoms"] = [molecule["atoms"][i] for i in kept]
    result["bonds"] = [
        {**bond, "atoms": [new_index[int(a)] for a in bond["atoms"]]}
        for bond in molecule.get("bonds") or ()
        if not any(int(a) in removed for a in bond["atoms"])
    ]
    if molecule.get("sgroups"):
        result["sgroups"] = [
            {**group, "atoms": [new_index[int(a)] for a in group.get("atoms") or ()]}
            for group in molecule["sgroups"]
            if not any(int(a) in removed for a in group.get("atoms") or ())
        ]
    return result


def _remove_drawn_molecule(doc: dict, smiles: str) -> bool:
    """Takes the pieces of the molecule out of the drawing, with the "+" nearest to them. False if one is not found."""
    from app.chemistry.structures import _drawn_mol, _ket_fragments, _skeleton_order

    wanted = _skeletons(smiles)
    if not wanted:
        return False
    nodes = doc["root"]["nodes"]
    removals: dict[str, set[int]] = {}
    xs: list[float] = []
    for node in nodes:
        key = node.get("$ref")
        molecule = doc.get(key) if key else None
        if not molecule or molecule.get("type") != "molecule" or not wanted:
            continue
        pieces = _ket_fragments(molecule)
        for indices, fragment in zip(_fragment_indices(molecule), pieces):
            drawn = _drawn_mol([fragment])
            order = _skeleton_order(drawn) if drawn is not None else None
            if order and order[0] in wanted:
                wanted.remove(order[0])
                removals.setdefault(key, set()).update(indices)
                xs += [float(molecule["atoms"][i]["location"][0]) for i in indices]
            if not wanted:
                break
    if wanted:
        return False
    for key, removed in removals.items():
        rest = _without_atoms(doc[key], removed)
        if rest["atoms"]:
            doc[key] = rest
        else:
            del doc[key]
            nodes[:] = [node for node in nodes if node.get("$ref") != key]
    low, high = min(xs), max(xs)
    pluses = [node for node in nodes if node.get("type") == "plus" and node.get("location")]
    if pluses:
        distance = lambda node: min(abs(node["location"][0] - low), abs(node["location"][0] - high))  # noqa: E731
        nearest = min(pluses, key=distance)
        if distance(nearest) < 2.5:
            nodes.remove(nearest)
    return True


def remove_molecule_from_scheme(
    reaction_smiles: str, scheme_ket: str | None, role: str, index: int
) -> tuple[str | None, str | None]:
    """(reaction SMILES, KET) without the molecule at that place (role, its position in the part): its row was
    deleted from the table. The drawing keeps everything else where it was; if it cannot be read, does not find the
    molecule, or is not the new scheme afterwards, it goes (None) and the scheme is laid out from the reaction SMILES.
    (None, None) when nothing is left. ValueError if the reaction SMILES cannot be read."""
    parts = split_reaction(reaction_smiles)
    if parts is None or not 0 <= index < len(parts[role]):
        raise ValueError("scheme")
    removed = parts[role].pop(index)
    if not any(parts.values()):
        return None, None
    new_smiles = _joined(parts)
    if not scheme_ket:
        return new_smiles, None
    try:
        doc = json.loads(scheme_ket)
        if _remove_drawn_molecule(doc, removed):
            ket = json.dumps(doc, separators=(",", ":"), ensure_ascii=False)
            if scheme_drawing_matches(ket, new_smiles):
                return new_smiles, ket
    except Exception:  # noqa: BLE001 - any error: the drawing goes, the molecule goes anyway
        pass
    return new_smiles, None
