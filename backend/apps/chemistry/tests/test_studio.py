import subprocess
from pathlib import Path

import pytest

from apps.chemistry import compchem, compute

pytestmark = pytest.mark.django_db

CDXML = """<?xml version="1.0" encoding="UTF-8" ?>
<!DOCTYPE CDXML SYSTEM "http://www.cambridgesoft.com/xml/cdxml.dtd" >
<CDXML><page id="1"><fragment id="2">
<n id="3" p="100 100"/><n id="4" p="114 108"/><n id="5" p="128 100" Element="8"/>
<b id="6" B="3" E="4"/><b id="7" B="4" E="5"/>
</fragment></page></CDXML>"""


def test_read_formats_and_qm_inputs():
    assert compchem.read_any("OCC")[0].GetNumAtoms() == 3
    assert compchem.read_any(CDXML)[0].GetNumAtoms() == 3  # ethanol drawn in ChemDraw
    assert compchem.read_any("InChI=1S/C2H6O/c1-2-3/h3H,2H2,1H3")[0].GetNumAtoms() == 3
    res = compchem.describe(
        "c1ccccc1O",
        outputs=("ids", "xyz", "orca", "gaussian", "xtb", "crest"),
        opts={
            "orca": {"method": "B3LYP", "basis": "def2-TZVP", "solvent": "water"},
            "gaussian": {"solvent": "Water"},
        },
    )
    m = res["molecules"][0]
    assert m["formula"] == "C6H6O" and m["inchikey"] == "ISWSIDIOOBJBQZ-UHFFFAOYSA-N"
    xyz = res["xyz"].splitlines()
    assert xyz[0] == "13" and len(xyz) == 15  # 13 atoms incl. H
    assert "! B3LYP def2-TZVP Opt Freq CPCM(water)" in res["orca"]
    assert "* xyz 0 1" in res["orca"] and res["orca"].strip().endswith("*")
    assert (
        "#P B3LYP/def2SVP Opt Freq EmpiricalDispersion=GD3BJ SCRF=(SMD,Solvent=Water)"
        in res["gaussian"]
    )
    assert "\n0 1\n" in res["gaussian"]
    assert res["crest"].startswith("crest molecule.xyz --gfn2 --chrg 0 --uhf 0")
    # radical cation: charge +1, doublet
    r = compchem.describe("[CH2+]C", outputs=("ids",))
    assert r["charge"] == 1


def test_studio_api(api, make_user):
    api.force_authenticate(make_user())
    r = api.post(
        "/api/chem/studio/", {"structure": CDXML, "outputs": ["ids", "orca"]}, format="json"
    )
    assert r.status_code == 200, r.json()
    assert r.json()["molecules"][0]["smiles"] == "CCO"
    assert api.post("/api/chem/studio/", {"structure": "C1CC("}, format="json").status_code == 400
    assert set(api.get("/api/chem/compute/availability/").json()) == {"xtb", "crest"}


def test_xtb_job_runs_with_fake_binary(
    api, make_user, settings, monkeypatch, django_capture_on_commit_callbacks
):
    settings.CHEMTLAB_COMPUTE = "inline"
    monkeypatch.setattr(compute, "binary", lambda name: f"/opt/{name}")

    def fake_run(args, cwd, **kw):
        assert args[0] == "/opt/xtb" and "--opt" in args
        xyz = (Path(cwd) / "input.xyz").read_text()
        (Path(cwd) / "xtbopt.xyz").write_text(xyz.replace(" 0.", " 0.0"))
        return subprocess.CompletedProcess(
            args, 0, stdout="| TOTAL ENERGY  -11.394052 Eh |", stderr=""
        )

    monkeypatch.setattr(compute.subprocess, "run", fake_run)
    api.force_authenticate(make_user())
    with django_capture_on_commit_callbacks(execute=True):
        r = api.post(
            "/api/compute-jobs/",
            {"kind": "xtb_opt", "structure": "CCO", "title": "EtOH"},
            format="json",
        )
    assert r.status_code == 201, r.json()
    job = api.get(f"/api/compute-jobs/{r.json()['id']}/").json()
    assert job["status"] == "done" and job["energy_eh"] == pytest.approx(-11.394052)
    assert job["result_xyz"].startswith("9\n")


def test_job_refused_without_binary(api, make_user, monkeypatch):
    monkeypatch.setattr(compute, "binary", lambda name: None)
    api.force_authenticate(make_user())
    r = api.post("/api/compute-jobs/", {"kind": "crest", "structure": "CCO"}, format="json")
    assert r.status_code == 400 and "not installed" in str(r.json())
