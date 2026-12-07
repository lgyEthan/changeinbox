"""Create an isolated Python checkout with a ready-to-import review."""

import argparse
import hashlib
import importlib.util
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

PROJECT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(PROJECT))

from change_review.evidence import capture
from change_review.handoff import prepare, validate_input
from change_review.hunks import snapshot, hunk_index
from change_review.storage import write_json


HERE = Path(__file__).resolve().parent


def create_demo(root, prepare_only=False, locale="en"):
    root = root.resolve()
    if root.exists():
        raise ValueError("Choose a new directory for the demo.")
    if not shutil.which("git"):
        raise ValueError("Git is required for the demo.")
    if not prepare_only and importlib.util.find_spec("ase") is None:
        raise ValueError("Install ASE in this Python environment with python -m pip install ase==3.30.0")
    root.mkdir(parents=True)
    env = {**os.environ, "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1"}

    def git(*args):
        return subprocess.check_output(["git", *args], cwd=root, env=env, text=True).strip()

    git("init", "--quiet", "--initial-branch=main")
    git("config", "user.name", "ChangeInbox Demo")
    git("config", "user.email", "demo@example.invalid")
    git("config", "core.autocrlf", "false")
    shutil.copyfile(HERE / "surface.py", root / "surface.py")
    shutil.copyfile(HERE / "before/migration.py", root / "migration.py")
    (root / ".gitignore").write_text(".change-review/\n__pycache__/\nneb.log\npath.traj\n", encoding="utf-8")
    git("add", ".")
    git("commit", "--quiet", "-m", "Set up a CO binding path on supported CoTPP")
    base = git("rev-parse", "HEAD")
    git("switch", "--quiet", "-c", "demo-review")
    shutil.copyfile(HERE / "after/migration.py", root / "migration.py")
    directory = root / ".change-review"
    directory.mkdir()
    write_json(directory / "config.json", {"base_commit": base, "test_command": None,
                                          "presentation": {"locale": locale}})
    current = snapshot(root, base)
    result = prepare(directory, current)
    if not prepare_only:
        card = json.loads((HERE / f"card.{locale}.json").read_text(encoding="utf-8"))
        hunk, = hunk_index(current)
        card["hunks"] = [hunk]
        card["walkthrough"][0]["hunk"] = hunk
        cards = {"schema_version": 2, "changes": [card]}
        media = directory / "media"
        media.mkdir(exist_ok=True)
        for side in ("before", "after"):
            raw = (HERE / "media" / locale / f"{side}.png").read_bytes()
            digest = hashlib.sha256(raw).hexdigest()
            (media / f"{digest}.png").write_bytes(raw)
            card["widget"][side]["sha256"] = digest
        probes = directory / "ai/probes"
        probes.mkdir(exist_ok=True)
        shutil.copyfile(HERE / "probe.py", probes / "cotpp_co.py")
        observed = capture(root, directory, base, card, "verified", 1, False,
                           lambda _command: None, before=current)
        if observed["exit_code"] or not observed["input_unchanged"]:
            raise RuntimeError("Demo probe failed: " + observed["stderr"])
        readings = json.loads(observed["stdout"])
        card["verified"][0]["evidence"].update(readings)
        response = directory / "ai/changes.json"
        write_json(response, cards)
        _, report = validate_input(response, current, root=root)
        if not report["ok"]:
            raise RuntimeError(str(report["errors"]))
        result["response"] = str(response)
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--prepare-only", action="store_true", help="omit the prepared author response")
    parser.add_argument("--locale", choices=("en", "ko"), default="en")
    args = parser.parse_args()
    try:
        result = create_demo(args.directory, args.prepare_only, args.locale)
    except ValueError as error:
        parser.error(str(error))
    print(json.dumps(result, ensure_ascii=False, indent=2))
