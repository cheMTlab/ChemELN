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
