"""Refine with DFT: one mechanism for every computed property.

A property (a *recipe*) declares three things:

- its **species**: the structures it needs, each with charge, multiplicity, solvent, the xtb
  (or other method's) calculation it came from, and the DFT job it needs ("optfreq", "ts",
  "opt", "tdopt" for an excited-state optimisation, "sp");
- a **formula**: a function of the species' energies (electronic energy ``e``, and where
  frequencies exist the quasi-harmonic enthalpy ``h`` and free energy ``g``, all in Eh)
  that gives the property's values;
- whether the formula takes a method-specific correction (the xtb IP/EA shift of redox
  potentials): ``ctx["xtb"]`` is True for the original calculation, False for DFT.

The page prepares one DFT input per species (ORCA or Gaussian, the DftInput builder), the user
runs them and drops all the outputs at once; each output is matched to its species (by file
name, else by charge, multiplicity, atoms and geometry), its energy and frequencies are read
(dftout.py), and the same formula gives the DFT value next to the original one. G and H of
both levels come from CheMTlab's own quasi-harmonic thermochemistry (thermo.py) at the same
temperature and standard state, so only the electronic structure method differs.

A new property gets all of this by adding a recipe to RECIPES (and, if its calculation is not
a workflow of jobs with roles, a source to ``recipe_for``).
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field

from . import dftout, thermo

EV = 27.211386245988
KCAL = 627.5094740631
RMSD_SAME = 0.6  # Å: an optimised DFT geometry this close to the xtb one is the same species


@dataclass
class Species:
    key: str
    label: str
    job: object  # ComputeJob
    task: str  # optfreq | ts | opt | tdopt | sp
    charge: int = 0
    mult: int = 1
    solvent: str = ""
    conc: str = "1M"

    @property
    def xyz(self) -> str:
        return self.job.result_xyz or self.job.input_xyz

    @property
    def code(self) -> str:
        """The calculation's code with its owner's initials (NM-3-gs1), as everywhere."""
        return getattr(self.job, "full_code", "") or ""

    def file(self, n: int) -> str:
        """Input and output name: 01-ground_NM-3-gs1 (the order, the species, the code)."""
        safe = re.sub(r"[^A-Za-z0-9-]", "", self.code)
        return f"{n:02d}-{self.key}" + (f"_{safe}" if safe else "")

    def info(self, n: int) -> dict:
        return {
            "key": self.key,
            "code": self.code,
            "label": self.label,
            "task": self.task,
            "charge": self.charge,
            "mult": self.mult,
            "solvent": self.solvent,
            "xyz": self.xyz,
            "file": self.file(n),
            "job": str(self.job.id),
            "done": self.job.status == "done",
        }


@dataclass
class Recipe:
    key: str
    title: str
    species: list[Species]
    formula: object  # (energies: dict[key, dict], ctx: dict) -> list[dict]
    note: str = ""
    ctx: dict = field(default_factory=dict)


# --- the recipes --------------------------------------------------------------------------------


def _opts(j) -> dict:
    return j.options or {}


def _sp(j, key, label, task="optfreq", conc="1M") -> Species:
    o = _opts(j)
    return Species(
        key=key,
        label=label,
        job=j,
        task=task,
        charge=int(o.get("charge", 0) or 0),
        mult=int(o.get("multiplicity", 1) or 1),
        solvent=o.get("solvent") or "",
        conc=conc,
    )


def _val(key, label, value, unit, digits=2) -> dict:
    return {
        "key": key,
        "label": label,
        "unit": unit,
        "value": None if value is None else round(value, digits),
    }


def _have(x: dict, keys) -> bool:
    return all(k is not None and x.get(k) is not None for k in keys)


def redox(jobs: dict) -> Recipe:
    from .studio_views import IPEA_SHIFT, SCE_ABS

    names = {
        "ground": "the molecule (ground state)",
        "cation": "oxidised form (radical cation)",
        "anion": "reduced form (radical anion)",
        "triplet": "lowest triplet (T₁)",
    }
    sp = [_sp(jobs[r], r, names[r]) for r in names if r in jobs]
    method = _opts(jobs["ground"]).get("method") or "gfn2"

    def f(x, ctx):
        shift = IPEA_SHIFT.get(method, 0.0) if ctx["xtb"] else 0.0
        sym = ctx["sym"]
        e_ox = e_red = e_t = None
        if _have(x, ["ground", "cation"]):
            e_ox = (x["cation"] - x["ground"]) * EV - shift - SCE_ABS
        if _have(x, ["ground", "anion"]):
            e_red = -(x["anion"] - x["ground"]) * EV - shift - SCE_ABS
        if _have(x, ["ground", "triplet"]):
            e_t = (x["triplet"] - x["ground"]) * EV
        out = [
            _val("e_ox", f"E(M•+/M), V vs SCE, from {sym}", e_ox, "V"),
            _val("e_red", f"E(M/M•−), V vs SCE, from {sym}", e_red, "V"),
            _val("e_t", f"Triplet energy E_T ({sym})", e_t, "eV"),
        ]
        if e_ox is not None and e_t is not None:
            out.append(_val("e_ox_excited", "E(M•+/M*), V vs SCE", e_ox - e_t, "V"))
        if e_red is not None and e_t is not None:
            out.append(_val("e_red_excited", "E(M*/M•−), V vs SCE", e_red + e_t, "V"))
        return out

    return Recipe(
        "redox",
        "Redox potentials and triplet energy",
        sp,
        f,
        note="xtb values include GFN2-xTB's IP/EA shift; DFT values use none (Δ − 4.68 V).",
    )


def bde(jobs_list: list) -> Recipe:
    parent = next(j for j in jobs_list if _opts(j).get("role") == "parent")
    frags = {_opts(j).get("fragment"): j for j in jobs_list if _opts(j).get("role") == "fragment"}
    sp = [_sp(parent, "parent", "the molecule", conc="1atm")]
    keys = {}
    for i, (fk, j) in enumerate(frags.items(), 1):
        n_atoms = int((j.result_xyz or j.input_xyz).strip().splitlines()[0])
        keys[fk] = f"radical-{i}"
        label = f"radical {_opts(j).get('label') or fk}"
        sp.append(_sp(j, keys[fk], label, "sp" if n_atoms == 1 else "optfreq", conc="1atm"))
    bonds = _opts(parent).get("bonds", [])

    def f(x, ctx):
        out = []
        for b in bonds:
            ks = ["parent", *(keys.get(k) for k in b["fragments"])]
            v = None
            if _have(x, ks):
                v = (sum(x[k] for k in ks[1:]) - x["parent"]) * KCAL
            out.append(
                _val(f"bde-{b['label']}", f"BDE {b['label']} ({ctx['sym']})", v, "kcal/mol", 1)
            )
        return out

    return Recipe("bde", "Bond dissociation energies", sp, f, note="Gas phase, 1 atm.")


def pka(jobs: dict) -> Recipe:
    from . import descriptors

    site = _opts(next(iter(jobs.values()))).get("pka_site") or {}
    names = {
        "pka_hx": "the acid (HA)",
        "pka_x": "its conjugate base (A⁻)",
        "ref_hx": f"reference acid {site.get('ref_acid', '')}".strip(),
        "ref_x": f"reference base {site.get('ref_base', '')}".strip(),
    }
    sp = [_sp(jobs[r], r.replace("_", "-"), names[r]) for r in names if r in jobs]
    short = {"pka-hx": "hx", "pka-x": "x", "ref-hx": "ref_hx", "ref-x": "ref_x"}

    def f(x, ctx):
        g = {short[k]: x[k] for k in short if x.get(k) is not None}
        v = None
        if len(g) == 4 and site.get("ref_pka") is not None:
            v = descriptors.pka_from(g, site["ref_pka"])
        scale = "DMSO" if site.get("ch") else "water"
        ref = site.get("ref_acid", "reference")
        return [_val("pka", f"pKa ({scale}, isodesmic vs {ref}, from {ctx['sym']})", v, "", 1)]

    return Recipe("pka", "pKa (isodesmic)", sp, f)


def excited(jobs: dict) -> Recipe:
    sp = [_sp(jobs["s0"], "s0", "ground state S₀"), _sp(jobs["t1"], "t1", "lowest triplet T₁")]

    def f(x, ctx):
        v = (x["t1"] - x["s0"]) * EV if _have(x, ["s0", "t1"]) else None
        return [_val("e_t", f"S₀→T₁ adiabatic ({ctx['sym']})", v, "eV")]

    return Recipe("excited", "Triplet energy", sp, f)


def excited_opt(jobs: dict) -> Recipe:
    names = {
        "es_s0": ("s0", "ground state S₀", "opt"),
        "es_s1": ("s1", "first excited singlet S₁ (TD-DFT root 1)", "tdopt"),
        "es_t1": ("t1", "lowest triplet T₁", "opt"),
    }
    sp = [_sp(jobs[r], k, label, task) for r, (k, label, task) in names.items() if r in jobs]

    def f(x, ctx):
        def d(a):
            return (x[a] - x["s0"]) * EV if _have(x, ["s0", a]) else None

        s1, t1 = d("s1"), d("t1")
        sym = ctx["sym"]
        return [
            _val("s1", f"S₀→S₁ adiabatic ({sym})", s1, "eV"),
            _val("t1", f"S₀→T₁ adiabatic ({sym})", t1, "eV"),
            _val("dest", "S₁−T₁ gap", s1 - t1 if s1 is not None and t1 is not None else None, "eV"),
        ]

    return Recipe(
        "excited_opt",
        "S₁ and T₁ minima (adiabatic energies)",
        sp,
        f,
        note="The minima come without frequencies: only ΔE is available unless you add them.",
    )


def barrier(jobs_list: list) -> Recipe:
    sp = []
    for j in jobs_list:
        o = _opts(j)
        if o.get("role") not in ("gs", "ts"):
            continue
        n = sum(1 for x in sp if x.key.startswith(o["role"])) + 1
        frame = f" (scan frame {o['frame'] + 1})" if o.get("frame") is not None else ""
        if o["role"] == "ts":
            sp.append(_sp(j, f"ts-{n}", f"transition state{frame}", "ts"))
        else:
            sp.append(_sp(j, f"gs-{n}", f"ground state{frame}"))

    def f(x, ctx):
        def low(prefix):
            v = [e for k, e in x.items() if k.startswith(prefix) and e is not None]
            return min(v) if v else None

        ts, gs = low("ts"), low("gs")
        v = (ts - gs) * KCAL if ts is not None and gs is not None else None
        return [
            _val("barrier", f"{ctx['sym']}‡ (lowest TS − lowest ground state)", v, "kcal/mol", 1)
        ]

    return Recipe("barrier", "Barrier", sp, f)


def profile(mech, jobs: dict) -> Recipe:
    """An energy profile (Mechanism): every level is a sum of calculations × coefficients."""
    sp, key_of = [], {}
    for s in mech.data.get("species", []):
        for tm in s.get("terms", []):
            j = jobs.get(str(tm["job"]))
            if j is None or str(j.id) in key_of:
                continue
            key_of[str(j.id)] = k = f"sp-{len(key_of) + 1}"
            ts = s.get("kind") == "ts" or j.kind == "xtb_ts"
            label = s.get("label") or k
            if len(s["terms"]) > 1:
                label += f" ({j.title or ''})"
            sp.append(_sp(j, k, label, "ts" if ts else "optfreq"))
    levels = mech.data.get("species", [])

    def f(x, ctx):
        vals = []
        for s in levels:
            ks = [(key_of.get(str(t["job"])), float(t.get("coef", 1))) for t in s.get("terms", [])]
            ok = ks and _have(x, [k for k, _c in ks])
            vals.append(sum(c * x[k] for k, c in ks) if ok else None)
        ref = next((v for v in vals if v is not None), None)
        return [
            _val(
                f"lvl-{i}",
                f"{s.get('label') or i + 1}: {ctx['sym']}",
                (v - ref) * KCAL if v is not None and ref is not None else None,
                "kcal/mol",
                1,
            )
            for i, (s, v) in enumerate(zip(levels, vals, strict=True))
        ]

    return Recipe(
        "profile", f"Energy profile: {mech.title}", sp, f, note="Relative to the first level."
    )


def recipe_for(jobs_list: list) -> Recipe | None:
    """The property a workflow computed, from its jobs' roles."""
    by_role = {_opts(j).get("role"): j for j in jobs_list}
    if "ground" in by_role:
        return redox(by_role)
    if "parent" in by_role:
        return bde(jobs_list)
    if "pka_hx" in by_role and "pka_x" in by_role:
        return pka(by_role)
    if "es_s0" in by_role:
        return excited_opt(by_role)
    if "s0" in by_role and "t1" in by_role:
        return excited(by_role)
    if "gs" in by_role and "ts" in by_role:
        return barrier(jobs_list)
    return None


# --- energies ---------------------------------------------------------------------------------


def _th(xyz, freqs, e, mult, ctx, conc):
    return thermo.thermo(
        xyz,
        freqs,
        e,
        temperature=ctx["T"],
        cutoff=ctx["cutoff"],
        multiplicity=mult,
        concentration=conc,
    )


KINDS = ("e", "zpe", "h", "g")
SYMBOL = {"e": "ΔE", "zpe": "ΔE+ZPE", "h": "ΔH", "g": "ΔG"}


def _full(e: float, th: dict | None) -> dict:
    """Every energy of one species (Eh): E, E+ZPE, H and G, harmonic and quasi-harmonic."""
    out = {"e": e, "zpe": None, "h": None, "h_rrho": None, "g": None, "g_rrho": None}
    if th:
        out.update(
            zpe=th["e_elec"] + th["zpe"],
            h=th["h_qh"],
            h_rrho=th["h"],
            g=th["g_qh"],
            g_rrho=th["g"],
        )
    return out


def pick(en: dict, kind: str, qh: bool) -> dict:
    """The chosen energy of every species: key → Eh (None without frequencies)."""
    field = {"e": "e", "zpe": "zpe", "h": "h" if qh else "h_rrho", "g": "g" if qh else "g_rrho"}
    return {k: v.get(field[kind]) for k, v in en.items()}


def availability(recipe: Recipe, en: dict) -> dict:
    """Which energies every species of this level has: ΔE always; ΔE+ZPE, ΔH and ΔG only when
    every species with an energy has frequencies (else the reason)."""
    bare = [s.label for s in recipe.species if s.key in en and en[s.key].get("g") is None]
    ok = not bare
    why = "" if ok else "No frequencies for " + ", ".join(bare) + ": only ΔE."
    return {"e": True, "zpe": ok, "h": ok, "g": ok, "reason": why}


def original_energies(recipe: Recipe, ctx: dict) -> dict:
    from .studio_views import _job_thermo

    out = {}
    for s in recipe.species:
        j = s.job
        if j.status != "done" or j.energy_eh is None:
            continue
        out[s.key] = _full(j.energy_eh, _job_thermo(j, ctx["T"], ctx["cutoff"], s.conc))
    return out


def values(recipe: Recipe, en: dict, ctx: dict, xtb: bool) -> list[dict]:
    x = pick(en, ctx["kind"], ctx["qh"])
    return recipe.formula(x, {**ctx, "xtb": xtb, "sym": SYMBOL[ctx["kind"]]})


def _name_match(name: str, sp: Species, n: int) -> bool:
    """Named after the species (01-ground…, …ground…) or its code, with or without the
    initials (NM-3-gs1, 3-gs1)."""
    stem = re.sub(r"\.[A-Za-z0-9]+$", "", name.rsplit("/", 1)[-1]).lower()
    tokens = [sp.key, getattr(sp.job, "code", "") or "", sp.code]
    return stem.startswith(f"{n:02d}-{sp.key}") or any(
        t and re.search(rf"(^|[^a-z0-9]){re.escape(t.lower())}([^a-z0-9]|$)", stem) for t in tokens
    )


def match(recipe: Recipe, outputs: list[tuple[str, str]]) -> tuple[list[dict], dict]:
    """Each output → a species (or an error); per species the parsed outputs it got."""
    rows, got = [], {}
    for name, text in outputs:
        row: dict = {"file": name}
        try:
            p = dftout.parse(text)
        except dftout.OutputError as e:
            rows.append({**row, "error": str(e)})
            continue
        row.update(program=p["program"], ok=p["ok"], route=p.get("route", "")[:120])
        if not p.get("xyz"):
            rows.append({**row, "error": "No geometry in this output."})
            continue
        best, why = None, ""
        cands = []
        for n, s in enumerate(recipe.species, 1):
            if not s.xyz:
                continue
            r = dftout.rmsd(p["xyz"], s.xyz)
            if r is None:
                continue  # other atoms, or another atom order
            if p.get("charge") is not None and (p["charge"], p["mult"]) != (s.charge, s.mult):
                continue
            score = (
                0 if _name_match(name, s, n) else 1,
                abs(p["imaginary"] - (1 if s.task == "ts" else 0)),
                int(bool(p.get("excited")) != (s.task == "tdopt")),
                r,
            )
            cands.append((score, s, r))
        if cands:
            cands.sort(key=lambda c: c[0])
            score, best, r = cands[0]
            why = "file name" if score[0] == 0 else f"geometry (RMSD {r:.2f} Å)"
            if score[0] and r > RMSD_SAME:
                row["warning"] = (
                    f"Geometry far from the original ({r:.2f} Å): check it is the same species."
                )
        if best is None:
            rows.append(
                {**row, "error": "Matches no species (other atoms, charge or multiplicity)."}
            )
            continue
        row.update(species=best.key, label=best.label, by=why, imaginary=p["imaginary"])
        if best.task == "ts" and p["imaginary"] != 1 and p["has_freq"]:
            row["warning"] = (
                f"A transition state needs one imaginary frequency; this has {p['imaginary']}."
            )
        elif best.task in ("optfreq",) and p["imaginary"]:
            row["warning"] = f"{p['imaginary']} imaginary frequency: not a minimum."
        if not p["ok"]:
            row["warning"] = "The program did not finish normally."
        got.setdefault(best.key, []).append(p)
        rows.append(row)
    return rows, got


def dft_energies(recipe: Recipe, got: dict, ctx: dict) -> tuple[dict, dict]:
    """Energies per species from its outputs: the electronic energy of a single point if there
    is one (a higher level on the optimised geometry), else of the optimisation; G and H from
    the frequencies (the thermal correction added to that electronic energy)."""
    out, info = {}, {}
    for s in recipe.species:
        ps = got.get(s.key)
        if not ps:
            continue
        freq = next((p for p in ps if p["has_freq"]), None)
        sp_only = next(
            (p for p in ps if "opt" not in p.get("route", "").lower() and not p["has_freq"]), None
        )
        main = sp_only or freq or ps[-1]
        e = main["e_elec"]
        en = _full(e, None)
        src = freq or (ps[-1] if s.task == "sp" else None)
        if src is not None and (src["has_freq"] or src.get("natoms") == 1):
            th = _th(src["xyz"], list(src.get("freqs", [])), src["e_elec"], s.mult, ctx, s.conc)
            # the thermal corrections of the frequency job, on the chosen electronic energy
            shift = e - src["e_elec"]
            en = _full(
                e,
                {
                    **th,
                    "e_elec": th["e_elec"] + shift,
                    "h_qh": th["h_qh"] + shift,
                    "h": th["h"] + shift,
                    "g_qh": th["g_qh"] + shift,
                    "g": th["g"] + shift,
                },
            )
        out[s.key] = en
        method, basis = dftout.level(main)
        info[s.key] = {
            "has_freq": en["g"] is not None,
            "method": method,
            "basis": basis,
            "imaginary": freq["imaginary"] if freq else None,
            "program": main["program"],
            "route": main.get("route", "")[:120],
            "single_point_on_top": sp_only is not None and freq is not None,
        }
    return out, info


def compare(recipe: Recipe, outputs: list[tuple[str, str]], ctx: dict) -> dict:
    rows, got = match(recipe, outputs)
    dft, info = dft_energies(recipe, got, ctx)
    orig = original_energies(recipe, ctx)
    vals = [
        {**{k: v for k, v in a.items() if k != "value"}, "original": a["value"], "dft": b["value"]}
        for a, b in zip(
            values(recipe, orig, ctx, True), values(recipe, dft, ctx, False), strict=True
        )
    ]
    return {
        "files": rows,
        "species_dft": info,
        "values": vals,
        "energies": used(recipe, orig, dft, ctx),
        "energy_table": energy_table(recipe, orig, dft, info, rows),
        "available": {"original": availability(recipe, orig), "dft": availability(recipe, dft)},
        "missing": [s.label for s in recipe.species if s.key not in dft],
    }


def _xtb_imaginary(job) -> int | None:
    r = job.results or {}
    if r.get("imaginary") is not None:
        return int(r["imaginary"])
    fr = r.get("frequencies")
    if not fr:
        return None
    return sum(1 for f in fr if (f.get("freq") if isinstance(f, dict) else f) < 0)


def energy_table(recipe: Recipe, orig: dict, dft: dict, info: dict, rows: list[dict]) -> list[dict]:
    """Every energy of every species at both levels, one row each (the DFT energies CSV):
    E, E+ZPE, H and G (quasi-harmonic and RRHO), in Eh, and the imaginary frequencies."""
    out = []
    for n, s in enumerate(recipe.species, 1):
        d, o, i = dft.get(s.key) or {}, orig.get(s.key) or {}, info.get(s.key) or {}
        files = [r["file"] for r in rows if r.get("species") == s.key]

        def zpe(x):
            return None if x.get("zpe") is None else x["zpe"] - x["e"]

        out.append(
            {
                "code": s.code,
                "key": s.key,
                "label": s.label,
                "file": "; ".join(files),
                "expected_file": s.file(n),
                "program": i.get("program", ""),
                "method": i.get("method", ""),
                "basis": i.get("basis", ""),
                "charge": s.charge,
                "mult": s.mult,
                "dft": {
                    "e": d.get("e"),
                    "zpe": zpe(d) if d else None,
                    "h_qh": d.get("h"),
                    "h_rrho": d.get("h_rrho"),
                    "g_qh": d.get("g"),
                    "g_rrho": d.get("g_rrho"),
                    "imaginary": i.get("imaginary"),
                },
                "original": {
                    "e": o.get("e"),
                    "zpe": zpe(o) if o else None,
                    "h_qh": o.get("h"),
                    "h_rrho": o.get("h_rrho"),
                    "g_qh": o.get("g"),
                    "g_rrho": o.get("g_rrho"),
                    "imaginary": _xtb_imaginary(s.job),
                },
            }
        )
    return out


def used(recipe: Recipe, orig: dict, dft: dict | None, ctx: dict) -> list[dict]:
    """The energy behind every number: each species' chosen energy at both levels (Eh)."""
    xo = pick(orig, ctx["kind"], ctx["qh"])
    xd = pick(dft, ctx["kind"], ctx["qh"]) if dft is not None else {}
    return [
        {"key": s.key, "label": s.label, "original": xo.get(s.key), "dft": xd.get(s.key)}
        for s in recipe.species
    ]
