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
        first["title"] = "글" * 61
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
    record["title"] = "재시도 개선"
    write_json(repo.review / "changes.json", data)
    result = repo.cli("validate", "--json")
    assert result.returncode == 0
    assert {warning["code"] for warning in json.loads(result.stdout)["warnings"]} == {
        "numeric-impact-unverified", "evaluative-wording",
    }
    measurable = {"kind": "measurement", "ref": "compare.py run 1", "before": 0, "after": 0}
    record["verified"].append({"claim": "Output is equal in this fixture.", "evidence": measurable})
    assert [w["code"] for w in validate_changes(data, current)["warnings"]] == ["evaluative-wording"]
    record["title"] = "오차 0으로 개선"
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
    assert status["counts"]["stale"] == 1 and status["changes"][1]["stale"]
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
        first["title"] = "한" * 61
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
    "role", "before", "walk-total", "term", "problem-length", "both-reasons", "neither-reason",
    "measured-without-example", "tier-c-numeric", "tier-c-numeric-confirmed", "no-invariant", "v1-why",
    "duplicate-story", "unknown-story", "empty-old-result", "unsafe-unverified-command",
])
def test_v2_valid_and_invalid_examples(described, case):
    _, current, data = described
    c, other = data["changes"]
    c["walkthrough"].append({"hunk": other["hunks"][0], "role": "Use the result.", "before": "Read directly."})
    c["hunks"].extend(other["hunks"])
    data["changes"].remove(other)
    c["glossary"] = [{"term": "S", "plain": "정" * 80, "example": "A one-attempt retry budget."}]
    c["compare"][0]["changes"] = "no"
    c["headline"] = {k: ch * 100 for k, ch in zip(("changed", "impact", "decision"), "가나다")}
    data["stories"] = [{"name": "Requests", "description": "Choose a source. Then identify pairs."}]
    p = c["problem"]
    if case in ("tier-c-numeric", "tier-c-numeric-confirmed"):
        c["tier"] = "C"
    if case in ("both-reasons", "empty-old-result"):
        p.update(trigger_example={"input": "a", "old_result": "b", "new_result": "c"}, no_example_reason=None, basis="measured")
    if case == "problem-length":
        p.update(as_is="a"*398, no_example_reason="b", solution="c")
    if case in ("role", "before", "walk-total"):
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
        c["headline"][case] += "글"
    elif case in ("role", "before"):
        c["walkthrough"][0][case] = "글" * 71
    elif case == "walk-total":
        c["walkthrough"][0]["before"] += "글"
    elif case == "term":
        c["glossary"][0]["plain"] += "글"
    elif case == "problem-length":
        p["as_is"] += "글"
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


@pytest.mark.parametrize("case", ["similarity", "missing-cmd", "blank-cmd", "null-cmd", "개선", "최적화", "명확해진다", "일관성", "유연", "강화"])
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
