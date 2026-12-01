"""Capture a manually selected Python probe and the Git hunks it observed."""

import hashlib
import re
import shlex
import subprocess
import sys
import tempfile
import uuid
from pathlib import Path

from .hunks import CHANGE_ID, hunk_index, snapshot
from .storage import ReviewError, now, read_json, write_json


def probe_item(change, group, number):
    items = change[group]
    if not 1 <= number <= len(items):
        raise ReviewError(f"{change['id']}: {group} item {number} does not exist")
    item = items[number - 1]
    return item["evidence"]["ref"] if group == "verified" else item.get("cmd")


def read_probe(root, command):
    if not command or not isinstance(command, str) or re.search(r"[\x00-\x1f\x7f-\x9f\u2028\u2029]", command):
        raise ReviewError("A probe must be a single-line Python file command")
    try:
        args = shlex.split(command)
    except ValueError as exc:
        raise ReviewError(str(exc)) from exc
    if len(args) < 2 or not re.fullmatch(r"python(?:3(?:\.\d+)?)?(?:\.exe)?", args[0]):
        raise ReviewError("Use a Python file command in the form python path/to/probe.py [args]")
    path = root / args[1]
    if path.suffix != ".py" or path.resolve() != path or not path.is_file() or not path.is_relative_to(root):
        raise ReviewError("The probe must be a regular .py file in the checkout")
    return path, args[2:]


def bindings(change, current):
    hunks = hunk_index(current)
    return {identifier: hunks[identifier]["content_sha256"] for identifier in change["hunks"] if identifier in hunks}


def capture(root, directory, base, change, group, number, independent, confirm, before=None):
    root = root.resolve()
    command = probe_item(change, group, number)
    probe, args = read_probe(root, command)
    confirm(command)
    source = probe.read_bytes()
    before = before if before is not None else snapshot(root, base)
    bound = bindings(change, before)
    if len(bound) != len(change["hunks"]):
        raise ReviewError("Bind the selected change to the current hunks before running its probe")
    executed_at = now()
    try:
        proc = subprocess.run([sys.executable, "-B", str(probe), *args], cwd=root,
                              capture_output=True, stdin=subprocess.DEVNULL, timeout=600, check=False)
        stdout, stderr, code = proc.stdout, proc.stderr, proc.returncode
    except subprocess.TimeoutExpired as exc:
        stdout, stderr, code = exc.stdout or b"", exc.stderr or b"", 124
    try:
        unchanged = (probe.is_file() and probe.read_bytes() == source
                     and bound == bindings(change, snapshot(root, base)))
    except (ReviewError, OSError):
        unchanged = False
    evidence = directory / "evidence"
    owner = evidence / change["id"]
    if not re.fullmatch(CHANGE_ID, change["id"]) or evidence.is_symlink() or owner.is_symlink():
        raise ReviewError("Evidence must be stored in the checkout review directory")
    owner.mkdir(parents=True, exist_ok=True)
    identifier = executed_at.replace(":", "").replace("+", "Z") + "-" + uuid.uuid4().hex[:12]
    meta = {"id": identifier, "change": change["id"], "base_commit": base, "group": group, "item": number,
            "command": command, "probe_path": probe.relative_to(root).as_posix(),
            "executed_at": executed_at, "probe_sha256": hashlib.sha256(source).hexdigest(),
            "hunks": bound, "independent": independent, "input_unchanged": unchanged, "exit_code": code}
    with tempfile.TemporaryDirectory(prefix=".writing-", dir=owner) as temp:
        stage = Path(temp) / "run"
        stage.mkdir()
        for name, raw in (("stdout", stdout), ("stderr", stderr), ("probe.py", source)):
            (stage / name).write_bytes(raw)
        write_json(stage / "run.json", meta)
        stage.rename(owner / identifier)
    return {**meta, "stdout": stdout.decode("utf-8", errors="replace"), "stderr": stderr.decode("utf-8", errors="replace")}


def index_evidence(directory, base):
    evidence = directory / "evidence"
    if evidence.is_symlink():
        raise ReviewError("evidence must be inside .change-review")
    if not evidence.is_dir():
        return {}
    results = {}
    fields = ("stdout", "stderr", "probe.py")
    for owner in sorted(evidence.iterdir()):
        if not re.fullmatch(CHANGE_ID, owner.name) or owner.is_symlink() or not owner.is_dir():
            continue
        for run in sorted(owner.iterdir()):
            if run.name.startswith(".") or run.is_symlink() or not run.is_dir():
                continue
            meta = read_json(run / "run.json", optional=True)
            if not isinstance(meta, dict) or (meta.get("id"), meta.get("change"), meta.get("base_commit")) != (run.name, owner.name, base):
                continue
            if any((run / name).is_symlink() or not (run / name).is_file() for name in fields):
                continue
            source = (run / "probe.py").read_bytes()
            if hashlib.sha256(source).hexdigest() != meta.get("probe_sha256"):
                continue
            results.setdefault(owner.name, []).append({
                **meta, "stdout": (run / "stdout").read_bytes().decode("utf-8", errors="replace"),
                "stderr": (run / "stderr").read_bytes().decode("utf-8", errors="replace"),
                "source": source.decode("utf-8", errors="replace"),
            })
    return results


def current_claims(change, current, runs):
    """Older v2 non-probe citations retain their shape-only CLI validation."""
    matched = bindings(change, current)
    for index, item in enumerate(change["verified"], 1):
        ref = item["evidence"]["ref"]
        history = [run for run in runs if run.get("group") == "verified" and run.get("item") == index]
        if not history and not re.match(r"python(?:3(?:\.\d+)?)?\s+.*?\.py(?:\s|$)", ref):
            yield item
            continue
        applicable = [run for run in history if run.get("command") == ref and run.get("input_unchanged") is True
                      and len(matched) == len(change["hunks"]) and run.get("hunks") == matched]
        if applicable and applicable[-1].get("exit_code") == 0:
            yield item
