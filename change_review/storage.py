"""Review files and their on-disk representation."""

import json
import math
import os
import stat
import tempfile
from datetime import datetime, timezone


class ReviewError(Exception):
    """A review operation failed with an explanation suitable for the CLI."""


def now():
    return datetime.now(timezone.utc).isoformat(timespec="microseconds")


def json_text(value, *, indent=2):
    # Git paths and patch lines can contain bytes outside UTF-8.
    value = json.dumps(value, ensure_ascii=False, indent=indent, allow_nan=False)
    return value.encode("utf-8", errors="backslashreplace").decode("utf-8")


def review_directory(root):
    directory = root / ".change-review"
    if directory.is_symlink():
        raise ReviewError(".change-review must be a directory inside the checkout")
    return directory


def parse_json(value):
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

    return json.loads(
        value, parse_constant=reject_constant,
        parse_float=finite_float, object_pairs_hook=unique_keys,
    )


def read_json(path, *, optional=False):
    try:
        if not stat.S_ISREG(path.lstat().st_mode):
            raise ReviewError(f"{path.name} must be a regular review file")
        return parse_json(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        if optional:
            return None
        raise ReviewError(f"{path.name} is missing") from None
    except (UnicodeError, ValueError, RecursionError) as error:
        raise ReviewError(f"{path.name}: {error}") from None


def write_json(path, value):
    write_text(path, json_text(value) + "\n")


def is_collection(directory):
    config = read_json(directory / "config.json", optional=True)
    return isinstance(config, dict) and config.get("review_collection") is True


def write_text(path, value):
    # A reader sees either the previous complete file or the new complete file.
    temp_path = None
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent, prefix=".review-", delete=False) as f:
            temp_path = f.name
            f.write(value.encode("utf-8", errors="backslashreplace"))
            f.flush()
            os.fsync(f.fileno())
        os.replace(temp_path, path)
        temp_path = None
    finally:
        if temp_path is not None:
            try:
                os.unlink(temp_path)
            except FileNotFoundError:
                pass
