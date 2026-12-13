# ruff: noqa
"""Isodesmic C–H pKa (DMSO, Bordwell scale) with GFN2-xTB/ALPB(DMSO): a benchmark."""

import json, os, re, subprocess, sys, tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from rdkit import Chem
from rdkit.Chem import AllChem

XTB = os.environ.get("CHEMTLAB_XTB") or str(Path.home() / "tools/xtb/stage/bin/xtb.exe")
OUT = Path(sys.argv[1])
# (name, SMILES with the acidic carbon mapped :1, Bordwell pKa in DMSO, class, is_reference)
SET = [
    ("acetone", "CC(=O)[CH3:1]", 26.5, "ketone", True),
    ("acetophenone", "c1ccccc1C(=O)[CH3:1]", 24.7, "ketone", False),
    ("cyclohexanone", "O=C1CCCC[CH2:1]1", 26.4, "ketone", False),
    ("3-pentanone", "CCC(=O)[CH2:1]C", 27.1, "ketone", False),
    ("dimethyl malonate", "COC(=O)[CH2:1]C(=O)OC", 15.9, "dicarbonyl", True),
    ("diethyl malonate", "CCOC(=O)[CH2:1]C(=O)OCC", 16.4, "dicarbonyl", False),
    ("acetylacetone", "CC(=O)[CH2:1]C(C)=O", 13.3, "dicarbonyl", False),
    ("ethyl acetoacetate", "CCOC(=O)[CH2:1]C(C)=O", 14.2, "dicarbonyl", False),
    ("Meldrum's acid", "CC1(C)OC(=O)[CH2:1]C(=O)O1", 7.3, "dicarbonyl", False),
    ("acetonitrile", "N#C[CH3:1]", 31.3, "nitrile", True),
    ("phenylacetonitrile", "N#C[CH2:1]c1ccccc1", 21.9, "nitrile", False),
    ("malononitrile", "N#C[CH2:1]C#N", 11.1, "nitrile", False),
    ("nitromethane", "[O-][N+](=O)[CH3:1]", 17.2, "nitro", True),
    ("nitroethane", "C[CH2:1][N+](=O)[O-]", 16.7, "nitro", False),
    ("2-nitropropane", "C[CH:1](C)[N+](=O)[O-]", 16.9, "nitro", False),
    ("phenylnitromethane", "[O-][N+](=O)[CH2:1]c1ccccc1", 12.2, "nitro", False),
    ("fluorene", "c1ccc2c(c1)-c1ccccc1[CH2:1]2", 22.6, "hydrocarbon", True),
    ("9-phenylfluorene", "c1ccc(cc1)[CH:1]1c2ccccc2-c2ccccc21", 17.9, "hydrocarbon", False),
    ("indene", "C1=Cc2ccccc2[CH2:1]1", 20.1, "hydrocarbon", False),
    ("cyclopentadiene", "C1=CC=C[CH2:1]1", 18.0, "hydrocarbon", False),
    ("triphenylmethane", "c1ccc(cc1)[CH:1](c1ccccc1)c1ccccc1", 30.6, "hydrocarbon", False),
    ("diphenylmethane", "c1ccc(cc1)[CH2:1]c1ccccc1", 32.2, "hydrocarbon", False),
    ("toluene", "c1ccccc1[CH3:1]", 43.0, "hydrocarbon", False),
    ("dimethyl sulfone", "CS(=O)(=O)[CH3:1]", 31.1, "sulfone", True),
    ("methyl phenyl sulfone", "c1ccccc1S(=O)(=O)[CH3:1]", 29.0, "sulfone", False),
]


def forms(smi):
    m = Chem.MolFromSmiles(smi)
    a = next(x for x in m.GetAtoms() if x.GetAtomMapNum() == 1)
    a.SetAtomMapNum(0)
    acid = Chem.MolToSmiles(m)
    a.SetNumExplicitHs(a.GetTotalNumHs() - 1)
    a.SetNoImplicit(True)
    a.SetFormalCharge(-1)
    Chem.SanitizeMol(m)
    return acid, Chem.MolToSmiles(m)


def confs(smi, n=6):
    m = Chem.AddHs(Chem.MolFromSmiles(smi))
    ids = AllChem.EmbedMultipleConfs(m, numConfs=n, randomSeed=7)
    out = []
    for cid in ids:
        lines = [str(m.GetNumAtoms()), smi]
        for at in m.GetAtoms():
            p = m.GetConformer(cid).GetAtomPosition(at.GetIdx())
            lines.append(f"{at.GetSymbol()} {p.x:.5f} {p.y:.5f} {p.z:.5f}")
        out.append("\n".join(lines) + "\n")
    return out, Chem.GetFormalCharge(m)


def xtb(xyz, charge, args):
    with tempfile.TemporaryDirectory() as d:
        Path(d, "m.xyz").write_text(xyz)
        p = subprocess.run(
            [XTB, "m.xyz", "--chrg", str(charge), "--alpb", "dmso", *args],
            cwd=d,
            capture_output=True,
            text=True,
            errors="replace",
            env={**os.environ, "OMP_NUM_THREADS": "1", "OMP_STACKSIZE": "1G"},
        )
        e = re.findall(r"TOTAL ENERGY\s+(-?\d+\.\d+)", p.stdout)
        g = re.findall(r"TOTAL FREE ENERGY\s+(-?\d+\.\d+)", p.stdout)
        opt = Path(d, "xtbopt.xyz")
        return (
            float(e[-1]) if e else None,
            float(g[-1]) if g else None,
            opt.read_text() if opt.exists() else None,
        )


def species(smi):
    cs, q = confs(smi)
    best = None
    for x in cs:  # conformer search: every embedded conformer optimised, the lowest kept
        e, _, geo = xtb(x, q, ["--opt", "tight"])
        if e is not None and (best is None or e < best[0]):
            best = (e, geo)
    _, g, _ = xtb(best[1], q, ["--ohess", "tight"])
    return {"smiles": smi, "charge": q, "e": best[0], "g": g, "n_conf": len(cs)}


jobs = {}
for name, smi, *_ in SET:
    acid, base = forms(smi)
    jobs[(name, "HA")] = acid
    jobs[(name, "A")] = base
with ThreadPoolExecutor(4) as ex:
    res = dict(zip(jobs, ex.map(species, jobs.values())))
OUT.write_text(json.dumps({f"{k[0]}|{k[1]}": v for k, v in res.items()}, indent=1))
print("done", len(res))
