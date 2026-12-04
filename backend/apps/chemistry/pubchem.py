"""Optional PubChem lookups (off unless CHEMTLAB_ALLOW_EXTERNAL_LOOKUPS=true).

Only the search term (name, CAS or SMILES) is sent to PubChem: never user or inventory data.
"""

import json
import re
import urllib.error
import urllib.parse
import urllib.request

from django.conf import settings
from django.core.cache import cache

import chemtlab

from .safety import GHS_PICTOGRAMS, H_CODE, P_CODE, is_valid_cas

BASE = "https://pubchem.ncbi.nlm.nih.gov/rest"
PROPERTIES = "Title,IUPACName,MolecularFormula,MolecularWeight,SMILES,IsomericSMILES,InChIKey"
CAS_PATTERN = re.compile(r"^\d{2,7}-\d{2}-\d$")


class LookupDisabled(Exception):
    pass


class NotFound(Exception):
    pass


def fetch_json(url: str, data: bytes | None = None) -> dict:
    req = urllib.request.Request(  # noqa: S310 (fixed https host)
        url,
        data=data,
        headers={"User-Agent": f"CheMTlab/{chemtlab.__version__}", "Accept": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=10) as res:  # noqa: S310
            return json.loads(res.read().decode())
    except urllib.error.HTTPError as exc:
        if exc.code == 404:
            raise NotFound from exc
        raise


def _properties(query: str, kind: str) -> dict:
    if kind == "smiles":
        url = f"{BASE}/pug/compound/smiles/property/{PROPERTIES}/JSON"
        data = urllib.parse.urlencode({"smiles": query}).encode()
        payload = fetch_json(url, data)
    else:
        url = f"{BASE}/pug/compound/name/{urllib.parse.quote(query)}/property/{PROPERTIES}/JSON"
        payload = fetch_json(url)
    props = payload.get("PropertyTable", {}).get("Properties", [])
    if not props:
        raise NotFound
    return props[0]


def _synonyms(cid: int) -> list[str]:
    try:
        payload = fetch_json(f"{BASE}/pug/compound/cid/{cid}/synonyms/JSON")
    except NotFound:
        return []
    info = payload.get("InformationList", {}).get("Information", [])
    return info[0].get("Synonym", []) if info else []


def _walk(node):
    if isinstance(node, dict):
        yield node
        for value in node.values():
            yield from _walk(value)
    elif isinstance(node, list):
        for item in node:
            yield from _walk(item)


def parse_ghs(payload: dict) -> dict:
    """Extract pictograms, signal word, H and P codes from a PUG View GHS section."""
    pictograms: list[str] = []
    signal = ""
    h_codes: list[str] = []
    p_codes: list[str] = []
    for node in _walk(payload):
        name = node.get("Name")
        if name not in {
            "Pictogram(s)",
            "Signal",
            "GHS Hazard Statements",
            "Precautionary Statement Codes",
        }:
            continue
        for swm in node.get("Value", {}).get("StringWithMarkup", []):
            text = swm.get("String", "")
            if name == "Pictogram(s)":
                for markup in swm.get("Markup", []):
                    m = re.search(r"(GHS0\d)", markup.get("URL", ""))
                    if m and m.group(1) in GHS_PICTOGRAMS and m.group(1) not in pictograms:
                        pictograms.append(m.group(1))
            elif name == "Signal" and not signal:
                signal = text.strip().lower()
            elif name == "GHS Hazard Statements":
                h_codes += [c for c in H_CODE.findall(text) if c not in h_codes]
            else:
                p_codes += [c for c in P_CODE.findall(text) if c not in p_codes]
    return {
        "ghs_pictograms": sorted(pictograms),
        "signal_word": signal if signal in {"danger", "warning"} else "",
        "h_statements": h_codes,
        "p_statements": p_codes,
    }


# --- experimental physical properties -------------------------------------------------------

_NUM = r"-?\d+(?:\.\d+)?"
PHYS_HEADINGS = {
    "Melting Point": "mp",
    "Boiling Point": "bp",
    "Refractive Index": "n",
    "Flash Point": "fp",
    "Solubility": "sol",
    "Density": "density",
}


def _strings(payload: dict) -> list[str]:
    """Every value of a PUG View section as text ("122.4 °C", "1.5011 at 20 °C/D", …)."""
    out = []
    for node in _walk(payload):
        value = node.get("Value")
        if not isinstance(value, dict):
            continue
        for swm in value.get("StringWithMarkup", []):
            if swm.get("String"):
                out.append(swm["String"])
        if value.get("Number"):
            unit = value.get("Unit", "")
            out.append(" ".join(str(n) for n in value["Number"]) + (f" {unit}" if unit else ""))
    return out


def to_celsius(text: str) -> tuple[float, float] | None:
    """First temperature (or range) in a text, in °C: "122-123 °C", "250 °F", "-95 deg C"."""
    t = text.replace("\u2212", "-").replace("\u2013", "-").replace("deg", "°")
    m = re.search(rf"({_NUM})\s*(?:-|to)\s*({_NUM})\s*°?\s*([CFK])\b", t) or re.search(
        rf"({_NUM})\s*°?\s*([CFK])\b", t
    )
    if not m:
        return None
    if len(m.groups()) == 3:
        lo, hi, unit = float(m.group(1)), float(m.group(2)), m.group(3)
        if hi < lo and unit == "C" and lo > 0:  # "122-23 °C" style ranges
            hi = lo
    else:
        lo = hi = float(m.group(1))
        unit = m.group(2)
    conv = {"C": lambda x: x, "F": lambda x: (x - 32) * 5 / 9, "K": lambda x: x - 273.15}[unit]
    return round(conv(lo), 1), round(conv(hi), 1)


def _pressure_mbar(text: str) -> float | None:
    m = re.search(rf"(?:at|@)\s*({_NUM})\s*(mm\s*Hg|mmHg|torr|Torr|mbar|hPa|kPa|atm)", text)
    if not m:
        return None
    v, unit = float(m.group(1)), m.group(2).lower().replace(" ", "")
    factor = {"mmhg": 1.33322, "torr": 1.33322, "mbar": 1, "hpa": 1, "kpa": 10, "atm": 1013.25}
    return round(v * factor[unit], 1)


def parse_properties(sections: dict[str, dict]) -> dict:
    """{heading: PUG View payload} -> fields of Compound (only what could be read)."""
    out: dict = {}
    mps = [r for s in _strings(sections.get("Melting Point", {})) if (r := to_celsius(s))]
    if mps:
        # the most frequently reported value is usually the reliable one
        best = max(mps, key=lambda r: sum(1 for x in mps if abs(x[0] - r[0]) <= 2))
        out["mp_low"], out["mp_high"] = best
    for s in _strings(sections.get("Boiling Point", {})):
        r = to_celsius(s)
        if not r:
            continue
        p = _pressure_mbar(s)
        if p is None or 950 <= p <= 1050:  # prefer atmospheric pressure
            out["bp"], out["bp_pressure_mbar"] = r[0], None
            break
        out.setdefault("bp", r[0])
        out.setdefault("bp_pressure_mbar", p)
    for s in _strings(sections.get("Refractive Index", {})):
        m = re.search(r"\b(1\.\d{3,5})\b", s)
        if m:
            out["refractive_index"] = float(m.group(1))
            break
    fps = [r for s in _strings(sections.get("Flash Point", {})) if (r := to_celsius(s))]
    if fps:
        out["flash_point"] = min(r[0] for r in fps)  # the conservative (lowest) value
    sol = _strings(sections.get("Solubility", {}))
    if sol:
        out["solubility"] = sol[0][:255]
    for s in _strings(sections.get("Density", {})):
        # "0.789 g/cu cm at 20 °C", "1.049 g/mL", "Relative density (water = 1): 0.79"
        m = re.search(
            r"(?<![\d.])(\d{1,2}\.\d{1,4})\s*(?:g\s*/\s*(?:cu\s*cm|cm3|cm\^3|mL|ml|cc))", s
        ) or re.search(r"(?:density|water\s*=\s*1\)?:?)\s*:?\s*(\d{1,2}\.\d{1,4})", s, re.I)
        if m and 0.3 <= float(m.group(1)) <= 25:
            out["density"] = float(m.group(1))
            break
    return out


def _section(cid: int, heading: str) -> dict | None:
    url = f"{BASE}/pug_view/data/compound/{cid}/JSON?heading={heading.replace(' ', '+')}"
    try:
        return fetch_json(url)
    except Exception:  # noqa: BLE001 - properties are optional; never fail the lookup
        return None


def _physical(cid: int) -> dict:
    # one request per property, all at once (they used to run one after another: slow)
    from concurrent.futures import ThreadPoolExecutor

    with ThreadPoolExecutor(max_workers=len(PHYS_HEADINGS)) as pool:
        got = dict(
            zip(PHYS_HEADINGS, pool.map(lambda h: _section(cid, h), PHYS_HEADINGS), strict=True)
        )
    sections = {h: v for h, v in got.items() if v}
    props = parse_properties(sections)
    if props:
        props["properties_source"] = f"PubChem CID {cid}"
    return props


def _ghs(cid: int) -> dict:
    url = f"{BASE}/pug_view/data/compound/{cid}/JSON?heading=GHS+Classification"
    try:
        return parse_ghs(fetch_json(url))
    except NotFound:
        return parse_ghs({})


def properties_by_smiles(smiles: str) -> dict:
    """PubChem record (CID, name, SMILES…) for a structure. Raises LookupDisabled / NotFound."""
    if not settings.CHEMTLAB["ALLOW_EXTERNAL_LOOKUPS"]:
        raise LookupDisabled
    key = f"pubchem:smiles:{smiles}"
    if (hit := cache.get(key)) is not None:
        return hit
    props = _properties(smiles, "smiles")
    if not props.get("CID"):
        raise NotFound
    cache.set(key, props, 60 * 60 * 24)
    return props


def structure_for(query: str) -> dict:
    """Just the structure for a CAS number or a name: {name, smiles (isomeric), cid}.
    One request (cached a day). Raises LookupDisabled / NotFound."""
    if not settings.CHEMTLAB["ALLOW_EXTERNAL_LOOKUPS"]:
        raise LookupDisabled
    query = query.strip()
    cache_key = f"pubchem:structure:{query.lower()}"
    if (hit := cache.get(cache_key)) is not None:
        return hit
    props = _properties(query, "name")  # PubChem resolves CAS numbers as names
    smiles = props.get("SMILES") or props.get("IsomericSMILES", "")
    if not smiles:
        raise NotFound
    out = {
        "name": props.get("Title") or props.get("IUPACName") or query,
        "smiles": smiles,
        "cid": props.get("CID"),
    }
    cache.set(cache_key, out, 60 * 60 * 24)
    return out


def lookup(query: str, kind: str = "auto") -> dict:
    """Return pre-fill data for a new compound. Raises LookupDisabled / NotFound."""
    if not settings.CHEMTLAB["ALLOW_EXTERNAL_LOOKUPS"]:
        raise LookupDisabled
    query = query.strip()
    if kind == "auto":
        kind = "cas" if CAS_PATTERN.match(query) else "name"
    cache_key = f"pubchem:{kind}:{query}"
    if (hit := cache.get(cache_key)) is not None:
        return hit

    props = _properties(query, kind)
    cid = props["CID"]
    # synonyms, hazards and physical properties in parallel
    from concurrent.futures import ThreadPoolExecutor

    with ThreadPoolExecutor(max_workers=3) as pool:
        f_syn, f_ghs, f_phys = (
            pool.submit(_synonyms, cid),
            pool.submit(_ghs, cid),
            pool.submit(_physical, cid),
        )
        synonyms, ghs, phys = f_syn.result(), f_ghs.result(), f_phys.result()
    cas = next((s for s in synonyms if CAS_PATTERN.match(s) and is_valid_cas(s)), "")
    if kind == "cas" and is_valid_cas(query):
        cas = query
    result = {
        "pubchem_cid": cid,
        "name": props.get("Title") or props.get("IUPACName") or query,
        "iupac_name": props.get("IUPACName", ""),
        "formula": props.get("MolecularFormula", ""),
        "mw": float(props["MolecularWeight"]) if props.get("MolecularWeight") else None,
        "smiles": props.get("SMILES") or props.get("IsomericSMILES", ""),
        "inchikey": props.get("InChIKey", ""),
        "cas": cas,
        "synonyms": [s for s in synonyms[:15] if s != cas],
        **ghs,
        **phys,
    }
    cache.set(cache_key, result, 60 * 60 * 24)
    return result
