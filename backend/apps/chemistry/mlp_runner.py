"""OMNI-P3x (MLatom) calculation, run by CheMTlab in the ML environment's own Python.

Not imported by Django: the studio feeds this file to that interpreter on stdin, in the job's
folder. Reads input.json, writes output.json:

    input:  {"xyz": "...", "charge": 0, "nstates": 6, "task": "sp" | "opt", "nthreads": 4}
    output: {"s0_eh", "excitations": [{"state", "ev", "nm", "f"}], "dipole_debye",
             "xyz" (the optimised S0, for "opt"), "std_ev" (ensemble spread of each state),
             "level", "version"}  or  {"error": "..."}

Ground state: wB97M-D3(BJ)/def2-TZVPP-quality energies and the optimisation; excited singlets
(vertical, at the given or optimised geometry): TDA-wB97X-D/def2-SVP quality.
"""

import json
import sys
import traceback

EV, NM = 27.211386245988, 1239.84198
# MLatom keeps its weights (67 MB, downloaded once) in ~/.mlatom/models


def main() -> dict:
    inp = json.load(open("input.json"))
    import mlatom as ml

    mol = ml.molecule.from_xyz_string(inp["xyz"].strip() + "\n")
    mol.charge, mol.multiplicity = int(inp.get("charge", 0)), 1
    allowed = {"H", "B", "C", "N", "O", "F", "Si", "P", "S", "Cl", "Br", "I"}
    bad = sorted({a.element_symbol for a in mol.atoms} - allowed)
    if bad:
        return {
            "error": "OMNI-P3x knows H, B, C, N, O, F, Si, P, S, Cl, Br and I, "
            f"not {', '.join(bad)}."
        }
    electrons = sum(a.atomic_number for a in mol.atoms) - mol.charge
    if electrons % 2:
        return {
            "error": "OMNI-P3x covers closed-shell (singlet) molecules only; this one has an "
            "odd number of electrons (a radical)."
        }
    model = ml.methods(method="OMNI-P3x", nthreads=int(inp.get("nthreads", 4)))
    out: dict = {"version": ml.__version__ if hasattr(ml, "__version__") else ""}
    if inp.get("task") == "opt":
        gs = ml.models.methods(method="OMNI-P3x", nthreads=int(inp.get("nthreads", 4)))
        gs_model = _level(gs, "wB97M-D3(BJ)/def2-TZVPP")
        opt = ml.optimize_geometry(
            model=gs_model, initial_molecule=mol, program="scipy", maximum_number_of_steps=500
        )
        mol = opt.optimized_molecule
        mol.charge, mol.multiplicity = int(inp.get("charge", 0)), 1
        # the comment line names what the geometry is (MLatom keeps the input's, e.g. "MMFF94")
        lines = mol.get_xyz_string().strip().splitlines()
        lines[1] = "OMNI-P3x optimised (wB97M-D3(BJ)/def2-TZVPP level)"
        out["xyz"] = chr(10).join(lines) + chr(10)
        out["opt_steps"] = (
            len(getattr(opt, "optimization_trajectory", []).steps)
            if hasattr(opt, "optimization_trajectory")
            else None
        )
    model.predict(
        molecule=mol,
        level="wB97M-D3(BJ)/def2-TZVPP",
        calculate_energy=True,
        calculate_dipole_moment=True,
    )
    out["s0_eh"] = float(mol.energy)
    dip = getattr(mol, "dipole_moment", None)
    if dip is not None:
        try:  # (x, y, z[, |μ|]) in debye
            x, y, z = (float(v) for v in list(dip)[:3])
            out["dipole_debye"] = round((x * x + y * y + z * z) ** 0.5, 2)
        except Exception:  # noqa: BLE001, S110 - a missing dipole never fails the job
            pass
    if inp.get("ground_only"):
        out["excitations"] = []
        out["level"] = "OMNI-P3x (ωB97M-D3(BJ)/def2-TZVPP level)"
        return out
    n = max(2, min(int(inp.get("nstates", 6)), 31))
    exc = mol.copy()
    model.predict(molecule=exc, nstates=n, current_state=0, calculate_energy=True)
    # spread of the four ensemble members for each excited state: a confidence measure
    states = list(getattr(exc, "electronic_states", []) or [])
    std = [getattr(s, "energy_standard_deviation", None) for s in states[1:]]
    std = std if std and all(x is not None for x in std) else []
    out["excitations"] = [
        {
            "state": f"S{k + 1}",
            "ev": round(e * EV, 3),
            "nm": round(NM / (e * EV), 1) if e > 0 else None,
            "f": round(float(f), 4),
        }
        for k, (e, f) in enumerate(
            zip(exc.excitation_energies, exc.oscillator_strengths, strict=False)
        )
    ]
    if std:
        e0 = getattr(states[0], "energy_standard_deviation", 0.0) or 0.0
        out["std_ev"] = [round(float(s + e0) * EV, 3) for s in std]  # upper bound of the gap's
    out["level"] = "OMNI-P3x (S0: ωB97M-D3(BJ)/def2-TZVPP level; Sn: TDA-ωB97X-D/def2-SVP level)"
    return out


def _level(model, level):
    """A model whose plain predict() works at one level of theory (for the optimiser)."""

    class AtLevel:
        def __init__(self, m):
            self.m = m

        def predict(self, *a, **k):
            k.setdefault("level", level)
            return self.m.predict(*a, **k)

        def __getattr__(self, name):
            return getattr(self.m, name)

    return AtLevel(model)


if __name__ == "__main__":
    try:
        res = main()
    except Exception as e:  # noqa: BLE001 - reported to the studio, not raised
        res = {"error": f"{type(e).__name__}: {e}", "trace": traceback.format_exc()[-3000:]}
    json.dump(res, open("output.json", "w"))
    sys.exit(0)
