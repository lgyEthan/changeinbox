"""Capture a manually selected Python probe and the Git hunks it observed."""

import hashlib
import re
import shlex
import subprocess
import sys
import tempfile
import uuid
from pathlib import Path, PureWindowsPath

from .hunks import CHANGE_ID, hunk_index, snapshot
from .storage import ReviewError, now, parse_json, read_json, write_json


def probe_item(change, group, number):
    items = change[group]
    if not 1 <= number <= len(items):
        raise ReviewError(f"{change['id']}: {group} item {number} does not exist")
    item = items[number - 1]
    return item["evidence"]["ref"] if group == "verified" else item.get("cmd")


def probe_arguments(command):
    if not command or not isinstance(command, str) or re.search(r"[\x00-\x1f\x7f-\x9f\u2028\u2029]", command):
        raise ReviewError("A probe must be a single-line Python file command")
    try:
        args = shlex.split(command)
    except ValueError as exc:
        raise ReviewError(str(exc)) from exc
    if len(args) < 2 or not re.fullmatch(r"python(?:3(?:\.\d+)?)?(?:\.exe)?", args[0]):
        raise ReviewError("Use a Python file command in the form python path/to/probe.py [args]")
    if args[1] == "-B":
        args = [args[0], *args[2:]]
    if len(args) < 2 or Path(args[1]).suffix != ".py":
        raise ReviewError("The probe must use a .py file")
    return args


def read_probe(root, command):
    args = probe_arguments(command)
    script = Path(args[1])
    if script.is_absolute() or PureWindowsPath(args[1]).drive:
        raise ReviewError("Use a checkout-relative probe path so the command works in another checkout")
    path = root / script
    if not path.is_relative_to(root) or not path.is_file() or path.resolve() != path:
        raise ReviewError("The probe must be a regular .py file in the checkout")
    return path, args[2:]


def bindings(change, current):
    hunks = hunk_index(current)
    return {identifier: hunks[identifier]["content_sha256"] for identifier in change["hunks"] if identifier in hunks}


def evidence_owner(directory, identifier):
    evidence = directory / "evidence"
    owner = evidence / identifier
    if (not re.fullmatch(CHANGE_ID, identifier)
            or any(path.is_symlink() or (path.exists() and not path.is_dir())
                   for path in (directory, evidence, owner))):
        raise ReviewError("Evidence must be stored in the checkout review directory")
    return owner


def probe_revision(path):
    info = path.stat()
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns


def capture(root, directory, base, change, group, number, independent, confirm, before=None):
    root = root.resolve()
    command = probe_item(change, group, number)
    probe, args = read_probe(root, command)
    revision = probe_revision(probe)
    source = probe.read_bytes()
    evidence_owner(directory, change["id"])
    confirm(command)
    before = before if before is not None else snapshot(root, base)
    bound = bindings(change, before)
    if len(bound) != len(change["hunks"]):
        raise ReviewError("Bind the selected change to the current hunks before running its probe")
    if read_probe(root, command)[0] != probe or probe_revision(probe) != revision or probe.read_bytes() != source:
        raise ReviewError("The probe changed before execution. Confirm the current script and rerun it.")
    executed_at = now()
    try:
        proc = subprocess.run([sys.executable, "-B", str(probe), *args], cwd=root,
                              capture_output=True, stdin=subprocess.DEVNULL, timeout=600, check=False)
        stdout, stderr, code = proc.stdout, proc.stderr, proc.returncode
    except subprocess.TimeoutExpired as exc:
        stdout, stderr, code = exc.stdout or b"", exc.stderr or b"", 124
    try:
        unchanged = (bound == bindings(change, snapshot(root, base))
                     and read_probe(root, command)[0] == probe and probe_revision(probe) == revision
                     and probe.read_bytes() == source)
    except (ReviewError, OSError):
        unchanged = False
    owner = evidence_owner(directory, change["id"])
    owner.mkdir(parents=True, exist_ok=True)
    identifier = executed_at.replace(":", "").replace("+", "Z") + "-" + uuid.uuid4().hex[:12]
    meta = {"id": identifier, "change": change["id"], "base_commit": base, "group": group, "item": number,
            "command": command, "probe_path": probe.relative_to(root).as_posix(),
            "executed_at": executed_at, "probe_sha256": hashlib.sha256(source).hexdigest(),
            "stdout_sha256": hashlib.sha256(stdout).hexdigest(), "stderr_sha256": hashlib.sha256(stderr).hexdigest(),
            "hunks": bound, "independent": independent, "input_unchanged": unchanged, "exit_code": code}
    with tempfile.TemporaryDirectory(prefix=".writing-", dir=owner) as temp:
        stage = Path(temp) / "run"
        stage.mkdir()
        for name, raw in (("stdout", stdout), ("stderr", stderr), ("probe.py", source)):
            (stage / name).write_bytes(raw)
        write_json(stage / "run.json", meta)
        stage.rename(owner / identifier)
    return {**meta, "stdout": stdout.decode("utf-8", errors="replace"), "stderr": stderr.decode("utf-8", errors="replace")}


def read_archive_bytes(path):
    if path.is_symlink() or not path.is_file():
        return None
    try:
        return path.read_bytes()
    except FileNotFoundError:
        return None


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
            if not isinstance(meta.get("executed_at"), str):
                continue
            raw_outputs = [read_archive_bytes(run / name) for name in fields]
            stdout, stderr, source = (raw or b"" for raw in raw_outputs)
            archive_valid = (all(raw is not None for raw in raw_outputs)
                             and hashlib.sha256(source).hexdigest() == meta.get("probe_sha256"))
            for field, raw in (("stdout_sha256", stdout), ("stderr_sha256", stderr)):
                if field in meta and meta[field] != hashlib.sha256(raw).hexdigest():
                    archive_valid = False
            stdout_text = stdout.decode("utf-8", errors="replace")
            results.setdefault(owner.name, []).append({
                **meta, "input_unchanged": meta.get("input_unchanged") is True and archive_valid,
                "archive_valid": archive_valid,
                "stdout": stdout_text, "stderr": stderr.decode("utf-8", errors="replace"),
                "stdout_utf8": stdout_text.encode("utf-8") == stdout,
                "source": source.decode("utf-8", errors="replace"),
            })
    # Legacy run directories used second-level timestamps plus a random suffix.
    # Use archive write time to break ties between those runs.
    for owner, runs in results.items():
        runs.sort(key=lambda run: (run["executed_at"], (evidence / owner / run["id"] / "run.json").stat().st_mtime_ns))
    return results


def equal_json(left, right):
    if isinstance(left, bool) != isinstance(right, bool):
        return False
    if isinstance(left, dict) and isinstance(right, dict):
        return left.keys() == right.keys() and all(equal_json(value, right[key]) for key, value in left.items())
    if isinstance(left, list) and isinstance(right, list):
        return len(left) == len(right) and all(equal_json(a, b) for a, b in zip(left, right))
    return left == right


def measurement_matches(evidence, run):
    try:
        outputs = parse_json(run["stdout"]) if run.get("stdout_utf8", True) else None
        sides = ("before", "after")
        return isinstance(outputs, dict) and all(key in outputs and equal_json(outputs[key], evidence[key])
                                                for key in sides)
    except (ValueError, RecursionError):
        return False


def current_claims(change, current, runs):
    """Project claims with current proof for the review's evidence gates."""
    matched = bindings(change, current)
    for index, item in enumerate(change["verified"], 1):
        evidence = item["evidence"]
        ref = evidence["ref"]
        history = [run for run in runs if run.get("group") == "verified"
                   and type(run.get("item")) is int and run["item"] == index]
        applicable = [run for run in history if run.get("command") == ref
                      and len(matched) == len(change["hunks"]) and run.get("hunks") == matched]
        run = applicable[-1] if applicable else {}
        if (run.get("input_unchanged") is True and type(run.get("exit_code")) is int and run["exit_code"] == 0
                and (evidence["kind"] != "measurement" or measurement_matches(evidence, run))):
            yield item


def with_current_claims(data, current, archives):
    return {**data, "changes": [
        {**change, "verified": list(current_claims(change, current, archives.get(change["id"], [])))}
        for change in data["changes"]
    ]}
