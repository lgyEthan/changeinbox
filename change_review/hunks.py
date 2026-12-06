"""Read Git's raw-file and patch streams without decoding patch bytes."""

import base64
import hashlib
import re
from collections import Counter

from . import __version__
from .git import compare_worktree, read_blobs
from .storage import ReviewError, now


STATUS = {b"A": "added", b"M": "modified", b"D": "deleted", b"R": "renamed", b"T": "modified"}
HUNK_START = re.compile(rb"(?m)^@@ ")
BLOCK_START = re.compile(rb"(?m)^diff --git ")
RANGE = re.compile(rb"@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: (.*))?")
HUNK_ID = r"h-[0-9a-f]{8}(?:-(?:[2-9]|[1-9][0-9]+))?"
CHANGE_ID = r"C-[0-9]{3}"
SHA256 = r"[0-9a-f]{64}"


def text(data):
    return data.decode("utf-8", errors="surrogateescape")


def raw_files(raw):
    fields = iter(raw.split(b"\0"))
    for field in fields:
        old_mode, new_mode, old_oid, new_oid, status = field[1:].split()
        if not field.startswith(b":") or status[:1] not in STATUS:
            raise ReviewError(f"Unexpected Git file status {text(field)!r}")
        first = next(fields)
        renamed = status.startswith(b"R")
        yield {
            "path": text(next(fields) if renamed else first),
            "old_path": text(first) if renamed else None,
            "status": STATUS[status[:1]],
            "similarity": int(status[1:]) if renamed else None,
            "old_mode": text(old_mode),
            "new_mode": text(new_mode),
            "old_oid": text(old_oid),
            "new_oid": text(new_oid),
            "mode_change": (
                {"old": text(old_mode), "new": text(new_mode)}
                if old_mode != new_mode and b"000000" not in (old_mode, new_mode)
                else None
            ),
            "type_change": status == b"T",
        }


def patch_blocks(patch, pattern):
    starts = [match.start() for match in pattern.finditer(patch)]
    return [patch[start:end] for start, end in zip(starts, starts[1:] + [len(patch)])]


def text_hunk(patch):
    header, _, body = patch.partition(b"\n")
    match = RANGE.fullmatch(header)
    if not match:
        raise ReviewError(f"Unrecognised Git hunk header: {text(header)!r}")
    old_start, old_count, new_start, new_count, section = match.groups()
    old_start, new_start = int(old_start), int(new_start)
    old_count, new_count = int(old_count or b"1"), int(new_count or b"1")
    old_no, new_no = old_start, new_start
    lines = []
    for row in body.split(b"\n")[:-1]:
        kind = row[:1]
        if kind == b"\\" and lines:
            lines[-1]["no_newline"] = True
            continue
        if kind not in (b" ", b"-", b"+"):
            raise ReviewError(f"Unexpected hunk line: {text(row[:80])!r}")
        old_present, new_present = kind != b"+", kind != b"-"
        lines.append({
            "t": text(kind), "old_no": old_no if old_present else None,
            "new_no": new_no if new_present else None, "text": text(row[1:]),
        })
        old_no += old_present
        new_no += new_present
    if old_no - old_start != old_count or new_no - new_start != new_count:
        raise ReviewError(f"Hunk line counts do not match Git's header: {text(header)!r}")
    return ({
        "kind": "text", "old_start": old_start, "old_lines": old_count,
        "new_start": new_start, "new_lines": new_count,
        "section": text(section or b""), "lines": lines,
    }, body)


def row_bytes(row):
    return row["text"].encode("utf-8", errors="surrogateescape") + (b"" if row.get("no_newline") else b"\n")


def repeated_context(hunk, baseline):
    context = b"".join(row_bytes(row) for row in hunk["lines"] if row["t"] != "+")
    if not context.endswith(b"\n"):
        return False
    position = baseline.find(context)
    seen = False
    while position != -1:
        if position == 0 or baseline[position - 1:position] == b"\n":
            if seen:
                return True
            seen = True
        position = baseline.find(context, position + 1)
    return False


def file_hunks(file, blocks):
    binary = any(b"\nGIT binary patch\n" in block for block in blocks)
    file["binary"] = binary
    text_patches = [patch for block in blocks for patch in patch_blocks(block, HUNK_START)]
    if binary or not text_patches or file["status"] == "renamed" or file["mode_change"]:
        # Extended headers may be the entire Git change (mode, empty file,
        # binary, or a pure rename). They still need a review decision.
        metadata = "\0".join([
            file["status"], file["old_path"] or "", file["path"],
            file["old_mode"], file["new_mode"],
        ]).encode("utf-8", errors="surrogateescape")
        if binary:
            metadata += b"\0" + b"".join(
                block.partition(b"\nGIT binary patch\n")[2] for block in blocks
            )
        section = "Binary change" if binary else "Path or mode change"
        if not binary and not file["mode_change"]:
            section = {
                "added": "Empty file added", "deleted": "Empty file removed",
                "renamed": "File renamed",
            }.get(file["status"], section)
        yield ({
            "kind": "binary" if binary else "file", "old_start": 0, "old_lines": 0,
            "new_start": 0, "new_lines": 0, "section": section, "lines": [],
        }, metadata)
    for patch in text_patches:
        yield text_hunk(patch)


def parse_diff(stream, filename=None, *, root=None):
    if not stream:
        return []
    raw, delimiter, patch = stream.partition(b"\0\0")
    if not delimiter:
        raise ReviewError("Git did not separate file records and patch output")
    blocks = patch_blocks(patch, BLOCK_START)
    files = []
    selected = []
    base_oids = set()
    file_index = 0
    for file in raw_files(raw):
        count = 2 if file["type_change"] else 1
        current = blocks[file_index:file_index + count]
        if len(current) != count:
            raise ReviewError(f"Patch block missing for {file['path']!r}")
        file_index += count
        if filename is not None and filename not in (file["path"], file["old_path"]):
            continue
        file["patch_base64"] = base64.b64encode(b"".join(current)).decode("ascii")
        parts = list(file_hunks(file, current))
        if file["old_mode"] not in ("000000", "160000") and any(hunk["kind"] == "text" for hunk, _ in parts):
            base_oids.add(file["old_oid"])
        selected.append((file, parts))
    if file_index != len(blocks):
        raise ReviewError("Git returned patch blocks without file records")

    old_blobs = read_blobs(root, base_oids) if root is not None else {}
    collisions = Counter()
    number = 0
    for file, parts in selected:
        file["hunks"] = []
        repeats = Counter(body for _, body in parts)
        path = file["path"].encode("utf-8", errors="surrogateescape")
        baseline = old_blobs.get(file["old_oid"], b"")
        for hunk, body in parts:
            number += 1
            identity = path + body
            if repeats[body] > 1 or repeated_context(hunk, baseline):
                # Anchor an ambiguous patch before any decision can move to a
                # different occurrence of the same BASE context.
                identity += b"\0" + str(hunk["old_start"]).encode("ascii")
            key = "h-" + hashlib.sha256(identity).hexdigest()[:8]
            collisions[key] += 1
            hunk.update({
                "id": key if collisions[key] == 1 else f"{key}-{collisions[key]}",
                "no": number,
                "content_sha256": hashlib.sha256(body).hexdigest(),
            })
            file["hunks"].append(hunk)
        files.append(file)
    return files


def snapshot(root, base, filename=None):
    return {
        "tool_version": __version__, "snapshot_version": 1, "base_commit": base, "generated_at": now(),
        "files": parse_diff(compare_worktree(root, base, filename), filename, root=root),
    }


def hunk_index(snapshot_data):
    return {
        hunk["id"]: hunk
        for file in snapshot_data["files"]
        for hunk in file["hunks"]
    }
