"""Command-line entry point for local review preparation."""

import argparse
import re
import shlex
import subprocess
import sys
from pathlib import Path

from . import __version__
from .git import commit, relative_file, top_level
from .handoff import import_cards, prepare, validate_input
from .hunks import hunk_index, snapshot
from .release import annotations, apply as apply_release, export_revise
from .evidence import capture, current_claims, index_evidence
from .storage import ReviewError, json_text, read_json, review_directory, write_json, write_text
from .validation import change_status, parse_decisions, schema_errors, validate_changes


def initialize(root, directory, base_name):
    base = commit(root, base_name)
    path = directory / "config.json"
    directory.mkdir(exist_ok=True)
    if path.exists() or path.is_symlink():
        previous = read_json(path)
        if not isinstance(previous, dict) or previous.get("base_commit") != base:
            raise ReviewError("Review already initialized with another base; config.json was preserved")
        return {"base_commit": base, "created": False}
    write_text(directory / ".gitignore", "*\n")
    write_json(path, {"base_commit": base, "test_command": None})
    return {"base_commit": base, "created": True}


def read_base(directory):
    config = read_json(directory / "config.json")
    base = config.get("base_commit") if isinstance(config, dict) else None
    if not isinstance(base, str) or not re.fullmatch(r"(?:[0-9a-f]{40}|[0-9a-f]{64})", base):
        raise ReviewError("config.json must contain the full base_commit hash")
    return base


def check_arguments(command):
    try:
        argv = shlex.split(command, posix=True)
    except ValueError as error:
        raise ReviewError(f"Invalid command quoting: {error}") from None
    if not argv or not argv[0]:
        raise ReviewError("A check must specify an executable")
    executable = Path(argv[0].replace("\\", "/")).name.lower()
    name = executable.removesuffix(".exe")
    module = argv[2].split(".", 1)[0] if len(argv) >= 3 and argv[1] == "-m" else ""
    if name.startswith(("python", "pypy")) and module in {"pip", "twine"}:
        raise ReviewError("Publishing commands are disabled")
    if executable.endswith((".bat", ".cmd")) or name in {
        "sh", "bash", "zsh", "fish", "cmd", "powershell", "pwsh",
        "twine", "pip", "pip3", "curl", "wget", "scp", "ssh",
    }:
        raise ReviewError("Use a direct check executable; shell wrappers and publishing commands are disabled")
    if name == "git" and (len(argv) < 2 or argv[1] not in {
        "diff", "status", "rev-parse", "ls-files", "ls-tree", "cat-file",
    }):
        raise ReviewError("Git checks must use a read-only inspection subcommand")
    if name == "git":
        diff = argv[1] == "diff"
        argv[1:1] = ["--no-pager", "--no-optional-locks", "-c", "core.fsmonitor=false"]
        if diff:
            argv[6:6] = ["--no-ext-diff", "--no-textconv"]
    return argv


def run_checks(root, changes):
    checks = [
        (change["id"], check) for change in changes for check in change["checks"]
    ]
    if not checks:
        return []
    commands = []
    for identifier, check in checks:
        commands.append(check_arguments(check["cmd"]))
        print(f"{identifier} {check['label']}: {check['cmd']}", file=sys.stderr)
    print("Run the listed commands in this checkout? [y/N] ", end="", file=sys.stderr, flush=True)
    if sys.stdin.readline().strip().lower() not in ("y", "yes"):
        raise ReviewError("Checks were not confirmed")
    results = []
    for (identifier, check), argv in zip(checks, commands):
        try:
            result = subprocess.run(
                argv, cwd=root, stdin=subprocess.DEVNULL, capture_output=True,
                text=True, encoding="utf-8", errors="replace", check=False,
            )
            code, stdout, stderr = result.returncode, result.stdout, result.stderr
        except OSError as error:
            code, stdout, stderr = 127, "", str(error)
        results.append({
            "change": identifier, "label": check["label"], "cmd": check["cmd"],
            "expected": check["expected"], "exit_code": code, "stdout": stdout, "stderr": stderr,
        })
    return results


def validate(root, directory, current, execute):
    data = read_json(directory / "changes.json")
    stored = read_json(directory / "hunks.json")
    report = validate_changes(data, current)
    expected_snapshot = {key: current[key] for key in ("tool_version", "base_commit", "files")}
    if not isinstance(stored, dict) or any(stored.get(key) != value for key, value in expected_snapshot.items()):
        report["errors"].insert(0, {
            "code": "hunks-snapshot-outdated",
            "message": "hunks.json differs from the worktree comparison; regenerate it with 'change_review hunks'",
        })
    report["checks"] = []
    report["checks_requested"] = execute
    if execute and not report["errors"]:
        report["checks"] = run_checks(root, data["changes"])
        for check in report["checks"]:
            if check["exit_code"]:
                report["errors"].append({
                    "code": "check-failed",
                    "message": f"{check['change']} {check['label']}: exit {check['exit_code']}",
                })
    report["ok"] = not report["errors"]
    return report


def status(directory, base, current):
    data = read_json(directory / "changes.json", optional=True)
    if data is None:
        data = {"schema_version": 2, "changes": []}
    errors = schema_errors(data)
    if errors:
        raise ReviewError("changes.json: " + "; ".join(errors))
    decisions = parse_decisions(read_json(directory / "decisions.json", optional=True), base)
    archives = index_evidence(directory, base)
    effective = {**data, "changes": [{**c, "verified": list(current_claims(c, current, archives.get(c["id"], [])))}
                                    for c in data["changes"]]}
    return change_status(effective, decisions, current)


def print_result(command, result):
    if command == "init":
        action = "Initialized" if result["created"] else "Already initialized"
        print(f"{action} .change-review at {result['base_commit']}")
    elif command == "hunks":
        print(f"{len(hunk_index(result))} hunks in {len(result['files'])} files")
        for file in result["files"]:
            print(f"{file['status']:8} {len(file['hunks']):4}  {file['path']}")
    elif command == "prepare":
        print(f"Prepared {result['count']} hunk(s) for an external AI")
        print(f"Request: {result['request']}")
    elif command in ("validate", "import"):
        if command == "import" and result["ok"]:
            print(f"Imported {result['count']} review card(s)")
        for level in ("errors", "warnings"):
            for issue in result[level]:
                print(f"{level[:-1].upper()} [{issue['code']}] {issue['message']}")
        for check in result["checks"]:
            print(f"{check['change']} {check['label']}: exit {check['exit_code']}")
            for output in (check["stdout"], check["stderr"]):
                if output:
                    print(output.rstrip("\n"))
        outcome = "passed" if result["ok"] else "failed"
        print(f"Validation {outcome} ({len(result['errors'])} errors, {len(result['warnings'])} warnings)")
    elif command in ("apply", "export-revise"):
        if command == "apply":
            print(f"Created {result['branch']} ({result['commit']})")
            for line in result["remote"]:
                print(line)
            if result["overlap"]:
                print("Overlapping paths: " + ", ".join(repr(item) for item in result["overlap"]))
            print("Manual commands:")
            print("\n".join(result["manual"]))
        else:
            print(f"Exported {result['count']} revision request(s)")
        print(f"Report: {result['report']}")
    elif command == "probe":
        if result["stdout"]:
            print(result["stdout"], end="")
        if result["stderr"]:
            print(result["stderr"], end="", file=sys.stderr)
        print(f"{result['change']}/{result['id']} · exit {result['exit_code']}")
    elif command == "evidence":
        print(json_text(result))
    else:
        print(f"{'CHANGE':<8} {'DECISION':<10} {'STALE':<6} TITLE")
        for row in result["changes"]:
            stale = "yes" if row["stale"] else "no"
            print(f"{row['id']:<8} {row['decision']:<10} {stale:<6} {row['title']}")
        print(" · ".join(f"{name} {count}" for name, count in result["counts"].items()))
        print(f"Unclassified hunks: {len(result['unclassified'])}")
        for violation in result["violations"]:
            print(f"{violation['change']} {violation['kind']} {violation['target']}")


def main(argv=None):
    parser = argparse.ArgumentParser(prog="python -m change_review")
    parser.add_argument("--version", action="version", version=__version__)
    commands = parser.add_subparsers(dest="command", required=True)
    init = commands.add_parser("init", help="initialize a review against a commit")
    init.add_argument("--base", required=True)
    hunks = commands.add_parser("hunks", help="compare BASE to working files")
    hunks.add_argument("--no-write", action="store_true", help="return a snapshot without storing it")
    hunks.add_argument("--file", help="compute one path without rewriting hunks.json")
    validation = commands.add_parser("validate", help="check explanations and hunk ownership")
    validation.add_argument("--input", type=Path, help="validate an external response without installing it")
    validation.add_argument("--run-checks", action="store_true", help="display and confirm check commands before running them")
    dashboard = commands.add_parser("status", help="show decisions and current stale hunks")
    release = commands.add_parser("apply", help="create a local release candidate from approved hunks")
    revisions = commands.add_parser("export-revise", help="export requested revisions as Markdown")
    probe = commands.add_parser("probe", help="run one authored Python probe and archive its raw result")
    probe.add_argument("id", metavar="C-ID")
    probe.add_argument("group", choices=("verified", "unverified"))
    probe.add_argument("item", type=int, help="1-based item number")
    probe.add_argument("--independent", action="store_true", help="attest that the probe uses an independent expectation")
    logs = commands.add_parser("evidence", help="read archived probe results")
    handoff = commands.add_parser("prepare", help="export local review input and instructions for an external AI")
    handoff.add_argument("--base", help="initialize with this ref, default HEAD on a fresh checkout")
    ingest = commands.add_parser("import", help="validate and install a returned changes.json")
    ingest.add_argument("input", type=Path)
    for command in (init, hunks, validation, dashboard, release, revisions, probe, logs, handoff, ingest):
        command.add_argument("--json", action="store_true", help="emit JSON")
    args = parser.parse_args(argv)
    try:
        root = top_level(Path.cwd())
        directory = review_directory(root)
        if args.command == "init":
            result = initialize(root, directory, args.base)
        elif args.command == "prepare":
            if args.base is not None or not (directory / "config.json").exists():
                initialize(root, directory, args.base or "HEAD")
            result = prepare(directory, snapshot(root, read_base(directory)))
        elif args.command == "evidence":
            result = {"runs": index_evidence(directory, read_base(directory))}
        elif args.command == "probe":
            base = read_base(directory)
            change = next((c for c in annotations(directory)["changes"] if c["id"] == args.id), None)
            if change is None:
                raise ReviewError("Unknown change " + args.id)

            def confirm(command):
                print(f"Run {command!r} in {root}? [y/N] ", end="", file=sys.stderr, flush=True)
                if sys.stdin.readline().strip().lower() not in ("y", "yes"):
                    raise ReviewError("Probe was not confirmed")

            result = capture(root, directory, base, change, args.group, args.item, args.independent, confirm)
            result["ok"] = result["exit_code"] == 0 and result["input_unchanged"]
        elif args.command == "apply":
            result = apply_release(root, directory, read_base(directory), check_arguments)
        else:
            base = read_base(directory)
            filename = relative_file(root, args.file) if args.command == "hunks" and args.file else None
            current = snapshot(root, base, filename)
            if args.command == "hunks":
                if filename is None and not args.no_write:
                    write_json(directory / "hunks.json", current)
                result = current
            elif args.command == "validate":
                if args.input and args.run_checks:
                    raise ReviewError("--input validates an AI response without running commands")
                result = validate_input(args.input, current)[1] if args.input else validate(root, directory, current, args.run_checks)
            elif args.command == "import":
                result = import_cards(directory, args.input, current)
            elif args.command == "export-revise":
                result = export_revise(directory, base, current)
            else:
                result = status(directory, base, current)
        if args.json:
            print(json_text(result))
        else:
            print_result(args.command, result)
        return 0 if result.get("ok", True) else 1
    except (ReviewError, OSError) as error:
        if args.json:
            print(json_text({"ok": False, "error": str(error)}))
        else:
            print(f"Error: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
