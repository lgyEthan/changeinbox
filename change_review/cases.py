"""Build an isolated, review-bound commit and optionally publish its exact object."""

import ast
import os
import re
import subprocess
from time import monotonic
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit

from .evidence import index_evidence, with_current_claims
from .git import baseline, git, read_blobs
from .handoff import exclusions, _snapshot_parts
from .hunks import snapshot
from .release import annotations, make_tree, report_path, run_validation, select_entries, stamp
from .storage import ReviewError, is_collection, read_json, write_json
from .symbols import omitted_names, symbol_warnings
from .tracking import digest, owners
from .validation import approval_contracts, change_status, parse_decisions, validate_changes


def destination(root):
    raw = git(root, "remote", "get-url", "--push", "--all", "origin", allowed=(0, 2, 128))
    urls = os.fsdecode(raw).splitlines()
    if len(urls) != 1:
        return None, None
    url = urls[0]
    if re.search(r"[\x00-\x1f\x7f]", url) or url.startswith("-"):
        return None, None
    if os.path.isabs(url):
        label = str(Path(url).resolve())
    elif re.fullmatch(r"(?:[\w.-]+@)?[\w.-]+:[\w./-]+", url):
        label = url.split("@")[-1]
    else:
        try:
            parsed = urlsplit(url)
            if parsed.scheme not in ("ssh", "https", "file") or parsed.query or parsed.fragment:
                return None, None
            if parsed.scheme != "file" and not parsed.hostname:
                return None, None
            label = parsed.scheme + "://" + parsed.netloc.split("@")[-1] + parsed.path
        except ValueError:
            return None, None
    return label, digest(url)


def advisories(cards, rows, selected):
    graph = approval_contracts(list(cards.values()))
    warnings = []
    visited = set()
    pending = sorted(selected)
    reported = set()
    while pending:
        key = pending.pop(0)
        if key in visited:
            continue
        visited.add(key)
        card = cards[key]
        reasons = {r["id"]: r["reason"] for r in card.get("require_reasons", [])}
        for relation in ("requires", "peers", "conflicts"):
            for target in graph[key][relation]:
                if relation != "conflicts":
                    pending.append(target)
                    if target in selected or target in reported:
                        continue
                    reported.add(target)
                elif key not in selected or target not in selected or key > target:
                    continue
                reason = card.get("release_reason", "") if relation == "peers" else reasons.get(target, "")
                status = rows[target]
                warnings.append({"source": key, "kind": relation, "target": target,
                                 "title": cards[target]["title"], "reason": reason,
                                 "state": "stale" if status["stale"] else status["decision"]})
    return warnings


def import_warnings(path, source, missing_modules, rows):
    """Only flag direct imports with a concrete omitted file in this diff."""
    if not missing_modules:
        return []
    seen = set()
    result = []
    for node in ast.walk(ast.parse(source, filename=path)):
        if isinstance(node, ast.Import):
            imports = [(0, name.name) for name in node.names]
        elif isinstance(node, ast.ImportFrom):
            module = node.module or ""
            imports = [(node.level, module)] if module else []
            imports.extend((node.level, (module + "." if module else "") + name.name) for name in node.names)
        else:
            continue
        for level, name in imports:
            parents = path.split("/")[:-1]
            if level > len(parents):
                continue
            roots = ["/".join(parents[:len(parents) - level + 1])] if level else ["", "src", "/".join(parents)]
            for folder in roots:
                stem = (folder + "/" if folder else "") + name.replace(".", "/")
                for candidate in (stem + ".py", stem + "/__init__.py"):
                    for target in sorted(missing_modules.get(candidate, [])):
                        if (target, candidate) in seen:
                            continue
                        seen.add((target, candidate))
                        row = rows[target]
                        result.append({"kind": "import", "source": f"{path} L{node.lineno}", "target": target,
                                       "reason": candidate, "title": row["title"],
                                       "state": "stale" if row["stale"] else row["decision"]})
    return result


def existing_commit(root, ref, base, tree):
    oid = git(root, "rev-parse", "--verify", "--quiet", ref, allowed=(0, 1)).strip().decode()
    if not oid:
        return None
    if git(root, "show", "-s", "--format=%T %P", oid).strip().decode() != tree + " " + base:
        raise ReviewError("The isolated branch already contains different history. It will not be overwritten.")
    return oid


def read_plan_inputs(root, directory, base):
    data = annotations(directory)
    cards = {c["id"]: c for c in data["changes"]}
    stored = read_json(directory / "hunks.json")
    current = snapshot(root, base)
    if stored.get("base_commit") != base or stored.get("files") != current["files"]:
        raise ReviewError("Saved edits differ from the reviewed snapshot. Track edits and review the updated cases first.")
    report = validate_changes(data, current, collection=is_collection(directory))
    if report["errors"]:
        raise ReviewError("; ".join(x["message"] for x in report["errors"]))
    decisions = parse_decisions(read_json(directory / "decisions.json", optional=True), base)
    effective = with_current_claims(data, current, index_evidence(directory, base))
    status = change_status(effective, decisions, current)
    rows = {r["id"]: r for r in status["changes"]}
    owner = owners(data["changes"])
    untracked = _snapshot_parts(current).keys() - owner.keys() - exclusions(directory, current)
    if untracked:
        raise ReviewError("Track edits before committing. Unassigned changes: " + ", ".join(sorted(untracked)))
    if git(root, "ls-files", "-u", "-z"):
        raise ReviewError("Resolve Git merge conflicts before preparing a case")
    if git(root, "ls-tree", "-z", base, "--", ".change-review"):
        raise ReviewError("The comparison base already contains private review data")
    feedback = read_json(directory / "feedback.json", optional=True) or {}
    remote, remote_hash = destination(root)
    return {"cards": cards, "current": current, "rows": rows, "owners": owner,
            "feedback": feedback, "remote": remote,
            "fingerprint": digest([current["files"], data, decisions, feedback, remote_hash])}


def plan(root, directory, base, ids, *, stack=False):
    inputs = read_plan_inputs(root, directory, base)
    info = plan_tree(root, base, ids, inputs, inspect_branch=not stack)
    if stack:
        from .stacked import extend_plan

        def prefix(selected):
            return plan_tree(root, base, selected, inputs, inspect_branch=False)

        return extend_plan(root, base, info, inputs["cards"].values(), prefix)
    return info


def plan_tree(root, base, ids, inputs, *, inspect_branch):
    selected = set(ids)
    cards, rows, owner = inputs["cards"], inputs["rows"], inputs["owners"]
    current = inputs["current"]
    if not selected or selected - cards.keys() or len(ids) != len(selected):
        raise ReviewError("Choose distinct existing case IDs")
    selected_hunks = set()
    for key in sorted(selected):
        row = rows[key]
        if (row["decision"] != "approved" or row["stale"]
                or row["hunk_counts"]["approved"] != len(cards[key]["hunks"])):
            raise ReviewError(f"{key}: review and approve every current step first (pending or stale)")
        if row["numeric_impact_unverified"] and not row["numeric_override"]:
            raise ReviewError(f"{key}: numeric evidence or explicit approval override required")
        for hid in cards[key]["hunks"]:
            if owner[hid] - selected:
                raise ReviewError(f"{hid}: shared code also belongs to {', '.join(sorted(owner[hid]-selected))}. "
                                  "Include every owner or separate the code.")
            selected_hunks.add(hid)
    if not selected_hunks:
        raise ReviewError("Empty case")
    entries, _ = select_entries(root, base, None, current, selected_hunks)
    with TemporaryDirectory(prefix="patchhutch-case-") as scratch:
        tree = make_tree(root, Path(scratch), entries)
    flags = ["diff", "--no-ext-diff", "--no-textconv", "--no-color", "--no-relative", "--no-renames"]
    paths = [os.fsdecode(p) for p in git(root, *flags, "--name-only", "-z", base, tree, "--").split(b"\0") if p]
    if not paths:
        raise ReviewError("The selected cases make no change against BASE")
    patch = git(root, *flags, "--full-index", base, tree, "--").decode("utf-8", "replace")
    warnings = advisories(cards, rows, selected)
    omitted = []
    for file in current["files"]:
        if not any(h["id"] in selected_hunks for h in file["hunks"]):
            continue
        for h in file["hunks"]:
            if h["id"] in selected_hunks:
                continue
            omitted.append({"path": file["path"], "line": max(1, h["new_start"]),
                            "id": h["id"], "owners": sorted(owner[h["id"]])})
            if h["kind"] == "file":
                warnings.append({"kind": "metadata", "source": file["path"],
                                 "reason": ", ".join(sorted(owner[h["id"]])) or h["id"]})
    for note in inputs["feedback"].get("notes", []):
        if note.get("change_id") in selected and note.get("kind") == "revision" and not note.get("resolved_at"):
            warnings.append({"source": note["change_id"], "kind": "revision", "reason": note["text"]})
    python_files = [p for p in paths if p.endswith(".py") and p in entries and entries[p].mode.startswith(b"100")]
    missing_modules = {f["path"]: set().union(*(owner[h["id"]] for h in f["hunks"])) - selected
                       for f in current["files"] if f["path"].endswith(".py")
                       and f["status"] in ("added", "renamed") and f["path"] not in entries}
    missing_symbols = omitted_names(root, current["files"], entries, owner, selected) if python_files else {}
    blobs = read_blobs(root, {entries[p].oid.decode() for p in python_files})
    for path in python_files:
        try:
            source = blobs[entries[path].oid.decode()]
            compile(source, path, "exec", dont_inherit=True)
            warnings.extend(import_warnings(path, source, missing_modules, rows))
            warnings.extend(symbol_warnings(path, source, missing_symbols, rows))
        except (ValueError, SyntaxError, OverflowError, RecursionError) as error:
            warnings.append({"kind": "syntax", "source": path, "reason": str(error)})
    key = digest([base, sorted(selected), tree])
    branch = "patchhutch/" + sorted(selected)[0].lower() + "-" + key[:16]
    ref = "refs/heads/" + branch
    existing = existing_commit(root, ref, base, tree) if inspect_branch else None
    # Pin input, Git destination and the actual reviewed output, never a moving HEAD.
    token = digest([inputs["fingerprint"], key, warnings])
    return {"token": token, "base": base, "branch": branch, "tree": tree, "remote": inputs["remote"],
            "changes": sorted(selected), "files": paths, "hunks": sorted(selected_hunks),
            "warnings": warnings, "omitted": omitted, "python_files": python_files, "patch": patch,
            "existing": existing, "message": (git(root, "show", "-s", "--format=%B", existing).decode(
                "utf-8", "replace").strip() if existing else None)}


def test_selection(root, directory, base, args, command):
    # Do not hold review locks while user-supplied project code is running.
    info = plan(root, directory, base, args.change, stack=args.stack)
    if args.token != info["token"]:
        raise ReviewError("The reviewed selection changed. Start a fresh preview.")
    stages = info.get("stages") or [info]
    checks = []
    deadline = monotonic() + 600
    for step in stages:
        entries = baseline(root, step["tree"])
        if any(e.mode == b"160000" for e in entries.values()):
            raise ReviewError("A temporary tree cannot reproduce submodule contents. Test a checkout separately.")
        with TemporaryDirectory(prefix="patchhutch-check-") as tmp:
            check, = run_validation(root, entries, Path(tmp), command, project_only=True,
                                    timeout=max(0.01, deadline - monotonic()))
        checks.append({"tree": step["tree"], "changes": step["changes"], **check})
        if check["exit_code"]:
            break
    report = report_path(directory, "case-test-" + stamp() + ".json")
    result = {"tree": info["tree"], "base": base, "changes": info["changes"], **check}
    if "stages" in info:
        result.update(stages=checks, skipped=[step["changes"] for step in stages[len(checks):]],
                      output="\n\n".join(", ".join(step["changes"]) + "\n" + step["output"] for step in checks))
    write_json(report, result)
    check_current(root, directory, base, info)
    return {"ok": check["exit_code"] == 0, **result, "report": str(report),
            "error": f"Project test failed ({check['exit_code']}). See {report}" if check["exit_code"] else None}


def commit_message(value):
    message = value.strip()
    if not message or len(message) > 4000 or "\x00" in message:
        raise ReviewError("Enter a commit message of 1–4000 characters")
    return message


def run(root, directory, base, args):
    info = plan(root, directory, base, args.change, stack=args.stack)
    if args.command == "case-plan":
        return info
    if args.token != info["token"]:
        raise ReviewError("The reviewed scope or destination changed. Inspect a fresh preview.")
    if info["warnings"] and not args.accept_risk:
        raise ReviewError("Review the warnings first. Explicit acknowledgement required.")
    ref = "refs/heads/" + info["branch"]
    oid = info["existing"]
    if args.command == "case-commit":
        message = commit_message(args.message)
        stages = info.get("stages") or [info]
        prior_keys = {step["changes"][0] for step in stages[:-1]}
        messages = {}
        for value in args.step_message:
            key, _, subject = value.partition("=")
            if key not in prior_keys or key in messages:
                raise ReviewError("Specify at most one message per intermediate commit, using its first case ID")
            messages[key] = commit_message(subject)
        if oid and (info["message"] != message or any(
                step.get("message") != messages[step["changes"][0]]
                for step in stages[:-1] if step["changes"][0] in messages)):
            raise ReviewError("A commit already exists for this selection. Retry with its original message.")
        if not oid:
            oid = base
            for index, step in enumerate(stages):
                subject = message if index == len(stages) - 1 else messages.get(step["changes"][0], step["title"])
                oid = git(root, "commit-tree", step["tree"], "-p", oid, "-F", "-",
                          data=(subject + "\n").encode("utf-8")).strip().decode()
            check_current(root, directory, base, info)
            git(root, "update-ref", ref, oid, "0" * len(oid))
    else:
        if not info["remote"] or not oid or oid != args.commit:
            raise ReviewError("An exact local case commit and one supported origin push URL are required")
        check_current(root, directory, base, info)
        # Explicit object and destination. Neither push.default nor a configured
        # wildcard refspec may include other branches, tags or submodules.
        try:
            git(root, "-c", "remote.origin.mirror=false", "-c", "protocol.ext.allow=never",
                "-c", "push.followTags=false", "push", "--porcelain", "--no-follow-tags",
                "--recurse-submodules=no", "--", "origin", oid + ":" + ref,
                env={**os.environ, "GIT_TERMINAL_PROMPT": "0"}, timeout=90)
        except (ReviewError, subprocess.TimeoutExpired, OSError):
            raise ReviewError(f"Push not confirmed. Local commit {oid} remains on {info['branch']}. "
                              "Check origin, authentication, hooks or branch protection before retrying.") from None
    return {"ok": True, "branch": info["branch"], "commit": oid,
            "pushed": args.command == "case-push", "changes": info["changes"]}


def check_current(root, directory, base, info):
    if (read_json(directory / "config.json").get("base_commit") != base
            or plan(root, directory, base, info["changes"], stack="stages" in info)["token"] != info["token"]):
        raise ReviewError("Review changed during publication. Refresh and retry.")
