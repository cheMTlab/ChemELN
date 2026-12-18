"""Reference data for a paper from its DOI or its link (off unless
CHEMTLAB_ALLOW_EXTERNAL_LOOKUPS=true).

A DOI is looked up in Crossref; a link without a DOI is opened once to read the citation
tags publishers put in their pages (citation_title, citation_author…). Only the DOI or the
link is sent: never the project, the user or anything else. Links to private or local
addresses are never opened.
"""

from __future__ import annotations

import html
import ipaddress
import logging
import re
import socket
import urllib.parse
import urllib.request

from django.conf import settings
from django.core.cache import cache

log = logging.getLogger(__name__)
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


DOI_IN_TEXT = re.compile(r"10\.\d{4,9}/[^\s\"<>#?]+", re.I)
DOI_TAIL = re.compile(
    r"(/(full|abstract|epdf|pdf|epub|meta|references|suppl_file)|\.pdf|[.,;)\]])+$", re.I
)


# publishers whose links carry the article id but not the DOI prefix
PUBLISHER_IDS = [
    (re.compile(r"nature\.com/articles/([a-z0-9.-]+)", re.I), "10.1038/"),
    (re.compile(r"pubs\.rsc\.org/.*/articlelanding/\d{4}/\w+/([a-z0-9]+)", re.I), "10.1039/"),
]


def _doi_from_publisher(url: str) -> str:
    for pattern, prefix in PUBLISHER_IDS:
        if m := pattern.search(url):
            return prefix + m.group(1).lower()
    return ""


def split_reference(text: str) -> tuple[str, str]:
    """(doi, url) from what was pasted: a DOI, 'doi:…', a doi.org link, or a publisher's
    link (the DOI is taken from it when it has one). Raises ValueError otherwise."""
    t = (text or "").strip()
    if not t:
        raise ValueError("Paste a DOI or a link to the paper.")
    decoded = urllib.parse.unquote(t)
    is_url = re.match(r"^https?://", t, re.I) is not None
    m = DOI_IN_TEXT.search(decoded)
    doi = DOI_TAIL.sub("", m.group(0)) if m else ""
    if not doi and is_url:
        doi = _doi_from_publisher(decoded)
    if doi:
        url = t if is_url and "doi.org/" not in t.lower() else ""
        return doi, url[:500]
    if is_url:
        return "", t[:500]
    raise ValueError("Not a DOI or a link.")


def _public(host: str) -> bool:
    """Only public addresses are opened (no localhost, no private network)."""
    try:
        infos = socket.getaddrinfo(host, None)
    except OSError:
        return False
    for info in infos:
        ip = ipaddress.ip_address(info[4][0])
        if not ip.is_global:
            return False
    return True


class _SafeRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        host = urllib.parse.urlparse(newurl).hostname or ""
        if not newurl.lower().startswith(("http://", "https://")) or not _public(host):
            raise NotFound
        return super().redirect_request(req, fp, code, msg, headers, newurl)


MAX_PAGE = 2 * 1024 * 1024


def _page(url: str) -> str:
    import chemtlab

    host = urllib.parse.urlparse(url).hostname or ""
    if not _public(host):
        raise NotFound
    opener = urllib.request.build_opener(_SafeRedirect)
    req = urllib.request.Request(  # noqa: S310 - http(s) only, public hosts only
        url, headers={"User-Agent": f"CheMTlab/{chemtlab.__version__}", "Accept": "text/html"}
    )
    with opener.open(req, timeout=10) as res:  # noqa: S310
        return res.read(MAX_PAGE).decode("utf-8", "replace")


def citation_tags(page: str) -> dict:
    """The citation_* (and Dublin Core) tags of a paper's web page."""
    tags: dict[str, list[str]] = {}
    for m in re.finditer(r"<meta\s[^>]*>", page, re.I):
        tag = m.group(0)
        name = re.search(r"(?:name|property)\s*=\s*[\"']([^\"']+)", tag, re.I)
        content = re.search(r"content\s*=\s*[\"']([^\"']*)", tag, re.I)
        if name and content:
            tags.setdefault(name.group(1).lower(), []).append(html.unescape(content.group(1)))
    return tags


def parse_page(tags: dict, url: str) -> dict:
    first = lambda *keys: next((tags[k][0] for k in keys if tags.get(k)), "")  # noqa: E731
    names = tags.get("citation_author") or tags.get("dc.creator") or []
    people = []
    for n in names:
        if "," in n:
            family, given = (x.strip() for x in n.split(",", 1))
        else:
            *given_parts, family = n.split() or [""]
            given = " ".join(given_parts)
        people.append({"family": family, "given": given})
    year = re.search(r"\d{4}", first("citation_publication_date", "citation_date", "dc.date"))
    doi = first("citation_doi", "dc.identifier", "prism.doi")
    m = DOI_IN_TEXT.search(doi)
    return {
        "doi": m.group(0) if m else "",
        "title": _text(first("citation_title", "dc.title", "og:title"))[:400],
        "authors": authors(people),
        "journal": _text(first("citation_journal_abbrev", "citation_journal_title"))[:200],
        "year": int(year.group(0)) if year else None,
        "url": url,
    }


def from_link(url: str) -> dict:
    """Reference data from a paper's page; its DOI, when the page gives one, goes to
    Crossref. Raises LookupDisabled / NotFound."""
    if not enabled():
        raise LookupDisabled
    key = f"paperlink:{url}"
    if (hit := cache.get(key)) is not None:
        return hit
    try:
        out = parse_page(citation_tags(_page(url)), url)
    except (NotFound, LookupDisabled):
        raise
    except Exception as e:  # noqa: BLE001 - unreachable page
        raise NotFound from e
    if out["doi"]:
        try:
            out = {**lookup(out["doi"]), "url": url}
        except Exception:  # noqa: BLE001 - Crossref down: keep what the page said
            log.info("Crossref lookup of %s failed", out["doi"], exc_info=True)
    if not out["title"]:
        raise NotFound
    cache.set(key, out, 60 * 60 * 24 * 7)
    return out


def fill(data: dict) -> dict:
    """The fields of a paper still empty, filled from its DOI or its link ({} when lookups
    are off or nothing is found)."""
    doi, url = data.get("doi") or "", data.get("url") or ""
    if not (doi or url) or not enabled():
        return {}
    found_doi = ""
    if not doi and url:
        try:
            found_doi = doi = split_reference(url)[0]
        except ValueError:
            pass
    if all(data.get(k) for k in ("title", "authors", "journal", "year")):
        return {}
    try:
        found = lookup(doi) if doi else from_link(url)
    except Exception:  # noqa: BLE001 - offline, unknown DOI…: the paper is kept as written
        return {}
    keep = {k: v for k, v in found.items() if v and not data.get(k)}
    if doi and not found_doi:
        keep.pop("doi", None)
    elif found_doi:
        keep["doi"] = found_doi
    if url:
        keep.pop("url", None)
    return keep
