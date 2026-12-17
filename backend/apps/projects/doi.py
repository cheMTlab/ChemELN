"""Reference data for a DOI from Crossref (off unless CHEMTLAB_ALLOW_EXTERNAL_LOOKUPS=true).

Only the DOI is sent to Crossref: never the project, the user or anything else.
"""

from __future__ import annotations

import html
import re
import urllib.parse

from django.conf import settings
from django.core.cache import cache

BASE = "https://api.crossref.org/works/"
MAX_AUTHORS = 400  # characters, the length of Paper.authors


class LookupDisabled(Exception):
    pass


class NotFound(Exception):
    pass


def enabled() -> bool:
    return bool(settings.CHEMTLAB["ALLOW_EXTERNAL_LOOKUPS"])


def _text(value) -> str:
    if isinstance(value, list):
        value = value[0] if value else ""
    value = re.sub(r"<[^>]+>", "", str(value or ""))  # Crossref titles carry <sub>, <i>…
    return re.sub(r"\s+", " ", html.unescape(value)).strip()


def _initials(given: str) -> str:
    parts = [p for p in re.split(r"[\s.]+", given or "") if p]
    out = []
    for p in parts:
        # hyphenated first names keep the hyphen: Jean-Luc → J.-L.
        out.append("-".join(f"{x[0]}." for x in p.split("-") if x))
    return " ".join(out)


def authors(items: list) -> str:
    """'J. Smith, A. B. Doe, …' in the order of the paper, shortened with 'et al.'."""
    names = []
    for a in items or []:
        family = (a.get("family") or "").strip()
        if not family:
            name = (a.get("name") or "").strip()  # a consortium
            if name:
                names.append(name)
            continue
        given = _initials(a.get("given", ""))
        names.append(f"{given} {family}".strip())
    text = ", ".join(names)
    if len(text) <= MAX_AUTHORS:
        return text
    kept = []
    for n in names:
        if len(", ".join([*kept, n])) + len(", et al.") > MAX_AUTHORS:
            break
        kept.append(n)
    return ", ".join(kept) + ", et al."


def _year(msg: dict) -> int | None:
    for key in ("published-print", "published-online", "issued", "created"):
        parts = (msg.get(key) or {}).get("date-parts") or []
        if parts and parts[0] and parts[0][0]:
            return int(parts[0][0])
    return None


def parse(msg: dict, doi: str) -> dict:
    journal = _text(msg.get("short-container-title")) or _text(msg.get("container-title"))
    return {
        "doi": doi,
        "title": _text(msg.get("title"))[:400],
        "authors": authors(msg.get("author") or []),
        "journal": journal[:200],
        "year": _year(msg),
        "url": f"https://doi.org/{doi}",
    }


def lookup(doi: str) -> dict:
    """{doi, title, authors, journal, year, url}. Raises LookupDisabled / NotFound."""
    if not enabled():
        raise LookupDisabled
    doi = doi.strip()
    key = f"crossref:{doi.lower()}"
    if (hit := cache.get(key)) is not None:
        return hit
    from apps.chemistry.pubchem import NotFound as Missing
    from apps.chemistry.pubchem import fetch_json

    try:
        payload = fetch_json(BASE + urllib.parse.quote(doi, safe="/"))
    except Missing as e:
        raise NotFound from e
    msg = payload.get("message") or {}
    if not msg:
        raise NotFound
    out = parse(msg, doi)
    cache.set(key, out, 60 * 60 * 24 * 7)
    return out


def fill(data: dict) -> dict:
    """The fields of a paper still empty, filled from its DOI ({} when off or not found)."""
    doi = data.get("doi") or ""
    if not doi or not enabled():
        return {}
    if all(data.get(k) for k in ("title", "authors", "journal", "year")):
        return {}
    try:
        found = lookup(doi)
    except Exception:  # noqa: BLE001 - offline, unknown DOI…: the paper is kept as written
        return {}
    return {k: v for k, v in found.items() if k != "doi" and v and not data.get(k)}
