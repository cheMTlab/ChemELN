"""Deposit an experiment's RO-Crate on Zenodo (as a draft by default)."""

from __future__ import annotations

import json
import urllib.error
import urllib.request
from urllib.parse import urlparse

from django.conf import settings


class ZenodoError(RuntimeError):
    pass


def _req(
    method: str, url: str, token: str, body: bytes | None = None, ctype: str = "application/json"
) -> dict:
    if urlparse(url).scheme != "https":
        raise ZenodoError("Zenodo must be reached over HTTPS.")
    req = urllib.request.Request(  # noqa: S310 - https checked above
        url,
        data=body,
        method=method,
        headers={"Authorization": f"Bearer {token}", "Content-Type": ctype},
    )
    try:
        with urllib.request.urlopen(req, timeout=120) as r:  # noqa: S310
            raw = r.read()
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as e:
        raise ZenodoError(f"Zenodo said {e.code}: {e.read()[:300].decode(errors='replace')}") from e
    except (urllib.error.URLError, OSError) as e:
        raise ZenodoError(f"Cannot reach Zenodo ({e}).") from e


def deposit(
    experiment,
    crate: bytes,
    *,
    token: str,
    sandbox: bool = True,
    publish: bool = False,
    title: str = "",
    description: str = "",
    keywords=None,
) -> dict:
    base = settings.CHEMTLAB["ZENODO_SANDBOX_URL" if sandbox else "ZENODO_URL"].rstrip("/")
    owner = experiment.owner
    creator = {"name": f"{owner.last_name}, {owner.first_name}".strip(", ") or owner.email}
    if owner.orcid:
        creator["orcid"] = owner.orcid
    dep = _req("POST", f"{base}/api/deposit/depositions", token, b"{}")
    bucket = dep["links"]["bucket"]
    _req("PUT", f"{bucket}/{experiment.code}-rocrate.zip", token, crate, "application/octet-stream")
    meta = {
        "metadata": {
            "title": title or f"{experiment.code}: {experiment.title}",
            "upload_type": "dataset",
            "description": description or (experiment.aim or experiment.title),
            "creators": [creator],
            "keywords": list(keywords or experiment.tags or [])
            + ["chemistry", "RO-Crate", "CheMTlab"],
            "license": "cc-by-4.0",
            "notes": (
                f"Electronic lab notebook record {experiment.code}, "
                "exported by CheMTlab as an RO-Crate."
            ),
        }
    }
    _req("PUT", f"{base}/api/deposit/depositions/{dep['id']}", token, json.dumps(meta).encode())
    result = {
        "id": dep["id"],
        "url": dep["links"].get("html"),
        "state": "draft",
        "sandbox": sandbox,
    }
    if publish:
        pub = _req(
            "POST", f"{base}/api/deposit/depositions/{dep['id']}/actions/publish", token, b""
        )
        result.update(
            {
                "state": "published",
                "doi": pub.get("doi"),
                "url": pub.get("links", {}).get("html", result["url"]),
            }
        )
    return result
