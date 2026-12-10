"""TS finder, pyramidal inversion (amines, phosphines, sulfoxides, carbanions): the barrier for a
pyramid to turn inside out through its planar TS.

The user taps the three atoms at the base of the pyramid, then its top. The coordinate is the
improper dihedral base1–base2–base3–top: 0° when the top lies in the plane of the base (the
planar TS), ±θ for the pyramid and its mirror image. The scan runs from the angle drawn, θ0,
through 0° to −θ0 (the inverted pyramid) with everything else relaxed; its two ends are optimised
as the pyramid and the inverted pyramid. The TS optimiser follows the mode that changes this same
coordinate (the pyramidalization, the umbrella mode), and the IRC checks that the two sides of the
TS are the two pyramids.
"""

from __future__ import annotations

from . import compute, reactpath

MIN_ANGLE = 8.0  # degrees: flatter than this is already (nearly) planar, nothing to invert
SIDE_ANGLE = 5.0  # degrees: an IRC end must be at least this pyramidal to count as a side


def angle(xyz: str, atoms: list[int]) -> float | None:
    """The improper dihedral base1–base2–base3–top (degrees): 0° planar, the sign the side."""
    a = compute._frame_dihedral(xyz, atoms)
    return float(a) if a is not None else None


def check_pyramid(xyz: str, atoms: list[int]) -> float:
    """The angle to start from, after checking the four atoms make a pyramid; a ValueError with
    a sentence for the user if they do not."""
    from .finder_ends import _formed

    if len(atoms) != 4 or len(set(atoms)) != 4:
        raise ValueError("Tap three different atoms at the base, then the top of the pyramid.")
    sym, pos = reactpath.parse_xyz(xyz)
    top = atoms[3]
    loose = [b + 1 for b in atoms[:3] if not _formed(sym, pos, b, top)]
    if loose:
        raise ValueError(
            f"Atom {', '.join(map(str, loose))} is not bonded to the top (atom {top + 1}): the "
            "three base atoms must be the three atoms bonded to the one that inverts."
        )
    a = angle(xyz, atoms)
    if a is None:
        raise ValueError("Could not measure the pyramid.")
    if abs(a) < MIN_ANGLE:
        raise ValueError(
            f"This centre is already (nearly) planar ({a:.0f}° out of the plane): there is no "
            "pyramid to invert. Start from a pyramidal structure (optimise it first)."
        )
    return round(a, 1)


def scan_options(xyz: str, atoms: list[int], steps: int) -> dict:
    """The relaxed scan: from the pyramid drawn, through planar, to its mirror image."""
    a = check_pyramid(xyz, atoms)
    return {
        "atoms": atoms,
        "scan_type": "inversion",
        "scan_start": a,
        "scan_end": -a,
        "scan_steps": steps,
        "inversion": True,
    }


def irc_sides(ts, done: list, reference: str) -> tuple:
    """(pyramid side, inverted side, check) from the two IRC minima: the side whose top is on
    the same side of the base as in the structure the search started from is the pyramid."""
    coord = [int(x) for x in (ts.options or {}).get("ts_coordinate") or []]
    a, b = done
    angs = [angle(j.result_xyz or j.input_xyz, coord) if len(coord) == 4 else None for j in done]
    ref = angle(reference, coord) if reference and len(coord) == 4 else None
    if None in angs:
        return a, b, None
    first_is_pyramid = ref is None or angs[0] * ref > 0 or angs[1] * ref <= 0
    rc, pc = (a, b) if first_is_pyramid else (b, a)
    ra, pa = (angs[0], angs[1]) if first_is_pyramid else (angs[1], angs[0])
    agrees = ra * pa < 0 and min(abs(ra), abs(pa)) >= SIDE_ANGLE
    check = {"inversion": {"rc_angle": round(ra, 1), "pc_angle": round(pa, 1), "agrees": agrees}}
    return rc, pc, check


def irc_note(c: dict) -> dict:
    """The verdict on the IRC check of an inversion."""
    inv = c["inversion"]
    if inv["agrees"]:
        return {"agrees": True, "note": ""}
    ra, pa = inv["rc_angle"], inv["pc_angle"]
    if ra * pa > 0:
        note = (
            f"Both IRC directions fall to the same pyramid ({ra:.0f}° and {pa:.0f}°): this saddle "
            "point is not the inversion (another soft mode). Try another scan point, or the "
            "atoms the imaginary mode should move."
        )
    else:
        note = (
            f"One IRC end is still nearly planar ({ra:.0f}° and {pa:.0f}°): it may have stopped "
            "early on a very flat surface. The profile uses the scan's two optimised pyramids."
        )
    return {"agrees": False, "note": note}


# --- the inverted pyramid as the mirror image ------------------------------------------------
# The far end of the scan, optimised, can settle in another conformer of the side chains than
# the start (triethylamine: 0.5–0.9 kcal/mol apart), so the two sides of the barrier differ for
# a reason that has nothing to do with the inversion. Without other stereo elements the inverted
# pyramid is the pyramid's mirror image: reflected through the plane of the base, it optimises
# to exactly the same energy.


def mirror(xyz: str, atoms: list[int]) -> str:
    """The structure reflected through the plane of the three base atoms."""
    import numpy as np

    sym, pos = reactpath.parse_xyz(xyz)
    p = np.array(pos, dtype=float)
    a, b, c = (p[i] for i in atoms[:3])
    n = np.cross(b - a, c - a)
    n /= np.linalg.norm(n)
    q = p - 2 * np.outer((p - a) @ n, n)
    rows = "\n".join(f"{s} {x:.6f} {y:.6f} {z:.6f}" for s, (x, y, z) in zip(sym, q, strict=True))
    return f"{len(sym)}\ninverted pyramid (mirror image)\n{rows}\n"


def mirror_is_inversion(xyz: str, atoms: list[int], charge: int = 0) -> bool:
    """True when the mirror image is the same molecule with only this centre inverted: no other
    stereocentre or stereo double bond (otherwise it would be another stereoisomer)."""
    try:
        from rdkit import Chem
        from rdkit.Chem import rdDetermineBonds

        m = Chem.MolFromXYZBlock(xyz)
        rdDetermineBonds.DetermineConnectivity(m, charge=charge)
        Chem.AssignStereochemistryFrom3D(m)
        top = int(atoms[3])
        centres = Chem.FindMolChiralCenters(
            m, includeUnassigned=True, useLegacyImplementation=False
        )
        if any(i != top for i, _ in centres):
            return False
        return all(b.GetStereo() == Chem.BondStereo.STEREONONE for b in m.GetBonds())
    except Exception:  # noqa: BLE001 - when in doubt, keep the scan's own end
        return False


# --- the TS from the lowest planar conformer -------------------------------------------------
# The top of the scan keeps the side chains as they were drawn; a planar centre may prefer them
# otherwise. A short conformer search with the centre held planar gives the lowest planar
# structure, and the TS is optimised from there.


def planar_constraint(atoms: list[int]) -> list[dict]:
    return [{"atoms": [int(a) for a in atoms], "value": 0.0}]


# --- an honest word on the level -------------------------------------------------------------
# GFN2-xTB gets NH3 (5.1 vs 5.8 kcal/mol exp.) and NMe3 (7.6 vs ~7.5–8) right, but flattens
# amines with larger groups: NEt3 comes out with C–N–C angles summing to 341° and a barrier of
# ~2 kcal/mol, several kcal/mol too low (searching the ethyl conformers does not change it).


def larger_groups(xyz: str, atoms: list[int]) -> list[int]:
    """Base atoms that carry more than hydrogens (an ethyl, not a methyl): 1-based numbers."""
    from .finder_ends import _formed

    sym, pos = reactpath.parse_xyz(xyz)
    top = int(atoms[3])
    out = []
    for b in atoms[:3]:
        heavy = [
            j
            for j in range(len(sym))
            if j not in (b, top) and sym[j] != "H" and _formed(sym, pos, b, j)
        ]
        if heavy and sym[b] != "H":
            out.append(int(b) + 1)
    return out


def level_caution(xyz: str, atoms: list[int], method: str | None) -> str:
    """A note for an xtb inversion barrier at a centre with groups larger than methyl."""
    if (method or "gfn2").lower() not in ("gfn2", "gfn1", "gfn0", "gfnff", ""):
        return ""
    big = larger_groups(xyz, atoms)
    if not big:
        return ""
    return (
        "Take this barrier as a lower bound. GFN2-xTB reproduces small pyramids well (NH₃, "
        "NMe₃) but tends to make centres with larger groups too flat (here on atom "
        f"{', '.join(map(str, big))}), and a flatter pyramid has less to climb: for "
        "triethylamine it gives ~2 kcal/mol where alkyl amines are typically 6–8. For a "
        "number to report, run a DFT single point (or re-optimisation) on the pyramid and the TS."
    )
