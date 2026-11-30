import base64
import io
import struct
import zipfile
import zlib

from apps.instruments.spectra import read_spectrum


def bruker_zip() -> bytes:
    n = 1024
    vals = [int(1000 * (1 if i == 300 else 0) + (i % 7)) for i in range(n)]
    procs = (
        "##$OFFSET= 12.5\n##$SW_P= 6000\n##$SF= 400.13\n##$SI= 1024\n"
        "##$BYTORDP= 0\n##$NC_proc= 2\n##$DTYPP= 0\n"
    )
    acqus = "##$NUC1= <1H>\n##$SOLVENT= <CDCl3>\n"
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("myexp/10/pdata/1/1r", struct.pack(f"<{n}i", *vals))
        z.writestr("myexp/10/pdata/1/procs", procs)
        z.writestr("myexp/10/acqus", acqus)
    return buf.getvalue()


def test_bruker_zip():
    s = read_spectrum("AB-0001_1H.zip", bruker_zip())
    assert s["reverse_x"] and s["meta"]["nucleus"] == "1H" and s["meta"]["solvent"] == "CDCl3"
    xs = [p["x"] for p in s["points"]]
    assert max(xs) == 12.5 and min(xs) > 12.5 - 6000 / 400.13 - 0.1
    peak = max(s["points"], key=lambda p: p["y"])
    assert abs(peak["x"] - (12.5 - 300 * (6000 / 400.13) / 1024)) < 1e-6
    assert peak["y"] == (1000 + 300 % 7) * 4  # NC_proc = 2 → ×4


def _arr(values, acc, compress):
    raw = struct.pack(f"<{len(values)}d", *values)
    if compress:
        raw = zlib.compress(raw)
    params = f'<cvParam accession="{acc}"/><cvParam accession="MS:1000523"/>'
    if compress:
        params += '<cvParam accession="MS:1000574"/>'
    b64 = base64.b64encode(raw).decode()
    return f"<binaryDataArray>{params}<binary>{b64}</binary></binaryDataArray>"


def test_mzml():
    spectra = []
    for i, (t, big) in enumerate([(0.5, 10), (1.0, 500), (1.5, 30)]):
        mz = [100.0, 181.0495, 203.0315]
        inten = [5.0, float(big), big / 2]
        spectra.append(
            f'<spectrum index="{i}"><cvParam accession="MS:1000511" value="1"/>'
            f'<scanList><scan><cvParam accession="MS:1000016" value="{t}"/></scan></scanList>'
            f"<binaryDataArrayList>{_arr(mz, 'MS:1000514', True)}{_arr(inten, 'MS:1000515', False)}"
            "</binaryDataArrayList></spectrum>"
        )
    doc = (
        '<?xml version="1.0"?><mzML xmlns="http://psi.hupo.org/ms/mzml"><run><spectrumList>'
        + "".join(spectra)
        + "</spectrumList></run></mzML>"
    ).encode()
    s = read_spectrum("sample.mzML", doc)
    assert s["data_type"] == "LC-MS" and s["n"] == 3
    assert s["mass_spectrum"]["retention_time"] == 1.0
    assert s["mass_spectrum"]["base_peak"] == 181.0495
