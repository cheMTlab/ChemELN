"""Thermochemistry from frequencies, with the quasi-harmonic corrections GoodVibes applies.

Same formulas and defaults as GoodVibes (Luchini, Alegre-Requena, Funes-Ardoiz, Paton,
F1000Research 2020, 9, 291):

* entropy: Grimme's quasi-RRHO (Chem. Eur. J. 2012, 18, 9955): below the cutoff (100 cm⁻¹)
  vibrations are treated increasingly as free rotors, damping w = 1/(1 + (ν0/ν)^4),
  average moment of inertia B_av = 1e-44 kg m²;
* enthalpy: Head-Gordon's quasi-harmonic correction (J. Phys. Chem. C 2015, 119, 1840):
  the vibrational energy of soft modes is interpolated towards ½RT with the same damping;
* translation (Sackur–Tetrode) at 1 atm, or at 1 mol/L for solution (adds RT ln 24.46 at
  298 K, 1.89 kcal/mol), rigid rotor (symmetry number σ), electronic entropy R ln(2S+1).

Imaginary frequencies (the transition-state mode) are left out, as usual.
"""

from __future__ import annotations

import math

KB = 1.380649e-23
H = 6.62607015e-34
C = 2.99792458e10  # cm/s
NA = 6.02214076e23
R = 8.314462618  # J/(mol K)
AMU = 1.66053906660e-27
EH_J = 4.3597447222071e-18
EH_KCAL = 627.5094740631
ATM = 101325.0
B_AV = 1.0e-44

MASSES = {
    "H": 1.00782503,
    "He": 4.00260325,
    "Li": 7.016004,
    "B": 11.0093054,
    "C": 12.0,
    "N": 14.0030740,
    "O": 15.9949146,
    "F": 18.9984032,
    "Na": 22.9897693,
    "Mg": 23.9850419,
    "Al": 26.9815386,
    "Si": 27.9769265,
    "P": 30.9737615,
    "S": 31.9720707,
    "Cl": 34.9688527,
    "K": 38.9637064,
    "Ca": 39.9625912,
    "Ti": 47.9479463,
    "V": 50.9439595,
    "Cr": 51.9405075,
    "Mn": 54.9380451,
    "Fe": 55.9349375,
    "Co": 58.933195,
    "Ni": 57.9353429,
    "Cu": 62.9295975,
    "Zn": 63.9291422,
    "Ga": 68.9255736,
    "Ge": 73.9211778,
    "As": 74.9215965,
    "Se": 79.9165213,
    "Br": 78.9183371,
    "Rb": 84.9117897,
    "Sr": 87.9056121,
    "Zr": 89.9047044,
    "Mo": 97.9054082,
    "Ru": 101.9043493,
    "Rh": 102.905504,
    "Pd": 105.903486,
    "Ag": 106.905097,
    "Cd": 113.9033585,
    "In": 114.903878,
    "Sn": 119.9021947,
    "Sb": 120.9038157,
    "Te": 129.9062244,
    "I": 126.904473,
    "Cs": 132.905451,
    "Ba": 137.9052472,
    "W": 183.9509312,
    "Re": 186.9557531,
    "Os": 191.9614807,
    "Ir": 192.9629264,
    "Pt": 194.9647911,
    "Au": 196.9665687,
    "Hg": 201.970643,
    "Pb": 207.9766521,
    "Bi": 208.9803987,
}


def parse_xyz(xyz: str) -> tuple[list[str], list[tuple[float, float, float]]]:
    lines = xyz.strip().splitlines()
    n = int(lines[0])
    sym, pos = [], []
    for line in lines[2 : 2 + n]:
        p = line.split()
        s = p[0].capitalize() if len(p[0]) <= 2 else p[0]
        sym.append(s)
        pos.append((float(p[1]), float(p[2]), float(p[3])))
    return sym, pos


def moments_of_inertia(sym, pos) -> list[float]:
    """Principal moments (kg m²)."""
    import numpy as np

    m = np.array([MASSES.get(s, 12.0) for s in sym]) * AMU
    x = np.array(pos) * 1e-10
    com = (m[:, None] * x).sum(0) / m.sum()
    x = x - com
    inertia = np.zeros((3, 3))
    for mi, (a, b, c) in zip(m, x, strict=True):
        inertia += mi * np.array(
            [
                [b * b + c * c, -a * b, -a * c],
                [-a * b, a * a + c * c, -b * c],
                [-a * c, -b * c, a * a + b * b],
            ]
        )
    return sorted(float(v) for v in np.linalg.eigvalsh(inertia))


def thermo(
    xyz: str,
    freqs_cm: list[float],
    e_elec_eh: float,
    temperature: float = 298.15,
    cutoff: float = 100.0,
    multiplicity: int = 1,
    symmetry: int = 1,
    concentration: str = "1M",
) -> dict:
    """Energies in Eh: ZPE, H, S·T, G with plain RRHO and with quasi-harmonic corrections."""
    sym, pos = parse_xyz(xyz)
    t = temperature
    mass = sum(MASSES.get(s, 12.0) for s in sym) * AMU
    real = [f for f in freqs_cm if f > 0]
    # translation
    p = ATM if concentration == "1atm" else 1000 * NA * KB * t  # 1 mol/L as an ideal gas
    q_tr = (2 * math.pi * mass * KB * t / H**2) ** 1.5 * KB * t / p
    s_tr = R * (math.log(q_tr) + 2.5)
    u_tr = 1.5 * R * t
    # rotation
    moments = moments_of_inertia(sym, pos)
    linear = len(sym) > 1 and moments[0] < 1e-50
    if len(sym) == 1:
        s_rot, u_rot = 0.0, 0.0
    elif linear:
        q_rot = 8 * math.pi**2 * moments[2] * KB * t / (symmetry * H**2)
        s_rot, u_rot = R * (math.log(q_rot) + 1), R * t
    else:
        q_rot = (
            math.sqrt(math.pi * moments[0] * moments[1] * moments[2])
            / symmetry
            * (8 * math.pi**2 * KB * t / H**2) ** 1.5
        )
        s_rot, u_rot = R * (math.log(q_rot) + 1.5), 1.5 * R * t
    # vibration
    zpe = u_vib = u_vib_qh = s_vib = s_vib_qrrho = 0.0
    for nu in real:
        x = H * C * nu / (KB * t)
        zpe += 0.5 * H * C * nu * NA
        uv = R * t * x / math.expm1(x)  # thermal part (without ZPE)
        sv = R * (x / math.expm1(x) - math.log(1 - math.exp(-x)))
        w = 1.0 / (1.0 + (cutoff / nu) ** 4)
        mu = H / (8 * math.pi**2 * C * nu)
        mu_eff = mu * B_AV / (mu + B_AV)
        sr = R * (0.5 + math.log(math.sqrt(8 * math.pi**3 * mu_eff * KB * t / H**2)))
        u_vib += uv
        s_vib += sv
        s_vib_qrrho += w * sv + (1 - w) * sr
        u_vib_qh += w * uv + (1 - w) * 0.5 * R * t
    s_el = R * math.log(max(1, multiplicity))
    to_eh = 1 / (EH_J * NA)
    h_corr = (zpe + u_tr + u_rot + u_vib + R * t) * to_eh
    h_corr_qh = (zpe + u_tr + u_rot + u_vib_qh + R * t) * to_eh
    s_tot = s_tr + s_rot + s_vib + s_el
    s_tot_q = s_tr + s_rot + s_vib_qrrho + s_el
    ts, ts_q = t * s_tot * to_eh, t * s_tot_q * to_eh
    return {
        "temperature": t,
        "cutoff": cutoff,
        "concentration": concentration,
        "e_elec": e_elec_eh,
        "zpe": zpe * to_eh,
        "h": e_elec_eh + h_corr,
        "ts": ts,
        "g": e_elec_eh + h_corr - ts,
        "h_qh": e_elec_eh + h_corr_qh,
        "ts_qrrho": ts_q,
        "g_qh": e_elec_eh + h_corr_qh - ts_q,  # GoodVibes "qh-G(T)"
        "n_real": len(real),
        "n_imaginary": len([f for f in freqs_cm if f < 0]),
    }
