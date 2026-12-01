import json
import shlex
import sys

import pytest

from change_review.hunks import hunk_index
from change_review.release import select_text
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


@pytest.mark.parametrize("condition,expected", [
    ("dirty", "dirty"), ("stale", "stale"), ("dependency", "requires C-002"),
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
