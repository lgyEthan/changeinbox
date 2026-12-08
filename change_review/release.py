"""Assemble an approved Git tree without checking out or updating an existing branch."""

import json
import os
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path
from tempfile import TemporaryDirectory

from .evidence import index_evidence, with_current_claims
from .git import Entry, baseline, commit, git
from .hunks import row_bytes, snapshot
from .safeguards import check_filters, check_submodules
from .storage import ReviewError, json_text, read_json, write_text
from .validation import change_status, describe_violation, parse_decisions, schema_errors, validate_changes


def annotations(directory):
    data = read_json(directory / "changes.json")
    if problems := schema_errors(data):
        raise ReviewError("changes.json: " + "; ".join(problems))
    return data


def records(root, directory, base):
    clean = git(root, "status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignore-submodules=none",
                "--", ".", ":(exclude).change-review")
    if clean:
        raise ReviewError("Working tree or index is dirty. Commit or remove uncommitted source changes before apply.")
    return commit(root, "HEAD"), annotations(directory), parse_decisions(read_json(directory / "decisions.json", optional=True), base)


def check_release(data, current, decisions, archive):
    result = validate_changes(data, current)
    if result["errors"]:
        raise ReviewError("; ".join(item["message"] for item in result["errors"]))
    effective = with_current_claims(data, current, archive)
    status = change_status(effective, decisions, current)
    problems = []
    for row in status["changes"]:
        identifier = row["id"]
        if row["decision"] not in {"approved", "rejected"}:
            problems.append(f"{identifier}: {row['decision']} (choose approved or rejected)")
        if row["stale"] and row["decision"] in {"approved", "rejected"}:
            label = "approval" if row["decision"] == "approved" else "rejection"
            causes = row.get("stale_causes") or []
            suffix = f" (dependency changed: {', '.join(causes)})" if causes else ""
            problems.append(f"{identifier}: stale {label}{suffix}")
        if row["decision"] == "approved":
            if row["hunk_counts"]["approved"] != row["hunk_counts"]["total"]:
                problems.append(f"{identifier}: unresolved step decisions")
            if row["numeric_impact_unverified"] and not row["numeric_override"]:
                problems.append(f"{identifier}: missing numeric measurement from an archived probe. An explicit override is needed to proceed.")
    for violation in status["violations"]:
        problems.append(describe_violation(violation))
    if problems:
        raise ReviewError("; ".join(problems))
    return status


def select_text(original, hunks, path):
    # Anchor each patch to the exact BASE line from the CLI. Comparing the
    # original bytes prevents a repeated run of equal lines elsewhere matching.
    lines = original.split(b"\n")
    for index in range(len(lines) - 1):
        lines[index] += b"\n"
    if not lines[-1]:
        lines.pop()
    offset = 0
    result = []
    for hunk in hunks:
        start = hunk["old_start"] - bool(hunk["old_lines"])
        end = start + hunk["old_lines"]
        old = [row_bytes(row) for row in hunk["lines"] if row["t"] != "+"]
        if start < offset or start < 0 or end > len(lines) or old != lines[start:end]:
            raise ReviewError(f"{hunk['id']} {path!r}: selected patch overlaps another patch or its BASE bytes do not match")
        result.extend(lines[offset:start])
        result.extend(row_bytes(row) for row in hunk["lines"] if row["t"] != "-")
        offset = end
    result.extend(lines[offset:])
    return b"".join(result)


def select_entries(root, base, head, current, approved):
    entries = baseline(root, base)
    check_submodules(root, entries, current["files"])
    paths = {name for f in current["files"] if any(h["id"] in approved for h in f["hunks"])
             for name in (f["path"], f["old_path"]) if name}
    check_filters(root, paths)
    check_filters(root, paths, base)
    expected = baseline(root, head) if head is not None else None
    reviewed = entries.copy()
    for file in current["files"]:
        path = file["path"]
        if file["old_path"]:
            reviewed.pop(file["old_path"], None)
        if file["new_mode"] == "000000":
            reviewed.pop(path, None)
        else:
            reviewed[path] = Entry(file["new_mode"].encode("ascii"), file["new_oid"].encode("ascii"))
    if expected is None:
        # A case commit uses the reviewed working bytes, independent of staging.
        expected = reviewed
    if reviewed != expected:
        differing_paths = sorted(path for path in reviewed.keys() | expected.keys()
                                 if reviewed.get(path) != expected.get(path))
        raise ReviewError(f"Reviewed worktree bytes or mode differ from committed HEAD at {differing_paths[0]!r}")

    proposals = {}
    for file in current["files"]:
        path = file["path"]
        prior = file["old_path"] or path
        old = entries.get(prior)
        new = expected.get(path)
        selection = [h for h in file["hunks"] if h["id"] in approved]
        if not selection:
            continue
        if len(selection) == len(file["hunks"]):
            if prior != path:
                proposals[prior] = None
            if head is None and new and new.mode != b"160000":
                source = root / path
                if source.parent.resolve() != source.parent:
                    raise ReviewError(f"Source directory changed at {path!r}")
                content = os.fsencode(os.readlink(source)) if source.is_symlink() else source.read_bytes()
                if git(root, "hash-object", "-w", "--stdin", data=content).strip() != new.oid:
                    raise ReviewError(f"Edited during case assembly: {path!r}. Refresh and retry.")
            proposals[path] = new if file["status"] != "deleted" else None
            continue
        if file["type_change"] or file["binary"] or not old or not new or old.mode == b"160000":
            ids = ", ".join(h["id"] for h in selection)
            raise ReviewError(f"{ids} {path!r}: this file-type transition must be accepted or rejected as a unit")
        metadata = any(h["kind"] == "file" for h in selection)
        working_path = path if metadata else prior
        patches = [h for h in selection if h["kind"] == "text"]
        raw = select_text(git(root, "cat-file", "blob", old.oid.decode()), patches, path)
        oid = git(root, "hash-object", "-w", "--stdin", data=raw).strip()
        if working_path != prior:
            proposals[prior] = None
        proposals[working_path] = Entry(new.mode if metadata else old.mode, oid)
    for path, entry in proposals.items():
        if entry is None:
            entries.pop(path, None)
        else:
            entries[path] = entry
    for path in entries:
        parts = path.split("/")
        if any("/".join(parts[:i]) in entries for i in range(1, len(parts))):
            involved = [h["id"] for f in current["files"]
                        if path == f["path"] or path.startswith(f["path"] + "/")
                        for h in f["hunks"] if h["id"] in approved]
            raise ReviewError(f"{', '.join(involved)} {path!r}: selected paths contain both a file and its directory")
    if any(p.split("/")[-1] == ".gitattributes" for p in paths):
        with TemporaryDirectory(prefix="patchhutch-attributes-") as tmp:
            check_filters(root, paths, make_tree(root, Path(tmp), entries))
    return entries, expected


def make_tree(root, scratch, entries):
    env = {**os.environ, "GIT_INDEX_FILE": str(scratch / "index")}
    git(root, "read-tree", "--empty", env=env)
    listing = b"".join(e.mode + b" " + e.oid + b"\t" + os.fsencode(path) + b"\0" for path, e in entries.items())
    if listing:
        git(root, "update-index", "-z", "--index-info", data=listing, env=env)
    return git(root, "write-tree", env=env).strip().decode()


def remote_note(root, base, current, scratch):
    try:
        url = os.fsdecode(git(root, "remote", "get-url", "origin", allowed=(0, 2, 128))).removesuffix("\n")
        if not url:
            return ["No origin configured. Remote comparison skipped."], []
        if not (":" in url or os.path.isabs(url)):
            url = str((root / url).resolve())
        env = {key: val for key, val in os.environ.items() if not key.startswith("GIT_")}
        env.update(GIT_TERMINAL_PROMPT="0", GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull)
        repository = scratch / "remote"
        git(scratch, "init", "--bare", "--quiet", "--object-format=" + ("sha256" if len(base) == 64 else "sha1"),
            str(repository), env=env)
        objects = (root / os.fsdecode(git(root, "rev-parse", "--git-path", "objects").rstrip(b"\n"))).resolve()
        env["GIT_ALTERNATE_OBJECT_DIRECTORIES"] = json.dumps(str(objects), ensure_ascii=False)
        git(repository, "-c", "protocol.ext.allow=never", "-c", "core.hooksPath=" + str(scratch / "no-hooks"),
            "fetch", "--no-tags", "--no-write-fetch-head", "--", url, "HEAD:refs/heads/remote-main", env=env, timeout=30)
        ahead = git(repository, "log", "--format=%h %s", base + "..refs/heads/remote-main", env=env)
        if not ahead:
            return ["Origin's default branch has no commits beyond BASE."], []
        remote_files = set(git(repository, "diff", "--no-renames", "--name-only", "-z", base,
                               "refs/heads/remote-main", env=env).split(b"\0"))
        paths = {os.fsencode(f[key]) for f in current["files"] for key in ("path", "old_path") if f[key]}
        return ["Commits on origin's default branch beyond BASE", *os.fsdecode(ahead).splitlines()], sorted(map(os.fsdecode, remote_files & paths))
    except (ReviewError, OSError, subprocess.TimeoutExpired):
        return ["Remote comparison failed. Candidate creation continued."], []


def run_validation(root, entries, scratch, test_args, *, project_only=False, timeout=600):
    work = scratch / "candidate"
    work.mkdir()
    # Use the candidate blobs directly. Git checkout filters and hooks are
    # irrelevant to the reviewed bytes and must not run during verification.
    symlinks = []
    for path, entry in entries.items():
        target = work / path
        target.parent.mkdir(parents=True, exist_ok=True)
        if entry.mode == b"160000":
            target.mkdir()
        elif entry.mode == b"120000":
            symlinks.append((target, os.fsdecode(git(root, "cat-file", "blob", entry.oid.decode()))))
        else:
            target.write_bytes(git(root, "cat-file", "blob", entry.oid.decode()))
            if entry.mode == b"100755":
                target.chmod(0o755)
    for target, link in symlinks:
        if not Path(link).is_absolute() and (target.parent / link).resolve().is_relative_to(work):
            target.symlink_to(link)
        else:
            raise ReviewError(f"Candidate check cannot materialize an external symlink: {target.relative_to(work)}")
    commands = []
    if not project_only and any(path.endswith(".py") and e.mode in (b"100644", b"100755") for path, e in entries.items()):
        commands.append([sys.executable, "-I", "-m", "compileall", "-q", "-e", str(work), "."])
    if test_args:
        commands.append(test_args)
    results = []
    env = None
    if project_only:
        env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_") and k not in
               ("PYTHONPATH", "OLDPWD", "PYTHONHOME", "INIT_CWD")}
        env["PWD"] = str(work)
    for args in commands:
        try:
            result = subprocess.run(args, cwd=work, env=env, stdin=subprocess.DEVNULL, capture_output=True,
                                    text=True, encoding="utf-8", errors="replace", timeout=timeout, check=False)
            code, output = result.returncode, result.stdout + result.stderr
        except (OSError, subprocess.TimeoutExpired) as exc:
            code, output = 1, str(exc)
        results.append({"command": args, "exit_code": code, "output": output})
        if code:
            break
    return results


def report_path(directory, name):
    reports = directory / "reports"
    if reports.is_symlink():
        raise ReviewError("reports must be inside .change-review")
    reports.mkdir(exist_ok=True)
    return reports / name


def stamp():
    return datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")


def apply(root, directory, base, parse_command):
    config = read_json(directory / "config.json")
    if not isinstance(config, dict) or config.get("base_commit") != base:
        raise ReviewError("config.json changed before apply")
    if config.get("review_collection") is True:
        raise ReviewError("A review collection can include overlapping changes and cannot produce a release branch.")
    head, data, decisions = records(root, directory, base)
    current = snapshot(root, base)
    status = check_release(data, current, decisions, index_evidence(directory, base))
    approved = {r["id"] for r in status["changes"] if r["decision"] == "approved"}
    rejected = {r["id"] for r in status["changes"] if r["decision"] == "rejected"}
    branch = "release-candidate-" + stamp()
    hunks = {h for c in data["changes"] if c["id"] in approved for h in c["hunks"]}
    test = config.get("test_command")
    if test is not None and (not isinstance(test, str) or not test.strip()):
        raise ReviewError("test_command must be a nonempty command or null")
    test_args = parse_command(test) if rejected and test else None
    with TemporaryDirectory(prefix="change-review-apply-") as temp:
        scratch = Path(temp)
        selected, expected = select_entries(root, base, head, current, hunks)
        tree = make_tree(root, scratch, selected)
        if not rejected and tree != make_tree(root, scratch, expected):
            raise ReviewError("All-approved tree differs from review HEAD (excluding review tooling)")
        notes, overlap = remote_note(root, base, current, scratch)
        checks = run_validation(root, selected, scratch, test_args) if rejected else []
        failed = any(r["exit_code"] for r in checks)
        path = report_path(directory, "apply-" + branch.removeprefix("release-candidate-") + ".md")
        lines = ["# PatchHutch Release candidate", "", f"- BASE `{base}`", f"- Review HEAD `{head}`", f"- Candidate tree `{tree}`",
                 "", "## Approve", *(f"- {c['id']} {c['title']}" for c in data["changes"] if c["id"] in approved),
                 "", "## Rejected changes and dependencies"]
        for c in data["changes"]:
            if c["id"] in rejected:
                users = [item["id"] for item in data["changes"] if c["id"] in item["requires"]]
                lines.append(f"- {c['id']} {c['title']} · Direct dependents: {', '.join(users) or 'None'}")
        lines.extend(["", "## Remote default branch", *(f"- {note}" for note in notes),
                      "- Overlapping paths " + (", ".join(repr(p) for p in overlap) or "None"), "", "## Checks run"])
        if not rejected:
            lines.extend(["- The candidate matches HEAD after excluding review metadata.", "", "## Checks skipped", "- Compileall and project tests. The all-approved case checks tree equality."])
        else:
            if not checks:
                lines.append("- No checks configured for this tree.")
            for result in checks:
                lines.append(f"- `{result['command'][0]}` {result['command'][1:]} · exit {result['exit_code']}")
                if result["output"]:
                    lines.extend("    " + line for line in result["output"].splitlines())
            lines.extend(["", "## Checks skipped"])
            if not any(step["command"][2:4] == ["-m", "compileall"] for step in checks):
                lines.append("- Python compilation was not applicable.")
            if not test:
                lines.append("- No project test command was configured.")
            elif failed and checks[-1]["command"][2:4] == ["-m", "compileall"]:
                lines.append("- An earlier check failed before the project test.")
        if failed:
            write_text(path, "\n".join(lines + ["", "Verification failed. A candidate branch was not created."]) + "\n")
            raise ReviewError(f"Candidate verification failed. See {path}")
        manual = [f"git switch {branch}", "git log --oneline HEAD",
                  f"git push origin {branch}"]
        if records(root, directory, base) != (head, data, decisions):
            raise ReviewError("Reviewed HEAD, changes or decisions changed during apply")
        if read_json(directory / "config.json") != config:
            raise ReviewError("Review configuration changed during apply")
        check_release(data, current, decisions, index_evidence(directory, base))
        sha = git(root, "commit-tree", tree, "--no-gpg-sign", "-p", base,
                  "-m", f"Approved PatchHutch changes ({len(approved)})").strip().decode()
        lines.extend(["", f"- Local candidate `{branch}` · `{sha}`", "", "## Manual commands", "",
                      "```sh", *manual, "```"])
        write_text(path, "\n".join(lines) + "\n")
        try:
            git(root, "-c", "core.hooksPath=" + str(scratch / "no-hooks"), "update-ref", "refs/heads/" + branch, sha, "0" * len(base))
        except ReviewError:
            path.unlink()
            raise
    return {"ok": True, "branch": branch, "commit": sha, "tree": tree, "report": str(path),
            "remote": notes, "overlap": overlap, "checks": checks, "manual": manual}


def export_revise(directory, base, current):
    data = annotations(directory)
    decisions = parse_decisions(read_json(directory / "decisions.json", optional=True), base)
    locations = {h["id"]: (f["path"], h["new_start"], h["old_start"]) for f in current["files"] for h in f["hunks"]}
    lines = ["# PatchHutch Request revision", ""]
    count = 0
    previous = None
    for change in data["changes"]:
        record = decisions.get(change["id"], {})
        steps = {hid: item["note"] for hid, item in (record.get("hunk_decisions") or {}).items()
                 if item["decision"] == "revise"}
        if record.get("decision") != "revise" and not steps:
            continue
        count += 1
        lines.extend([f"## {change['id']} · {change['title']}", "", "### Reviewer note", "", record.get("note", ""),
                      *(f"- {hid} · {note}" for hid, note in steps.items()), "", "### Change location"])
        for step in change["walkthrough"]:
            identifier = step["hunk"]
            if identifier not in locations and previous is None:
                stored = read_json(directory / "hunks.json", optional=True)
                previous = {}
                if isinstance(stored, dict) and stored.get("base_commit") == base:
                    try:
                        previous = {h["id"]: (f["path"], h["new_start"], h["old_start"])
                                    for f in stored["files"] for h in f["hunks"]}
                    except (KeyError, TypeError):
                        raise ReviewError("hunks.json contains invalid previous hunk locations") from None
            location = locations.get(identifier) or (previous or {}).get(identifier)
            label = f"{location[0]} · Working tree L{location[1]} / BASE L{location[2]}" if location else "Unknown location"
            lines.append(f"- {identifier} · {label}" + (" · Earlier snapshot" if identifier not in locations else ""))
        lines.extend(["", "### Current card", "", *(f"    {line}" for line in json_text(change).splitlines()), ""])
    path = report_path(directory, "revise-" + stamp() + ".md")
    write_text(path, "\n".join(lines) + "\n")
    return {"ok": True, "count": count, "report": str(path)}
