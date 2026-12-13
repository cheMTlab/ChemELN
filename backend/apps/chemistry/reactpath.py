"""Reaction-path analysis for the TS finder, free of the database (unit-testable).

- bond graphs from covalent radii, and what a structure did to the bonds the user picked
  (formed, broken, unchanged), so the two sides of a TS are told apart by their bonds, not by
  distances;
- a 2D relaxed scan (two bonds on a grid): the lowest path across it (the "mountain pass"),
  its saddle points and intermediates, and whether the reaction is concerted, asynchronous or
  stepwise.
"""

from __future__ import annotations

import heapq
import math

# covalent radii (Å), Pyykkö/Alvarez-like; others default to 0.8
RADII = {
    "H": 0.31, "B": 0.84, "C": 0.76, "N": 0.71, "O": 0.66, "F": 0.57, "Si": 1.11, "P": 1.07,
    "S": 1.05, "Cl": 1.02, "Br": 1.20, "I": 1.39, "Li": 1.28, "Na": 1.66, "K": 2.03, "Mg": 1.41,
    "Al": 1.21, "Se": 1.20, "Sn": 1.39, "Zn": 1.22, "Cu": 1.32, "Pd": 1.39, "Ni": 1.24,
}  # fmt: skip
BOND_FACTOR = 1.25  # bonded when closer than 1.25 × the sum of the radii


def parse_xyz(xyz: str) -> tuple[list[str], list[tuple[float, float, float]]]:
    lines = xyz.strip().splitlines()
    n = int(lines[0])
    sym, pos = [], []
    for ln in lines[2 : 2 + n]:
        p = ln.split()
        sym.append(p[0].capitalize() if len(p[0]) > 1 else p[0].upper())
        pos.append((float(p[1]), float(p[2]), float(p[3])))
    return sym, pos


def bonded(sym, pos, i: int, j: int, factor: float = BOND_FACTOR) -> bool:
    r = RADII.get(sym[i], 0.8) + RADII.get(sym[j], 0.8)
    return math.dist(pos[i], pos[j]) < factor * r


def bonds(sym, pos, factor: float = BOND_FACTOR) -> set[tuple[int, int]]:
    n = len(sym)
    return {(i, j) for i in range(n) for j in range(i + 1, n) if bonded(sym, pos, i, j, factor)}


def fragments(sym, pos) -> list[list[int]]:
    """Separate molecules (connected parts of the bond graph)."""
    n = len(sym)
    adj: dict[int, list[int]] = {i: [] for i in range(n)}
    for i, j in bonds(sym, pos):
        adj[i].append(j)
        adj[j].append(i)
    seen, out = set(), []
    for s in range(n):
        if s in seen:
            continue
        part, stack = [], [s]
        seen.add(s)
        while stack:
            i = stack.pop()
            part.append(i)
            for j in adj[i]:
                if j not in seen:
                    seen.add(j)
                    stack.append(j)
        out.append(sorted(part))
    return out


VALENCE = {"H": 1, "B": 3, "C": 4, "N": 3, "O": 2, "F": 1, "Si": 4, "P": 3, "S": 2, "Cl": 1,
           "Br": 1, "I": 1, "Se": 2}  # fmt: skip


def radical_centres(sym, pos) -> list[int]:
    """Atoms left with an unpaired electron: each atom's missing valence (usual valence minus
    its bonds) is paired with a bonded neighbour's as a π bond, greedily, most constrained
    first; what stays unpaired are the radical centres (a carbene counts once). For a
    delocalised radical the centre named is one of the atoms it spreads over."""
    bond_set = bonds(sym, pos)
    nbr: dict[int, list[int]] = {i: [] for i in range(len(sym))}
    for i, j in bond_set:
        nbr[i].append(j)
        nbr[j].append(i)
    left = {i: max(0, VALENCE.get(s, 0) - len(nbr[i])) for i, s in enumerate(sym)}
    left = {i: d for i, d in left.items() if d and sym[i] in VALENCE}
    while True:
        open_ = [i for i in left if left[i] > 0 and any(left.get(j, 0) > 0 for j in nbr[i])]
        if not open_:
            break
        # the atom with the fewest partners pairs first (a chain end before its middle)
        i = min(open_, key=lambda a: (sum(1 for j in nbr[a] if left.get(j, 0) > 0), a))
        j = min((j for j in nbr[i] if left.get(j, 0) > 0),
                key=lambda b: (sum(1 for k in nbr[b] if left.get(k, 0) > 0), b))  # fmt: skip
        left[i] -= 1
        left[j] -= 1
    return sorted(i for i, d in left.items() if d > 0)


def symmetry_classes(sym: list[str], bond_set: set[tuple[int, int]]) -> list[int]:
    """Topologically equivalent atoms share a class: the element, refined by the classes of
    the neighbours until nothing changes (the three methyls of a tert-butyl group, their nine
    H, the two O of a carboxylate)."""
    nb: dict[int, list[int]] = {i: [] for i in range(len(sym))}
    for i, j in bond_set:
        nb[i].append(j)
        nb[j].append(i)
    names = sorted(set(sym))
    cls = [names.index(e) for e in sym]
    for _ in range(len(sym)):
        keys = [(cls[i], tuple(sorted(cls[j] for j in nb[i]))) for i in range(len(sym))]
        order = sorted(set(keys))
        new = [order.index(k) for k in keys]
        if len(order) == len(set(cls)):
            return new
        cls = new
    return cls


def equivalents(start_xyz: str, xyz: str, pairs: list[list[int]]) -> dict[int, int]:
    """Atoms the reaction used instead of the picked ones: an E2 base takes another H of the
    same CH2, or an H of another methyl of a tert-butyl group; a nucleophile attacks with the
    other O of a carboxylate. A picked pair that did not change is matched to a pair of
    equivalent atoms (same symmetry class at the start) that changed the way it should; the
    fewest replacements win, and an atom once replaced stays replaced for the later pairs."""
    s0, p0 = parse_xyz(start_xyz)
    s1, p1 = parse_xyz(xyz)
    b0, b1 = bonds(s0, p0), bonds(s1, p1)
    cls = symmetry_classes(s0, b0)
    in_pairs = {i for p in pairs for i in p}
    sub: dict[int, int] = {}

    def changed(i: int, j: int, before: bool) -> bool:
        k = (min(i, j), max(i, j))
        return (k in b0) == before and (k in b1) != before

    def options(i: int) -> list[int]:
        if i in sub:
            return [sub[i]]
        used = set(sub.values())
        return [i] + [
            j
            for j in range(len(s0))
            if j != i and cls[j] == cls[i] and j not in in_pairs and j not in used
        ]

    for a, b in pairs:
        before = (min(a, b), max(a, b)) in b0
        if changed(sub.get(a, a), sub.get(b, b), before):
            continue
        best = None
        for a2 in options(a):
            for b2 in options(b):
                if a2 != b2 and changed(a2, b2, before):
                    cost = (a2 != a and a not in sub) + (b2 != b and b not in sub)
                    if best is None or cost < best[0]:
                        best = (cost, a2, b2)
        if best:
            for x, x2 in ((a, best[1]), (b, best[2])):
                if x2 != x:
                    sub[x] = x2
    return sub


def pair_states(
    start_xyz: str, xyz: str, pairs: list[list[int]], sub: dict[int, int] | None = None
) -> list[dict]:
    """For each picked pair: was it bonded at the start, is it bonded now, and the change
    (`sub` maps a picked atom to the equivalent one the reaction used)."""
    s0, p0 = parse_xyz(start_xyz)
    s1, p1 = parse_xyz(xyz)
    sub = sub or {}
    out = []
    for a0, b0 in pairs:
        a, b = sub.get(a0, a0), sub.get(b0, b0)
        before, now = bonded(s0, p0, a, b), bonded(s1, p1, a, b)
        out.append(
            {
                "atoms": [a, b],
                "start": before,
                "now": now,
                "change": "formed"
                if now and not before
                else "broken"
                if before and not now
                else "",
                "distance": round(math.dist(p1[a], p1[b]), 3),
            }
        )
    return out


def other_changes(
    start_xyz: str, xyz: str, pairs: list[list[int]], sub: dict[int, int] | None = None
) -> list[dict]:
    """Bonds made or broken outside the picked pairs (an unexpected reaction)."""
    s0, p0 = parse_xyz(start_xyz)
    s1, p1 = parse_xyz(xyz)
    sub = sub or {}
    picked = {tuple(sorted((sub.get(a, a), sub.get(b, b)))) for a, b in pairs}
    b0, b1 = bonds(s0, p0), bonds(s1, p1)
    out = [{"atoms": list(b), "change": "formed"} for b in sorted(b1 - b0) if b not in picked]
    out += [{"atoms": list(b), "change": "broken"} for b in sorted(b0 - b1) if b not in picked]
    return out


def classify_sides(start_xyz: str, side_a: str, side_b: str, pairs: list[list[int]]) -> dict:
    """Which IRC side is the reaction complex and which the product, by their bonds.

    The complex keeps every picked pair as at the start; the product has them changed (all of
    them for a one-step reaction). Returns the order (rc, pc as 'a'/'b') and the problems:
    - rc_changed: picked pairs already formed/broken on the complex side (it fell into a product
      or an intermediate);
    - pc_unchanged: picked pairs the product has not formed/broken (the product is an
      intermediate: another step follows);
    - extra: bonds changed outside the picked pairs on either side.
    """
    qa = equivalents(start_xyz, side_a, pairs)
    qb = equivalents(start_xyz, side_b, pairs)
    sa = pair_states(start_xyz, side_a, pairs, qa)
    sb = pair_states(start_xyz, side_b, pairs, qb)
    na = sum(1 for p in sa if p["change"])
    nb = sum(1 for p in sb if p["change"])
    if na != nb:
        rc_is_a = na < nb
    else:  # tie: the side with the picked pairs longer (forming) is the complex
        fa = sum(p["distance"] for p in sa if not p["start"])
        fb = sum(p["distance"] for p in sb if not p["start"])
        rc_is_a = fa >= fb
    rc, pc = (sa, sb) if rc_is_a else (sb, sa)
    rc_xyz, pc_xyz = (side_a, side_b) if rc_is_a else (side_b, side_a)
    q_rc, q_pc = (qa, qb) if rc_is_a else (qb, qa)
    s_pc, p_pc = parse_xyz(pc_xyz)
    return {
        "rc": "a" if rc_is_a else "b",
        "rc_pairs": rc,
        "pc_pairs": pc,
        "rc_changed": [p for p in rc if p["change"]],
        "pc_unchanged": [p for p in pc if not p["change"]],
        "extra_rc": other_changes(start_xyz, rc_xyz, pairs, q_rc),
        "extra_pc": other_changes(start_xyz, pc_xyz, pairs, q_pc),
        "equivalent": {str(k): v for k, v in q_pc.items()},
        "pc_fragments": len(fragments(s_pc, p_pc)),
    }


# --- 2D scans ------------------------------------------------------------------------------


def lowest_path(E: list[list[float]]) -> list[tuple[int, int]]:
    """The path from the start corner (0, 0) to the far corner (n-1, m-1) whose highest point
    is as low as possible (ties: the lower sum), moving to any of the 8 neighbours: the
    reaction's way over the mountain pass."""
    n, m = len(E), len(E[0])
    low = min(min(row) for row in E)
    W = [[e - low for e in row] for row in E]  # the tie-break sums must never shrink
    start, goal = (0, 0), (n - 1, m - 1)
    best: dict[tuple[int, int], tuple[float, float]] = {start: (W[0][0], W[0][0])}
    prev: dict[tuple[int, int], tuple[int, int]] = {}
    done: set[tuple[int, int]] = set()
    heap = [(W[0][0], W[0][0], start)]
    while heap:
        hi, total, cur = heapq.heappop(heap)
        if cur in done:
            continue
        done.add(cur)
        if cur == goal:
            break
        i, j = cur
        for di in (-1, 0, 1):
            for dj in (-1, 0, 1):
                if not (di or dj):
                    continue
                a, b = i + di, j + dj
                if not (0 <= a < n and 0 <= b < m) or (a, b) in done:
                    continue
                key = (max(hi, W[a][b]), total + W[a][b])
                if key < best.get((a, b), (math.inf, math.inf)):
                    best[(a, b)] = key
                    prev[(a, b)] = cur
                    heapq.heappush(heap, (*key, (a, b)))
    path, cur = [goal], goal
    while cur != start:
        cur = prev[cur]
        path.append(cur)
    return path[::-1]


def analyse_grid(E: list[list[float]], d1: list[float], d2: list[float], prominence: float = 1.5):
    """Saddles, intermediates and the kind of reaction on a 2D scan (energies in kcal/mol,
    E[i][j] at bond 1 = d1[i], bond 2 = d2[j]; i, j run from the start towards the product).

    - stepwise: an intermediate (a minimum on the path, at least `prominence` below the
      barriers on both sides, away from the ends) between two saddles;
    - asynchronous: one saddle, where one bond has gone much further than the other;
    - concerted: one saddle, both bonds about equally far;
    - barrierless: nothing on the path rises above the start by more than 0.5 kcal/mol.
    """
    n, m = len(E), len(E[0])
    path = lowest_path(E)
    prof = [E[i][j] for i, j in path]
    maxima = [
        k for k in range(1, len(prof) - 1) if prof[k] >= prof[k - 1] and prof[k] > prof[k + 1]
    ]
    minima = [
        k for k in range(1, len(prof) - 1) if prof[k] <= prof[k - 1] and prof[k] < prof[k + 1]
    ]

    def prominent_max(k):
        left = min(prof[: k + 1])
        right = min(prof[k:])
        return prof[k] - max(left, right) >= prominence

    def deep_min(k):
        return max(prof[: k + 1]) - prof[k] >= prominence and max(prof[k:]) - prof[k] >= prominence

    saddles = [k for k in maxima if prominent_max(k)]
    if not saddles and maxima:
        saddles = [max(maxima, key=lambda k: prof[k])]
    inter = [
        k
        for k in minima
        if deep_min(k) and any(s < k for s in saddles) and any(s > k for s in saddles)
    ]

    def frac(k):
        i, j = path[k]
        return i / (n - 1 or 1), j / (m - 1 or 1)

    def leading(k):
        """The bond that changes most across this saddle (1 or 2), from the path around it."""
        a, b = path[max(0, k - 1)], path[min(len(path) - 1, k + 1)]
        return 1 if abs(b[0] - a[0]) >= abs(b[1] - a[1]) else 2

    if max(prof) - prof[0] <= 0.5:
        kind = "barrierless"
    elif inter:
        kind = "stepwise"
    elif saddles:
        f1, f2 = frac(max(saddles, key=lambda k: prof[k]))
        kind = "asynchronous" if abs(f1 - f2) >= 0.3 else "concerted"
    else:
        kind = "barrierless"
    order = sorted(saddles, key=lambda k: -prof[k])
    return {
        "kind": kind,
        "path": [list(p) for p in path],
        "profile": [round(e, 3) for e in prof],
        "saddles": [
            {
                "i": path[k][0],
                "j": path[k][1],
                "frame": path[k][0] * m + path[k][1],
                "energy": round(prof[k], 3),
                "d1": d1[path[k][0]],
                "d2": d2[path[k][1]],
                "bond": leading(k),
                "step": sorted(saddles).index(k) + 1,
            }
            for k in order
        ],
        "intermediates": [
            {
                "i": path[k][0],
                "j": path[k][1],
                "frame": path[k][0] * m + path[k][1],
                "energy": round(prof[k], 3),
                "d1": d1[path[k][0]],
                "d2": d2[path[k][1]],
            }
            for k in inter
        ],
        "barrier": round(max(prof) - prof[0], 3),
    }
