"""Spin bookkeeping for searches with more than one molecule, and for molecules that split.

Spin is conserved along a reaction path on one surface: the total spin S of molecules that meet
can be anything from |S_a − S_b| to S_a + S_b. The lowest of these is the default, because
bonds form between paired electrons: two doublet radicals couple on the singlet surface, but a
triplet meeting a closed-shell molecule stays a triplet (a sensitised [2+2], a triplet carbene
adding to an alkene). In unpaired electrons u = multiplicity − 1: u_min = max(u_max − (U −
u_max), U mod 2), where U is the sum.
"""

from __future__ import annotations


def unpaired(mult: int) -> int:
    return max(0, int(mult) - 1)


def lowest_multiplicity(mults: list[int]) -> int:
    """The lowest total multiplicity spin conservation allows for these molecules together."""
    u = [unpaired(m) for m in mults] or [0]
    total, top = sum(u), max(u)
    return max(top - (total - top), total % 2) + 1


def highest_multiplicity(mults: list[int]) -> int:
    return sum(unpaired(m) for m in mults) + 1


def allowed_multiplicities(mults: list[int]) -> list[int]:
    return list(range(lowest_multiplicity(mults), highest_multiplicity(mults) + 1, 2))


def below_conserved(mults: list[int], total: int) -> str:
    """Why a total multiplicity cannot come from these molecules on one surface ("" if it can).
    A total above the highest is an excited state (a photo-excited complex), which is allowed;
    one below the lowest would need an intersystem crossing that the search does not model."""
    low = lowest_multiplicity(mults)
    if int(total) >= low:
        return ""
    parts = " + ".join(_name(m) for m in mults)
    return (
        f"{parts} cannot react on the {_name(total)} surface: spin is conserved, so together "
        f"they are at least a {_name(low)} (multiplicity {low}). Use multiplicity {low}. For a "
        "reaction after an intersystem crossing, find the S₀/T₁ crossing first, or start the "
        "search from the singlet structure with a higher electronic temperature."
    )


def split_multiplicities(total: int, electrons: list[int], centres: list[int]) -> list[int]:
    """The multiplicity of each piece of a structure that came apart: each piece gets what its
    electron count needs (doublet when odd), and the rest of the unpaired electrons go, in
    pairs, to the pieces with the most radical centres (else the largest), so the total spin
    is kept: a triplet that splits into two even-electron molecules leaves one of them a
    triplet."""
    u = [e % 2 for e in electrons]
    left = unpaired(total) - sum(u)
    if left > 0 and electrons:
        # the piece with the most radical centres (else the largest) keeps the extra spin
        top = min(range(len(electrons)), key=lambda i: (-centres[i], -electrons[i], i))
        u[top] += left - left % 2
    return [x + 1 for x in u]


def _name(mult: int) -> str:
    return {1: "singlet", 2: "doublet", 3: "triplet", 4: "quartet", 5: "quintet"}.get(
        int(mult), f"multiplicity {mult}"
    )
