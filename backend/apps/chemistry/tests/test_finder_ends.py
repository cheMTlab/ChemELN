"""The scan's two ends are the complex and the product; the IRC only checks them."""

import pytest

from apps.chemistry import compute, finder, finder_ends
from apps.chemistry.models import ComputeJob, Mechanism

from .test_finder import G98, finish, xyz
from .test_finder_settings import finish_ends, finish_scan, start

pytestmark = pytest.mark.django_db


def far_br(cl: float) -> str:
    """CH3Cl with Br gone far away: two molecules."""
    return xyz(cl).replace("Br 0 0 1.95", "Br 0 0 6.0")


def test_a_ts_whose_irc_falls_to_the_product_is_kept_and_flagged(api, make_user, monkeypatch):
    # the XAT run: a clean saddle (one imaginary mode, mostly on the bond) whose IRC sides both
    # end in the product. With a scan behind it, the TS stays and the IRC is shown as a warning
    api.force_authenticate(make_user())
    fid, scan = start(api, monkeypatch, depth="quick")
    finish_scan(scan)
    finish_ends(fid)
    ts = ComputeJob.objects.get(options__finder=fid, options__role="ts")
    res = {"imaginary": 1, "imaginary_freqs": [-34.4], "ts_converged": True}
    finish(ts, energy_eh=-9.98, result_xyz=xyz(-2.4), results=res,
           files={"normal-modes.g98.out": G98})  # fmt: skip
    for role in ("irc_plus", "irc_minus"):
        side = ComputeJob.objects.get(options__irc_of=str(ts.id), options__role=role)
        finish(side, energy_eh=-10.02, result_xyz=xyz(-1.86))
    ts.refresh_from_db()
    assert ts.options["role"] == "ts" and not ts.results.get("finder_note")
    assert not ComputeJob.objects.filter(options__finder=fid, options__role="ts_rejected").exists()
    st = finder.status(fid, ts.user)
    assert st["ts_ok"] and st["irc"] and not st["irc"]["agrees"]
    assert "Both IRC directions fall to the product" in st["irc"]["note"]
    assert {"irc_rc", "irc_pc"} <= set(st["geometries"])
    labels = [x["label"] for x in Mechanism.objects.get(id=st["mechanism"]).data["species"]]
    assert labels[-3:] == ["reaction complex", "TS", "product"]


def test_the_product_is_split_into_its_molecules(make_user, monkeypatch):
    monkeypatch.setattr(compute, "dispatch", lambda job: None)
    u = make_user()
    pc = ComputeJob.objects.create(
        user=u, kind="xtb_hess", input_xyz=xyz(-1.9), status="running",
        options={"finder": "f-s", "role": "pc_opt", "end_of": "s", "bonds": [[5, 0]],
                 "charge": 0, "multiplicity": 2},
    )  # fmt: skip
    finish(pc, energy_eh=-12.0, result_xyz=far_br(-1.8))
    frags = list(ComputeJob.objects.filter(options__frag_of=str(pc.id)).order_by("created_at"))
    assert len(frags) == 2
    mult = sorted(int(f.options["multiplicity"]) for f in frags)
    assert mult == [1, 2]  # CH3Cl closed shell, Br atom a doublet
    for f, e in zip(frags, (-8.0, -4.1), strict=True):
        finish(f, energy_eh=e, result_xyz=f.input_xyz)
    mech = Mechanism.objects.get()
    assert [x["id"] for x in mech.data["species"]] == ["pc", "p"]
    assert mech.data["species"][0]["label"] == "product complex"


def test_a_charged_product_is_not_split(make_user, monkeypatch):
    monkeypatch.setattr(compute, "dispatch", lambda job: None)
    pc = ComputeJob.objects.create(
        user=make_user(), kind="xtb_hess", input_xyz=xyz(-1.9), status="running",
        options={"finder": "f-c", "role": "pc_opt", "end_of": "s", "charge": -1},
    )  # fmt: skip
    finish(pc, energy_eh=-12.0, result_xyz=far_br(-1.8))
    assert not ComputeJob.objects.filter(options__frag_of=str(pc.id)).exists()


def test_the_product_can_be_edited_and_optimised_again(api, make_user, monkeypatch):
    api.force_authenticate(make_user())
    fid, scan = start(api, monkeypatch, depth="quick")
    finish_scan(scan)
    finish(ComputeJob.objects.get(options__finder=fid, options__role="ts"),
           energy_eh=-9.98, result_xyz=xyz(-2.4), results={"imaginary": 2})  # fmt: skip
    finish_ends(fid)
    st = api.get(f"/api/chem/ts-finder/{fid}/").json()
    mech_id = st["mechanism"]
    assert st["complete"] and mech_id
    old_pc = st["ends"]["pc_job"]
    # wrong number of atoms, then the edited product
    bad = api.post(f"/api/chem/ts-finder/{fid}/reoptimise/",
                   {"which": "pc", "xyz": "1\n\nH 0 0 0\n"}, format="json")  # fmt: skip
    assert bad.status_code == 400
    r = api.post(f"/api/chem/ts-finder/{fid}/reoptimise/",
                 {"which": "pc", "xyz": xyz(-1.95)}, format="json")  # fmt: skip
    assert r.status_code == 201, r.json()
    job = ComputeJob.objects.get(id=r.json()["job"])
    assert job.options["role"] == "pc_opt" and job.options["edited"]
    st = api.get(f"/api/chem/ts-finder/{fid}/").json()
    assert st["ends"]["pc_job"] == str(job.id) != old_pc and st["ends"]["running"]
    # a second edit while it runs is refused
    again = api.post(f"/api/chem/ts-finder/{fid}/reoptimise/",
                     {"which": "rc", "xyz": xyz(-3.1)}, format="json")  # fmt: skip
    assert again.status_code == 400
    finish(job, energy_eh=-10.2, result_xyz=xyz(-1.84))
    st = api.get(f"/api/chem/ts-finder/{fid}/").json()
    assert st["ends"]["pc_edited"] and st["geometries"]["pc"] == xyz(-1.84)
    # the same profile, now through the edited product
    mech = Mechanism.objects.get(id=mech_id)
    pc_term = next(x for x in mech.data["species"] if x["id"] == "pc")["terms"][0]["job"]
    assert st["mechanism"] == mech_id and pc_term == str(job.id)


def test_a_rerun_uses_the_ends_of_its_search(make_user):
    u = make_user()
    rc = ComputeJob.objects.create(
        user=u, kind="xtb_hess", status="done", input_xyz=xyz(-3.2), result_xyz=xyz(-3.1),
        options={"finder": "f-a", "role": "rc_opt", "end_of": "s"},
    )  # fmt: skip
    ComputeJob.objects.create(
        user=u, kind="xtb_hess", status="done", input_xyz=xyz(-9),
        options={"finder": "f-b", "role": "reactant", "reused_from": "f-a"},
    )  # fmt: skip
    e = finder_ends.ends("f-b", u)
    assert e["rc"] == rc and e["from"] == "parent"


def test_an_end_can_be_replaced_by_one_of_your_calculations(api, make_user, monkeypatch):
    user = make_user()
    api.force_authenticate(user)
    fid, scan = start(api, monkeypatch, depth="quick")
    finish_scan(scan)
    finish(ComputeJob.objects.get(options__finder=fid, options__role="ts"),
           energy_eh=-9.98, result_xyz=xyz(-2.4), results={"imaginary": 1})  # fmt: skip
    finish_ends(fid)
    st = api.get(f"/api/chem/ts-finder/{fid}/").json()
    mech_id = st["mechanism"]
    o = ComputeJob.objects.get(id=st["ends"]["pc_job"]).options
    level = {k: o[k] for k in ("method", "charge", "multiplicity") if k in o}
    mine = ComputeJob.objects.create(
        user=user, kind="xtb_hess", status="done", title="my product", input_xyz=xyz(-1.8),
        result_xyz=xyz(-1.8), energy_eh=-10.5, results={"imaginary": 0}, options=level,
    )  # fmt: skip
    r = api.post(f"/api/chem/ts-finder/{fid}/reoptimise/",
                 {"which": "pc", "job": str(mine.id)}, format="json")  # fmt: skip
    assert r.status_code == 201 and "used as it is" in r.json()["note"]
    copy = ComputeJob.objects.get(id=r.json()["job"])
    assert copy.status == "done" and copy.options["role"] == "pc_opt" and copy.id != mine.id
    st = api.get(f"/api/chem/ts-finder/{fid}/").json()
    assert st["ends"]["pc_job"] == str(copy.id) and st["geometries"]["pc"] == xyz(-1.8)
    mech = Mechanism.objects.get(id=mech_id)
    pc_term = next(x for x in mech.data["species"] if x["id"] == "pc")["terms"][0]["job"]
    assert pc_term == str(copy.id)
    # another level: optimised first
    other = ComputeJob.objects.create(
        user=user, kind="xtb_opt", status="done", input_xyz=xyz(-1.9), result_xyz=xyz(-1.9),
        energy_eh=-10.4, options={**level, "solvent": "water"},
    )  # fmt: skip
    r = api.post(f"/api/chem/ts-finder/{fid}/reoptimise/",
                 {"which": "rc", "job": str(other.id)}, format="json")  # fmt: skip
    assert r.status_code == 201 and "Optimising your calculation first" in r.json()["note"]
    job = ComputeJob.objects.get(id=r.json()["job"])
    assert job.status != "done" and job.input_xyz == xyz(-1.9) and job.options["role"] == "rc_opt"
