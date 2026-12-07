"""Create an isolated JavaScript checkout with a ready-to-import review."""

import argparse
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

PROJECT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT))

from change_review.evidence import capture
from change_review.handoff import prepare, validate_input
from change_review.hunks import snapshot
from change_review.storage import write_json


EXAMPLES = Path(__file__).resolve().parent


def write(root, name, content):
    target = root / name
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(content, encoding="utf-8")


def make_cards(current):
    by_path = {f["path"]: f["hunks"][0]["id"] for f in current["files"]}
    groups = ("Default timeout", "Duration strings")
    cards = []

    def add(title, kind, tier, reason, headline, steps, problem, risk, *,
            probe=None, example=None, compare=(), dependency=None):
        group = groups[len(cards) // 2]
        card = {
            "id": f"C-{len(cards) + 1:03d}", "title": title, "type": kind,
            "tier": tier, "tier_reason": reason, "numeric_impact": "confirmed" if probe else "none",
            "compat_path": "Numeric timeouts still use milliseconds." if probe else None,
            "story": group, "review_group": group,
            "hunks": [by_path[path] for path, _, _ in steps],
            "headline": dict(zip(("changed", "impact", "decision"), headline)),
            "problem": {
                "as_is": problem[0], "solution": problem[1],
                "basis": "measured" if example else "author_explanation",
                "trigger_example": dict(zip(("input", "old_result", "new_result"), example)) if example else None,
                "no_example_reason": None if example else "This edit only changes documentation.",
            },
            "walkthrough": [{"hunk": by_path[path], "role": role, "before": old}
                            for path, role, old in steps],
            "compare": [dict(zip(("item", "before", "after", "changes"), row)) for row in compare],
            "verified": [], "unverified": [],
            "risk": {"symptom": risk[0], "how_to_notice": risk[1],
                     "rollback": "easy", "rollback_note": risk[2]},
            "alternatives": [], "no_alternatives_record": True, "requires": [], "conflicts": [],
            "checks": [], "corrections": [], "glossary": [], "widget": None,
        }
        if probe:
            card["verified"].append({"claim": probe[1], "evidence": {
                "kind": "measurement", "ref": f"python .change-review/ai/{probe[0]}_probe.py",
                "before": None, "after": None}})
        if dependency:
            card["requires"].append(dependency[0])
            card["require_reasons"] = [{"id": dependency[0], "reason": dependency[1]}]
        cards.append(card)

    add("Raise the default timeout to 3 seconds", "behavior", "A",
        "Requests without an explicit timeout get a different value.",
        ("The client sets a 3-second limit when you omit the timeout.",
         "The default rises from 1000 to 3000 ms. A 500 ms override still wins.",
         "Should every caller without an override wait two seconds longer?"),
        [("src/client.mjs", "Set the fallback used when no timeout was supplied.", "The fallback was 1000 ms.")],
        ("The client selected a one-second timeout when no value was set.",
         "Give requests two more seconds unless the caller specifies a timeout."),
        ("Failures may surface later.", "Check elapsed time on a slow endpoint.", "Restore the 1000 ms default."),
        probe=("timeout", "The default changed from 1000 to 3000 ms. An explicit 500 ms was preserved."),
        example=("No options, then a 500 ms override", "1000 ms, 500 ms", "3000 ms, 500 ms"),
        compare=[("Omitted", "1000 ms", "3000 ms", "yes"), ("Override", "500 ms", "500 ms", "no")])
    add("Document the new default", "refactor", "C", "Only the README changes.",
        ("The README now states the default and names the override.",
         "Readers see 3000 ms. No executable code changes in this card.",
         "Does the README match the default you want to ship?"),
        [("README.md", "Tell callers when to set their own timeout.", "No default value was given.")],
        ("Readers had to look up the value in source.", "Show the default next to the override."),
        ("Docs may promise the wrong timeout.", "Compare with the client.", "Revert the README line."),
        dependency=("C-001", "The documented 3000 ms must match the client fallback."))
    add("Accept timeouts like “2s”", "feature", "B", "Only callers passing strings see a new result.",
        ("Callers can pass “2s” instead of 2000 milliseconds.",
         "“2s” now returns 2000. A typo like “oops” still falls back to the default.",
         "Should an invalid duration raise an error instead?"),
        [("src/duration.mjs", "Parse duration strings before the numeric check.", "Every string fell back to the default."),
         ("test/duration.test.mjs", "Check that “2s” means 2000 milliseconds.", "Only numeric input was tested.")],
        ("The parser ignored a timeout written as “2s”.", "Convert a positive duration with ms and keep numeric inputs unchanged."),
        ("A typo can silently change how long a request waits.", "Try “oops” and check for a null result.",
         "Remove the string branch and its test."),
        probe=("duration", "“2s” returned 2000 ms. Both parsers returned null for “oops”."),
        example=("parseTimeout with “2s”", "null", "2000"),
        compare=[("“2s”", "null", "2000", "yes"), ("500", "500", "500", "no"), ("“oops”", "null", "null", "no")])
    add("Show how to specify seconds", "refactor", "C", "Only the usage guide changes.",
        ("The guide adds “2s” beside the numeric example.",
         "The example promises that “2s” and 2000 mean the same thing.",
         "Should the guide cover invalid strings before we publish it?"),
        [("docs/timeouts.md", "Show equivalent string and numeric inputs.", "The guide showed milliseconds only.")],
        ("The guide did not mention strings.", "Show a two-second timeout in both forms."),
        ("Readers may use strings in an older client.", "Check the example against the parser.", "Remove the example."),
        dependency=("C-003", "The guide relies on the parser accepting seconds."))
    return {"schema_version": 2, "stories": [
        {"name": groups[0], "description": "Review what happens when no timeout is given. Check the README against the fallback."},
        {"name": groups[1], "description": "Follow a string from the parser to its test. Decide how the guide should describe invalid input."},
    ], "changes": cards}


def create_demo(root, prepare_only=False):
    root = root.resolve()
    if root.exists():
        raise ValueError("Choose a new directory for the demo.")
    for command in (("git",) if prepare_only else ("git", "node")):
        if not shutil.which(command):
            raise ValueError(f"{command} is required for the demo.")
    root.mkdir(parents=True)
    env = {**os.environ, "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1"}

    def git(*args):
        return subprocess.check_output(["git", *args], cwd=root, env=env, text=True).strip()

    git("init", "--quiet", "--initial-branch=main")
    git("config", "user.name", "ChangeInbox Demo")
    git("config", "user.email", "demo@example.invalid")
    git("config", "core.autocrlf", "false")
    shutil.copytree(EXAMPLES / "before", root, dirs_exist_ok=True)
    # Both Git revisions contain the unchanged dependency. Only client edits belong in the diff.
    shutil.copytree(EXAMPLES / "after" / "vendor", root / "vendor")
    git("add", ".")
    git("commit", "--quiet", "-m", "Baseline request settings")
    base = git("rev-parse", "HEAD")
    git("switch", "--quiet", "-c", "demo-review")
    shutil.copytree(EXAMPLES / "after", root, dirs_exist_ok=True)
    write(root, ".change-review/.gitignore", "*\n")
    directory = root / ".change-review"
    write_json(directory / "config.json", {"base_commit": base, "test_command": None,
                                          "presentation": {"label": "JavaScript demo"}})
    current = snapshot(root, base)
    result = prepare(directory, current)
    if not prepare_only:
        cards = make_cards(current)
        for index, name in ((0, "timeout"), (2, "duration")):
            probe = name + "_probe.py"
            shutil.copyfile(EXAMPLES / probe, directory / "ai" / probe)
            card = cards["changes"][index]
            observed = capture(root, directory, base, card, "verified", 1, True,
                               lambda _command: None, before=current)
            if observed["exit_code"] or not observed["input_unchanged"]:
                raise RuntimeError("Demo probe failed: " + observed["stderr"])
            card["verified"][0]["evidence"].update(json.loads(observed["stdout"]))
        response = directory / "ai/changes.json"
        write_json(response, cards)
        _, report = validate_input(response, current)
        if not report["ok"]:
            raise RuntimeError(str(report["errors"]))
        result["response"] = str(response)
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--prepare-only", action="store_true", help="omit the prepared author response")
    args = parser.parse_args()
    try:
        result = create_demo(args.directory, args.prepare_only)
    except ValueError as error:
        parser.error(str(error))
    print(json.dumps(result, ensure_ascii=False, indent=2))
