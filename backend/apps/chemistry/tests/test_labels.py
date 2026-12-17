"""Readable names for calculations, and the list of geometries to pick from."""

import uuid

import pytest

from apps.chemistry.labels import formula, job_label
from apps.chemistry.models import ComputeJob

pytestmark = pytest.mark.django_db
XYZ = "5\n\nC 0 0 0\nH 1 0 0\nH 0 1 0\nCl 0 0 1\nO 1 1 1\n"


def test_formula_is_hill_ordered():
    assert formula(XYZ) == ("CH₂ClO", 5)
    assert formula("2\n\nO 0 0 0\nH 0 0 1\n") == ("HO", 2)
    assert formula("garbage") == ("", 0)


def _job(u, **kw):
    return ComputeJob.objects.create(user=u, kind=kw.pop("kind", "xtb_hess"), **kw)


def test_labels_say_what_each_geometry_is(make_user):
    u = make_user()
    o = {"reaction_title": "third step", "finder": "f", "charge": 1}
    pc = _job(u, title="third step", input_xyz=XYZ, result_xyz=XYZ, status="done",
              options={**o, "role": "pc_opt"}, results={"imaginary": 0})  # fmt: skip
    rc = _job(u, title="third step", result_xyz=XYZ, status="done", options={**o, "role": "rc_opt"})
    # numbered: the code first, then the readable name
    lp, lr = (job_label(j).split(" · ", 1)[1] for j in (pc, rc))
    assert job_label(pc).startswith("US-1-product1 · ")  # the owner's initials first
    assert lp.startswith("third step — Product · CH₂ClO⁺ (5 atoms) · minimum")
    assert lr.startswith("third step — Reaction complex")
    assert lp != lr
    reac = _job(u, title="third step: CS(C)=O", result_xyz=XYZ, options={**o, "role": "reactant"})
    assert job_label(reac).split(" · ", 1)[1].startswith("third step: CS(C)=O — Reactant")
    assert job_label(reac).split(" · ", 1)[0].endswith("-sm1")
    plain = _job(u, kind="xtb_opt", title="", smiles="CCO", options={"multiplicity": 2})
    plain.code = "3-opt"  # the number first, the readable name kept
    assert job_label(plain).startswith("US-3-opt · CCO — Optimised")


def test_geometry_list_has_every_finished_structure_with_its_label(api, make_user):
    u = make_user()
    api.force_authenticate(u)
    wf = uuid.uuid4()
    for i in range(120):  # more than the studio's usual page
        _job(u, title=f"opt {i}", result_xyz=XYZ, status="done", workflow=wf, step=i)
    _job(u, kind="xtb_scan", title="scan", result_xyz=XYZ, status="done")
    _job(u, title="running", status="running")
    _job(u, title="no geometry", status="done")
    r = api.get("/api/compute-jobs/?geometry=1&page_size=500").json()
    titles = {j["title"] for j in r["results"]}
    assert len(r["results"]) == 120 and "scan" not in titles and "running" not in titles
    assert all(j["label"] for j in r["results"])
