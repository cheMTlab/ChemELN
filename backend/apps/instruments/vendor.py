"""Vendor formats: Bruker processed NMR (zipped experiment folder) and mzML (LC-MS)."""

from __future__ import annotations

import base64
import io
import re
import struct
import zipfile
import zlib
from xml.etree import ElementTree as ET  # noqa: S405 - parsing local, user-uploaded data files

from .spectra import SpectrumError, _finish


def _jcamp_params(text: str) -> dict:
    out = {}
    for m in re.finditer(r"^##\$?([A-Za-z0-9_]+)=\s*(.*)$", text, re.M):
        out[m.group(1).upper()] = m.group(2).strip()
    return out


def read_bruker_zip(data: bytes) -> dict:
    try:
        z = zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile as e:
        raise SpectrumError("Not a zip file.") from e
    names = z.namelist()
    onedr = sorted((n for n in names if re.search(r"(^|/)pdata/\d+/1r$", n)), key=len)
    if not onedr:
        raise SpectrumError(
            "No processed spectrum (pdata/*/1r) found. Process the spectrum in TopSpin first."
        )
    r = onedr[0]
    base = r[: -len("1r")]
    procs = _jcamp_params(z.read(base + "procs").decode("latin-1"))
    exp_dir = base.rsplit("pdata/", 1)[0]
    acqus = {}
    if exp_dir + "acqus" in names:
        acqus = _jcamp_params(z.read(exp_dir + "acqus").decode("latin-1"))
    raw = z.read(r)
    big = procs.get("BYTORDP", "0") == "1"
    dtype = procs.get("DTYPP", "0")
    if dtype == "2":
        vals = struct.unpack(("<" if not big else ">") + f"{len(raw) // 8}d", raw)
    else:
        vals = struct.unpack(("<" if not big else ">") + f"{len(raw) // 4}i", raw)
        scale = 2.0 ** float(procs.get("NC_PROC", "0"))
        vals = [v * scale for v in vals]
    offset = float(procs["OFFSET"])
    sw_hz = float(procs["SW_P"])
    sf = float(procs["SF"])
    n = len(vals)
    step = (sw_hz / sf) / n
    points = [(offset - i * step, float(v)) for i, v in enumerate(vals)]
    nuc = acqus.get("NUC1", "").strip("<>")
    solvent = acqus.get("SOLVENT", "").strip("<>")
    title = " ".join(x for x in [nuc, "NMR", f"{sf:.1f} MHz", solvent and f"({solvent})"] if x)
    out = _finish(points, title, "PPM", "intensity", "NMR SPECTRUM", reverse=True)
    out["meta"] = {"nucleus": nuc, "solvent": solvent, "frequency_mhz": sf, "points": n}
    return out


_NS = re.compile(r"\{.*\}")


def _tag(el) -> str:
    return _NS.sub("", el.tag)


def _decode(el) -> list[float]:
    accessions = {c.get("accession") for c in el.iter() if _tag(c) == "cvParam"}
    binary = next((c for c in el.iter() if _tag(c) == "binary"), None)
    if binary is None or not (binary.text or "").strip():
        return []
    raw = base64.b64decode(binary.text)
    if "MS:1000574" in accessions:  # zlib
        raw = zlib.decompress(raw)
    if "MS:1000523" in accessions:  # 64-bit float
        return list(struct.unpack(f"<{len(raw) // 8}d", raw))
    return list(struct.unpack(f"<{len(raw) // 4}f", raw))


def read_mzml(data: bytes) -> dict:
    try:
        root = ET.fromstring(data)  # noqa: S314 - uploaded by an authenticated user, no DTDs used
    except ET.ParseError as e:
        raise SpectrumError(f"Invalid mzML: {e}") from e
    tic, spectra = [], []
    for sp in root.iter():
        if _tag(sp) != "spectrum":
            continue
        params = {c.get("accession"): c.get("value") for c in sp.iter() if _tag(c) == "cvParam"}
        level = int(params.get("MS:1000511", "1") or 1)
        t = float(params.get("MS:1000016", "0") or 0)
        arrays = [a for a in sp.iter() if _tag(a) == "binaryDataArray"]
        mz, inten = [], []
        for a in arrays:
            acc = {c.get("accession") for c in a.iter() if _tag(c) == "cvParam"}
            if "MS:1000514" in acc:
                mz = _decode(a)
            elif "MS:1000515" in acc:
                inten = _decode(a)
        total = float(params.get("MS:1000285") or sum(inten) or 0)
        if level == 1:
            tic.append((t, total))
            spectra.append((total, t, mz, inten))
    if not tic:
        raise SpectrumError("No MS1 spectra found in the mzML file.")
    out = _finish(
        tic, "Total ion chromatogram", "retention time (min)", "TIC", "LC-MS", reverse=False
    )
    _, t_best, mz, inten = max(spectra, key=lambda s: s[0])
    peaks = sorted(zip(mz, inten, strict=False), key=lambda p: -p[1])[:200]
    out["mass_spectrum"] = {
        "retention_time": t_best,
        "peaks": [{"mz": round(m, 5), "intensity": round(i, 2)} for m, i in sorted(peaks)],
        "base_peak": round(peaks[0][0], 5) if peaks else None,
    }
    out["meta"] = {"scans": len(tic)}
    return out
