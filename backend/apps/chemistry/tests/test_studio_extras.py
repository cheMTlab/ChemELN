"""Excited-state orbitals and character, big radical dots, the calculation bin."""

# ruff: noqa: E501  (sTDA output lines are long)

from datetime import timedelta
from pathlib import Path

from django.utils import timezone
from rdkit import Chem

from apps.chemistry import cubes, excited, stereo
from apps.chemistry.models import ComputeJob

STDA = """
 number of electrons        :    28
 oMOs in TDA:           13
 excitation energies, transition moments and TDA amplitudes
 state    eV      nm       fL        Rv(corr)
    1    6.110   202.9     0.0105     0.0001     0.99(  13->  15) -0.15(  13->  17) -0.03(  12->  17)
    2    7.364   168.4     0.0600     0.0000     0.93(  12->  14)
 alpha tensor
"""


def test_stda_amplitudes_and_orbital_labels():
    amps = excited.parse_amplitudes(STDA)
    assert amps[1][0] == (0.99, 13, 15) and len(amps[2]) == 1
    assert excited.parse_electrons(STDA) == 28 and excited.parse_active_occupied(STDA) == 13
    homo = excited.parse_active_occupied(STDA)
    assert [excited.label(i, homo) for i in (13, 12, 14, 15)] == [
        "HOMO",
        "HOMO−1",
        "LUMO",
        "LUMO+1",
    ]
    s1 = excited.state_character(amps[1], homo, None)
    assert s1["transitions"][0] == {"from": "HOMO", "to": "LUMO+1", "weight": 98}


def test_water_lone_pairs_are_n_not_pi():
    mol = cubes.parse_molden((Path(__file__).parent / "data" / "water.molden").read_text())
    alpha = sorted(range(len(mol["mos"])), key=lambda n: mol["mos"][n]["energy"])
    homo = max(i for i in alpha if mol["mos"][i]["occ"] > 0.5)
    c = excited.mo_character(mol, homo, True)
    assert c["type"] == "n" and c["pi"] == 0.0


def test_radicals_are_drawn_large():
    svg = stereo.picture(stereo.edit(Chem.MolFromSmiles("CCO"), radicals={0: 1}))
    assert svg.count("<circle") == 1 and 'r="5"' in svg
    carbene = stereo.picture(stereo.edit(Chem.MolFromSmiles("CCO"), radicals={0: 2}))
    assert carbene.count("<circle") == 2


def test_deleted_calculations_wait_48_hours_in_the_bin(api, make_user):
    u = make_user()
    api.force_authenticate(u)
    wf = "22222222-2222-2222-2222-222222222222"
    a = ComputeJob.objects.create(
        user=u, kind="xtb_opt", input_xyz="1\n\nH 0 0 0\n", status="done", workflow=wf
    )
    b = ComputeJob.objects.create(
        user=u, kind="xtb_hess", input_xyz="1\n\nH 0 0 0\n", status="done", workflow=wf, step=1
    )
    assert api.delete(f"/api/compute-jobs/{a.id}/").status_code == 204
    assert api.get("/api/compute-jobs/").json()["results"] == []  # the whole workflow went
    binned = {j["id"] for j in api.get("/api/compute-jobs/", {"bin": "1"}).json()["results"]}
    assert binned == {str(a.id), str(b.id)}
    assert api.post(f"/api/compute-jobs/{a.id}/restore/").json()["restored"] == 2
    assert len(api.get("/api/compute-jobs/").json()["results"]) == 2
    # after 48 hours the bin empties itself
    api.delete(f"/api/compute-jobs/{a.id}/")
    ComputeJob.objects.update(deleted_at=timezone.now() - timedelta(hours=49))
    api.get("/api/compute-jobs/")
    assert not ComputeJob.objects.exists()
    # a running calculation cannot be deleted
    r = ComputeJob.objects.create(
        user=u, kind="xtb_opt", input_xyz="1\n\nH 0 0 0\n", status="running"
    )
    assert api.delete(f"/api/compute-jobs/{r.id}/").status_code == 400


def test_week_old_calculations_are_auto_cleaned_unless_kept(api, make_user):
    from apps.chemistry.studio_views import autoclean, purge_bin

    u = make_user()
    api.force_authenticate(u)
    old = timezone.now() - timedelta(days=8)

    def job(wf, **kw):
        j = ComputeJob.objects.create(
            user=u, kind="xtb_opt", input_xyz="1\n\nH 0 0 0\n", status="done", workflow=wf, **kw
        )
        ComputeJob.objects.filter(pk=j.pk).update(finished_at=old)
        return j

    stale = job("33333333-3333-3333-3333-333333333333")
    kept = job("44444444-4444-4444-4444-444444444444")
    fresh = ComputeJob.objects.create(
        user=u,
        kind="xtb_opt",
        input_xyz="1\n\nH 0 0 0\n",
        status="done",
        finished_at=timezone.now(),
    )
    assert api.post(f"/api/compute-jobs/{kept.id}/keep/").json()["keep"] is True
    assert autoclean() == 1
    stale.refresh_from_db()
    assert stale.deleted_at and stale.options["autocleaned"]
    assert ComputeJob.objects.filter(deleted_at__isnull=True).count() == 2
    # auto-cleaned calculations stay a week in the bin (not 48 hours) and come back clean
    ComputeJob.objects.filter(pk=stale.pk).update(deleted_at=timezone.now() - timedelta(days=3))
    purge_bin()
    assert api.post(f"/api/compute-jobs/{stale.id}/restore/").json()["restored"] == 1
    stale.refresh_from_db()
    assert stale.deleted_at is None and "autocleaned" not in stale.options
    # owners can turn it off
    u.preferences = {"compute_autoclean": False}
    u.save()
    assert autoclean() == 0
    assert fresh.id
