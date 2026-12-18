"""Spin kept through a search, and a start that falls apart noticed (the user's runs 193-203).

Run 203: acrylic acid + triplet styrene went out as a singlet (the page paired the triplet's
two electrons "as the bond forms"), so the whole sensitised [2+2] ran on the wrong surface.
Run 193: a 1,4-biradical (after a Norrish II H shift), one molecule, run as a closed-shell
singlet: optimised freely it cleaved C1-C2, a bond the scan was to break later, and the split
structure was taken as the reaction complex without a word.
"""

import json
from pathlib import Path

import pytest

from apps.chemistry import compute, finder_ends, reactpath, spin
from apps.chemistry.models import ComputeJob

from .test_finder import G98, finish
from .test_finder import xyz as sn2
from .test_finder_settings import finish_scan, start

pytestmark = pytest.mark.django_db
DATA = Path(__file__).parent / "data"
NORRISH = (DATA / "norrish_biradical_start.xyz").read_text()
NORRISH_SPLIT = (DATA / "norrish_biradical_split.xyz").read_text()
NORRISH_BONDS = [[3, 0], [0, 1], [1, 2]]


# --- the rule ---------------------------------------------------------------------------------
@pytest.mark.parametrize(
    ("mults", "lowest"),
    [([2, 2], 1), ([1, 3], 3), ([3, 1], 3), ([3, 2], 2), ([3, 3], 1), ([2], 2), ([1, 1], 1)],
)
def test_the_lowest_total_spin_is_the_one_spin_conservation_allows(mults, lowest):
    assert spin.lowest_multiplicity(mults) == lowest


def test_a_total_below_the_conserved_spin_is_explained_and_an_excited_one_allowed():
    assert "at least a triplet" in spin.below_conserved([1, 3], 1)
    assert spin.below_conserved([1, 3], 3) == ""
    assert spin.below_conserved([1, 1], 3) == ""  # a photo-excited (T1) complex


def test_a_triplet_that_splits_keeps_a_triplet_piece():
    assert sorted(spin.split_multiplicities(3, [16, 24], [0, 0])) == [1, 3]
    assert spin.split_multiplicities(3, [16, 24], [2, 0]) == [3, 1]  # where the centres are
    assert spin.split_multiplicities(3, [9, 15], [1, 1]) == [2, 2]  # two doublets
    assert spin.split_multiplicities(1, [9, 15], [1, 1]) == [2, 2]  # a homolysis
    assert spin.split_multiplicities(1, [16, 24], [0, 0]) == [1, 1]


# --- run 203: a triplet partner -------------------------------------------------------------
def _payload_203(**extra):
    case = json.loads((DATA / "triplet_styrene_203.json").read_text())
    return {
        "title": case["title"], "complex_xyz": case["complex_xyz"], "reactants": case["reactants"],
        "approach": "bond", "atoms": case["atoms"], "scan_start": case["scan_start"],
        "scan_end": case["scan_end"], "steps": 20, "charge": 0, **extra,
    }  # fmt: skip


def test_a_triplet_partner_cannot_be_sent_as_a_singlet(api, make_user, monkeypatch):
    monkeypatch.setattr(compute, "binary", lambda name: f"/opt/{name}")
    monkeypatch.setattr(compute, "dispatch", lambda job: None)
    api.force_authenticate(make_user())
    r = api.post("/api/chem/ts-finder/", _payload_203(multiplicity=1), format="json")
    assert r.status_code == 400
    assert "at least a triplet" in str(r.json()["multiplicity"])
    # deliberately the singlet after a crossing: with smeared occupations, it is allowed
    r = api.post("/api/chem/ts-finder/", _payload_203(multiplicity=1, etemp=1000), format="json")
    assert r.status_code == 201
    r = api.post("/api/chem/ts-finder/", _payload_203(multiplicity=3), format="json")
    assert r.status_code == 201
    jobs = ComputeJob.objects.filter(options__finder=r.json()["finder"])
    by_role = {(j.options["role"], j.options["multiplicity"]) for j in jobs}
    assert by_role == {("reactant", 1), ("reactant", 3), ("scan", 3)}
    assert all(j.options["charge"] == 0 for j in jobs)
    assert ComputeJob.objects.get(options__finder=r.json()["finder"], kind="xtb_scan").options[
        "spinpol"
    ]


def test_the_electron_count_must_fit_the_multiplicity(api, make_user, monkeypatch):
    monkeypatch.setattr(compute, "binary", lambda name: f"/opt/{name}")
    monkeypatch.setattr(compute, "dispatch", lambda job: None)
    api.force_authenticate(make_user())
    r = api.post(
        "/api/chem/ts-finder/",
        {"complex_xyz": NORRISH, "approach": "bond", "atoms": [0, 1], "scan_start": 1.53,
         "scan_end": 3.1, "multiplicity": 2},
        format="json",
    )  # fmt: skip
    assert r.status_code == 400 and "even number of electrons" in str(r.json()["multiplicity"])


def test_the_reaction_profile_keeps_a_triplet_partner(api, make_user, monkeypatch):
    monkeypatch.setattr(compute, "binary", lambda name: f"/opt/{name}")
    monkeypatch.setattr(compute, "dispatch", lambda job: None)
    api.force_authenticate(make_user())
    case = json.loads((DATA / "triplet_styrene_203.json").read_text())
    r = api.post(
        "/api/chem/reaction-profile/",
        {"a_xyz": case["reactants"][0]["xyz"], "b_xyz": case["reactants"][1]["xyz"],
         "complex_xyz": case["complex_xyz"], "b_multiplicity": 3, "bond": case["atoms"],
         "d_start": 3.2, "d_end": 1.6},
        format="json",
    )  # fmt: skip
    assert r.status_code == 201, r.json()
    scan = ComputeJob.objects.get(id=r.json()["jobs"][2])
    assert scan.options["multiplicity"] == 3


# --- run 193: one molecule that falls apart ----------------------------------------------
def _rc(user, mult: int, **extra) -> ComputeJob:
    return ComputeJob.objects.create(
        user=user, kind="xtb_hess", input_xyz=NORRISH, status="running",
        options={"finder": "f-193", "role": "rc_opt", "end_of": "s", "bonds": NORRISH_BONDS,
                 "charge": 0, "multiplicity": mult, "spinpol": mult > 1 or None, **extra},
    )  # fmt: skip


def test_the_user_start_is_one_biradical_and_its_complex_two_molecules():
    sym, pos = reactpath.parse_xyz(NORRISH)
    assert finder_ends.one_molecule(NORRISH) and not finder_ends.one_molecule(NORRISH_SPLIT)
    assert len(reactpath.radical_centres(sym, pos)) == 2


def test_a_start_that_falls_apart_is_held_and_said_so(make_user, monkeypatch):
    monkeypatch.setattr(compute, "dispatch", lambda job: None)
    rc = _rc(make_user(), 1)
    finish(rc, energy_eh=-37.85, result_xyz=NORRISH_SPLIT)
    rc.refresh_from_db()
    note = rc.results["finder_note"]
    assert "The starting molecule fell apart" in note and "C1–C2 broke" in note
    # the biradical: the advice says what to check
    assert "search on the triplet (multiplicity 3)" in note
    held = ComputeJob.objects.get(options__finder="f-193", options__role="rc_held")
    assert held.input_xyz == NORRISH
    assert held.options["multiplicity"] == 1 and held.options["charge"] == 0
    assert sorted(map(sorted, (c["atoms"] for c in held.options["constraints"]))) == sorted(
        map(sorted, NORRISH_BONDS)
    )
    # once done, the held structure is the complex the search uses
    finish(held, energy_eh=-37.80, result_xyz=NORRISH)
    e = finder_ends.ends("f-193", rc.user)
    assert finder_ends.complex_job(e).id == held.id


def test_a_triplet_start_that_falls_apart_gets_no_spin_advice(make_user, monkeypatch):
    monkeypatch.setattr(compute, "dispatch", lambda job: None)
    rc = _rc(make_user(), 3)
    finish(rc, energy_eh=-37.85, result_xyz=NORRISH_SPLIT)
    rc.refresh_from_db()
    assert "fell apart" in rc.results["finder_note"]
    assert "multiplicity 3)" not in rc.results["finder_note"]
    held = ComputeJob.objects.get(options__finder="f-193", options__role="rc_held")
    assert held.options["multiplicity"] == 3 and held.options["spinpol"]


def test_a_start_that_stays_whole_is_left_alone(make_user, monkeypatch):
    monkeypatch.setattr(compute, "dispatch", lambda job: None)
    rc = _rc(make_user(), 3)
    finish(rc, energy_eh=-37.85, result_xyz=NORRISH)
    assert not ComputeJob.objects.filter(options__finder="f-193", options__role="rc_held").exists()


def test_the_pieces_of_a_triplet_product_keep_its_spin(make_user, monkeypatch):
    monkeypatch.setattr(compute, "dispatch", lambda job: None)
    pc = ComputeJob.objects.create(
        user=make_user(), kind="xtb_hess", input_xyz=NORRISH_SPLIT, status="running",
        options={"finder": "f-p", "role": "pc_opt", "end_of": "s", "bonds": [],
                 "charge": 0, "multiplicity": 3, "spinpol": True},
    )  # fmt: skip
    finish(pc, energy_eh=-37.85, result_xyz=NORRISH_SPLIT)
    frags = ComputeJob.objects.filter(options__frag_of=str(pc.id))
    assert sorted(f.options["multiplicity"] for f in frags) == [1, 3]


# --- every job of a search carries the start's charge and multiplicity ---------------------
def test_every_job_of_a_triplet_search_keeps_its_charge_and_multiplicity(
    api, make_user, monkeypatch
):
    api.force_authenticate(make_user())
    fid, scan = start(api, monkeypatch, multiplicity=3)  # SN2 geometry, charge -1, 62 electrons
    finish_scan(scan)
    # the complex bonds (held apart, then held), a TS is rejected and retried, then the IRC
    rc = ComputeJob.objects.get(options__finder=fid, options__role="rc_opt")
    finish(rc, energy_eh=-10.0, result_xyz=sn2(-1.9))
    far = ComputeJob.objects.get(options__finder=fid, options__role="rc_opt")
    finish(far, energy_eh=-10.0, result_xyz=sn2(-1.9))
    finish(ComputeJob.objects.get(options__finder=fid, options__role="rc_held"),
           energy_eh=-10.0, result_xyz=sn2(-3.0))  # fmt: skip
    finish(ComputeJob.objects.get(options__finder=fid, options__role="pc_opt"),
           energy_eh=-10.1, result_xyz=sn2(-1.85))  # fmt: skip
    ts = ComputeJob.objects.filter(options__finder=fid, kind="xtb_ts").first()
    finish(ts, energy_eh=-9.98, result_xyz=sn2(-2.4), results={"imaginary": 2})
    for ts in ComputeJob.objects.filter(options__finder=fid, kind="xtb_ts", status="queued"):
        finish(ts, energy_eh=-9.98, result_xyz=sn2(-2.4),
               results={"imaginary": 1, "imaginary_freqs": [-400.0]},
               files={"normal-modes.g98.out": G98})  # fmt: skip
    for side in ComputeJob.objects.filter(options__finder=fid, options__role__startswith="irc"):
        finish(
            side, energy_eh=-10.0, result_xyz=sn2(-3.0 if "plus" in side.options["role"] else -1.85)
        )
    jobs = list(ComputeJob.objects.filter(options__finder=fid))
    roles = {j.options["role"] for j in jobs}
    assert {"scan", "rc_held", "irc_plus", "irc_minus"} <= roles and len(jobs) >= 8
    for j in jobs:
        if j.options["role"] == "pc_frag":
            continue
        assert (j.options.get("charge"), j.options.get("multiplicity")) == (-1, 3), j.options[
            "role"
        ]
        assert j.options.get("spinpol"), j.options["role"]
