"""View outputs: read ORCA, Gaussian, xtb, .hess, .engrad, .fchk, .molden and trajectories for
display, and keep nothing.

The files in tests/data/outputs are trimmed: the lines outview.py reads, in each program's own
layout (ORCA 6.1, Gaussian 16 C.02, xtb 6.7). Cube files are read in the browser, not here.
"""

from pathlib import Path

import pytest
from django.conf import settings
from django.core.files.uploadedfile import SimpleUploadedFile

from apps.chemistry import outview
from apps.chemistry.models import ComputeJob

DATA = Path(__file__).parent / "data" / "outputs"


def read(name: str) -> dict:
    return outview.read(name, (DATA / name).read_text(encoding="utf-8"))


def params(r: dict) -> dict:
    return {p["key"]: p["value"] for p in r["params"]}


def test_orca_output_everything():
    r = read("orca-formaldehyde-opt-freq-td-nmr.out")
    p = params(r)
    assert r["program"] == "ORCA" and r["version"] == "6.1.1" and r["ok"]
    assert (p["method"], p["basis"], p["solvent"]) == ("B3LYP", "def2-TZVP", "water")
    assert (p["charge"], p["mult"]) == (0, 1)
    assert p["energy"] == pytest.approx(-114.503456789012)
    assert p["converged"] == "converged"
    assert p["dipole"] == pytest.approx(2.319, abs=1e-3)
    assert p["gap"] == pytest.approx(6.2586, abs=1e-3)
    assert p["zpe"] == pytest.approx(0.02649731) and p["g"] == pytest.approx(-114.49815712)
    assert p["nimag"] == 0 and "g_qh" in p
    # two optimisation steps (the repeated final geometry is not a third)
    assert [s["e"] for s in r["steps"]] == pytest.approx([-114.501234567890, -114.503456789012])
    # six modes, with IR intensities and the displacement of every atom
    assert [m["freq"] for m in r["modes"]] == [1183.42, 1251.87, 1527.30, 1806.11, 2872.65, 2934.08]
    assert r["modes"][3]["ir"] == pytest.approx(75.31)
    assert r["modes"][0]["vectors"][0] == pytest.approx([0.1, 0.0, 0.0])
    assert r["modes"][5]["vectors"][2] == pytest.approx([0.0, 0.35, -0.2])
    # TD-DFT: energies, f, rotatory strengths (ECD) and the main transitions
    ex = r["excitations"]
    assert [e["ev"] for e in ex] == pytest.approx([3.952941, 7.12, 8.01])
    assert ex[2]["f"] == pytest.approx(0.121) and ex[2]["r"] == pytest.approx(-2.5)
    assert r["ecd"] is True
    assert ex[1]["transitions"] == [
        {"from": "6a", "to": "8a", "weight": pytest.approx(0.912345)},
        {"from": "7a", "to": "9a", "weight": pytest.approx(0.061234)},
    ]
    # NMR shieldings (atoms numbered from 1) and charges
    assert r["nmr"][0] == {"atom": 1, "element": "C", "iso": -8.123, "aniso": 180.123}
    assert set(r["charges"]) == {"mulliken", "loewdin", "hirshfeld"}
    assert r["charges"]["loewdin"][1] == pytest.approx(-0.101234)
    assert r["symbols"] == ["C", "O", "H", "H"]


def test_gaussian_open_shell_output():
    r = read("g16-formaldehyde-cation-opt-freq-nmr.log")
    p = params(r)
    assert r["program"] == "Gaussian" and r["version"].startswith("16") and r["ok"]
    assert (p["method"], p["basis"]) == ("UB3LYP", "6-311+G(d,p)")
    assert (p["charge"], p["mult"], p["solvent"]) == (1, 2, "acetonitrile")
    assert p["s2"] == pytest.approx(0.7598)
    assert p["dipole"] == pytest.approx(1.8123)
    assert p["h"] == pytest.approx(-114.097613)
    assert len(r["steps"]) == 2
    assert [m["ir"] for m in r["modes"]][:2] == pytest.approx([6.24, 11.02])
    assert r["modes"][4]["vectors"][3] == pytest.approx([0.0, -0.34, -0.2])
    assert r["charges"]["cm5"][0] == pytest.approx(0.301234)
    assert r["nmr"][1]["iso"] == pytest.approx(-401.2345)
    # frontier orbitals from the alpha set
    assert r["orbitals"]["homo_ev"] == pytest.approx(-0.61234 * outview.EV, abs=1e-3)


def test_gaussian_td_dft_with_rotatory_strengths():
    r = read("g16-formaldehyde-td-ecd.log")
    ex = r["excitations"]
    assert [(e["n"], e["mult"]) for e in ex] == [(1, 1), (2, 1), (3, 1)]
    assert ex[1]["nm"] == pytest.approx(171.38) and ex[1]["f"] == pytest.approx(0.0412)
    assert ex[2]["r"] == pytest.approx(-0.6333) and r["ecd"]
    # restricted: a coefficient c gives 2c² of the excitation
    assert ex[0]["transitions"][0]["weight"] == pytest.approx(2 * 0.70357**2, abs=1e-4)
    assert "s2" not in params(r)  # the excited states' <S**2> is not the ground state's


def test_xtb_output_and_trajectory():
    r = read("xtb-formaldehyde-opt.out")
    p = params(r)
    assert p["program"] == "xtb 6.7.1" and p["solvent"] == "water"
    assert p["energy"] == pytest.approx(-7.712345678901)
    assert p["gap"] == pytest.approx(3.5375, abs=1e-4)
    assert p["dipole"] == pytest.approx(2.237)
    assert r["charges"]["xtb"] == pytest.approx([0.164, -0.296, 0.066, 0.066])
    assert r["symbols"] == ["C", "O", "H", "H"]

    t = read("xtbopt.log")
    assert t["kind"] == "xyz"
    assert [s["e"] for s in t["steps"]] == pytest.approx([-7.70123, -7.71011, -7.712345678901])
    assert params(t)["frames"] == 3


def test_hess_engrad_fchk_molden():
    h = read("formaldehyde.hess")
    assert [m["freq"] for m in h["modes"]][0] == 1183.42 and len(h["modes"]) == 6
    assert h["modes"][1]["vectors"][1] == pytest.approx([0.0, -0.05, 0.0])
    assert h["xyz"].splitlines()[3].split()[0] == "O"

    g = params(read("formaldehyde.engrad"))
    assert g["energy"] == pytest.approx(-114.503456789012) and g["gmax"] == pytest.approx(0.0012)

    f = read("formaldehyde.fchk")
    fp = params(f)
    assert (fp["method"], fp["basis"], fp["charge"], fp["mult"]) == ("RB3LYP", "def2SVP", 0, 1)
    assert f["orbitals"]["homo"] == 7 and f["charges"]["mulliken"][1] == pytest.approx(-0.271)
    assert fp["dipole"] == pytest.approx(0.912345 * 2.541746, abs=1e-3)

    m = read("formaldehyde.molden")
    assert [x["ir"] for x in m["modes"]][3] == pytest.approx(75.31)
    assert m["modes"][2]["vectors"][0] == pytest.approx([0.0, 0.0, 0.1])
    assert m["orbitals"]["gap_ev"] == pytest.approx((0.4321 - 0.0412) * outview.EV, abs=1e-3)


def test_what_is_not_an_output():
    with pytest.raises(outview.ViewError):
        outview.read("notes.txt", "a shopping list\n")
    with pytest.raises(outview.ViewError):
        outview.read("homo.cube", (DATA / "formaldehyde-homo.cube").read_text(encoding="utf-8"))


@pytest.mark.django_db
def test_endpoint_reads_several_files_and_keeps_nothing(api, make_user, tmp_path, monkeypatch):
    import tempfile

    api.force_authenticate(make_user())
    media = Path(settings.MEDIA_ROOT)
    before_media = sorted(media.rglob("*")) if media.exists() else []
    # any temporary file an upload handler wrote would land here
    monkeypatch.setattr(tempfile, "tempdir", str(tmp_path))
    files = [
        SimpleUploadedFile(n, (DATA / n).read_bytes())
        for n in ("orca-formaldehyde-opt-freq-td-nmr.out", "xtbopt.log")
    ] + [SimpleUploadedFile("notes.txt", b"not an output")]
    r = api.post("/api/chem/view-outputs/", {"files": files}, format="multipart")
    assert r.status_code == 200, r.content
    res = r.json()["results"]
    assert [x["name"] for x in res] == [
        "orca-formaldehyde-opt-freq-td-nmr.out",
        "xtbopt.log",
        "notes.txt",
    ]
    assert res[0]["program"] == "ORCA" and len(res[1]["steps"]) == 3
    assert "error" in res[2]
    assert r.json()["stored"] is False
    # nothing kept: no jobs, no media, no temporary files
    assert ComputeJob.objects.count() == 0
    assert (sorted(media.rglob("*")) if media.exists() else []) == before_media
    assert list(tmp_path.iterdir()) == []


@pytest.mark.django_db
def test_endpoint_needs_files(api, make_user):
    api.force_authenticate(make_user())
    assert api.post("/api/chem/view-outputs/", {}, format="multipart").status_code == 400
