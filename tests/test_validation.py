import copy
import json
import shlex
import sys

import pytest

from change_review.hunks import hunk_index
from change_review.storage import write_json
from change_review.validation import validate_changes, valid_expression


def change(identifier, hunks):
    return {
        "id": identifier, "title": "Choose a retry policy", "type": "behavior",
        "numeric_impact": "none", "compat_path": None, "hunks": hunks,
        "tier": "A", "tier_reason": "The default retry limit changes.", "story": "Requests",
        "headline": {"changed": "Keep retry overrides in one settings object.", "impact": "Requests use a new retry limit.", "decision": "Adopt the new retry limit?"},
        "problem": {"as_is": "Dropped requests.", "trigger_example": None, "no_example_reason": "No failing request recorded.",
                    "solution": "Set retries once.", "basis": "author_explanation"},
        "walkthrough": [{"hunk": h, "role": "Read the retry setting.", "before": "Used a direct call."} for h in hunks],
        "compare": [{"item": "Input type", "before": "integer", "after": "integer", "changes": "no"}],
        "verified": [{"claim": "Retry budget matches.", "evidence": {"kind": "test", "ref": "test_retry_budget", "before": 0, "after": 0}}],
        "unverified": [{"claim": "The caller override wins.", "how_to_verify": "Compare retry counts.", "cmd": "python check.py"}],
        "alternatives": [], "no_alternatives_record": True,
        "risk": {"symptom": "Missing retries.", "how_to_notice": "Count attempts.", "rollback": "easy", "rollback_note": "One caller."}, "glossary": [],
        "requires": [], "conflicts": [], "checks": [], "corrections": [], "widget": None,
    }


@pytest.fixture
def described(repo):
    for name in ("a.py", "b.py"):
        repo.put(name, b"before\n")
    base = repo.commit()
    assert repo.cli("init", "--base", base).returncode == 0
    for name in ("a.py", "b.py"):
        repo.put(name, b"after\n")
    found = repo.cli("hunks", "--json")
    assert found.returncode == 0, found.stdout or found.stderr
    data = json.loads(found.stdout)
    first, second = hunk_index(data)
    annotations = {"schema_version": 2, "changes": [change("C-001", [first]), change("C-002", [second])]}
    write_json(repo.review / "changes.json", annotations)
    return base, data, annotations


@pytest.mark.parametrize("case,expected", [
    ("shape", "schema"), ("title", "schema"), ("legacy-summary", "schema"),
    ("missing-evidence", "schema"), ("empty-evidence", "schema"),
    ("command-ref", "schema"), ("test-ref", "schema"),
    ("unknown-hunk", "unknown-hunk"), ("unclassified", "unclassified-hunk"),
    ("duplicate-hunk", "duplicate-hunk"), ("duplicate-change", "duplicate-change"),
    ("alternatives", "alternatives-record"), ("unknown-requires", "unknown-dependency"),
    ("unknown-conflicts", "unknown-dependency"), ("cycle", "dependency-cycle"),
    ("verify-method", "schema"), ("embedded-code", "schema"),
    ("multiline-check", "schema"), ("unlabelled-widget", "schema"),
    ("measured-widget-source", "widget-data"),
])
def test_invalid_author_records(described, case, expected):
    _, current, clean = described
    assert validate_changes(clean, current) == {"errors": [], "warnings": []}
    data = copy.deepcopy(clean)
    first, second = data["changes"]
    evidence = first["verified"][0]
    if case == "shape":
        data["schema_version"] = 1
    elif case == "title":
        first["title"] = "é" * 61
    elif case == "legacy-summary":
        first["summary"] = "v1 field"
    elif case == "missing-evidence":
        evidence.pop("evidence")
    elif case == "empty-evidence":
        evidence["evidence"] = {}
    elif case in ("command-ref", "test-ref"):
        evidence["evidence"] = {"kind": case.split("-")[0], "ref": " "}
    elif case == "unknown-hunk":
        first["hunks"][0] = "h-00000000"
    elif case == "unclassified":
        data["changes"].pop()
    elif case == "duplicate-hunk":
        second["hunks"].append(first["hunks"][0])
    elif case == "duplicate-change":
        second["id"] = first["id"]
    elif case == "alternatives":
        first["no_alternatives_record"] = False
    elif case in ("unknown-requires", "unknown-conflicts"):
        first[case.split("-")[1]].append("C-999")
    elif case == "cycle":
        first["requires"], second["requires"] = [second["id"]], [first["id"]]
    elif case == "verify-method":
        first["unverified"][0].pop("how_to_verify")
    elif case == "embedded-code":
        first["line"] = 7
    elif case == "multiline-check":
        first["checks"] = [{"label": "command", "cmd": "a\nb", "expected": "result"}]
    elif case == "unlabelled-widget":
        first["widget"] = {"type": "custom-html", "html": "<p>example</p>"}
    elif case == "measured-widget-source":
        first["widget"] = {"type": "before-after-toggle", "data_kind": "measured", "before": "4", "after": "2"}
    assert expected in {issue["code"] for issue in validate_changes(data, current)["errors"]}


def test_warnings_allow_validation_and_measurement_accepts_zero(repo, described):
    _, current, data = described
    record = data["changes"][0]
    record["numeric_impact"] = "possible"
    record["title"] = "Improve retries"
    write_json(repo.review / "changes.json", data)
    result = repo.cli("validate", "--json")
    assert result.returncode == 0
    assert {warning["code"] for warning in json.loads(result.stdout)["warnings"]} == {
        "numeric-impact-unverified", "evaluative-wording",
    }
    measurable = {"kind": "measurement", "ref": "compare.py run 1", "before": 0, "after": 0}
    record["verified"].append({"claim": "Output is equal in this fixture.", "evidence": measurable})
    assert [w["code"] for w in validate_changes(data, current)["warnings"]] == ["evaluative-wording"]
    record["title"] = "Improve to 0 errors"
    assert validate_changes(data, current) == {"errors": [], "warnings": []}
    measurable["after"] = ""
    assert {w["code"] for w in validate_changes(data, current)["warnings"]} == {"numeric-impact-unverified", "evaluative-wording"}


def test_checks_are_opt_in_and_confirmed(repo, described):
    _, _, data = described
    repo.put(".change-review/check_fixture.py", b'print("fixture result")\n')
    data["changes"][0]["checks"] = [{
        "label": "Fixture output", "cmd": f"{shlex.quote(sys.executable)} .change-review/check_fixture.py",
        "expected": "fixture result",
    }]
    write_json(repo.review / "changes.json", data)
    base = repo.cli("validate", "--json")
    assert json.loads(base.stdout)["checks"] == []
    declined = repo.cli("validate", "--run-checks", "--json", user_input="no\n")
    assert declined.returncode != 0 and "not confirmed" in json.loads(declined.stdout)["error"]
    assert "check_fixture.py" in declined.stderr
    confirmed = repo.cli("validate", "--run-checks", "--json", user_input="yes\n")
    assert confirmed.returncode == 0, confirmed.stdout or confirmed.stderr
    assert json.loads(confirmed.stdout)["checks"][0]["stdout"] == "fixture result\n"
    data["changes"][0]["checks"][0]["cmd"] = f"{shlex.quote(sys.executable)} .change-review/missing.py"
    write_json(repo.review / "changes.json", data)
    failed = repo.cli("validate", "--run-checks", "--json", user_input="y\n")
    assert failed.returncode != 0 and json.loads(failed.stdout)["errors"][0]["code"] == "check-failed"


def test_dependency_reason_belongs_to_a_declared_prerequisite(described):
    _, current, data = described
    first = data["changes"][0]
    reason = {"id": "C-002", "reason": "The caller uses the exported retry settings."}
    first["requires"] = ["C-002"]
    first["require_reasons"] = [reason]
    assert not validate_changes(data, current)["errors"]
    first["require_reasons"].append({**reason, "reason": "Duplicate explanation."})
    assert {issue["code"] for issue in validate_changes(data, current)["errors"]} == {"dependency-reason"}
    first["requires"] = []
    first["require_reasons"] = [reason]
    assert {issue["code"] for issue in validate_changes(data, current)["errors"]} == {"dependency-reason"}


def test_status_stale_missing_owner_and_approved_dependencies(repo, described):
    base, current, data = described
    by_id = hunk_index(current)
    first, second = data["changes"]
    first["requires"] = ["C-002"]
    first["conflicts"] = ["C-002"]
    write_json(repo.review / "changes.json", data)

    def approval(change_id):
        explanation = next(item for item in data["changes"] if item["id"] == change_id)
        return {"decision": "approved", "bound_hunks": [
            {"id": key, "content_sha256": by_id[key]["content_sha256"]}
            for key in explanation["hunks"]
        ]}

    decisions = {"base_commit": base, "decisions": {"C-001": approval("C-001")}}
    write_json(repo.review / "decisions.json", decisions)
    status = json.loads(repo.cli("status", "--json").stdout)
    assert status["violations"] == [{"kind": "requires", "change": "C-001", "target": "C-002"}]
    decisions["decisions"]["C-002"] = approval("C-002")
    write_json(repo.review / "decisions.json", decisions)
    status = json.loads(repo.cli("status", "--json").stdout)
    assert status["violations"] == [{"kind": "conflicts", "change": "C-001", "target": "C-002"}]
    repo.put("b.py", b"saved after approval\n")
    status = json.loads(repo.cli("status", "--json").stdout)
    assert status["counts"]["stale"] == 2
    assert status["changes"][1]["stale"] and status["changes"][1]["direct_stale"]
    assert status["changes"][0]["stale"] and not status["changes"][0]["direct_stale"]
    assert status["changes"][0]["stale_causes"] == ["C-002"]
    assert len(status["unclassified"]) == 1 and status["unclassified"][0] != second["hunks"][0]
    result = repo.cli("validate", "--json")
    assert result.returncode != 0
    assert {issue["code"] for issue in json.loads(result.stdout)["errors"]} >= {
        "hunks-snapshot-outdated", "unknown-hunk", "unclassified-hunk",
    }


@pytest.mark.parametrize("case", ["title", "evidence", "membership", "alternatives", "cycle"])
def test_invalid_file_fails_validate_command(described, repo, case):
    _, _, data = described
    first, second = data["changes"]
    if case == "title":
        first["title"] = "ø" * 61
    elif case == "evidence":
        first["verified"][0]["evidence"] = {}
    elif case == "membership":
        first["hunks"] = second["hunks"]
    elif case == "alternatives":
        first["no_alternatives_record"] = False
    else:
        first["requires"], second["requires"] = ["C-002"], ["C-001"]
    write_json(repo.review / "changes.json", data)
    command = repo.cli("validate", "--json")
    assert command.returncode == 1
    assert json.loads(command.stdout)["errors"]


def test_plot_expression_has_a_restricted_grammar():
    assert valid_expression("sqrt(x) + max(1, 2^(-1)) - exp(2e-4) + sin(pi)")
    assert not any(valid_expression(expr) for expr in [
        "1; 2", "alert(0)", "x.constructor", "1 // x", "1 ** x", "sqrt(x, x)", "max()", "min(2,)", "x,2", "sin",
    ])


@pytest.mark.parametrize("case", [
    "walk-missing", "walk-repeat", "walk-foreign", "diff", "commit", "changed", "impact", "decision",
    "role", "before", "term", "problem-length", "both-reasons", "neither-reason",
    "measured-without-example", "tier-c-numeric", "tier-c-numeric-confirmed", "no-invariant", "v1-why",
    "duplicate-story", "unknown-story", "empty-old-result", "unsafe-unverified-command",
])
def test_v2_valid_and_invalid_examples(described, case):
    _, current, data = described
    c, other = data["changes"]
    c["walkthrough"].append({"hunk": other["hunks"][0], "role": "Use the result.", "before": "Read directly."})
    c["hunks"].extend(other["hunks"])
    data["changes"].remove(other)
    c["glossary"] = [{"term": "S", "plain": "ñ" * 80, "example": "A one-attempt retry budget."}]
    c["compare"][0]["changes"] = "no"
    c["headline"] = {k: ch * 100 for k, ch in zip(("changed", "impact", "decision"), "áéú")}
    data["stories"] = [{"name": "Requests", "description": "Choose a source. Then identify pairs."}]
    p = c["problem"]
    if case in ("tier-c-numeric", "tier-c-numeric-confirmed"):
        c["tier"] = "C"
    if case in ("both-reasons", "empty-old-result"):
        p.update(trigger_example={"input": "a", "old_result": "b", "new_result": "c"}, no_example_reason=None, basis="measured")
    if case == "problem-length":
        p.update(as_is="a"*398, no_example_reason="b", solution="c")
    if case in ("role", "before"):
        c["walkthrough"][0].update(role="a" * 35, before="b" * 34)
    assert validate_changes(data, current) == {"errors": [], "warnings": []}
    if case == "walk-missing":
        c["walkthrough"].pop()
    elif case == "walk-repeat":
        c["walkthrough"][1]["hunk"] = c["walkthrough"][0]["hunk"]
    elif case == "walk-foreign":
        c["walkthrough"][1]["hunk"] = "h-deadbeef"
    elif case in ("diff", "commit"):
        c["verified"][0]["evidence"]["kind"] = case
    elif case in c["headline"]:
        c["headline"][case] += "é"
    elif case in ("role", "before"):
        c["walkthrough"][0][case] = "é" * 71
    elif case == "term":
        c["glossary"][0]["plain"] += "é"
    elif case == "problem-length":
        p["as_is"] += "é"
    elif case == "both-reasons":
        p["no_example_reason"] = "Also no example"
    elif case == "neither-reason":
        p["no_example_reason"] = None
    elif case == "measured-without-example":
        p["basis"] = "measured"
    elif case.startswith("tier-c-"):
        c["numeric_impact"] = "confirmed" if case.endswith("confirmed") else "possible"
    elif case == "no-invariant":
        c["compare"] = []
    elif case == "v1-why":
        c["why"] = "Old field"
    elif case == "duplicate-story":
        data["stories"].append(data["stories"][0])
    elif case == "unknown-story":
        c["story"] = "Export"
    elif case == "empty-old-result":
        p["trigger_example"]["old_result"] = ""
    elif case == "unsafe-unverified-command":
        c["unverified"][0]["cmd"] = "one\ntwo"
    assert validate_changes(data, current)["errors"], case


@pytest.mark.parametrize("case", ["similarity", "missing-cmd", "blank-cmd", "null-cmd", "Improve", "optimize", "optimisation", "enhancement", "improving", "enhance"])
def test_v2_warnings_describe_editorial_issues(described, case):
    _, current, data = described
    c = data["changes"][0]
    c["title"] = "abcde"
    c["headline"]["changed"] = "abcfg"  # 0.6, then exactly 0.8
    assert validate_changes(data, current) == {"errors": [], "warnings": []}
    if case == "similarity":
        c["headline"]["changed"] = "abcdf"
        code = "repeated-headline"
    elif case.endswith("-cmd"):
        item = c["unverified"][0]
        item.pop("cmd")
        if case != "missing-cmd":
            item["cmd"] = "   " if case == "blank-cmd" else None
        code = "unverified-command"
    else:
        c["headline"]["impact"] = "C-002 " + case
        code = "evaluative-wording"
    report = validate_changes(data, current)
    assert not report["errors"]
    assert [issue["code"] for issue in report["warnings"]] == [code]


@pytest.mark.parametrize("sentence, evaluative", [
    ("Pass the optimizer to the caller.", False),
    ("Call the optimizer.", False),
    ("There is no equivalent optimiser.", False),
    ("The coordinate optimizer skipped this step.", False),
    ("Optimized call overhead.", True),
    ("The runner configures two optimisers.", False),
    ("Optimize the retry path.", True),
    ("The retry path is optimised.", True),
    ("This adds retry optimization.", True),
    ("Marked as optimized.", True),
    ("Optimizing retries.", True),
])
def test_optimizer_wording_and_repeated_evaluative_sentences(described, sentence, evaluative):
    _, current, data = described
    record = data["changes"][0]
    record["headline"]["impact"] = sentence
    record["problem"]["solution"] = sentence
    report = validate_changes(data, current)
    assert not report["errors"]
    expected = [{
        "code": "evaluative-wording",
        "message": f"C-001: evaluation needs a number and a measurement: {sentence}",
    }] if evaluative else []
    assert report["warnings"] == expected


def test_deleted_file_guide_uses_original_line():
    identifier = "h-12345678"
    card = change("C-001", [identifier])
    card["walkthrough"][0]["line"] = 8
    data = {"schema_version": 2, "changes": [card]}
    hunk = {"id": identifier, "lines": [{"old_no": 8, "new_no": None}]}
    snapshot = {"files": [{"new_mode": "000000", "hunks": [hunk]}]}
    assert not validate_changes(data, snapshot)["errors"]
    snapshot["files"][0]["new_mode"] = "100644"
    assert "walkthrough-line" in {issue["code"] for issue in validate_changes(data, snapshot)["errors"]}


def test_release_units_and_prerequisites_constrain_the_final_set():
    from itertools import product
    from change_review.validation import change_status, schema_errors

    ids = [f"C-{i:03}" for i in range(1, 5)]
    hunks = [{"id": f"h-{i:08x}", "content_sha256": f"{i:064x}"} for i in range(1, 5)]
    current = {"files": [{"hunks": hunks}]}
    cards = [change(key, [hunk["id"]]) for key, hunk in zip(ids, hunks)]
    for card, unit in zip(cards, ("caller ABI", "caller ABI", "reader ABI", "reader ABI")):
        card["release_unit"] = unit
        card["review_group"] = "User workflow"
    cards[1]["requires"] = [ids[2]]
    data = {"schema_version": 2, "changes": cards}
    assert not validate_changes(data, current)["errors"]
    for selection in product(("approved", "rejected"), repeat=4):
        decisions = {key: {"decision": decision, "bound_hunks": [hunk]}
                     for key, decision, hunk in zip(ids, selection, hunks)}
        status = change_status(data, decisions, current)
        a, b, c, d = selection
        expected = a == b and c == d and (b != "approved" or c == "approved")
        assert (not status["violations"]) == expected, selection
    for invalid in (None, 3, "", "  ", "x" * 101):
        cards[0]["release_unit"] = invalid
        assert any("release_unit" in error for error in schema_errors(data))


def test_secondary_anchors_share_the_primary_side_and_need_distinct_rows():
    key = "h-12345678"
    card = change("C-001", [key])
    step = card["walkthrough"][0]
    step.update(line=5, landmarks=[{"line": 6, "role": "Handle a missing entry"}])
    data = {"schema_version": 2, "changes": [card]}
    hunk = {"id": key, "lines": [{"old_no": i + 10, "new_no": i} for i in (5, 6)]}
    snapshot = {"files": [{"new_mode": "100644", "hunks": [hunk]}]}
    def codes():
        return {entry["code"] for entry in validate_changes(data, snapshot)["errors"]}
    assert not codes()
    step["landmarks"][0]["line"] = 5
    assert "walkthrough-landmarks" in codes()
    step["landmarks"][0]["line"] = 16
    assert "walkthrough-line" in codes()
    snapshot["files"][0]["new_mode"] = "000000"
    step["line"] = 15
    assert not codes()


def test_release_contract_has_a_unit_and_consistent_selection(described):
    _, current, data = described
    first, second = data["changes"]
    first["release_reason"] = "Both sides need the new calling convention."
    def codes():
        return {entry["code"] for entry in validate_changes(data, current)["errors"]}
    assert "release-reason" in codes()
    first["release_unit"] = second["release_unit"] = "Caller contract"
    assert not codes()
    second["conflicts"] = [first["id"]]
    assert "incompatible-selection" in codes()


def test_required_release_set_reports_conflicting_member_regardless_of_direction():
    from change_review.validation import impossible_selections

    cards = {key: change(key, []) for key in ("C-001", "C-002", "C-003", "C-004")}
    cards["C-001"]["requires"] = ["C-002"]
    cards["C-002"]["release_unit"] = "Source and consumer"
    cards["C-003"]["release_unit"] = "Source and consumer"
    cards["C-003"]["requires"] = ["C-004"]
    cards["C-004"]["conflicts"] = ["C-001"]
    assert list(impossible_selections(cards)) == [
        "Selecting C-001 would include conflicting cards C-001 and C-004"
    ]
    cards["C-001"]["requires"] = []
    cards["C-001"]["related"] = [{"id": "C-002", "reason": "Read the caller"}]
    assert list(impossible_selections(cards)) == []


def test_reading_links_are_checked_but_allow_independent_approval(described):
    _, current, data = described
    first, second = data["changes"]
    first["related"] = [{"id": second["id"], "reason": "This caller consumes the other format."}]
    assert not validate_changes(data, current)["errors"]
    first["related"][0]["when"] = " "
    assert "schema" in [entry["code"] for entry in validate_changes(data, current)["errors"]]
    first["related"][0]["when"] = "when a compressed manifest is requested"
    assert not validate_changes(data, current)["errors"]
    from change_review.validation import change_status
    bound = hunk_index(current)
    decisions = {first["id"]: {"decision": "approved", "bound_hunks": [
        {"id": h, "content_sha256": bound[h]["content_sha256"]} for h in first["hunks"]
    ]}}
    assert not change_status(data, decisions, current)["violations"]
    first["related"][0]["id"] = first["id"]
    assert "reading-link" in [entry["code"] for entry in validate_changes(data, current)["errors"]]


@pytest.mark.parametrize("before,after,usable", [
    ({"available": False}, {"energy": 1.2}, False), (["absent"], [1.0], False),
    ("1.2 ms", "4 bytes", False), ("0 GiB", "2 GiB", True),
    ({"energy": [0, -0.1]}, {"energy": [0, 0.1]}, True), (True, True, False),
])
def test_quantitative_gate_needs_a_shared_observable(before, after, usable):
    from change_review.validation import measured
    card = {"verified": [{"evidence": {"kind": "measurement", "before": before, "after": after}}]}
    assert measured(card) is usable


def test_per_hunk_decisions_and_cascading_dependency_stale(repo):
    from change_review.hunks import snapshot
    from change_review.validation import change_status

    lines = [f"v_{i} = {i}\n" for i in range(1, 91)]
    repo.put("core.py", "".join(lines).encode())
    repo.put("caller.py", b"use_core = 1\n")
    base = repo.commit()
    assert repo.cli("init", "--base", base).returncode == 0

    lines[4] = "v_5 = 50\n"
    lines[44] = "v_45 = 450\n"
    lines[84] = "v_85 = 850\n"
    repo.put("core.py", "".join(lines).encode())
    repo.put("caller.py", b"use_core = 2\n")
    snap = snapshot(repo.root, base)
    write_json(repo.review / "hunks.json", snap)
    core_hunks = [h for f in snap["files"] if f["path"] == "core.py" for h in f["hunks"]]
    caller_hunk, = [h for f in snap["files"] if f["path"] == "caller.py" for h in f["hunks"]]
    assert len(core_hunks) == 3

    c1 = change("C-001", [h["id"] for h in core_hunks])
    c2 = change("C-002", [caller_hunk["id"]])
    c2["requires"] = ["C-001"]
    data = {"schema_version": 2, "changes": [c1, c2]}
    write_json(repo.review / "changes.json", data)

    # Approve 2 of 3 hunks in C-001, mark 3rd as revise; approve C-002 with dependency_hunks.
    decisions = {
        "C-001": {
            "decision": "pending",
            "bound_hunks": [],
            "hunk_decisions": {
                core_hunks[0]["id"]: {
                    "decision": "approved", "content_sha256": core_hunks[0]["content_sha256"],
                    "path": "core.py", "old_path": None, "kind": "text",
                    "old_start": core_hunks[0]["old_start"], "old_lines": core_hunks[0]["old_lines"],
                },
                core_hunks[1]["id"]: {
                    "decision": "approved", "content_sha256": core_hunks[1]["content_sha256"],
                    "path": "core.py", "old_path": None, "kind": "text",
                    "old_start": core_hunks[1]["old_start"], "old_lines": core_hunks[1]["old_lines"],
                },
                core_hunks[2]["id"]: {
                    "decision": "revise", "note": "Check edge case",
                    "content_sha256": core_hunks[2]["content_sha256"],
                    "path": "core.py", "old_path": None, "kind": "text",
                    "old_start": core_hunks[2]["old_start"], "old_lines": core_hunks[2]["old_lines"],
                },
            },
        },
        "C-002": {
            "decision": "approved",
            "bound_hunks": [{"id": caller_hunk["id"], "content_sha256": caller_hunk["content_sha256"]}],
            "dependency_hunks": {
                "C-001": [{"id": h["id"], "content_sha256": h["content_sha256"]} for h in core_hunks],
            },
        },
    }
    initial = change_status(data, decisions, snap)
    row1, row2 = initial["changes"]
    assert row1["hunk_counts"]["approved"] == 2
    assert row1["hunk_counts"]["revise"] == 1
    assert row1["stale"] is False and row2["stale"] is False

    # Edit hunk #2 (previously approved) and hunk #3 (revise); leave hunk #1 untouched.
    lines[44] = "v_45 = 451\n"
    lines[84] = "v_85 = 851\n"
    repo.put("core.py", "".join(lines).encode())
    snap2 = snapshot(repo.root, base)
    after_edit = change_status(data, decisions, snap2)
    r1, r2 = after_edit["changes"]
    assert r1["hunk_states"][core_hunks[0]["id"]] == "approved"
    assert r1["hunk_states"][core_hunks[1]["id"]] == "stale"
    assert r1["hunk_states"][core_hunks[2]["id"]] == "stale"
    assert r1["stale"] is True and r1["direct_stale"] is True
    # Dependent C-002 is automatically raised to stale!
    assert r2["stale"] is True and r2["stale_causes"] == ["C-001"]

    # Even after C-001 is updated and re-approved, C-002 stays stale until C-002 is re-approved.
    new_core = [h for f in snap2["files"] if f["path"] == "core.py" for h in f["hunks"]]
    c1_rebound = change("C-001", [h["id"] for h in new_core])
    data2 = {"schema_version": 2, "changes": [c1_rebound, c2]}
    decisions["C-001"] = {
        "decision": "approved",
        "bound_hunks": [{"id": h["id"], "content_sha256": h["content_sha256"]} for h in new_core],
    }
    after_c1_reapproved = change_status(data2, decisions, snap2)
    assert after_c1_reapproved["changes"][0]["stale"] is False
    assert after_c1_reapproved["changes"][1]["stale"] is True
    assert after_c1_reapproved["changes"][1]["stale_causes"] == ["C-001"]
