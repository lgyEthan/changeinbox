"""Content-addressed, bounded PNG previews. Never follow a path supplied by a card."""

import base64
import hashlib
import re
from pathlib import Path

from .storage import read_json

MAX_IMAGE_BYTES = 2 * 1024 * 1024
MAX_PREVIEW_BYTES = 32 * 1024 * 1024


def read_png(directory, digest):
    if not isinstance(digest, str) or not re.fullmatch("[0-9a-f]{64}", digest):
        raise ValueError("invalid image SHA-256")
    folder = Path(directory) / "media"
    path = folder / (digest + ".png")
    if (Path(directory).is_symlink() or folder.is_symlink() or path.is_symlink()
            or not path.is_file() or path.stat().st_size > MAX_IMAGE_BYTES):
        raise ValueError("expected a regular local PNG up to 2 MiB")
    with path.open("rb") as handle:
        data = handle.read(MAX_IMAGE_BYTES + 1)
    if len(data) > MAX_IMAGE_BYTES or hashlib.sha256(data).hexdigest() != digest:
        raise ValueError("image digest mismatch")
    if (not data.startswith(b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR")
            or not data.endswith(b"\x00\x00\x00\x00IEND\xaeB\x60\x82")
            or any(not 0 < int.from_bytes(data[i:i+4], "big") <= 4096 for i in (16, 20))):
        raise ValueError("expected PNG dimensions from 1 to 4096 pixels")
    return data


def collect_media(directory, cards=None, *, encode=False):
    if cards is None:
        cards = read_json(directory / "changes.json", optional=True) or {}
    data, errors, total = {}, [], 0
    entries = cards.get("changes") if isinstance(cards, dict) else None
    if not isinstance(entries, list):
        if cards:
            errors.append({"code": "image-pair", "message": "expected a list of changes"})
        return data, errors
    for card in entries:
        widget = card.get("widget") if isinstance(card, dict) else None
        if not isinstance(widget, dict) or widget.get("type") != "image-pair":
            continue
        for side in ("before", "after"):
            try:
                digest = widget[side]["sha256"]
                if digest in data:
                    continue
                raw = read_png(directory, digest)
                total += len(raw)
                if total > MAX_PREVIEW_BYTES:
                    raise ValueError("review image budget exceeds 32 MiB")
                data[digest] = base64.b64encode(raw).decode("ascii") if encode else None
            except (OSError, KeyError, TypeError, ValueError) as exc:
                errors.append({"code": "image-pair", "message": f"{card.get('id')} {side}: {exc}"})
    return data, errors
