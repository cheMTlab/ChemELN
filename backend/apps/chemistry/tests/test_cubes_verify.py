"""Orbital/density cubes from xtb molden files, and automatic verification of minima."""

import subprocess
from pathlib import Path

import numpy as np
import pytest

from apps.chemistry import compute, cubes
from apps.chemistry.models import ComputeJob

pytestmark = pytest.mark.django_db
DATA = Path(__file__).parent / "data"


@pytest.mark.parametrize("name,electrons,spin", [("water", 8, 0), ("methyl", 7, 1)])
def test_density_and_orbitals_integrate_correctly(name, electrons, spin):
    mol = cubes.parse_molden((DATA / f"{name}.molden").read_text())
    rho, grid = cubes.field(mol, "density")
    dv = float(np.prod(grid[1]))
    assert rho.sum() * dv == pytest.approx(electrons, abs=0.05)
    s, _ = cubes.field(mol, "spin")
    assert s.sum() * dv == pytest.approx(spin, abs=0.05)
    fr = cubes.frontier(mol)
    homo, _ = cubes.field(mol, f"mo:{fr['homo']}")
    assert (homo**2).sum() * dv == pytest.approx(1.0, abs=0.02)
    cube = cubes.to_cube(mol, homo, grid, "HOMO")
    assert cube.splitlines()[2].split()[0] == str(len(mol["atoms"]))


G98_IMAG = """ Frequencies --  -55.0000  1600.0000  3700.0000
 Red. masses --     1.0  1.0  1.0
 Atom AN      X      Y      Z        X      Y      Z        X      Y      Z
   1   8     0.00   0.00   0.30     0.00  -0.27   0.00    0.00   0.00   0.19
   2   1     0.00   0.40  -0.50     0.00   0.53   0.43    0.00   0.57   0.39
   3   1     0.00  -0.40  -0.50     0.00   0.53  -0.43    0.00  -0.57   0.39
"""
VIB = (
    "$vibrational spectrum\n"
    "     7        a           {f}        1.0         YES\n"
    "     8        a           1600.00        1.0         YES\n$end\n"
)
WATER = "3\nw\nO 0.000 0.000 0.117\nH 0.000 0.757 -0.469\nH 0.000 -0.757 -0.469\n"


def test_minimum_with_imaginary_mode_is_fixed(
    api, make_user, settings, monkeypatch, django_capture_on_commit_callbacks
):
    settings.CHEMTLAB_COMPUTE = "inline"
    monkeypatch.setattr(compute, "binary", lambda name: f"/opt/{name}")
    calls = []

    def run(args, cwd, **kw):
        cwd = Path(cwd)
        calls.append(cwd.name)
        xyz = (cwd / "input.xyz").read_text()
        (cwd / "xtbopt.xyz").write_text(xyz)
        first = len(calls) == 1  # the first optimisation lands on a saddle point
        (cwd / "vibspectrum").write_text(VIB.format(f="-55.00" if first else "35.00"))
        (cwd / "g98.out").write_text(G98_IMAG)
        out = f"| TOTAL ENERGY  {-5.07 if first else -5.071:.6f} Eh |\n"
        return subprocess.CompletedProcess(args, 0, out, "")

    monkeypatch.setattr(compute.subprocess, "run", run)
    api.force_authenticate(make_user())
    with django_capture_on_commit_callbacks(execute=True):
        api.post(
            "/api/chem/workflows/",
            {"input_xyz": WATER, "steps": [{"kind": "xtb_hess"}]},
            format="json",
        )
    job = ComputeJob.objects.get()
    assert job.status == "done"
    assert job.results["verified"] is True and job.results["imaginary"] == 0
    assert job.energy_eh == pytest.approx(-5.071)
    assert len(job.results["verify_attempts"]) == 1 and "verify-1" in calls


def test_displace_moves_along_the_mode():
    modes = compute.parse_g98_modes(G98_IMAG)
    assert modes[0]["freq"] == -55.0 and len(modes[0]["vectors"]) == 3
    moved = compute.displace(WATER, modes[0]["vectors"], 0.3).splitlines()
    o = [float(v) for v in moved[2].split()[1:]]
    assert o[2] == pytest.approx(0.117 + 0.3 * 0.30 / np.hypot(0.40, 0.50), abs=1e-4)
