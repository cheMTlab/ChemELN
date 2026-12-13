"""The twenty-category benchmark, property part: S1-T1 gaps, UV-Vis, redox potentials, pKa,
bond dissociation energies, and the CREST and OMNI-P3x checks, each through the page's own
workflow (the same API calls the Studio makes).

    python benchmarks/props.py --scratch DIR [--backend PATH] [--only CATEGORY-OR-NAME ...]

References: "src" says where a value comes from. "unchecked" marks a textbook value not looked
up again for this benchmark: a guide, not a grade.
"""

from __future__ import annotations

import argparse
import json
import os
import time
import traceback
from pathlib import Path

HERE = Path(__file__).resolve().parent

ITEMS: list[dict] = [
    # 5. S1-T1 gaps (eV): excited-state g-xTB (ΔSCF), sTDA-xTB vertical, xTB ΔSCF T1
    {
        "cat": "5. S1-T1 gap",
        "name": "4CzIPN",
        "smiles": "N#Cc1c(-n2c3ccccc3c3ccccc32)c(-n2c3ccccc3c3ccccc32)c(C#N)"
        "c(-n2c3ccccc3c3ccccc32)c1-n1c2ccccc2c2ccccc21",
        "ref": 0.08,
        "src": "experiment; arXiv 2512.06029 table",
    },
    {
        "cat": "5. S1-T1 gap",
        "name": "DMAC-TRZ",
        "smiles": "CC1(C)c2ccccc2N(c2ccc(-c3nc(-c4ccccc4)nc(-c4ccccc4)n3)cc2)c2ccccc21",
        "ref": 0.05,
        "src": "experiment; arXiv 2512.06029, Materials 2019, 12, 2646",
    },
    {
        "cat": "5. S1-T1 gap",
        "name": "heptazine (inverted gap)",
        "smiles": "C1=NC2=NC=NC3=NC=NC(=N1)N23",
        "ref": None,
        "src": "expected negative (INVEST): sTDA cannot give it, ΔSCF should",
    },
    {
        "cat": "5. S1-T1 gap",
        "name": "anthracene",
        "smiles": "c1ccc2cc3ccccc3cc2c1",
        "ref": 1.46,
        "src": "S1 3.31, T1 1.85 eV (unchecked)",
    },
    {
        "cat": "5. S1-T1 gap",
        "name": "benzophenone",
        "smiles": "O=C(c1ccccc1)c1ccccc1",
        "ref": 0.2,
        "src": "about 0.2 eV, n,π* (unchecked)",
    },
    # 6. UV-Vis: λmax (nm) of the strongest band above 200 nm
    {
        "cat": "6. UV-Vis",
        "name": "naphthalene",
        "smiles": "c1ccc2ccccc2c1",
        "ref": 275,
        "src": "275 nm (sources give 221/275/286/311)",
    },
    {
        "cat": "6. UV-Vis",
        "name": "anthracene",
        "smiles": "c1ccc2cc3ccccc3cc2c1",
        "ref": 356,
        "src": "356 nm (sources 356-375; 253 nm strongest)",
    },
    {
        "cat": "6. UV-Vis",
        "name": "trans-azobenzene",
        "smiles": "c1ccc(/N=N/c2ccccc2)cc1",
        "ref": 320,
        "src": "π→π* about 320 nm (unchecked)",
    },
    {
        "cat": "6. UV-Vis",
        "name": "4-nitroaniline",
        "smiles": "Nc1ccc([N+](=O)[O-])cc1",
        "ref": 380,
        "src": "about 380 nm in water (unchecked)",
    },
    {
        "cat": "6. UV-Vis",
        "name": "acetone n→π*",
        "smiles": "CC(C)=O",
        "ref": 280,
        "src": "n→π* about 4.4 eV, 280 nm (CheMTlab docs)",
        "s1": True,
    },
    # 7. redox: E(ox) vs SCE in acetonitrile, V
    {
        "cat": "7. Redox",
        "name": "naphthalene E(ox)",
        "smiles": "c1ccc2ccccc2c1",
        "ref": 1.61,
        "src": "CV, MeCN vs SCE (Oxford companion Table 14.5)",
    },
    {
        "cat": "7. Redox",
        "name": "phenanthrene E(ox)",
        "smiles": "c1ccc2c(c1)ccc1ccccc12",
        "ref": 1.44,
        "src": "same table",
    },
    {
        "cat": "7. Redox",
        "name": "anthracene E(ox)",
        "smiles": "c1ccc2cc3ccccc3cc2c1",
        "ref": 1.23,
        "src": "same table (another compilation 1.09)",
    },
    {
        "cat": "7. Redox",
        "name": "pyrene E(ox)",
        "smiles": "c1cc2ccc3cccc4ccc(c1)c2c34",
        "ref": 1.06,
        "src": "same table",
    },
    {
        "cat": "7. Redox",
        "name": "perylene E(ox)",
        "smiles": "c1cc2cccc3c4cccc5cccc(c(c1)c23)c54",
        "ref": 0.85,
        "src": "same table",
    },
    # 15. pKa in water
    {
        "cat": "15. pKa",
        "name": "ibuprofen (COOH)",
        "smiles": "CC(C)Cc1ccc(cc1)C(C)C(=O)O",
        "kind": "acid",
        "what": "carbox",
        "ref": 4.91,
        "src": "PubChem 4.91; 5.06 elsewhere",
    },
    {
        "cat": "15. pKa",
        "name": "diclofenac (COOH)",
        "smiles": "OC(=O)Cc1ccccc1Nc1c(Cl)cccc1Cl",
        "kind": "acid",
        "what": "carbox",
        "ref": 4.15,
        "src": "PubChem 4.15",
    },
    {
        "cat": "15. pKa",
        "name": "salicylic acid (COOH)",
        "smiles": "OC(=O)c1ccccc1O",
        "kind": "acid",
        "what": "carbox",
        "ref": 2.93,
        "src": "2.93 (2.68-2.84 elsewhere)",
    },
    {
        "cat": "15. pKa",
        "name": "paracetamol (phenol)",
        "smiles": "CC(=O)Nc1ccc(O)cc1",
        "kind": "acid",
        "what": "phenol",
        "ref": 9.38,
        "src": "PubChem 9.38",
    },
    {
        "cat": "15. pKa",
        "name": "lidocaine (amine, pKaH)",
        "smiles": "CCN(CC)CC(=O)Nc1c(C)cccc1C",
        "kind": "base",
        "what": "amine",
        "ref": 7.94,
        "src": "7.94",
    },
    {
        "cat": "15. pKa",
        "name": "morphine (amine, pKaH)",
        "smiles": "CN1CC[C@]23[C@@H]4Oc5c3c(C[C@@H]1[C@@H]2C=C[C@@H]4O)ccc5O",
        "kind": "base",
        "what": "amine",
        "ref": 8.20,
        "src": "8.20",
    },
    # 20. bond dissociation energies, ΔH298 kcal/mol (X-H bond of atom "atom")
    {
        "cat": "20. BDE",
        "name": "methane C-H",
        "smiles": "C",
        "atom": 0,
        "ref": 105.0,
        "src": "105 (Blanksby & Ellison 2003)",
    },
    {
        "cat": "20. BDE",
        "name": "ethane C-H",
        "smiles": "CC",
        "atom": 0,
        "ref": 101.1,
        "src": "Blanksby & Ellison 2003 (unchecked)",
    },
    {
        "cat": "20. BDE",
        "name": "toluene benzylic C-H",
        "smiles": "Cc1ccccc1",
        "atom": 0,
        "ref": 89.7,
        "src": "Blanksby & Ellison 2003 (unchecked)",
    },
    {
        "cat": "20. BDE",
        "name": "methanol O-H",
        "smiles": "CO",
        "atom": 1,
        "ref": 105.2,
        "src": "Blanksby & Ellison 2003 (unchecked)",
    },
    {
        "cat": "20. BDE",
        "name": "phenol O-H",
        "smiles": "Oc1ccccc1",
        "atom": 0,
        "ref": 87.0,
        "src": "86.7-88 (unchecked)",
    },
    # tools: CREST conformers, OMNI-P3x optimisation + singlets
    {"cat": "tool: CREST", "name": "butane", "smiles": "CCCC", "crest": True},
    {"cat": "tool: CREST", "name": "1-pentanol", "smiles": "CCCCCO", "crest": True},
    {
        "cat": "tool: CREST",
        "name": "ibuprofen",
        "smiles": "CC(C)Cc1ccc(cc1)C(C)C(=O)O",
        "crest": True,
    },
    {
        "cat": "tool: OMNI-P3x",
        "name": "acetone opt + singlets",
        "smiles": "CC(C)=O",
        "mlp_opt": True,
        "ref": 4.29,
        "src": "CheMTlab docs check: S1 4.29 eV (exp. about 4.4)",
    },
    {
        "cat": "tool: OMNI-P3x",
        "name": "p-benzoquinone opt + singlets",
        "smiles": "O=C1C=CC(=O)C=C1",
        "mlp_opt": True,
        "ref": 2.76,
        "src": "CheMTlab docs check: S1 2.76 eV (about 2.5)",
    },
]


def setup(scratch: Path, backend: Path) -> None:
    import run_twenty

    run_twenty.setup(scratch, 99, 1, backend)
    os.environ["CHEMTLAB_MAX_PARALLEL_JOBS"] = "1"


def wait_results(api, url: str, tries: int = 1) -> dict:
    r = api.get(url)
    return r.json() if r.status_code == 200 else {"error": f"GET {r.status_code}"}


def run_item(api, it: dict) -> dict:
    from apps.chemistry import compchem, descriptors
    from apps.chemistry.models import ComputeJob

    cat = it["cat"]
    if cat.startswith(("5.", "6.")):
        r = api.post("/api/chem/excited/", {"structure": it["smiles"], "title": it["name"]},
                     format="json")  # fmt: skip
        if r.status_code != 201:
            return {"error": f"POST {r.status_code}: {r.content[:300]!r}"}
        d = wait_results(api, f"/api/chem/excited/{r.json()['workflow']}/")
        g, m = d.get("gxtb") or {}, d.get("omnip3x") or {}
        out = {
            "stda_s1_ev": d.get("s1_vertical_ev"),
            "stda_dest_ev": d.get("delta_est_ev"),
            "xtb_t1_vertical_ev": d.get("vertical_s0_t1_ev"),
            "stda_lambda_max_nm": d.get("lambda_max_nm"),
            "stda_s1_nm": d.get("s1_vertical_nm"),
            "gxtb_s1_ev": g.get("s1_ev"),
            "gxtb_t1_ev": g.get("t1_ev"),
            "mlp_s1_ev": m.get("s1_ev"),
            "mlp_s1_nm": m.get("s1_nm"),
            "mlp_lambda_max_nm": m.get("lambda_max_nm"),
            "mlp_uncertain": m.get("uncertain"),
            "failed": [s for s in d.get("states", []) if s["status"] == "failed"],
        }
        if out["gxtb_s1_ev"] is not None and out["gxtb_t1_ev"] is not None:
            out["gxtb_dest_ev"] = round(out["gxtb_s1_ev"] - out["gxtb_t1_ev"], 3)
        return out
    if cat.startswith("7."):
        r = api.post("/api/chem/photoredox/", {"structure": it["smiles"], "title": it["name"]},
                     format="json")  # fmt: skip
        if r.status_code != 201:
            return {"error": f"POST {r.status_code}: {r.content[:300]!r}"}
        d = wait_results(api, f"/api/chem/photoredox/{r.json()['workflow']}/")
        out = {k: d.get(k) for k in ("e_ox", "e_red", "e_t", "e_ox_excited", "e_red_excited")}
        return out
    if cat.startswith("15."):
        mol = compchem.read_any(it["smiles"])[0]
        sites = [s for s in descriptors.sites(mol) if s["kind"] == it["kind"]]
        site = next((s for s in sites if it["what"] in s["what"].lower()), None)
        if not site:
            return {
                "error": f"no {it['kind']} site like {it['what']}: {[s['what'] for s in sites]}"
            }
        r = api.post("/api/chem/pka/", {"structure": it["smiles"], "atom": site["atom"],
                     "kind": it["kind"], "title": it["name"]}, format="json")  # fmt: skip
        if r.status_code != 201:
            return {"error": f"POST {r.status_code}: {r.content[:300]!r}"}
        d = wait_results(api, f"/api/chem/pka/{r.json()['workflow']}/")
        return {"pka": d.get("pka"), "warning": d.get("warning"), "site": site["what"],
                "ref_used": site["ref_pka"]}  # fmt: skip
    if cat.startswith("20."):
        # a 3D structure with its hydrogens, so the bond is given by atom numbers as on the page
        from rdkit import Chem
        from rdkit.Chem import AllChem

        mol = Chem.AddHs(Chem.MolFromSmiles(it["smiles"]))
        AllChem.EmbedMolecule(mol, randomSeed=7)
        a = mol.GetAtomWithIdx(it["atom"])
        h = next(n.GetIdx() for n in a.GetNeighbors() if n.GetSymbol() == "H")
        r = api.post("/api/chem/bde/", {"structure": Chem.MolToMolBlock(mol),
                     "bonds": [[it["atom"], h]], "title": it["name"]}, format="json")  # fmt: skip
        if r.status_code != 201:
            return {"error": f"POST {r.status_code}: {r.content[:300]!r}"}
        d = wait_results(api, f"/api/chem/bde/{r.json()['workflow']}/")
        return {"bonds": d.get("bonds")}
    if it.get("crest") or it.get("mlp_opt"):
        step = (
            {"kind": "crest", "start_from": "best", "options": {}}
            if it.get("crest")
            else {"kind": "mlp", "start_from": "best", "options": {"task": "opt", "nstates": 5}}
        )
        r = api.post("/api/chem/workflows/", {"structure": it["smiles"], "title": it["name"],
                     "steps": [step]}, format="json")  # fmt: skip
        if r.status_code != 201:
            return {"error": f"POST {r.status_code}: {r.content[:300]!r}"}
        body = r.json()
        # the workflow's jobs, as a list (or under "jobs" / "steps")
        if isinstance(body, dict):
            body = body.get("jobs") or body.get("steps") or []
        ids = [j["id"] if isinstance(j, dict) else j for j in body]
        jobs = ComputeJob.objects.filter(id__in=ids) if ids else ComputeJob.objects.none()
        out = []
        for j in jobs:
            res = j.results or {}
            out.append({
                "kind": j.kind, "status": j.status, "error": (j.error or "")[:300],
                "conformers": len(j.ensemble or []),
                "s1_ev": res.get("s1_ev"), "opt_steps": res.get("opt_steps"),
                "uncertain": res.get("uncertain"),
            })  # fmt: skip
        return {"jobs": out}
    return {"error": "unknown item"}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--scratch", required=True)
    ap.add_argument("--backend", default=str(HERE.parent))
    ap.add_argument("--only", nargs="*")
    a = ap.parse_args()
    scratch = Path(a.scratch)
    setup(scratch, Path(a.backend))
    from rest_framework.test import APIClient

    from apps.accounts.models import User

    user = User.objects.filter(email="bench@example.org").first() or User.objects.create_user(
        email="bench@example.org", password=os.urandom(16).hex()
    )
    api = APIClient()
    api.force_authenticate(user)
    items = ITEMS
    if a.only:
        items = [
            i for i in ITEMS if any(o.lower() in (i["cat"] + i["name"]).lower() for o in a.only)
        ]
    out = scratch / "props.jsonl"
    done = set()
    if out.exists():
        done = {
            json.loads(x)["name"] + json.loads(x)["cat"]
            for x in out.read_text("utf-8").splitlines()
        }
    for it in items:
        if it["name"] + it["cat"] in done:
            continue
        t0 = time.time()
        try:
            res = run_item(api, it)
        except Exception:  # noqa: BLE001
            res = {"error": traceback.format_exc()[-800:]}
        res.update(cat=it["cat"], name=it["name"], ref=it.get("ref"), src=it.get("src"),
                   seconds=round(time.time() - t0))  # fmt: skip
        with out.open("a", encoding="utf-8") as f:
            f.write(json.dumps(res) + "\n")
        print(
            it["cat"],
            it["name"],
            "->",
            res.get("error", "")[:100] or "ok",
            res["seconds"],
            flush=True,
        )


if __name__ == "__main__":
    main()
