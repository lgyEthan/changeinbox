"""Regression tests for the 0.4.0 publication audit. All Git operations stay local."""

import shlex
import sys
from pathlib import Path

import pytest

from change_review.storage import read_json, write_json
from conftest import Repo
from test_cases import case, invoke, make_review, reapprove
from test_release import prepare


@pytest.mark.parametrize(("consumer", "definition", "symbol"), [
    ("from helper import new as f\nf()", "def new(): return 2", "new"),
    ("import helper as h\nh.C()", "class C: pass", "C"),
    ("from .helper import RATE", "RATE: int = 4", "RATE"),
    ("from . import helper as h\nprint(h.RATE)", "RATE = 1", "RATE"),
    ("from pkg.helper import A\nA().go()", "class A:\n    def go(self): pass", "A.go"),
    ("from .helper import A as Builder\na = Builder()\na.go()", "class A:\n    def go(self): pass", "A.go"),
    ("import pkg.helper\npkg.helper.A.go()", "class A:\n    def go(self): pass", "A.go"),
])
def test_missing_existing_definition(repo, consumer, definition, symbol):
    repo.put("src/pkg/client.py", b"pass\n")
    repo.put("src/pkg/helper.py", b"class A: pass\n")
    base = repo.commit()
    repo.put("src/pkg/client.py", (consumer + "\n").encode())
    repo.put("src/pkg/helper.py", (definition + "\n").encode())
    prepare(repo, base)
    p = case(repo)
    assert any(w["kind"] == "symbol" and w["target"] == "C-002" and w["reason"].endswith(" " + symbol)
               for w in p["warnings"])
    case(repo, "commit", "--message", "Needs helper", "--token", p["token"], error="acknowledgement")
    assert not case(repo, ids=("C-001", "C-002"))["warnings"]


def test_same_module_and_precise_provider(repo):
    rows = [f"x{i} = {i}\n" for i in range(40)]
    repo.put("a.py", "".join(rows).encode())
    base = repo.commit()
    rows[1], rows[17], rows[33] = "def use(): return new()\n", "x17 = 3\n", "def new(): return 1\n"
    repo.put("a.py", "".join(rows).encode())
    prepare(repo, base)
    assert [w["target"] for w in case(repo)["warnings"]] == ["C-003"]
    assert not case(repo, ids=("C-001", "C-003"))["warnings"]


@pytest.mark.parametrize("kind", ["demo", "lfs", "bare"])
def test_block_clean_filters_before_writing_raw_git_objects(repo, kind):
    repo.put(".gitattributes", ("*.dat filter" + ("=" + kind if kind != "bare" else "") + "\n").encode())
    repo.put("input.dat", b"old\n")
    base = repo.commit()
    if kind == "demo":
        repo.git("config", "filter.demo.clean", "sed s/LOCAL_DATA/SANITIZED/g")
    repo.put("input.dat", b"LOCAL_DATA\n")
    prepare(repo, base)
    case(repo, error="Git filter")
    assert not repo.git("branch", "--list", "changeinbox/*")


def test_filter_removed_in_worktree_still_blocks_partial_commit(repo):
    repo.put(".gitattributes", b"*.dat filter=demo\n")
    repo.put("input.dat", b"a\n" * 40)
    base = repo.commit()
    repo.put(".gitattributes", b"")
    repo.put("input.dat", b"change\n" + b"a\n" * 38 + b"end\n")
    prepare(repo, base)
    case(repo, ids=("C-002",), error="Git filter")


@pytest.mark.parametrize("state", ["untracked", "modified", "staged"])
def test_dirty_submodule_blocks_stale_preview(repo, state):
    child = Repo(repo.root / "nested")
    child.put("a", b"original\n")
    child.commit()
    repo.put("main", b"original\n")
    base = repo.commit()
    repo.put("main", b"edited\n")
    prepare(repo, base)
    p = case(repo)
    child.put("new" if state == "untracked" else "a", b"reviewer edit\n")
    if state == "staged":
        child.git("add", "a")
    case(repo, "commit", "--token", p["token"], "--message", "Blocked", "--accept-risk",
         error="Dirty submodule")
    assert not repo.git("branch", "--list", "changeinbox/*")


def test_collection_does_not_swallow_new_files_after_hunks(repo):
    base, _, _, _ = make_review(repo)
    write_json(repo.review / "config.json", {"base_commit": base, "review_collection": True})
    repo.put("new.py", b"NEW = 1\n")
    invoke(repo, "hunks")
    invoke(repo, "hunks")
    case(repo, error="Unassigned")
    t = invoke(repo, "case-track")
    added, = t["unassigned"]
    assert added["path"] == "new.py"
    invoke(repo, "case-track", "--token", t["token"], "--assign", added["id"] + "=C-001")
    case(repo, error="approve every")
    reapprove(repo)
    assert "new.py" in case(repo)["files"]


def test_initially_excluded_collection_material_is_pinned(repo):
    base, _, cards, _ = make_review(repo)
    write_json(repo.review / "config.json", {"base_commit": base, "review_collection": True})
    (repo.review / "changes.json").unlink()
    cards["changes"].pop()
    write_json(repo.review / "initial.json", cards)
    invoke(repo, "import", str(repo.review / "initial.json"))
    reapprove(repo)
    assert not invoke(repo, "case-track")["unassigned"]
    assert case(repo)["files"] == ["source.py"]
    path = repo.root / "source.py"
    path.write_text(path.read_text().replace("x30 = 99", "x30 = 999"))
    invoke(repo, "hunks")
    assert len(invoke(repo, "case-track")["unassigned"]) == 1
    case(repo, error="Unassigned")


def test_revert_is_explicit_and_archived(repo):
    _, source, _, _ = make_review(repo)
    source[3] = "x3 = 3\n"
    repo.put("source.py", "".join(source).encode())
    invoke(repo, "hunks")
    t = invoke(repo, "case-track")
    removed, = t["removed"]
    assert removed["owners"] == ["C-001"]
    invoke(repo, "case-track", "--token", t["token"], error="Confirm each")
    res = invoke(repo, "case-track", "--token", t["token"], "--confirm-revert", removed["id"])
    assert read_json(Path(res["history"]))["transitions"] == {"C-001": []}
    assert "C-001" not in read_json(repo.review / "decisions.json")["decisions"]
    assert case(repo, ids=("C-002",))["files"] == ["source.py"]


def test_isolated_test_is_bound_to_preview_and_leaves_no_ref(repo):
    _, source, _, _ = make_review(repo)
    p = case(repo)
    cmd = shlex.join([sys.executable, "-c",
                      "import source; assert source.x3 == 9 and source.x30 == 30; print('selected only')"])
    checked = case(repo, "test", "--token", p["token"], "--test-command", cmd)
    assert checked["tree"] == p["tree"] and "selected only" in checked["output"]
    assert read_json(Path(checked["report"]))["exit_code"] == 0
    case(repo, "test", "--token", p["token"], "--test-command", cmd.replace("== 30", "== 99"),
         error="Project test failed")
    case(repo, "test", "--token", p["token"], "--test-command", "git push", error="read-only")
    source[3] = "x3 = 5\n"
    repo.put("source.py", "".join(source).encode())
    case(repo, "test", "--token", p["token"], "--test-command", cmd, error="Track edits")
    assert not repo.git("branch", "--list", "changeinbox/*")


def test_reverting_a_required_case_keeps_records_until_reclassified(repo):
    _, source, cards, _ = make_review(repo)
    cards["changes"][1]["requires"] = ["C-001"]
    write_json(repo.review / "changes.json", cards)
    source[3] = "x3 = 3\n"
    repo.put("source.py", "".join(source).encode())
    t = invoke(repo, "case-track")
    invoke(repo, "case-track", "--token", t["token"], "--confirm-revert", t["removed"][0]["id"],
           error="still requires")
    assert read_json(repo.review / "changes.json") == cards


def test_partial_revert_preserves_remaining_steps_and_invalidates_approval(repo):
    _, source, cards, _ = make_review(repo)
    one, two = cards["changes"]
    one["hunks"].extend(two["hunks"])
    one["walkthrough"].extend(two["walkthrough"])
    cards["changes"] = [one]
    write_json(repo.review / "changes.json", cards)
    reapprove(repo)
    source[3] = "x3 = 3\n"
    repo.put("source.py", "".join(source).encode())
    t = invoke(repo, "case-track")
    removed = t["removed"][0]["id"]
    out = invoke(repo, "case-track", "--token", t["token"], "--confirm-revert", removed)
    assert read_json(Path(out["history"]))["reviewer_edits"]["reverted"] == [removed]
    assert read_json(repo.review / "changes.json")["changes"][0]["hunks"] == two["hunks"]
    case(repo, error="approve every")
    reapprove(repo)
    assert "+x30 = 99" in case(repo)["patch"]


def test_filter_appearing_after_preview_blocks_publish(repo, tmp_path):
    _, _, _, _ = make_review(repo)
    repo.git("init", "--bare", str(tmp_path / "remote"))
    repo.git("remote", "add", "origin", str(tmp_path / "remote"))
    p = case(repo)
    c = case(repo, "commit", "--token", p["token"], "--message", "Test")["commit"]
    repo.put(".git/info/attributes", b"*.py filter=demo\n")
    case(repo, "push", "--token", p["token"], "--commit", c, "--accept-risk", error="Git filter")
    assert not repo.git("ls-remote", "origin")
