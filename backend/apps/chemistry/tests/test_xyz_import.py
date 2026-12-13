"""An XYZ file as the studio's structure: bonds worked out, coordinates kept."""

import pytest

from apps.chemistry import compchem
from apps.chemistry.rdkit_utils import InvalidStructure

pytestmark = pytest.mark.django_db

# methanol with a hydrogen first (as many programs write it)
METHANOL = """6
methanol from somewhere
H 1.0300 0.0000 0.3900
C -0.0466 0.0000 0.3900
O -0.5160 0.0000 -0.9440
H -0.4030 0.8900 0.9000
H -0.4030 -0.8900 0.9000
H -1.4760 0.0000 -0.9440
"""
AMMONIUM = """5
charge=1
N 0.0000 0.0000 0.0000
H 0.5900 0.5900 0.5900
H -0.5900 -0.5900 0.5900
H -0.5900 0.5900 -0.5900
H 0.5900 -0.5900 -0.5900
"""


def test_xyz_is_recognised_and_read_with_bond_orders():
    assert compchem.is_xyz(METHANOL) and not compchem.is_xyz("CCO")
    (m,) = compchem.read_any(METHANOL)
    from rdkit import Chem

    assert Chem.MolToSmiles(Chem.RemoveHs(m)) == "CO"
    # heavy atoms first, then the hydrogens of each heavy atom in turn
    assert [a.GetSymbol() for a in m.GetAtoms()] == ["C", "O", "H", "H", "H", "H"]
    assert [a.GetNeighbors()[0].GetIdx() for a in m.GetAtoms() if a.GetSymbol() == "H"] == [
        0, 0, 0, 1,
    ]  # fmt: skip


def test_describe_keeps_the_given_coordinates():
    r = compchem.describe(METHANOL, outputs=("ids", "xyz"))
    assert r["molecules"][0]["smiles"] == "CO"
    assert r["imported_xyz"] and r["keep_conformations"] == []
    lines = r["xyz"].strip().splitlines()
    assert lines[0] == "6" and "imported XYZ" in lines[1]
    c = lines[2].split()
    assert c[0] == "C" and float(c[1]) == pytest.approx(-0.0466, abs=1e-4)


def test_charge_from_the_comment_line_or_the_box():
    r = compchem.describe(AMMONIUM, outputs=("ids", "xyz"))
    assert r["charge"] == 1 and r["molecules"][0]["smiles"] == "[NH4+]"
    with pytest.raises(InvalidStructure):
        compchem.describe(AMMONIUM, outputs=("ids",), opts={"charge": 0})


def test_studio_endpoint_takes_xyz(api, make_user):
    api.force_authenticate(make_user())
    r = api.post(
        "/api/chem/studio/", {"structure": METHANOL, "outputs": ["ids", "xyz"]}, format="json"
    )
    assert r.status_code == 200, r.json()
    assert r.json()["molecules"][0]["formula"] == "CH4O"
