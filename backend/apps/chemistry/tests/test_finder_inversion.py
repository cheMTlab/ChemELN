"""TS finder, pyramidal inversion: three base atoms then the top; the scan turns the pyramid
inside out through planar, the TS follows the pyramidalization, the IRC checks both pyramids."""

import math

import pytest

from apps.chemistry import compute, finder, finder_inversion
from apps.chemistry.models import ComputeJob, Mechanism

from .test_finder import finish

pytestmark = pytest.mark.django_db

BASE_TOP = [1, 2, 3, 0]  # the three H, then N
# the umbrella mode: N through the plane, the three H the other way
UMBRELLA = """ Frequencies --  -850.0000  1600.0000  3400.0000
 Atom AN      X      Y      Z        X      Y      Z        X      Y      Z
   1   7     0.00   0.00   0.90     0.00   0.00   0.0    0.00   0.00   0.0
   2   1     0.00   0.00  -0.25     0.00   0.00   0.0    0.00   0.00   0.0
   3   1     0.00   0.00  -0.25     0.00   0.00   0.0    0.00   0.00   0.0
   4   1     0.00   0.00  -0.25     0.00   0.00   0.0    0.00   0.00   0.0
"""


def nh3(h: float) -> str:
    """Ammonia with N h Å above the plane of the three H (h = 0: planar; −h: inverted)."""
    rows = ["N 0 0 0"]
    for k in range(3):
        phi = math.radians(120 * k)
        rows.append(f"H {0.94 * math.cos(phi):.5f} {0.94 * math.sin(phi):.5f} {-h:.5f}")
    return "4\nammonia\n" + "\n".join(rows) + "\n"


def energy(h: float) -> float:
    return -10 + 0.0088 * ((h / 0.38) ** 2 - 1) ** 2  # a double well, 5.5 kcal/mol at planar


def start(api, monkeypatch, xyz=None, **extra):
    monkeypatch.setattr(compute, "binary", lambda name: f"/opt/{name}")
    monkeypatch.setattr(compute, "dispatch", lambda job: None)
    body = {"title": "ammonia", "complex_xyz": xyz or nh3(0.38), "approach": "inversion",
            "atoms": BASE_TOP, "steps": 13, **extra}  # fmt: skip
    return api.post("/api/chem/ts-finder/", body, format="json")


def test_ammonia_inverts_through_its_planar_ts(api, make_user, monkeypatch):
    api.force_authenticate(make_user())
    r = start(api, monkeypatch, follow_atoms=[0])
    assert r.status_code == 201, r.json()
    fid = r.json()["finder"]
    scan = ComputeJob.objects.get(options__finder=fid, options__role="scan")
    o = scan.options
    # from the pyramid drawn, through planar, to its mirror image
    theta0 = compute._frame_dihedral(nh3(0.38), BASE_TOP)
    assert o["scan_type"] == "inversion" and o["inversion"] and o["bonds"] == []
    assert o["scan_start"] == round(theta0, 1) and o["scan_end"] == -round(theta0, 1)
    inp = compute.scan_input(o)
    assert f"dihedral: 2,3,4,1,{o['scan_start']:.4f}" in inp
    assert f"{o['scan_start']:.4f},{o['scan_end']:.4f},13" in inp
    hs = [0.38 - 0.76 * k / 12 for k in range(13)]
    frames = [{"xyz": nh3(h), "energy_eh": energy(h)} for h in hs]
    res = compute._read_linear_scan(frames, "inversion", BASE_TOP, o)
    assert res["unit"] == "°" and res["ts_index"] == 6  # planar, in the middle
    assert (
        abs(res["linear_points"][6]["x"]) < 1
        and res["linear_points"][0]["x"] * res["linear_points"][-1]["x"] < 0
    )
    ens = res.pop("_frames")
    finish(scan, ensemble=ens, results=res)
    # the two ends, optimised: the pyramid and the inverted pyramid
    ends = {j.options["role"]: j for j in ComputeJob.objects.filter(options__end_of=str(scan.id))}
    assert set(ends) == {"rc_opt", "pc_opt"}
    # the inverted pyramid starts as the pyramid's mirror image (NH3 has no other stereo)
    assert ends["pc_opt"].options["mirror"]
    first = scan.ensemble[0]["xyz"]
    assert compute._frame_dihedral(ends["pc_opt"].input_xyz, BASE_TOP) == pytest.approx(
        -compute._frame_dihedral(first, BASE_TOP), abs=0.01
    )
    finish(ends["rc_opt"], energy_eh=energy(0.38), result_xyz=nh3(0.38))
    finish(ends["pc_opt"], energy_eh=energy(-0.38), result_xyz=nh3(-0.38))
    # first the lowest planar conformer (the centre held planar), then the TS from it
    planar = ComputeJob.objects.get(options__finder=fid, options__role="planar_confs")
    assert planar.kind == "xtb_confs" and planar.options["constraints"] == [
        {"atoms": BASE_TOP, "value": 0.0}
    ]
    assert not ComputeJob.objects.filter(options__finder=fid, options__role="ts").exists()
    finish(planar, energy_eh=energy(0.0), result_xyz=nh3(0.0))
    # the TS follows the improper dihedral (the pyramidalization) and the atoms asked for
    ts = ComputeJob.objects.get(options__finder=fid, options__role="ts")
    assert ts.input_xyz == nh3(0.0) and ts.options["planar_from"] == "conformers"
    assert ts.options["ts_coordinate"] == BASE_TOP and ts.options["inversion"]
    assert ts.options["bonds"] == [] and ts.options["follow_atoms"] == [0]
    assert ts.options["auto_irc"]
    finish(ts, energy_eh=energy(0.0), result_xyz=nh3(0.0),
           results={"imaginary": 1, "imaginary_freqs": [-850.0]},
           files={"normal-modes.g98.out": UMBRELLA})  # fmt: skip
    for role, h in (("irc_plus", -0.37), ("irc_minus", 0.37)):
        side = ComputeJob.objects.get(options__irc_of=str(ts.id), options__role=role)
        assert side.options["inversion"]
        finish(side, energy_eh=energy(h), result_xyz=nh3(h))
    st = finder.status(fid, ts.user)
    assert st["complete"] and st["ts_ok"] and st["irc"] == {"agrees": True, "note": ""}
    labels = [x["label"] for x in Mechanism.objects.get(id=st["mechanism"]).data["species"]]
    assert labels == ["pyramid", "TS", "inverted pyramid"]
    assert st["caution"] == ""  # three H on the base: GFN2 does well
    req = st["request"]
    assert req["approach"] == "inversion" and req["atoms"] == BASE_TOP and req["steps"] == 13


def test_an_irc_to_the_same_pyramid_is_flagged(api, make_user, monkeypatch):
    api.force_authenticate(make_user())
    fid = start(api, monkeypatch, depth="quick").json()["finder"]
    scan = ComputeJob.objects.get(options__finder=fid, options__role="scan")
    hs = [0.38 - 0.76 * k / 11 for k in range(12)]
    frames = [{"xyz": nh3(h), "energy_eh": energy(h)} for h in hs]
    res = compute._read_linear_scan(frames, "inversion", BASE_TOP, scan.options)
    ens = res.pop("_frames")
    finish(scan, ensemble=ens, results=res)
    for j in ComputeJob.objects.filter(options__end_of=str(scan.id)):
        h = 0.38 if j.options["role"] == "rc_opt" else -0.38
        finish(j, energy_eh=energy(h), result_xyz=nh3(h))
    ts = ComputeJob.objects.get(options__finder=fid, options__role="ts")
    finish(
        ts,
        energy_eh=energy(0.05),
        result_xyz=nh3(0.05),
        results={"imaginary": 1},
        files={"normal-modes.g98.out": UMBRELLA},
    )
    for role in ("irc_plus", "irc_minus"):
        side = ComputeJob.objects.get(options__irc_of=str(ts.id), options__role=role)
        finish(side, energy_eh=energy(0.37), result_xyz=nh3(0.37))
    st = finder.status(fid, ts.user)
    assert not st["irc"]["agrees"] and "same pyramid" in st["irc"]["note"]


def test_a_flat_centre_or_a_loose_base_is_refused(api, make_user, monkeypatch):
    api.force_authenticate(make_user())
    flat = start(api, monkeypatch, xyz=nh3(0.02))
    assert flat.status_code == 400 and "planar" in str(flat.json())
    far = nh3(0.38).replace("H 0.94000 0.00000", "H 2.94000 0.00000")
    loose = start(api, monkeypatch, xyz=far)
    assert loose.status_code == 400 and "not bonded to the top" in str(loose.json())


def test_a_scan_point_of_an_inversion_is_optimised_as_an_inversion(api, make_user, monkeypatch):
    api.force_authenticate(make_user())
    monkeypatch.setattr(compute, "binary", lambda name: f"/opt/{name}")
    monkeypatch.setattr(compute, "dispatch", lambda job: None)
    r = api.post(
        "/api/chem/ts-finder/",
        {"complex_xyz": nh3(0.03), "approach": "direct", "atoms": BASE_TOP, "bonds": [],
         "coordinate_kind": "inversion", "reference_xyz": nh3(0.38)},
        format="json",
    )  # fmt: skip
    assert r.status_code == 201, r.json()
    ts = ComputeJob.objects.get(options__finder=r.json()["finder"], kind="xtb_ts")
    assert ts.options["inversion"] and not ts.options.get("rotation") and ts.options["auto_irc"]
    finish(
        ts,
        energy_eh=energy(0.0),
        result_xyz=nh3(0.0),
        results={"imaginary": 1},
        files={"normal-modes.g98.out": UMBRELLA},
    )
    for role, h in (("irc_plus", -0.37), ("irc_minus", 0.37)):
        side = ComputeJob.objects.get(options__irc_of=str(ts.id), options__role=role)
        finish(side, energy_eh=energy(h), result_xyz=nh3(h))
    ts.refresh_from_db()
    rc = ComputeJob.objects.get(id=ts.results["irc_rc"])
    assert (
        compute._frame_dihedral(rc.result_xyz, BASE_TOP)
        * compute._frame_dihedral(nh3(0.38), BASE_TOP)
        > 0
    )  # the pyramid is the side the search started from
    req = finder.status(r.json()["finder"], ts.user)["request"]
    assert req["approach"] == "inversion"


def tea() -> str:
    """Triethylamine (N first, then its three CH2), from RDKit."""
    from rdkit import Chem
    from rdkit.Chem import AllChem

    m = Chem.AddHs(Chem.MolFromSmiles("N(CC)(CC)CC"))
    AllChem.EmbedMolecule(m, randomSeed=3)
    AllChem.MMFFOptimizeMolecule(m)
    return Chem.MolToXYZBlock(m)


def test_ethyl_groups_bring_a_caution_and_the_mirror_is_the_same_amine():
    xyz = tea()
    atoms = [1, 3, 5, 0]  # the three CH2, then N
    assert finder_inversion.larger_groups(xyz, atoms) == [2, 4, 6]
    assert "lower bound" in finder_inversion.level_caution(xyz, atoms, "gfn2")
    assert finder_inversion.level_caution(nh3(0.38), BASE_TOP, "gfn2") == ""
    assert finder_inversion.mirror_is_inversion(xyz, atoms)
    a = compute._frame_dihedral(xyz, atoms)
    assert compute._frame_dihedral(finder_inversion.mirror(xyz, atoms), atoms) == pytest.approx(
        -a, abs=0.01
    )


def test_a_second_stereocentre_keeps_the_scan_end():
    from rdkit import Chem
    from rdkit.Chem import AllChem

    m = Chem.AddHs(Chem.MolFromSmiles("CN(C)[C@H](F)Cl"))
    AllChem.EmbedMolecule(m, randomSeed=3)
    xyz = Chem.MolToXYZBlock(m)
    # the mirror image would also invert the C–F carbon: another stereoisomer
    assert not finder_inversion.mirror_is_inversion(xyz, [0, 2, 3, 1])


def test_a_planar_constraint_is_a_dihedral_for_xtb():
    inp = compute.constraint_input(finder_inversion.planar_constraint(BASE_TOP))
    assert " dihedral: 2,3,4,1,0.0000" in inp
    assert " distance: 1,2,1.5000" in compute.constraint_input([{"atoms": [0, 1], "value": 1.5}])
