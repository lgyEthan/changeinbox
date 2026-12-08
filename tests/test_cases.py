"""Every push test targets an isolated bare repository, never a user's remote."""
import json
import os
import shlex
import sys
from pathlib import Path

import pytest

from change_review.hunks import hunk_index
from change_review.storage import read_json, write_json
from test_release import prepare


def invoke(repo, *args, error=None):
    result = repo.cli(*args, "--json")
    data = json.loads(result.stdout)
    if error:
        assert result.returncode != 0 and error in str(data), data
    else:
        assert result.returncode == 0, data
    return data


def case(repo, op="plan", *args, ids=("C-001",), error=None):
    choices = [arg for i in ids for arg in ("--change", i)]
    return invoke(repo, "case-" + op, *choices, *args, error=error)


def make_review(repo):
    source = [f"x{i} = {i}\n" for i in range(42)]
    repo.put("source.py", "".join(source).encode())
    base = repo.commit()
    source[3] = "x3 = 9\n"
    source[30] = "x30 = 99\n"
    repo.put("source.py", "".join(source).encode())
    cards, decisions = prepare(repo, base)
    return base, source, cards, decisions


def reapprove(repo, key="C-001"):
    hunks = hunk_index(read_json(repo.review / "hunks.json"))
    card = next(c for c in read_json(repo.review / "changes.json")["changes"] if c["id"] == key)
    data = read_json(repo.review / "decisions.json")
    data["decisions"][key] = {"decision": "approved", "bound_hunks": [
        {"id": h, "content_sha256": hunks[h]["content_sha256"]} for h in card["hunks"]]}
    write_json(repo.review / "decisions.json", data)


def test_series_uses_an_exact_ordered_tree_per_commit_and_per_test(repo, tmp_path):
    base, source, data, _ = make_review(repo)
    data["changes"][0]["requires"] = ["C-002"]
    write_json(repo.review / "changes.json", data)
    remote = tmp_path / "series.git"
    repo.git("init", "--bare", str(remote))
    repo.git("remote", "add", "origin", str(remote))
    ids = ("C-001", "C-002")
    plan = case(repo, "plan", "--stack", ids=ids)
    one, two = plan["stages"]
    assert [one["changes"], two["changes"]] == [["C-002"], ["C-001"]]
    assert "+x30 = 99" in one["patch"] and "x3 = 9" not in one["patch"]
    assert "+x3 = 9" in two["patch"] and "x30 = 99" not in two["patch"]
    command = shlex.join([sys.executable, "-c", "import source; print(source.x3, source.x30)"])
    check = case(repo, "test", "--stack", "--token", plan["token"], "--test-command", command, ids=ids)
    assert [step["output"].strip() for step in check["stages"]] == ["3 99", "9 99"]
    first_fails = shlex.join([sys.executable, "-c", "import source; assert source.x3 == 9"])
    failed = case(repo, "test", "--stack", "--token", plan["token"], "--test-command", first_fails,
                  ids=ids, error="Project test failed")
    assert failed["skipped"] == [["C-001"]]
    assert not repo.git("branch", "--list", "patchhutch/*")
    publish = ("--stack", "--token", plan["token"])
    result = case(repo, "commit", *publish, "--step-message", "C-002=Support", "--message", "Use support", ids=ids)
    tip = result["commit"]
    assert repo.git("show", "-s", "--format=%s", tip+"^").strip() == b"Support"
    assert repo.git("show", "-s", "--format=%s", tip).strip() == b"Use support"
    assert repo.git("rev-parse", tip+"^^").strip().decode() == base
    assert repo.git("show", tip+":source.py") == "".join(source).encode()
    assert case(repo, "plan", "--stack", ids=ids)["existing"] == tip
    assert case(repo, "push", *publish, "--commit", tip, ids=ids)["pushed"]
    assert repo.git("ls-remote", "--refs", "origin").decode().strip() == tip + "\trefs/heads/" + plan["branch"]
    assert repo.git("rev-parse", "HEAD").strip().decode() == base


def test_regroup_splits_moves_and_merges_without_transferring_approval(repo):
    source = [f"x{i} = {i}\n" for i in range(46)]
    repo.put("original.py", "".join(source).encode())
    repo.put("peer.py", b"peer = False\n")
    base = repo.commit()
    source[3] = "x3 = 9\n"
    source[36] = "x36 = 99\n"
    working = "".join(source).encode()
    repo.put("original.py", working)
    repo.put("peer.py", b"peer = True\n")
    from change_review.hunks import snapshot
    first, move, other = hunk_index(snapshot(repo.root, base))
    data, decisions = prepare(repo, base, [[first, move], [other]])
    data["changes"][0].update(release_unit="API")
    data["changes"][1].update(requires=["C-001"])
    note_id = "01234567-89ab-cdef-0123-456789abcdef"
    data["changes"][0]["feedback_answers"] = [{"note_id": note_id, "answer": "Keep this anchor."}]
    write_json(repo.review / "changes.json", data)
    sha = hunk_index(read_json(repo.review / "hunks.json"))[move]["content_sha256"]
    notes = {"base_commit": base, "notes": [{"id": note_id, "change_id": "C-001", "hunk_id": move,
             "content_sha256": sha, "path": "original.py", "line": 37, "kind": "question", "text": "What reads this?"}]}
    write_json(repo.review / "feedback.json", notes)
    before_round = invoke(repo, "export-handoff")
    args = ("regroup", "--hunk", move, "--title", "Rethink the bound")
    split = case(repo, *args)
    assert split["target"] == "C-003" and split["moved_notes"] == 1 and not split["retired"]
    assert read_json(repo.review / "changes.json") == data
    changed = {**decisions, "decisions": {**decisions["decisions"], "C-001": {
        **decisions["decisions"]["C-001"], "note": "Changed after preview"}}}
    write_json(repo.review / "decisions.json", changed)
    case(repo, *args, "--token", split["token"], error="changed. Preview")
    write_json(repo.review / "decisions.json", decisions)
    confirmed = case(repo, *args, "--token", split["token"])
    archived = read_json(Path(confirmed["history"]))
    assert archived["previous"] == data and archived["decisions"] == decisions
    old, dependent, new = read_json(repo.review / "changes.json")["changes"]
    assert old["hunks"] == [first] and new["hunks"] == [move]
    assert dependent["requires"] == ["C-001", "C-003"]
    assert new["feedback_answers"] == data["changes"][0]["feedback_answers"]
    assert new["verified"] == []
    assert read_json(repo.review / "feedback.json")["notes"][0]["change_id"] == "C-003"
    after_round = invoke(repo, "export-handoff")
    assert after_round["delta"]["previous"] == before_round["round_id"]
    assert after_round["delta"]["reassigned_steps"] == [{"id": move, "from": ["C-001"], "to": ["C-003"]}]
    assert "C-001 → C-003" in Path(after_round["summary"]).read_text(encoding="utf-8")
    for key in ("C-001", "C-003"):
        status = read_json(repo.review / "decisions.json")["decisions"][key]
        assert status["decision"] == "pending" and status["bound_hunks"] == []
    case(repo, "plan", ids=("C-002",), error="approve every")
    merge = ("regroup", "--hunk", move, "--target", "C-001")
    pending = case(repo, *merge, ids=("C-003",))
    assert pending["retired"]
    case(repo, *merge, "--token", pending["token"], ids=("C-003",))
    final, dependent = read_json(repo.review / "changes.json")["changes"]
    assert final["hunks"] == [first, move] and dependent["requires"] == ["C-001"]
    assert read_json(repo.review / "feedback.json")["notes"][0]["change_id"] == "C-001"
    assert (repo.root / "original.py").read_bytes() == working
    assert not repo.git("diff", "--cached", "--name-only")
    assert case(repo, *args)["target"] == "C-004"


def test_push_only_selected_bytes_and_leave_staging_untouched(repo, tmp_path):
    base, source, cards, decisions = make_review(repo)
    repo.git("add", "source.py")
    repo.git("commit", "-qm", "Mixed development commit")
    repo.put("staged", b"private staged note")
    repo.git("add", "staged")
    (repo.root / "staged").unlink()
    index = repo.git("ls-files", "--stage")
    head = repo.git("rev-parse", "HEAD")
    remote = tmp_path / "remote with spaces.git"
    repo.git("init", "--bare", str(remote))
    repo.git("remote", "add", "origin", str(remote))
    repo.git("config", "remote.origin.push", "refs/heads/*:refs/heads/*")
    repo.git("config", "push.followTags", "true")
    repo.git("tag", "-a", "unrelated", base, "-m", "do not push")
    p = case(repo)
    assert p["omitted"][0]["owners"] == ["C-002"]
    assert "+x3 = 9" in p["patch"] and "x30 = 99" not in p["patch"]
    msg = "검토한 구간만 반영\n\nKeep the second case separate"
    result = case(repo, "commit", "--token", p["token"], "--message", msg)
    assert not result["pushed"] and not repo.git("ls-remote", "origin")
    oid = result["commit"]
    assert repo.git("show", "-s", "--format=%B", oid).decode().strip() == msg
    assert repo.git("rev-parse", oid+"^").strip().decode() == base
    assert repo.git("show", oid+":source.py") == "".join(source).replace("x30 = 99", "x30 = 30").encode()
    assert case(repo)["existing"] == oid
    case(repo, "push", "--token", p["token"], "--commit", base, error="exact local")
    for _ in range(2):
        assert case(repo, "push", "--token", p["token"], "--commit", oid)["pushed"]
    assert repo.git("ls-remote", "--refs", "origin").decode().strip() == oid + "\trefs/heads/" + p["branch"]
    assert repo.git("rev-parse", "HEAD") == head
    assert repo.git("ls-files", "--stage") == index
    assert (repo.root / "source.py").read_bytes() == "".join(source).encode()


def test_dependency_warning_can_be_overridden_or_included(repo):
    base, source, cards, decisions = make_review(repo)
    first, second = cards["changes"]
    first.update(requires=["C-002"], require_reasons=[{"id":"C-002","reason":"The caller needs this value."}])
    write_json(repo.review / "changes.json", cards)
    p = case(repo)
    assert p["warnings"][0]["target"] == "C-002"
    assert p["warnings"][0]["reason"] == "The caller needs this value."
    args = ("commit", "--token", p["token"], "--message", "Only one")
    case(repo, *args, error="acknowledgement")
    assert not repo.git("branch", "--list", "patchhutch/*")
    oid = case(repo, *args, "--accept-risk")["commit"]
    assert b"x30 = 99" not in repo.git("show", oid+":source.py")
    ids = ("C-001", "C-002")
    both = case(repo, ids=ids)
    assert not both["warnings"]
    joint = case(repo, "commit", "--token", both["token"], "--message", "Both", ids=ids)
    assert repo.git("show", joint["commit"]+":source.py") == "".join(source).encode()
    decisions["decisions"]["C-002"]["decision"] = "hold"
    write_json(repo.review / "decisions.json", decisions)
    assert case(repo)["warnings"][0]["state"] == "hold"
    case(repo, ids=ids, error="approve every")


def test_user_multiline_split_and_new_file_need_explicit_tracking(repo):
    base, source, cards, decisions = make_review(repo)
    original = case(repo)
    source[3] = "x3 = (\n    12\n    + 9\n)\nmore = x3\n"
    source[16] = "new_item = x3 + 1\n"
    repo.put("source.py", "".join(source).encode())
    repo.put("added.py", b"from source import new_item\n")
    case(repo, "commit", "--token", original["token"], "--message", "outdated", "--accept-risk", error="Track edits")
    track = invoke(repo, "case-track")
    assert len(track["edits"]) == 1 and len(track["unassigned"]) == 2
    invoke(repo, "case-track", "--token", track["token"], error="every new hunk")
    bindings = [word for part in track["unassigned"] for word in ("--assign", part["id"] + "=C-001")]
    invoke(repo, "case-track", "--token", track["token"], *bindings)
    case(repo, error="approve every")
    assert not case(repo, ids=("C-002",))["warnings"]
    reapprove(repo)
    plan = case(repo)
    assert len(plan["hunks"]) == 3
    commit = case(repo, "commit", "--message", "Multiline", "--token", plan["token"])["commit"]
    assert repo.git("show", commit+":source.py") == "".join(source).replace("x30 = 99","x30 = 30").encode()
    assert repo.git("show", commit+":added.py") == b"from source import new_item\n"


def test_new_edit_after_preview_or_commit_cannot_be_pushed(repo, tmp_path):
    base, source, *_ = make_review(repo)
    repo.git("init", "--bare", str(tmp_path/"remote"))
    repo.git("remote", "add", "origin", str(tmp_path/"remote"))
    p = case(repo)
    commit = case(repo, "commit", "--token", p["token"], "--message", "One")["commit"]
    repo.put("source.py", "".join(source).replace("x3 = 9", "x3 = 10\nadded = 1").encode())
    case(repo, "push", "--token", p["token"], "--commit", commit, "--accept-risk", error="Track edits")
    assert not repo.git("ls-remote", "origin")
    t = invoke(repo, "case-track")
    repo.put("more.py", b"more = True\n")
    invoke(repo, "case-track", "--token", t["token"], error="changed since")


def test_merging_across_owners_never_steals_adjacent_edits(repo):
    _, source, *_ = make_review(repo)
    for n in [8, 13, 18, 23, 27]:
        source[n] = f"x{n} = 0\n"
    repo.put("source.py", "".join(source).encode())
    invoke(repo, "case-track", error="merged across")
    case(repo, error="Track edits")


def test_split_one_hunk_into_two(repo):
    lines = [f"old{i}\n" for i in range(34)]
    repo.put("x.txt", "".join(lines).encode())
    base = repo.commit()
    revised = [f"new{i}\n" if i in (3, 8, 13) else line for i, line in enumerate(lines)]
    repo.put("x.txt", "".join(revised).encode())
    prepare(repo, base)
    revised[8] = lines[8]
    repo.put("x.txt", "".join(revised).encode())
    t = invoke(repo, "case-track")
    assert len(t["edits"]) == 2 and not t["unassigned"]
    invoke(repo, "case-track", "--token", t["token"])
    reapprove(repo)
    assert len(case(repo)["hunks"]) == 2


def test_syntax_warning_is_about_isolated_tree(repo):
    repo.put("a.py", b"x = 2\n")
    base = repo.commit()
    repo.put("a.py", b"if broken\n")
    prepare(repo, base)
    assert case(repo)["warnings"][0]["kind"] == "syntax"


def test_binary_mode_crlf_rename_and_removed_file(repo):
    repo.put("a.txt", b"old\r\n" * 28)
    repo.put("del", b"x")
    base = repo.commit()
    repo.git("mv", "a.txt", "moved.txt")
    repo.put("moved.txt", b"old\r\n" * 27 + b"new\xff")
    repo.put("img", b"\x00binary")
    (repo.root / "del").unlink()
    os.chmod(repo.root / "moved.txt", 0o755)
    cards, _ = prepare(repo, base)
    ids = [c["id"] for c in cards["changes"]]
    p = case(repo, ids=ids)
    oid = case(repo, "commit", "--token", p["token"], "--message", "Binary and rename", ids=ids)["commit"]
    repo.git("add", "-A")
    assert repo.git("write-tree").strip().decode() == p["tree"]
    assert repo.git("show", oid+":img") == b"\x00binary"


def test_transitive_release_peers_and_reading_links(repo):
    repo.put("base", b"ok\n")
    base = repo.commit()
    for name in ["one", "two", "three", "four"]:
        repo.put(name, b"added\n")
    data, decisions = prepare(repo, base)
    first, second, third, fourth = data["changes"]
    first.update(requires=[second["id"]], require_reasons=[{"id":second["id"], "reason":"Uses its new type."}],
                 related=[{"id":fourth["id"],"reason":"Read this example."}])
    for card in (second, third):
        card.update(release_unit="paired", release_reason="Together for exports.")
    decisions["decisions"][third["id"]]["decision"] = "rejected"
    write_json(repo.review / "changes.json", data)
    write_json(repo.review / "decisions.json", decisions)
    warnings = case(repo)["warnings"]
    assert {(w["kind"],w["target"]) for w in warnings} == {("requires","C-002"),("peers","C-003")}
    assert any(w["state"]=="rejected" and w["reason"]=="Together for exports." for w in warnings)
    assert all(w["target"]!="C-004" for w in warnings)


def test_push_failure_and_destination_change_cannot_silently_redirect(repo, tmp_path):
    make_review(repo)
    remote = tmp_path / "absent.git"
    repo.git("remote", "add", "origin", str(remote))
    p = case(repo)
    args = ("commit", "--message", "Preserve this", "--token", p["token"])
    oid = case(repo, *args)["commit"]
    push = ("push", "--commit", oid, "--token", p["token"])
    case(repo, *push, error="Push not confirmed")
    assert case(repo, *args)["commit"] == oid
    another = tmp_path / "different.git"
    repo.git("init", "--bare", str(another))
    repo.git("remote", "set-url", "origin", str(another))
    case(repo, *push, error="destination changed")
    assert not repo.git("ls-remote", "origin")
    repo.git("remote", "set-url", "--push", "--add", "origin", str(remote))
    repo.git("remote", "set-url", "--push", "--add", "origin", str(another))
    assert case(repo)["remote"] is None


def test_case_tracking_after_external_cli_regeneration(repo):
    _, source, _, _ = make_review(repo)
    source[3] = "x3 = 10\nother = 42\n"
    repo.put("source.py", "".join(source).encode())
    invoke(repo, "hunks")
    t = invoke(repo, "case-track")
    assert len(t["edits"]) == 1
    invoke(repo, "case-track", "--token", t["token"])
    case(repo, error="approve every")
    reapprove(repo)
    assert "+other = 42" in case(repo)["patch"]


def test_no_pending_or_ambiguous_hunk_can_be_forced(repo):
    base, _, data, decisions = make_review(repo)
    p = case(repo)
    decisions["decisions"]["C-001"]["decision"] = "pending"
    write_json(repo.review / "decisions.json", decisions)
    case(repo, "commit", "--token", p["token"], "--message", "No", "--accept-risk", error="approve every")
    reapprove(repo)
    first, second = data["changes"]
    second["hunks"] += first["hunks"]
    second["walkthrough"] += first["walkthrough"]
    write_json(repo.review / "changes.json", data)
    write_json(repo.review / "config.json", {"base_commit":base,"review_collection":True})
    case(repo, error="shared code")
    assert not repo.git("branch", "--list", "patchhutch/*")


@pytest.mark.parametrize("statement", ["from .helper import value", "import pkg.helper", "from . import helper"])
def test_undeclared_local_import_warns_about_the_specific_omitted_case(repo, statement):
    repo.put("pkg/client.py", b"print(0)\n")
    base = repo.commit()
    repo.put("pkg/client.py", (statement + "\n").encode())
    repo.put("pkg/helper.py", b"value = 1\n")
    prepare(repo, base)
    warning, = case(repo)["warnings"]
    assert warning["kind"] == "import" and warning["target"] == "C-002"
    assert warning["reason"] == "pkg/helper.py"
    assert not case(repo, ids=("C-001", "C-002"))["warnings"]
