"""Read spectra for the viewer: JCAMP-DX (AFFN and compressed ASDF) and two-column CSV."""

import csv
import io
import re

_SQZ = {c: i for i, c in enumerate("@ABCDEFGHI")} | {c: -(i + 1) for i, c in enumerate("abcdefghi")}
_DIF = {c: i + 1 for i, c in enumerate("JKLMNOPQR")} | {
    c: -(i + 1) for i, c in enumerate("jklmnopqr")
}
_DIF["%"] = 0
_DUP = {c: i + 1 for i, c in enumerate("STUVWXYZ")} | {"s": 9}
_TOKEN = re.compile(r"[@A-Ia-i%J-Rj-rS-Zs]\d*|[+-]?\d*\.?\d+(?:[eE][+-]?\d+)?")


class SpectrumError(ValueError):
    pass


def _decode_line(line: str) -> list[float]:
    """Decode one ASDF/AFFN data line into numbers (x first, then y values)."""
    values: list[float] = []
    last_dif = False
    for tok in _TOKEN.findall(line.replace(",", " ")):
        c = tok[0]
        if c in _SQZ:
            values.append(
                float(str(_SQZ[c]) + tok[1:]) if _SQZ[c] >= 0 else -float(str(-_SQZ[c]) + tok[1:])
            )
            last_dif = False
        elif c in _DIF:
            d = _DIF[c]
            num = float(str(abs(d)) + tok[1:]) if c != "%" else float("0" + tok[1:])
            values.append(values[-1] + (num if d >= 0 else -num))
            last_dif = True
        elif c in _DUP:
            n = int(str(_DUP[c]) + tok[1:])
            step = values[-1] - values[-2] if last_dif and len(values) > 1 else 0
            for _ in range(n - 1):
                values.append(values[-1] + step if last_dif else values[-1])
        else:
            values.append(float(tok))
            last_dif = False
    return values


def parse_jcamp(text: str) -> dict:
    labels: dict[str, str] = {}
    data_lines: list[str] = []
    mode = None
    for raw in text.splitlines():
        line = raw.split("$$")[0].rstrip()
        if line.startswith("##"):
            key, _, val = line[2:].partition("=")
            key = key.strip().upper().replace(" ", "").replace("-", "").replace("_", "")
            labels[key] = val.strip()
            if key in ("XYDATA", "XYPOINTS", "PEAKTABLE"):
                mode = key
            elif key == "END":
                if data_lines:
                    break
                mode = None
            continue
        if mode and line.strip():
            data_lines.append(line)
    if not data_lines:
        raise SpectrumError("No XYDATA/XYPOINTS block found.")

    xf = float(labels.get("XFACTOR", 1) or 1)
    yf = float(labels.get("YFACTOR", 1) or 1)
    points: list[tuple[float, float]] = []
    if mode == "XYDATA" and "(X++(Y..Y))" in labels.get("XYDATA", "").replace(" ", ""):
        first_x = float(labels.get("FIRSTX", 0))
        last_x = float(labels.get("LASTX", 0))
        npoints = int(float(labels.get("NPOINTS", 0) or 0))
        ys: list[float] = []
        for line in data_lines:
            vals = _decode_line(line)
            if not vals:
                continue
            row_y = vals[1:]
            # ASDF repeats the last y of the previous line as a check value (DIF mode).
            if (
                ys
                and row_y
                and len(ys)
                and abs(row_y[0] - ys[-1]) < 1e-9
                and any(ch in line for ch in "JKLMNOPQRjklmnopqr%")
            ):
                row_y = row_y[1:]
            ys.extend(row_y)
        if npoints and len(ys) > npoints:
            ys = ys[:npoints]
        n = len(ys)
        if n < 2:
            raise SpectrumError("Too few points.")
        step = (last_x - first_x) / (n - 1)
        points = [(first_x + i * step, y * yf) for i, y in enumerate(ys)]
    else:  # (XY..XY) pairs
        nums: list[float] = []
        for line in data_lines:
            nums.extend(float(x) for x in re.findall(r"[+-]?\d*\.?\d+(?:[eE][+-]?\d+)?", line))
        points = [(nums[i] * xf, nums[i + 1] * yf) for i in range(0, len(nums) - 1, 2)]

    title = labels.get("TITLE", "")
    xunits = labels.get("XUNITS", "")
    dtype = labels.get("DATATYPE", labels.get("DATA TYPE", ""))
    return _finish(
        points, title, xunits, labels.get("YUNITS", ""), dtype, reverse=_is_reversed(dtype, xunits)
    )


def _is_reversed(dtype: str, xunits: str) -> bool:
    d, u = dtype.upper(), xunits.upper()
    return "NMR" in d or "PPM" in u or "1/CM" in u or "INFRARED" in d


def parse_csv(text: str) -> dict:
    rows = list(csv.reader(io.StringIO(text), csv.Sniffer().sniff(text[:2000], delimiters=",;\t ")))
    points = []
    for r in rows:
        try:
            points.append((float(r[0]), float(r[1])))
        except (ValueError, IndexError):
            continue
    if len(points) < 2:
        raise SpectrumError("Need at least two numeric x,y rows.")
    return _finish(points, "", "", "", "", reverse=False)


def _finish(points, title, xunits, yunits, dtype, reverse) -> dict:
    points.sort(key=lambda p: p[0])
    n = len(points)
    if n > 4000:  # min/max decimation keeps peaks visible
        bucket = n / 2000
        out = []
        for b in range(2000):
            chunk = points[int(b * bucket) : int((b + 1) * bucket)]
            if chunk:
                lo = min(chunk, key=lambda p: p[1])
                hi = max(chunk, key=lambda p: p[1])
                out.extend(sorted({lo, hi}, key=lambda p: p[0]))
        points = out
    return {
        "title": title,
        "data_type": dtype,
        "x_units": xunits,
        "y_units": yunits,
        "reverse_x": reverse,
        "n": n,
        "points": [{"x": round(x, 6), "y": round(y, 6)} for x, y in points],
    }


def read_spectrum(name: str, data: bytes) -> dict:
    ext = name.lower().rsplit(".", 1)[-1]
    if ext == "zip":
        from .vendor import read_bruker_zip

        return read_bruker_zip(data)
    if ext == "mzml":
        from .vendor import read_mzml

        return read_mzml(data)
    text = data.decode("latin-1")
    if ext in ("jdx", "dx", "jcamp", "jcm"):
        return parse_jcamp(text)
    if ext in ("csv", "txt", "xy", "tsv"):
        return parse_csv(text)
    raise SpectrumError("Unsupported file type for the viewer (JCAMP-DX, CSV, Bruker zip or mzML).")
