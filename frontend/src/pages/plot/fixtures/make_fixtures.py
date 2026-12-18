"""Write the Plot test fixtures: realistic instrument exports with known parameters.

    python make_fixtures.py   (numpy; run from this folder)

Each file imitates one export layout (Cary, Shimadzu, Fluoracle, Jasco, PicoQuant/FluoFit,
ChemStation, a European CSV, JCAMP-DX NMR, Excel). The decays, chromatogram peaks and
enzyme data are made from known parameters (below), which the tests recover by fitting.
"""

import io
import math
import zipfile

import numpy as np

rng = np.random.default_rng(20261215)


def gauss(x, c, w, a=1.0):
    return a * np.exp(-0.5 * ((x - c) / w) ** 2)


# --- UV-Vis: Agilent Cary CSV, two samples, paired columns, metadata at the end -------------
wl = np.arange(800, 249, -1.0)  # Cary scans from long to short wavelength
a1 = gauss(wl, 450, 25, 0.82) + gauss(wl, 300, 20, 1.10) + 0.01
a2 = gauss(wl, 520, 30, 0.45) + gauss(wl, 320, 25, 0.70) + 0.02
with open("cary_uvvis.csv", "w", newline="") as f:
    f.write("Dye A in MeCN,,Dye B in MeCN,\n")
    f.write("Wavelength (nm),Abs,Wavelength (nm),Abs\n")
    for x, y1, y2 in zip(wl, a1, a2, strict=True):
        f.write(f"{x:.1f},{y1:.6f},{x:.1f},{y2:.6f}\n")
    f.write("\nDye A in MeCN\nCollection Time: 15/12/2026 10:02:11\nInstrument: Cary 60\n")

# --- UV-Vis: Shimadzu UVProbe text ----------------------------------------------------------
with open("shimadzu_uv.txt", "w", newline="") as f:
    f.write('"Dye A.spc - RawData"\n"Wavelength nm.","Abs."\n')
    for x, y in zip(wl[::-1], a1[::-1], strict=True):
        f.write(f"{x:.1f},{y:.4f}\n")

# --- Fluorescence: Edinburgh FLS / Fluoracle, two emission scans --------------------------
em = np.arange(460, 751, 1.0)
e1 = gauss(em, 545, 30, 8.0e5) + rng.poisson(200, em.size)
e2 = gauss(em, 560, 34, 5.5e5) + rng.poisson(200, em.size)
with open("fls_emission.csv", "w", newline="") as f:
    f.write("Labels,Em_450_A,Em_450_B\nType,Emission Scan,Emission Scan\nComment,,\n")
    f.write("Start,460.00,460.00\nStop,750.00,750.00\nStep,1.00,1.00\nFixed/Offset,450.00,450.00\n")
    f.write("XAxis,Wavelength,Wavelength\nYAxis,Counts,Counts\n")
    for x, y1, y2 in zip(em, e1, e2, strict=True):
        f.write(f"{x:.2f},{y1:.1f},{y2:.1f}\n")

# --- European CSV: semicolon, decimal comma, German headers ----------------------------------
with open("emission_decimal_comma.csv", "w", newline="", encoding="cp1252") as f:
    f.write("Probe;Komplex 1\nAnregung;450 nm\n\nWellenlänge [nm];Intensität [a.u.]\n")
    for x, y in zip(em, e1, strict=True):
        f.write(f"{x:.1f};{y / 1e5:.5f}\n".replace(".", ","))

# --- CD: Jasco J-1500 text (CD, HT, Abs) --------------------------------------------------
cdx = np.arange(400, 199, -0.5)
cd = gauss(cdx, 290, 15, 25.0) - gauss(cdx, 240, 12, 40.0)
ht = 250 + 300 * np.exp(-(cdx - 200) / 40)
ab = gauss(cdx, 280, 25, 0.9) + gauss(cdx, 230, 15, 1.2)
with open("jasco_cd.txt", "w", newline="") as f:
    f.write("TITLE\tbinaphthol (R)\nDATA TYPE\t\nORIGIN\tJASCO\nOWNER\t\nDATE\t26/12/15\n")
    f.write("SPECTROMETER/DATA SYSTEM\tJASCO Corp., J-1500\nRESOLUTION\t\nDELTAX\t-0.5\n")
    f.write("XUNITS\tNANOMETERS\nYUNITS\tCD [mdeg]\nY2UNITS\tHT [V]\nY3UNITS\tABSORBANCE\n")
    f.write(f"FIRSTX\t400.0000\nLASTX\t200.0000\nNPOINTS\t{cdx.size}\nXYDATA\n")
    for x, a, b, c in zip(cdx, cd, ht, ab, strict=True):
        f.write(f"{x:.1f}\t{a:.4f}\t{b:.2f}\t{c:.5f}\n")

# --- TCSPC: PicoQuant FluoFit-style export, a biexponential decay with its IRF ------------
# known: tau 0.8 and 4.0 ns, amplitudes 0.6 and 0.4, IRF fwhm 0.25 ns at 5.0 ns, background 4
dt = 0.02
t = np.arange(0, 50, dt)
irf = gauss(t, 5.0, 0.25 / 2.3548)
irf /= irf.sum()
model = 0.6 * np.exp(-t / 0.8) + 0.4 * np.exp(-t / 4.0)
decay = np.convolve(irf, model)[: t.size]
decay = decay / decay.max() * 10000 + 4
counts = rng.poisson(decay)
irf_counts = rng.poisson(irf / irf.max() * 8000 + 2)
with open("tcspc_biexp.dat", "w", newline="") as f:
    f.write("FluoFit export\nSample: Ru complex, deaerated MeCN\nResolution: 20 ps\n\n")
    f.write("Time[ns]\tDecay\tIRF\n")
    for a, b, c in zip(t, counts, irf_counts, strict=True):
        f.write(f"{a:.3f}\t{b}\t{c}\n")

# mono-exponential 2.5 ns, for the tail fit (no IRF needed)
mono = np.convolve(irf, np.exp(-t / 2.5))[: t.size]
mono = rng.poisson(mono / mono.max() * 20000 + 3)
with open("tcspc_mono.txt", "w", newline="") as f:
    f.write("Labels,Decay_A\nType,Time Resolved\nXAxis,Time(ns)\nYAxis,Counts\n")
    for a, b in zip(t, mono, strict=True):
        f.write(f"{a:.3f},{b}\n")

# --- HPLC: ChemStation export (UTF-16, no header), three peaks of known area ----------------
# area = a * w * sqrt(2 pi) in mAU*min
tm = np.arange(0, 12, 1 / 600)  # 10 Hz
peaks = [(2.5, 0.04, 120.0), (5.1, 0.06, 300.0), (8.4, 0.05, 60.0)]
sig = sum(gauss(tm, c, w, a) for c, w, a in peaks) + 0.5 + rng.normal(0, 0.05, tm.size)
buf = io.StringIO()
for x, y in zip(tm, sig, strict=True):
    buf.write(f"{x:.5f}\t{y:.4f}\r\n")
with open("hplc_dad1.csv", "wb") as f:
    f.write(b"\xff\xfe" + buf.getvalue().encode("utf-16-le"))
with open("hplc_areas.txt", "w") as f:
    for c, w, a in peaks:
        f.write(f"{c} {a * w * math.sqrt(2 * math.pi):.4f}\n")

# --- NMR: JCAMP-DX 5.01, 1H in Hz (400.13 MHz), compressed DIF/DUP ----------------------------
sf = 400.13
n = 4096
ppm = np.linspace(10.0, -0.5, n)
lor = lambda x, c, w, a: a * w**2 / ((x - c) ** 2 + w**2)  # noqa: E731
spec = (
    lor(ppm, 7.26, 0.004, 300)
    + lor(ppm, 3.70, 0.004, 1000)
    + lor(ppm, 1.20, 0.004, 1500)
    + lor(ppm, 0.0, 0.004, 100)
)
spec = np.round(spec * 100 + rng.normal(0, 20, n)).astype(int)
hz = ppm * sf
SQZ = "@ABCDEFGHI"
SQZn = "@abcdefghi"
DIFp = "%JKLMNOPQR"
DIFn = "%jklmnopqr"
DUPc = "STUVWXYZs"


def sqz(v):
    s = str(abs(v))
    return (SQZ[int(s[0])] if v >= 0 else SQZn[int(s[0])]) + s[1:]


def dif(d):
    s = str(abs(d))
    return (DIFp[int(s[0])] if d >= 0 else DIFn[int(s[0])]) + s[1:]


def dup(k):
    s = str(k)
    return DUPc[int(s[0]) - 1] + s[1:]


lines = []
per = 10
i = 0
while i < n:
    chunk = spec[i : i + per + 1] if i + per < n else spec[i:]
    toks = [sqz(int(chunk[0]))]
    diffs = [int(chunk[k] - chunk[k - 1]) for k in range(1, len(chunk))]
    k = 0
    while k < len(diffs):
        r = 1
        while k + r < len(diffs) and diffs[k + r] == diffs[k]:
            r += 1
        toks.append(dif(diffs[k]) + (dup(r) if r > 1 else ""))
        k += r
    lines.append(f"{hz[i]:.4f}" + "".join(toks))
    i += per  # the last ordinate of a line starts the next one (the y check)
with open("nmr_1h.jdx", "w", newline="") as f:
    f.write("##TITLE= ethyl acetate + CHCl3 + TMS\n##JCAMP-DX= 5.01\n##DATA TYPE= NMR SPECTRUM\n")
    f.write("##DATA CLASS= XYDATA\n##.OBSERVE FREQUENCY= 400.13\n##.OBSERVE NUCLEUS= ^1H\n")
    f.write(f"##XUNITS= HZ\n##YUNITS= ARBITRARY UNITS\n##XFACTOR= 1\n##YFACTOR= 0.01\n")
    f.write(f"##FIRSTX= {hz[0]:.4f}\n##LASTX= {hz[-1]:.4f}\n##NPOINTS= {n}\n##FIRSTY= {spec[0] * 0.01}\n")
    f.write("##XYDATA= (X++(Y..Y))\n" + "\n".join(lines) + "\n##END=\n")

# --- Excel: Michaelis-Menten (Km 2.5 mM, Vmax 12 uM/min) and Stern-Volmer sheets ------------
S = np.array([0.1, 0.25, 0.5, 1, 2, 4, 8, 16, 32])
v = 12 * S / (2.5 + S) * (1 + rng.normal(0, 0.01, S.size))
Q = np.array([0, 0.002, 0.004, 0.006, 0.008, 0.010])
I0I = 1 + 120 * Q + rng.normal(0, 0.002, Q.size)
I0I[0] = 1.0


def sheet(rows):
    out = ['<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>']
    for r, row in enumerate(rows, 1):
        out.append(f'<row r="{r}">')
        for c, v in enumerate(row):
            ref = f"{chr(65 + c)}{r}"
            if isinstance(v, str):
                out.append(f'<c r="{ref}" t="inlineStr"><is><t>{v}</t></is></c>')
            else:
                out.append(f'<c r="{ref}"><v>{v:.6g}</v></c>')
        out.append("</row>")
    out.append("</sheetData></worksheet>")
    return "".join(out)


with zipfile.ZipFile("enzyme.xlsx", "w", zipfile.ZIP_DEFLATED) as z:
    z.writestr("[Content_Types].xml", '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>')
    z.writestr("xl/workbook.xml", '<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="MM" sheetId="1" r:id="rId1"/><sheet name="SV" sheetId="2" r:id="rId2"/></sheets></workbook>')
    z.writestr("xl/_rels/workbook.xml.rels", '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="worksheet" Target="worksheets/sheet2.xml"/></Relationships>')
    z.writestr("xl/worksheets/sheet1.xml", sheet([["Lipase, pH 7.4"], [], ["[S] (mM)", "v (uM/min)"], *[[a, b] for a, b in zip(S, v, strict=True)]]))
    z.writestr("xl/worksheets/sheet2.xml", sheet([["[Q] (M)", "I0/I"], *[[a, b] for a, b in zip(Q, I0I, strict=True)]]))
print("fixtures written")
