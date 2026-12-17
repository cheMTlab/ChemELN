"""Attachment helpers (abspace eln/uploads.py): image signatures, thumbnails, file names."""

from __future__ import annotations

import io
import os
import unicodedata

_SIGNATURES = (
    (b"\x89PNG\r\n\x1a\n", "image/png"),
    (b"\xff\xd8\xff", "image/jpeg"),
    (b"GIF87a", "image/gif"),
    (b"GIF89a", "image/gif"),
)
MAX_THUMB_PIXELS = 16_000_000
_HIDDEN = {"​", "‌", "‍", "⁠", "﻿"}
_BIDI = {chr(c) for c in (*range(0x202A, 0x202F), *range(0x2066, 0x206A), 0x200E, 0x200F)}


def image_type(data: bytes) -> str | None:
    """PNG, JPEG, GIF or WebP by signature, else None."""
    for sig, mime in _SIGNATURES:
        if data.startswith(sig):
            return mime
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    return None


def thumbnail(data: bytes) -> tuple[bytes, str] | None:
    """WebP, long side 320 px, quality 80; None if it cannot be made (or over 16 MP)."""
    try:
        from PIL import Image

        with Image.open(io.BytesIO(data)) as im:
            if im.width * im.height > MAX_THUMB_PIXELS:
                return None
            im.thumbnail((320, 320))
            if im.mode not in ("RGB", "RGBA"):
                im = im.convert("RGBA")
            out = io.BytesIO()
            im.save(out, "WEBP", quality=80)
            return out.getvalue(), "image/webp"
    except Exception:  # noqa: BLE001 - a broken picture simply has no thumbnail
        return None


def clean_filename(name: str) -> str:
    """Base name only, NFC, hidden and bidi characters removed, ≤255 keeping the extension."""
    name = os.path.basename((name or "").replace("\\", "/"))
    name = unicodedata.normalize("NFC", name)
    name = "".join(ch for ch in name if ch not in _HIDDEN and ch not in _BIDI and ch >= " ")
    name = name.strip()
    if len(name) > 255:
        stem, ext = os.path.splitext(name)
        name = stem[: 255 - len(ext)] + ext
    return name
