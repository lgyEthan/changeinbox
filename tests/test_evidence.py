import hashlib
import json

import pytest

from change_review.hunks import hunk_index, snapshot
from change_review.evidence import current_claims, index_evidence
from change_review.storage import write_json
from test_validation import change


@pytest.mark.parametrize("group", ["verified", "unverified"])
def test_probe_confirmation_bytes_and_binding(repo, group):
    (repo.root / ".git/info/exclude").write_text(".change-review/\n", encoding="utf-8")
    repo.put("model.py", b"value = 1\n")
    base = repo.commit()
    repo.put("model.py", b"value = 2\n")
    assert not repo.cli("init", "--base", base).returncode
    current = snapshot(repo.root, base)
    hunk = next(iter(hunk_index(current).values()))
    c = change("C-001", [hunk["id"]])
    command = "python .change-review/probe.py"
    c["verified"][0]["evidence"]["ref"] = command
    c["unverified"][0]["cmd"] = command
    write_json(repo.review / "changes.json", {"schema_version": 2, "changes": [c]})
    script = b"import os\nos.write(1,b'raw\\xff\\r\\n')\nos.write(2,b'err\\r\\n')\n"
    repo.put(".change-review/probe.py", script)
    declined = repo.cli("probe", "C-001", group, "1", "--json", user_input="no\n")
    assert declined.returncode == 1
    assert not (repo.review / "evidence").exists()
    run = repo.cli("probe", "C-001", group, "1", "--json", user_input="yes\n")
    assert run.returncode == 0, run.stdout
    meta = json.loads(run.stdout)
    archive = repo.review / "evidence/C-001" / meta["id"]
    assert (archive / "stdout").read_bytes() == b"raw\xff\r\n"
    assert (archive / "stderr").read_bytes() == b"err\r\n"
    assert (archive / "probe.py").read_bytes() == script
    assert meta["probe_sha256"] == hashlib.sha256(script).hexdigest()
    assert meta["hunks"] == {hunk["id"]: hunk["content_sha256"]}
    assert meta["independent"] is False
    runs = index_evidence(repo.review, base)["C-001"]
    assert runs[0]["stdout"].endswith("\r\n") and runs[0]["source"] == script.decode()
    if group == "verified":
        assert list(current_claims(c, current, runs)) == c["verified"]
        repo.put("model.py", b"value = 3\n")
        assert not list(current_claims(c, snapshot(repo.root, base), runs))


def test_failed_probe_retains_logs_but_is_not_current(repo):
    repo.put("model.py", b"x = 1\n")
    base = repo.commit()
    repo.put("model.py", b"x = 2\n")
    assert not repo.cli("init", "--base", base).returncode
    current = snapshot(repo.root, base)
    c = change("C-001", list(hunk_index(current)))
    c["verified"][0]["evidence"]["ref"] = "python .change-review/fails.py"
    write_json(repo.review / "changes.json", {"schema_version": 2, "changes": [c]})
    repo.put(".change-review/fails.py", b"print('captured before failure'); raise SystemExit(3)\n")
    run = repo.cli("probe", "C-001", "verified", "1", "--independent", "--json", user_input="yes\n")
    assert run.returncode == 1
    meta = json.loads(run.stdout)
    assert meta["exit_code"] == 3 and meta["stdout"] == "captured before failure\n"
    assert not list(current_claims(c, current, index_evidence(repo.review, base)["C-001"]))


def test_prose_claim_without_an_archive_is_not_current(repo):
    repo.put("input.txt", b"before\n")
    base = repo.commit()
    repo.put("input.txt", b"after\n")
    current = snapshot(repo.root, base)
    card = change("C-001", list(hunk_index(current)))
    card["verified"][0]["evidence"].update(kind="test", ref="ran the compatibility suite on both revisions")
    assert list(current_claims(card, current, [])) == []


def test_absolute_probe_in_current_checkout_is_not_portable(repo):
    from change_review.evidence import read_probe
    from change_review.storage import ReviewError

    repo.put(".change-review/portable.py", b"print(1)")
    relative = ".change-review/portable.py"
    expected = repo.root / relative
    assert read_probe(repo.root, "python " + relative)[0] == expected
    with pytest.raises(ReviewError, match="checkout-relative"):
        read_probe(repo.root, f'python "{expected}"')


def test_legacy_runs_in_same_second_follow_archive_order(repo):
    import os
    base = "a" * 40
    owner = repo.review / "evidence" / "C-001"
    for order, name in enumerate(("run-z", "run-a"), 1):
        folder = owner / name
        folder.mkdir(parents=True)
        for item in ("stdout", "stderr", "probe.py"):
            (folder / item).write_bytes(b"")
        write_json(folder / "run.json", {"id": name, "change": "C-001", "base_commit": base,
                   "executed_at": "2026-01-01T00:00:00+00:00", "probe_sha256": hashlib.sha256(b"").hexdigest()})
        os.utime(folder / "run.json", (order, order))
    assert [run["id"] for run in index_evidence(repo.review, base)["C-001"]] == ["run-z", "run-a"]


def test_python_measurement_requires_matching_archived_output(repo):
    repo.put("model.py", b"x = 1\n")
    base = repo.commit()
    repo.put("model.py", b"x = 2\n")
    assert repo.cli("init", "--base", base).returncode == 0
    current = snapshot(repo.root, base)
    c = change("C-001", list(hunk_index(current)))
    c["numeric_impact"] = "possible"
    ref = 'python.exe ".change-review/measure value.py"'
    measured = {"before": {"x": 1}, "after": {"x": 2}}
    c["verified"][0]["evidence"] = {"kind": "measurement", "ref": ref, **measured}
    write_json(repo.review / "changes.json", {"schema_version": 2, "changes": [c]})

    def gated():
        result = repo.cli("status", "--json")
        assert result.returncode == 0, result.stdout
        return json.loads(result.stdout)["changes"][0]["numeric_impact_unverified"]

    def run(script):
        repo.put(".change-review/measure value.py", script)
        result = repo.cli("probe", "C-001", "verified", "1", "--json", user_input="yes\n")
        return json.loads(result.stdout)

    assert gated()
    assert run(b"print('check passed')\n")["ok"]
    assert gated()
    assert run(b"print('{\"before\": {\"x\": true}, \"after\": {\"x\": 2}}')\n")["ok"]
    assert gated()
    match = b"print('{\"before\": {\"x\": 1.0}, \"after\": {\"x\": 2}}')\n"
    assert run(match)["ok"]
    assert not gated()
    changed = run(match + b"from pathlib import Path\nPath(__file__).write_text('')\n")
    assert changed["exit_code"] == 0 and not changed["input_unchanged"]
    assert gated()
    success = run(match)
    assert success["ok"] and not gated()
    archive = repo.review / "evidence/C-001" / success["id"]
    assert success["stdout_sha256"] == hashlib.sha256((archive / "stdout").read_bytes()).hexdigest()
    (archive / "stdout").write_bytes((archive / "stdout").read_bytes() + b"\n")
    assert gated()
    (archive / "stdout").unlink()
    runs = index_evidence(repo.review, base)["C-001"]
    assert runs[-1]["id"] == success["id"] and not runs[-1]["archive_valid"]
    assert gated()


def test_draft_probe_can_be_archived_before_installing_review_cards(repo):
    from change_review.storage import read_json, write_json
    from test_validation import change

    repo.put("example.txt", b"base\n")
    base = repo.commit()
    repo.put("example.txt", b"after\n")
    assert repo.cli("prepare", "--base", base).returncode == 0
    directory = repo.review / "ai"
    hunk = read_json(directory / "review-input.json")["files"][0]["hunks"][0]["id"]
    card = change("C-001", [hunk])
    command = "python -B .change-review/ai/test.py"
    card["verified"] = [{"claim": "Checked the paired output", "evidence": {"kind": "measurement", "ref": command,
                                                                          "before": 1, "after": 2}}]
    packet = directory / "changes.json"
    write_json(packet, {"schema_version": 2, "changes": [card]})
    missing = json.loads(repo.cli("validate", "--input", str(packet), "--json").stdout)["evidence_capture"]
    assert missing["ready"] == 0 and missing["unavailable"][0]["change"] == "C-001"
    (directory / "test.py").write_text('print(\'{"before": 1, "after": 2}\')\n')
    ready = json.loads(repo.cli("validate", "--input", str(packet), "--json").stdout)["evidence_capture"]
    assert ready == {"ready": 1, "unavailable": []}
    args = ("probe", "C-001", "verified", "1", "--input", str(packet), "--json")
    assert repo.cli(*args, user_input="n\n").returncode != 0
    assert not (repo.review / "evidence").exists()
    observed = repo.cli(*args, user_input="y\n")
    assert observed.returncode == 0, observed.stdout
    assert not (repo.review / "changes.json").exists() and not (repo.review / "decisions.json").exists()
    assert json.loads(observed.stdout)["input_unchanged"]
    assert repo.cli("import", str(packet)).returncode == 0
    assert not json.loads(repo.cli("status", "--json").stdout)["changes"][0]["numeric_impact_unverified"]
