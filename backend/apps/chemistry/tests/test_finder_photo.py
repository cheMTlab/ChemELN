"""Photochemical and stepwise searches: the S0/T1 crossing (MECP), TS attempts with a soft mode
kept and chosen by the user, structures that undo bonds when optimised freely, and the next
step from a triplet biradical."""

import math
import os
from pathlib import Path

import pytest
from rdkit import Chem
from rdkit.Chem import AllChem

from apps.chemistry import compute, finder, mecp
from apps.chemistry.models import ComputeJob, Mechanism

from .test_finder import finish, xyz
from .test_finder_settings import finish_ends, finish_scan, good_ts, start

pytestmark = pytest.mark.django_db

XTB = os.environ.get("CHEMTLAB_XTB") or str(Path.home() / "tools/xtb/stage/bin/xtb.exe")

# a soft mode that moves only the hydrogens (not the picked C···Cl bond): a rotor
SOFT_G98 = """ Frequencies --   -23.0000  200.0000  300.0000
 Atom AN      X      Y      Z        X      Y      Z        X      Y      Z
   1   6     0.00   0.00   0.00     0.00   0.00   0.0    0.00   0.00   0.0
   2  35     0.00   0.00   0.00     0.00   0.00   0.0    0.00   0.00   0.0
   3   1     0.00   0.50   0.00     0.00   0.00   0.0    0.00   0.00   0.0
   4   1     0.40  -0.25   0.00     0.00   0.00   0.0    0.00   0.00   0.0
   5   1    -0.40  -0.25   0.00     0.00   0.00   0.0    0.00   0.00   0.0
   6  17     0.00   0.00   0.00     0.00   0.00   0.0    0.00   0.00   0.0
"""


def soft_ts(ts):
    res = {"imaginary": 1, "imaginary_freqs": [-23.0], "ts_converged": True}
    finish(ts, energy_eh=-9.99, result_xyz=xyz(-2.4), results=res,
           files={"normal-modes.g98.out": SOFT_G98})  # fmt: skip


def finish_ircs(ts, rc=-3.0, pc=-1.86):
    for role, cl in (("irc_plus", rc), ("irc_minus", pc)):
        side = ComputeJob.objects.get(options__irc_of=str(ts.id), options__role=role)
        finish(side, energy_eh=-10.01, result_xyz=xyz(cl))


# --- the S0/T1 crossing -----------------------------------------------------------------------


def test_the_crossing_optimiser_finds_the_analytic_seam():
    # two parabolas: E1 = (x² + y²)/2, E2 = ((x − 2)² + y²)/2 − 0.5. They cross at x = 0.75,
    # and the lowest point of the seam is (0.75, 0) with E = 0.28125
    def surfaces(p):
        x, y = p
        e1, g1 = 0.5 * (x * x + y * y), [x, y]
        e2, g2 = 0.5 * ((x - 2) ** 2 + y * y) - 0.5, [x - 2, y]
        return e1, g1, e2, g2

    res = mecp.optimise([0.3, 0.4], surfaces)
    assert res["converged"]
    x, y = res["x"]
    assert abs(x - 0.75) < 2e-3 and abs(y) < 2e-3
    assert abs(res["e1"] - res["e2"]) < mecp.T_GAP and abs(res["e1"] - 0.28125) < 1e-3


def test_the_gradient_file_of_xtb_is_read():
    text = """$grad
  cycle =      1    SCF energy =    -2.9   |dE/dxyz| =  0.02
    0.0 0.0 0.18      C
    0.0 1.70 -0.94      H
   1.0E-02  -2.0E-03   3.0D-03
  -1.0E-02   2.0E-03  -3.0E-03
$end
"""
    assert mecp.parse_gradient(text, 2) == [0.01, -0.002, 0.003, -0.01, 0.002, -0.003]


@pytest.mark.skipif(not Path(XTB).exists(), reason="xtb is not installed here")
def test_the_crossing_of_methylene_with_xtb(monkeypatch, tmp_path):
    # CH2: the triplet ground state and the singlet cross where the singlet's HCH angle closes;
    # at the crossing both energies agree and the point is a minimum on the seam
    monkeypatch.setattr(compute, "binary", lambda name: XTB if name == "xtb" else None)
    sym = ["C", "H", "H"]
    pos = [(0, 0, 0.1), (0, 0.95, -0.45), (0, -0.95, -0.45)]
    surfaces = mecp.xtb_surfaces(tmp_path, sym, {"etemp": 300})
    res = mecp.optimise([c / mecp.BOHR for p in pos for c in p], surfaces)
    assert res["converged"]
    assert abs(res["e1"] - res["e2"]) * mecp.KCAL < 0.05
    p = [[res["x"][3 * i + k] * mecp.BOHR for k in range(3)] for i in range(3)]
    u = [p[1][k] - p[0][k] for k in range(3)]
    v = [p[2][k] - p[0][k] for k in range(3)]
    cos = (
        sum(a * b for a, b in zip(u, v, strict=True))
        / math.dist(p[1], p[0])
        / math.dist(p[2], p[0])
    )
    assert 80 < math.degrees(math.acos(cos)) < 130
    # a higher electronic temperature on S0 gives (nearly) the same crossing here: no biradical
    hot = mecp.optimise(
        [c / mecp.BOHR for q in pos for c in q], mecp.xtb_surfaces(tmp_path, sym, {"etemp": 1000})
    )
    assert hot["converged"] and abs(hot["e1"] - res["e1"]) * mecp.KCAL < 1.0


def _triplet_molecule() -> str:
    m = Chem.AddHs(Chem.MolFromSmiles("[CH2]CC[CH2]"))
    AllChem.EmbedMolecule(m, randomSeed=3)
    pos = m.GetConformer().GetPositions()
    rows = "".join(
        f"{a.GetSymbol()} {p[0]:.4f} {p[1]:.4f} {p[2]:.4f}\n"
        for a, p in zip(m.GetAtoms(), pos, strict=True)
    )
    return f"{m.GetNumAtoms()}\nbutane-1,4-diyl\n{rows}"


def test_a_crossing_search_runs_t1_then_the_mecp_then_s0(api, make_user, monkeypatch):
    monkeypatch.setattr(compute, "binary", lambda name: f"/opt/{name}")
    monkeypatch.setattr(compute, "dispatch", lambda job: None)
    api.force_authenticate(make_user())
    body = {"title": "biradical", "complex_xyz": _triplet_molecule(), "approach": "mecp",
            "multiplicity": 3, "etemp": 1000}  # fmt: skip
    r = api.post("/api/chem/ts-finder/", body, format="json")
    assert r.status_code == 201, r.json()
    fid = r.json()["finder"]
    t1, cross, s0 = ComputeJob.objects.filter(options__finder=fid).order_by("step")
    assert t1.options["role"] == "rc_opt" and t1.options["multiplicity"] == 3
    assert cross.kind == "xtb_opt" and cross.options["mecp"] and cross.options["etemp"] == 1000
    assert s0.options["multiplicity"] == 1 and s0.options["etemp"] == 1000
    assert not s0.options.get("spinpol")
    # only from a triplet
    assert (
        api.post("/api/chem/ts-finder/", {**body, "multiplicity": 1}, format="json").status_code
        == 400
    )
    finish(t1, energy_eh=-13.00, result_xyz=t1.input_xyz)
    m = {"e_t1": -12.99, "e_s0": -12.99, "gap_kcal": 0.001, "converged": True, "etemp": 1000}
    finish(cross, energy_eh=-12.99, result_xyz=t1.input_xyz, results={"mecp": m})
    finish(s0, energy_eh=-13.05, result_xyz=t1.input_xyz)
    st = finder.status(fid, t1.user)
    assert (
        st["mecp_only"] and st["mecp"]["gap_kcal"] == 0.001 and st["mecp"]["s0"]["status"] == "done"
    )
    mech = Mechanism.objects.get(id=st["mechanism"])
    assert [x["id"] for x in mech.data["species"]] == ["rc", "mecp", "s0"]
    assert mech.data["species"][0]["label"] == "T₁ minimum"


def test_the_crossing_from_a_triplet_product_joins_its_profile(api, make_user, monkeypatch):
    api.force_authenticate(make_user())
    fid, scan = start(api, monkeypatch, depth="quick", multiplicity=3, charge=0)
    finish_scan(scan)
    finish_ends(fid)
    ts = ComputeJob.objects.get(options__finder=fid, options__role="ts")
    good_ts(ts)
    finish_ircs(ts)
    r = api.post(f"/api/chem/ts-finder/{fid}/mecp/", {"etemp": 750}, format="json")
    assert r.status_code == 201, r.json()
    cross = ComputeJob.objects.get(id=r.json()["job"])
    pc = ComputeJob.objects.get(options__finder=fid, options__role="pc_opt")
    assert cross.input_xyz == pc.result_xyz and cross.options["etemp"] == 750
    s0 = ComputeJob.objects.get(options__finder=fid, options__role="mecp_s0")
    mecp = {"e_t1": -9.995, "e_s0": -9.995, "gap_kcal": 0.0, "converged": True}
    finish(cross, energy_eh=-9.995, result_xyz=pc.result_xyz, results={"mecp": mecp})
    finish(s0, energy_eh=-10.2, result_xyz=pc.result_xyz)
    mech = Mechanism.objects.get(id=finder.status(fid, ts.user)["mechanism"])
    assert [x["id"] for x in mech.data["species"]][-2:] == ["mecp", "s0"]


# --- TS attempts: a soft mode is kept, and the user picks among the attempts ---------------


def test_a_soft_mode_ts_is_kept_with_a_warning_and_checked(api, make_user, monkeypatch):
    api.force_authenticate(make_user())
    fid, scan = start(api, monkeypatch, depth="quick")
    finish_scan(scan)
    finish_ends(fid)
    ts = ComputeJob.objects.get(options__finder=fid, options__role="ts")
    soft_ts(ts)
    ts.refresh_from_db()
    # no more candidates: kept as the TS (its energy is used), with the reason it was doubted
    assert ts.options["role"] == "ts" and not ts.results.get("finder_note")
    assert "conformational" in ts.results["set_aside"]
    # ...and the IRC runs as a check
    assert ComputeJob.objects.filter(options__irc_of=str(ts.id)).count() == 2
    finish_ircs(ts)
    st = finder.status(fid, ts.user)
    assert st["ts_ok"] and "Only a soft imaginary mode was found (23i" in st["ts_warning"]
    species = Mechanism.objects.get(id=st["mechanism"]).data["species"]
    assert any(x["id"] == "ts" and x["terms"][0]["job"] == str(ts.id) for x in species)


def test_the_user_chooses_among_the_ts_attempts(api, make_user, monkeypatch):
    api.force_authenticate(make_user())
    fid, scan = start(api, monkeypatch)
    finish_scan(scan)
    finish_ends(fid)
    first = ComputeJob.objects.get(options__finder=fid, kind="xtb_ts", options__attempt=0)
    soft_ts(first)  # set aside: the next candidate is tried; its IRC runs as a check
    first.refresh_from_db()
    assert first.options["role"] == "ts_rejected"
    second = ComputeJob.objects.get(options__finder=fid, kind="xtb_ts", options__attempt=1)
    if second.options["role"] == "ts_spare":  # started alongside: it takes over when it ends
        pass
    good_ts(second)
    second.refresh_from_db()
    finish_ircs(second)
    finish_ircs(first)
    st = finder.status(fid, first.user)
    assert st["ts_id"] == str(second.id) and not st["ts_warning"]
    assert {a["id"] for a in st["ts_attempts"]} == {str(first.id), str(second.id)}
    # the user prefers the soft one: the profile and the page follow, and the choice is kept
    r = api.post(f"/api/chem/ts-finder/{fid}/choose-ts/", {"job": str(first.id)}, format="json")
    assert r.status_code == 200, r.json()
    st = finder.status(fid, first.user)
    assert st["ts_id"] == str(first.id) and st["ts_ok"] and "soft" in st["ts_warning"]
    species = Mechanism.objects.get(id=st["mechanism"]).data["species"]
    assert next(x for x in species if x["id"] == "ts")["terms"][0]["job"] == str(first.id)
    # an attempt with no single imaginary mode cannot be chosen
    bad = ComputeJob.objects.create(
        user=first.user, kind="xtb_ts", status="done", input_xyz=xyz(-2.4),
        options={"finder": fid, "role": "ts_rejected"}, results={"imaginary": 2},
    )  # fmt: skip
    r = api.post(f"/api/chem/ts-finder/{fid}/choose-ts/", {"job": str(bad.id)}, format="json")
    assert r.status_code == 400


# --- structures that undo bonds when optimised freely --------------------------------------


def test_a_start_that_breaks_another_bond_is_held(api, make_user, monkeypatch):
    api.force_authenticate(make_user())
    fid, scan = start(api, monkeypatch)
    finish_scan(scan)
    rc = ComputeJob.objects.get(options__finder=fid, options__role="rc_opt")
    # optimised freely, C–Br (not picked) breaks: the start is not a minimum as it is
    finish(rc, energy_eh=-10.0, result_xyz=xyz(-3.2).replace("Br 0 0 1.95", "Br 0 0 6.0"))
    held = ComputeJob.objects.get(options__finder=fid, options__role="rc_held")
    pairs = sorted(sorted(c["atoms"]) for c in held.options["constraints"])
    assert pairs == [[0, 1], [0, 5]]
    rc.refresh_from_db()
    assert "C1–Br2" in rc.results["finder_note"]


def test_bonds_from_the_step_before_are_held_in_the_scan(api, make_user, monkeypatch):
    api.force_authenticate(make_user())
    fid, scan = start(api, monkeypatch, keep_bonds=[[0, 1], [5, 0]])
    # the picked bond is scanned, not held; the bond kept from the step before is held
    assert scan.options["keep_bonds"] == [{"atoms": [0, 1], "value": 1.95}]
    text = compute.scan_input(scan.options)
    assert " distance: 1,2,1.9500" in text and text.count("distance: 6,1") == 1


def test_the_next_step_from_a_triplet_biradical_is_on_the_singlet(make_user):
    u = make_user()
    x = _triplet_molecule()
    pc = ComputeJob.objects.create(
        user=u, kind="xtb_hess", status="done", input_xyz=x, result_xyz=x,
        options={"finder": "f-b", "role": "pc_opt", "multiplicity": 3, "bonds": [[1, 2]],
                 "keep_bonds": [{"atoms": [0, 1], "value": 1.5}]},
    )  # fmt: skip
    nxt = finder._next_step(None, [pc], product=pc, start=x)
    assert nxt["isc"] and nxt["multiplicity"] == 1 and nxt["from_multiplicity"] == 3
    assert nxt["radical_centres"] == [0, 3] and nxt["etemp"] == finder.ISC_ETEMP
    assert [0, 1] in nxt["keep"]
