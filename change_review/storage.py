"""Review files and their on-disk representation."""

import json
import math
import os
import tempfile
from datetime import datetime, timezone


class ReviewError(Exception):
    """A review operation failed with an explanation suitable for the CLI."""


def now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def json_text(value, *, indent=2):
    # Git paths and patch lines can contain bytes outside UTF-8.
    value = json.dumps(value, ensure_ascii=False, indent=indent, allow_nan=False)
    return value.encode("utf-8", errors="backslashreplace").decode("utf-8")


def review_directory(root):
    directory = root / ".change-review"
    if directory.is_symlink():
        raise ReviewError(".change-review must be a directory inside the checkout")
    return directory


def read_json(path, *, optional=False):
    def reject_constant(token):
        raise ValueError(f"{token} is not a JSON value")

    def finite_float(token):
        value = float(token)
        if not math.isfinite(value):
            raise ValueError("number exceeds the supported finite range")
        return value

    def unique_keys(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise ValueError(f"duplicate key {key!r}")
            result[key] = value
        return result

    if path.is_symlink():
        raise ReviewError(f"{path.name} must be a regular review file")
    try:
        return json.loads(
            path.read_text(encoding="utf-8"),
            parse_constant=reject_constant,
            parse_float=finite_float,
            object_pairs_hook=unique_keys,
        )
    except FileNotFoundError:
        if optional:
            return None
        raise ReviewError(f"{path.name} is missing") from None
    except (UnicodeError, ValueError) as error:
        raise ReviewError(f"{path.name}: {error}") from None


def write_json(path, value):
    write_text(path, json_text(value) + "\n")


def write_text(path, value):
    # A reader sees either the previous complete file or the new complete file.
    with tempfile.NamedTemporaryFile(dir=path.parent, prefix=".review-", delete=False) as f:
        temp_path = f.name
    try:
        with open(temp_path, "wb") as f:
            f.write(value.encode("utf-8", errors="backslashreplace"))
            f.flush()
            os.fsync(f.fileno())
        os.replace(temp_path, path)
    finally:
        if os.path.exists(temp_path):
            os.unlink(temp_path)
