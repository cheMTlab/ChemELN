#!/usr/bin/env python3
"""chemtlab-agent: watch an instrument's export folder and upload new files to CheMTlab.

Runs on the instrument PC (Windows, macOS, Linux) with plain Python 3.9+, no extra packages.

    python chemtlab-agent.py --server https://chemtlab.example.edu --token ct_xxx --folder D:\\NMR\\export

Name files with the notebook code (e.g. "AB-0042_1H.jdx") and they are attached to that
experiment automatically; everything else lands in the instrument inbox in CheMTlab.
Files are uploaded once they have stopped changing for --settle seconds. Uploaded files are
remembered in a small state file, so restarts do not upload twice (the server also de-duplicates
by SHA-256).
"""

from __future__ import annotations

import argparse
import hashlib
import json
import mimetypes
import os
import sys
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def upload(server: str, token: str, path: Path, timeout: int = 120) -> dict:
    boundary = uuid.uuid4().hex
    ctype = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
    head = (
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{path.name}\"\r\n"
        f"Content-Type: {ctype}\r\n\r\n"
    ).encode()
    body = head + path.read_bytes() + f"\r\n--{boundary}--\r\n".encode()
    req = urllib.request.Request(
        server.rstrip("/") + "/api/instruments/upload/",
        data=body,
        method="POST",
        headers={
            "Authorization": f"Instrument {token}",
            "Content-Type": f"multipart/form-data; boundary={boundary}",
            "User-Agent": "chemtlab-agent/1.0",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:  # noqa: S310 - admin-configured URL
        return json.loads(resp.read().decode())


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--server", required=True, help="CheMTlab URL, e.g. https://chemtlab.example.edu")
    p.add_argument("--token", default=os.environ.get("CHEMTLAB_TOKEN"), help="Instrument token (or CHEMTLAB_TOKEN)")
    p.add_argument("--folder", required=True, type=Path)
    p.add_argument("--pattern", default="*", help="Glob, e.g. *.jdx (default: all files)")
    p.add_argument("--interval", type=float, default=10, help="Seconds between scans")
    p.add_argument("--settle", type=float, default=5, help="Seconds a file must be unchanged")
    p.add_argument("--once", action="store_true", help="Scan once and exit")
    args = p.parse_args()
    if not args.token:
        p.error("--token or CHEMTLAB_TOKEN is required")

    state_file = args.folder / ".chemtlab-agent.json"
    done: dict[str, str] = json.loads(state_file.read_text()) if state_file.exists() else {}
    print(f"Watching {args.folder} -> {args.server}")
    while True:
        for path in sorted(args.folder.rglob(args.pattern)):
            if not path.is_file() or path.name.startswith(".") or path == state_file:
                continue
            st = path.stat()
            if time.time() - st.st_mtime < args.settle:
                continue  # still being written
            key = str(path.relative_to(args.folder))
            stamp = f"{st.st_size}:{int(st.st_mtime)}"
            if done.get(key, "").startswith(stamp):
                continue
            try:
                result = upload(args.server, args.token, path)
            except urllib.error.HTTPError as e:
                print(f"! {key}: HTTP {e.code} {e.read()[:200]!r}", file=sys.stderr)
                continue
            except OSError as e:
                print(f"! {key}: {e} (will retry)", file=sys.stderr)
                continue
            where = result.get("experiment_code") or "inbox"
            print(f"OK {key} -> {where}")
            done[key] = f"{stamp}:{sha256(path)}"
            state_file.write_text(json.dumps(done, indent=1))
        if args.once:
            return 0
        time.sleep(args.interval)


if __name__ == "__main__":
    raise SystemExit(main())
