"""Exercise complete discussion handoffs independently of scoped AI reply imports."""
import json
from pathlib import Path

import pytest

from change_review import rounds
from change_review.authoring import skill_text
from change_review.hunks import hunk_index
from change_review.storage import read_json, write_json, ReviewError
from test_validation import described  # noqa: F401


def call(repo, *args, ok=True):
    result = repo.cli(*args, "--json")
    assert (result.returncode == 0) == ok, result.stdout + result.stderr
    return json.loads(result.stdout)


def bound(h, state="approved", note=""):
    return {"decision": state, "note": note, "bound_hunks": [
        {"id": h["id"], "content_sha256": h["content_sha256"]}]}


def write_decisions(repo, base, **records):
    write_json(repo.review / "decisions.json", {"base_commit": base, "decisions": records})


def note(h, key, kind, text, **extra):
    return dict(id=key, change_id="C-001", hunk_id=h["id"], path="a.py", line=1,
                content_sha256=h["content_sha256"], kind=kind, text=text, **extra)


def contents(folder):
    return {f.name: f.read_bytes() for f in folder.glob("*.json")}


@pytest.mark.parametrize("locale", ["ko", "en"])
def test_full_coverage_without_open_requests(repo, described, locale):
    base, snapshot, cards = described
    a, b = hunk_index(snapshot).values()
    write_decisions(repo, base, **{"C-001": bound(a), "C-002": bound(b, "rejected")})
    before = contents(repo.review)
    packet = call(repo, "export-handoff", "--locale", locale)
    folder = Path(packet["data"]).parent
    state = read_json(folder / "review-state.json")
    assert state["counts"] == {"approved": 1, "rejected": 1}
    assert [c["id"] for c in state["cards"]] == ["C-001", "C-002"]
    assert (folder / "SKILL.md").read_text() == skill_text()
    assert len(list((folder / "references").glob("*.json"))) == 5
    assert packet["requests"] == 0
    rendered = Path(packet["summary"]).read_text()
    assert ("사유 기록 없음" if locale == "ko" else "No reason recorded") in rendered
    prefix = "전체 2  ·  승인 1  ·  부분 확인 0  ·  수정 요청 0  ·  반려 1" if locale == "ko" else "Total 2  ·  approved 1  ·  partial 0  ·  revise 0  ·  rejected 1"
    assert prefix in rendered
    assert call(repo, "check-handoff", packet["round_id"])["current"]
    assert contents(repo.review) == before
    assert not (repo.review / "ai").exists()


def test_preserve_review_ownership_and_scoped_text(repo, described):
    base, snapshot, cards = described
    a, b = hunk_index(snapshot).values()
    h = {"decision": "pending", "hunk_decisions": {
        a["id"]: {"content_sha256": a["content_sha256"], "decision": "revise", "note": "one edit"}}}
    write_decisions(repo, base, **{"C-001": h, "C-002": bound(b, "revise", "card edit")})
    notes = [note(a, "01234567-89ab-cdef-0123-456789abcde0", "question", "why?", resolved_at="yesterday"),
             note(a, "read", "understood", "", selection={"selected_text": "PRIVATE", "start_line": 1, "end_line": 1}),
             note(a, "second", "revision", "one edit", parent_id="01234567-89ab-cdef-0123-456789abcde0", previousLines=["SECRET"]),
             note(a, "01234567-89ab-cdef-0123-456789abcde1", "question", "explain", parent_id="second"),
             note(a, "last", "question", "follow up", parent_id="01234567-89ab-cdef-0123-456789abcde1")]
    cards["changes"][0]["feedback_answers"] = [
        {"note_id": "01234567-89ab-cdef-0123-456789abcde0", "answer": "a proposal"}, {"note_id": "01234567-89ab-cdef-0123-456789abcde1", "answer": "an answer"}]
    write_json(repo.review / "feedback.json", {"base_commit": base, "notes": notes})
    write_json(repo.review / "changes.json", cards)
    packet = call(repo, "export-handoff")
    folder = Path(packet["data"]).parent
    rows = read_json(folder / "discussion.json")["notes"]
    assert [r["status"] for r in rows] == ["resolved", "understood", "open", "answered", "open"]
    assert rows[0]["ai_answer"] == "a proposal" and rows[2]["parent_id"] == "01234567-89ab-cdef-0123-456789abcde0"
    assert rows[2]["reviewer_text"] == "one edit"
    assert rows[1]["selected_range"] == {"start_line": 1, "end_line": 1}
    assert not any(b"PRIVATE" in v or b"SECRET" in v for v in contents(folder).values())
    edits = read_json(folder / "revision-requests.json")
    assert edits["edit_authorized"] is False
    assert {e["reviewer_text"] for e in edits["requests"]} == {"card edit", "one edit"}
    assert len(edits["requests"]) == 2


def test_round_diff_and_cascade(repo, described):
    base, snapshot, data = described
    a, b = hunk_index(snapshot).values()
    data["changes"][1]["requires"] = ["C-001"]
    write_json(repo.review / "changes.json", data)
    write_decisions(repo, base, **{"C-001": bound(a), "C-002": bound(b)})
    first = call(repo, "export-handoff")
    original = contents(Path(first["data"]).parent)
    repo.put("a.py", b"edited again\n")
    delta = call(repo, "check-handoff", first["round_id"], ok=False)
    assert not delta["current"] and delta["delta"]["source_changed"]
    assert len(delta["delta"]["updated"]) == 2
    second = call(repo, "export-handoff")
    state = read_json(Path(second["data"]))
    assert state["counts"] == {"stale": 2}
    assert state["cards"][1]["stale_causes"] == ["C-001"]
    assert state["unclassified"][0]["path"] == "a.py"
    assert state["delta"] == delta["delta"]
    assert call(repo, "check-handoff", first["round_id"], ok=False)["reason"] == "superseded"
    assert call(repo, "check-handoff")["current"]
    assert original == contents(Path(first["data"]).parent)


def test_notes_only_and_all_steps_pending_final_confirmation(repo, described):
    base, snapshot, data = described
    a, b = hunk_index(snapshot).values()
    write_decisions(repo, base, **{"C-001": {"decision": "pending", "hunk_decisions": {
        a["id"]: {"decision": "approved", "content_sha256": a["content_sha256"]}}},
        "C-002": bound(b, "hold", "later")})
    packet = call(repo, "export-handoff")
    assert read_json(Path(packet["data"]))["counts"] == {"partial": 1, "hold": 1}
    write_json(repo.review / "feedback.json", {"base_commit": base, "notes": [note(a, "n", "question", "why")]})
    result = call(repo, "check-handoff", ok=False)
    assert result["delta"]["updated"][0]["fields"] == ["discussion"]
    assert not result["delta"]["source_changed"]


@pytest.mark.parametrize("bad", ["../escape", "round-/tmp", "round-" + "x"*32])
def test_no_arbitrary_paths(repo, described, bad):
    assert "Invalid" in call(repo, "check-handoff", bad, ok=False)["error"]


def test_corruption_and_lock(repo, described):
    packet = call(repo, "export-handoff")
    path = Path(packet["data"])
    path.write_text("{}")
    assert "changed" in call(repo, "check-handoff", ok=False)["error"]
    (repo.review / ".feedback.lock").mkdir()
    assert "writing" in call(repo, "export-handoff", ok=False)["error"]
    assert not (repo.review / ".cards.lock").exists()


def test_symlink_and_atomic_export(repo, described, tmp_path, monkeypatch):
    base, _, _ = described
    target = tmp_path / "outside"
    target.mkdir()
    link = repo.review / "handoff"
    try:
        link.symlink_to(target, target_is_directory=True)
    except OSError:
        pytest.skip("cannot make directory symlinks")
    with pytest.raises(ReviewError):
        rounds.run(repo.review, base)
    assert not list(target.iterdir())
    link.unlink()
    old = rounds.run(repo.review, base)
    def broken(folder):
        raise OSError("simulated full disk")
    monkeypatch.setattr(rounds, "copy_examples", broken)
    with pytest.raises(OSError):
        rounds.run(repo.review, base)
    assert read_json(link / "LATEST.json")["round_id"] == old["round_id"]
    assert len(list(link.iterdir())) == 2


def test_full_refresh_preserves_past_replies(repo, described):
    _, _, cards = described
    answer = {"note_id": "01234567-89ab-cdef-0123-456789abcdef", "answer": "First reply"}
    cards["changes"][0]["feedback_answers"] = [answer]
    write_json(repo.review / "changes.json", cards)
    incoming = repo.review / "draft.json"
    cards["changes"][0].pop("feedback_answers")
    write_json(incoming, cards)
    call(repo, "import", str(incoming))
    assert read_json(repo.review / "changes.json")["changes"][0]["feedback_answers"] == [answer]
    cards["changes"][0]["feedback_answers"] = [{**answer, "answer": "rewritten"}]
    write_json(incoming, cards)
    assert "previous answer" in call(repo, "import", str(incoming), ok=False)["error"]
    assert read_json(repo.review / "changes.json")["changes"][0]["feedback_answers"] == [answer]


@pytest.mark.parametrize("version", ["0.1.8", "0.1.9", "0.2.0", "0.3.0", "0.3.1", "0.4.0"])
def test_older_snapshot_is_not_invalidated_by_upgrade(repo, described, version):
    _, stored, _ = described
    stored["tool_version"] = version
    write_json(repo.review / "hunks.json", stored)
    before = contents(repo.review)
    assert call(repo, "validate")["ok"]
    call(repo, "export-handoff")
    assert contents(repo.review) == before
