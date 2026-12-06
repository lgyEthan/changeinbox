import json
import shlex
import sys

import pytest

from change_review.hunks import hunk_index
from change_review.release import apply as apply_release, select_text
from change_review.storage import ReviewError, write_json
from test_validation import change


def prepare(repo, base, grouping=None):
    assert repo.cli("init", "--base", base).returncode == 0
    result = repo.cli("hunks", "--json")
    assert result.returncode == 0, result.stdout
    current = json.loads(result.stdout)
    groups = grouping or [[h] for h in hunk_index(current)]
    data = {"schema_version": 2, "changes": [change(f"C-{i:03}", group) for i, group in enumerate(groups, 1)]}
    write_json(repo.review / "changes.json", data)
    decisions = {"base_commit": base, "decisions": {
        c["id"]: {"decision": "approved", "bound_hunks": [
            {"id": h, "content_sha256": hunk_index(current)[h]["content_sha256"]} for h in c["hunks"]
        ]} for c in data["changes"]
    }}
    write_json(repo.review / "decisions.json", decisions)
    return data, decisions


def apply(repo):
    res = repo.cli("apply", "--json")
    return res, json.loads(res.stdout)


def refs(repo):
    return repo.git("for-each-ref", "--format=%(refname)", "refs/heads/release-candidate-*")


def test_all_approved_binary_modes_renames_non_utf8_and_ignored_tooling(repo):
    repo.put("old.py", b"\n".join([f"line_{i} = 1".encode() for i in range(30)]))
    repo.put("gone.txt", b"gone\n")
    repo.put("raw.txt", b"x\xff\r\ny\r\nend")
    repo.put("blob", b"\x00data")
    base = repo.commit()
    repo.git("switch", "-qc", "review")
    repo.git("mv", "old.py", "new.py")
    p = repo.root / "new.py"
    p.write_bytes(p.read_bytes().replace(b"line_20 = 1", b"line_20 = 3"))
    p.chmod(0o755)
    (repo.root / "gone.txt").unlink()
    repo.put("raw.txt", b"x\xff\r\nyy\r\nend")
    repo.put("blob", b"\x00another")
    repo.put("added.py", b"x = 5")
    repo.put(".change-review/tool.txt", b"tool")
    head = repo.commit()
    prepare(repo, base)
    result, out = apply(repo)
    assert result.returncode == 0, out
    candidate = out["branch"]
    assert repo.git("rev-parse", candidate + "^").strip().decode() == base
    assert repo.git("rev-parse", "HEAD").strip().decode() == head
    assert b".change-review" not in repo.git("ls-tree", "-r", candidate)
    assert repo.git("diff", "--name-only", candidate, head).strip() == b".change-review/tool.txt"
    assert repo.git("show", candidate + ":raw.txt") == b"x\xff\r\nyy\r\nend"
    assert b"100755" in repo.git("ls-tree", candidate, "new.py")
    assert out["checks"] == [] and b"git push" in (repo.review / "reports" / out["report"].split("/")[-1]).read_bytes()


def prepared_two(repo):
    content = b"\n".join(f"x_{i} = {i}".encode() for i in range(70))
    repo.put("a.py", content)
    base = repo.commit()
    repo.put("a.py", content.replace(b"x_4 = 4", b"x_4 = 41").replace(b"x_55 = 55", b"x_55 = 56"))
    head = repo.commit()
    data, decisions = prepare(repo, base)
    assert len(data["changes"]) == 2
    return base, head, content, data, decisions


def test_partial_approval_different_hunks_and_configured_tests(repo):
    base, head, content, _, decisions = prepared_two(repo)
    decisions["decisions"]["C-002"]["decision"] = "rejected"
    write_json(repo.review / "decisions.json", decisions)
    cmd = f'{shlex.quote(sys.executable)} -c "import a; assert a.x_4 == 41 and a.x_55 == 55; print(a.x_4)"'
    write_json(repo.review / "config.json", {"base_commit": base, "test_command": cmd})
    result, out = apply(repo)
    assert result.returncode == 0, out
    assert [c["exit_code"] for c in out["checks"]] == [0, 0]
    assert out["checks"][1]["output"].strip() == "41"
    assert repo.git("show", out["branch"] + ":a.py") == content.replace(b"x_4 = 4", b"x_4 = 41")
    assert repo.git("rev-parse", "HEAD").strip().decode() == head


def test_review_collection_allows_shared_guides_without_release_selection(repo):
    base, _, _, data, _ = prepared_two(repo)
    first, second = data["changes"]
    second["hunks"] = first["hunks"][:]
    second["walkthrough"] = [dict(step) for step in first["walkthrough"]]
    write_json(repo.review / "changes.json", data)

    rejected = repo.cli("validate", "--json")
    assert rejected.returncode != 0
    assert {e["code"] for e in json.loads(rejected.stdout)["errors"]} == {"duplicate-hunk", "unclassified-hunk"}

    write_json(repo.review / "config.json", {"base_commit": base, "test_command": None, "review_collection": True})
    accepted = repo.cli("validate", "--json")
    assert accepted.returncode == 0, accepted.stdout
    blocked, detail = apply(repo)
    assert blocked.returncode != 0 and "cannot produce a release branch" in str(detail)
    assert not refs(repo)


@pytest.mark.parametrize("condition,expected", [
    ("dirty", "dirty"), ("stale", "stale"), ("stale-rejection", "stale rejection"), ("dependency", "requires C-002"),
    ("pending", "pending"), ("numeric", "missing numeric"), ("unclassified", "has no change"),
    ("test-fail", "verification failed"),
])
def test_apply_blocks_before_creating_ref(repo, condition, expected):
    base, _, _, data, decisions = prepared_two(repo)
    first, second = decisions["decisions"].values()
    if condition == "dirty":
        repo.put("dirty.txt", b"dirty")
    elif condition == "stale":
        first["bound_hunks"][0]["content_sha256"] = "0" * 64
    elif condition == "stale-rejection":
        first.update(decision="rejected", bound_hunks=[])
    elif condition == "dependency":
        data["changes"][0]["requires"] = ["C-002"]
        second["decision"] = "rejected"
    elif condition == "pending":
        first["decision"] = "pending"
    elif condition == "numeric":
        data["changes"][0]["numeric_impact"] = "possible"
    elif condition == "unclassified":
        data["changes"].pop()
    else:
        first["decision"] = "rejected"
        write_json(repo.review / "config.json", {"base_commit": base, "test_command": f"{sys.executable} -c 'raise SystemExit(4)'"})
    write_json(repo.review / "changes.json", data)
    write_json(repo.review / "decisions.json", decisions)
    result, out = apply(repo)
    assert result.returncode and expected in out["error"], out
    assert not refs(repo)
    if condition == "test-fail":
        assert len(list((repo.review / "reports").glob("apply-*.md"))) == 1


def test_exact_base_anchor_detects_conflict():
    hunk = {"id": "h-12345678", "old_start": 2, "old_lines": 1, "lines": [
        {"t": "-", "text": "b"}, {"t": "+", "text": "c"},
    ]}
    assert select_text(b"a\nb\nd", [hunk], "file") == b"a\nc\nd"
    with pytest.raises(ReviewError, match="h-12345678.*BASE bytes"):
        select_text(b"a\nd\nb", [hunk], "file")
    with pytest.raises(ReviewError, match="overlaps"):
        select_text(b"a\nb\nd", [hunk, hunk], "file")


def test_export_revise_includes_note_locations_and_card(repo):
    _, _, _, data, decisions = prepared_two(repo)
    decisions["decisions"]["C-002"].update(decision="revise", note="Add same-input evidence.")
    write_json(repo.review / "decisions.json", decisions)
    res = repo.cli("export-revise", "--json")
    assert res.returncode == 0, res.stdout
    out = json.loads(res.stdout)
    assert out["count"] == 1
    report = next((repo.review / "reports").glob("revise-*.md")).read_text()
    assert "Add same-input evidence." in report and "a.py · Working tree" in report
    assert data["changes"][1]["headline"]["decision"] in report
    assert "## C-001" not in report


def test_remote_ahead_and_overlaps_leave_original_refs_alone(repo, tmp_path):
    base, _, _, _, _ = prepared_two(repo)
    remote = tmp_path / "origin"
    repo.git("clone", "-q", str(repo.root), str(remote))
    import subprocess

    def git(*args):
        return subprocess.check_output(["git", *args], cwd=remote)
    git("config", "user.name", "Remote")
    git("config", "user.email", "remote@example.invalid")
    git("switch", "-qC", "main", base)
    (remote / "a.py").write_bytes(b"upstream = 1\n")
    git("commit", "-qam", "Remote-only overlap")
    repo.git("remote", "add", "origin", str(remote))
    result, out = apply(repo)
    assert result.returncode == 0, out
    assert any("Remote-only overlap" in item for item in out["remote"]), out
    assert out["overlap"] == ["a.py"]
    assert not repo.git("for-each-ref", "refs/remotes/origin")


def test_apply_continues_when_origin_is_unavailable(repo, tmp_path):
    _, head, _, _, _ = prepared_two(repo)
    repo.git("remote", "add", "origin", str(tmp_path / "missing origin"))
    repo.git("config", "commit.gpgsign", "true")
    repo.git("config", "gpg.program", str(tmp_path / "missing signer"))
    result, out = apply(repo)
    assert result.returncode == 0, out
    assert out["remote"] == ["Remote comparison failed. Candidate creation continued."]
    assert out["overlap"] == []
    assert repo.git("rev-parse", "HEAD").strip().decode() == head
    assert not repo.git("for-each-ref", "refs/remotes/origin")


def test_partial_apply_checks_hidden_deletion_against_committed_head(repo):
    repo.put("keep.txt", b"still present in HEAD\n")
    repo.put("update.txt", b"old\n")
    repo.put("reject.txt", b"old\n")
    base = repo.commit()
    repo.put("update.txt", b"new\n")
    repo.put("reject.txt", b"new\n")
    repo.commit()
    repo.git("update-index", "--assume-unchanged", "keep.txt")
    (repo.root / "keep.txt").unlink()
    assert not repo.git("status", "--porcelain")
    _, decisions = prepare(repo, base)
    decisions["decisions"]["C-002"]["decision"] = "rejected"
    write_json(repo.review / "decisions.json", decisions)
    result, out = apply(repo)
    assert result.returncode and "differ from committed HEAD at 'keep.txt'" in out["error"], out
    assert not refs(repo)


def test_apply_rechecks_configuration_after_candidate_checks(repo, monkeypatch):
    base, _, _, _, decisions = prepared_two(repo)
    decisions["decisions"]["C-002"]["decision"] = "rejected"
    write_json(repo.review / "decisions.json", decisions)

    def update_configuration(*args):
        write_json(repo.review / "config.json", {"base_commit": base, "review_collection": True})
        return []

    monkeypatch.setattr("change_review.release.run_validation", update_configuration)
    with pytest.raises(ReviewError, match="configuration changed during apply"):
        apply_release(repo.root, repo.review, base, shlex.split)
    assert not refs(repo)


def test_cited_measurement_without_archive_requires_override(repo):
    _, _, _, data, decisions = prepared_two(repo)
    first = data["changes"][0]
    first["numeric_impact"] = "possible"
    first["verified"][0]["evidence"] = {"kind": "measurement", "ref": "pytest tests/bench.py",
                                         "before": 25, "after": 20}
    write_json(repo.review / "changes.json", data)
    result, out = apply(repo)
    assert result.returncode and "missing numeric measurement from an archived probe" in out["error"], out
    assert not refs(repo)
    decisions["decisions"][first["id"]]["overrides"] = {"numeric_impact_unverified": True}
    write_json(repo.review / "decisions.json", decisions)
    result, out = apply(repo)
    assert result.returncode == 0, out
    assert refs(repo)


def test_release_unit_preflight_and_independent_decision_order(repo):
    base, head, _, data, decisions = prepared_two(repo)
    first, second = data["changes"]
    first.update(release_unit="shared-format", review_group="Encoding")
    second.update(release_unit="shared-format", review_group="I/O")
    write_json(repo.review / "changes.json", data)
    decision_file = repo.review / "decisions.json"
    # The later card may be approved before the earlier one.
    records = decisions["decisions"]
    second_id, first_id = second["id"], first["id"]
    for decision in ("pending", "rejected"):
        records[first_id]["decision"] = decision
        write_json(decision_file, decisions)
        before = {p: p.read_bytes() for p in repo.review.iterdir() if p.is_file()}
        status = json.loads(repo.cli("status", "--json").stdout)
        assert status["violations"] == [{"kind": "release_unit", "change": second_id, "target": first_id,
                                        "release_unit": "shared-format"}]
        human = repo.cli("status").stdout
        assert all(token in human for token in (first_id, second_id, "shared-format", "approve or reject all members"))
        fail, details = apply(repo)
        assert fail.returncode and "shared-format" in details["error"]
        assert not refs(repo) and not (repo.review / "reports").exists()
        assert {p: p.read_bytes() for p in before} == before
    for selection, expected in (("approved", head), ("rejected", base)):
        for record in records.values():
            record["decision"] = selection
        write_json(decision_file, decisions)
        result, out = apply(repo)
        assert result.returncode == 0, out
        assert repo.git("rev-parse", out["branch"] + "^{tree}") == repo.git("rev-parse", expected + "^{tree}")
