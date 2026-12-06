"""Regression tests for concurrent reviews and selective AI revisions."""

from copy import deepcopy
from pathlib import Path

import pytest

from change_review import handoff
from change_review.feedback import export_feedback, import_feedback
from change_review.release import check_release, export_revise
from change_review.storage import read_json, write_json, ReviewError
from change_review.validation import change_status, parse_decisions
from test_validation import change


@pytest.fixture
def pair(tmp_path):
    review = tmp_path / ".change-review"
    review.mkdir()
    ids = ["h-11111111", "h-22222222"]
    cards = [change(f"C-{i:03d}", [hid]) for i, hid in enumerate(ids, 1)]
    cards[1]["requires"] = ["C-001"]
    data = {"schema_version": 2, "changes": cards}
    hunks = [
        {
            "id": hid,
            "kind": "text",
            "content_sha256": hid[2] * 64,
            "old_start": i,
            "old_lines": 1,
            "new_start": i,
            "new_lines": 1,
            "lines": [{"new_no": i, "old_no": i, "text": f"row {i}"}],
        }
        for i, hid in enumerate(ids, 1)
    ]
    current = {
        "base_commit": "f" * 40,
        "files": [{"path": "app", "old_path": None, "new_mode": "100644", "hunks": hunks}],
    }
    records = {
        card["id"]: {
            "decision": "approved",
            "bound_hunks": [{"id": h["id"], "content_sha256": h["content_sha256"]}],
        }
        for card, h in zip(cards, hunks)
    }
    write_json(review / "changes.json", data)
    write_json(review / "hunks.json", current)
    write_json(review / "decisions.json", {"base_commit": current["base_commit"], "decisions": records})
    return review, current, data


def reply(review, cards, **extra):
    path = review / "answer.json"
    write_json(path, {"schema_version": 2, "changes": cards, **extra})
    return path


def test_old_approval_remains_stale_after_prerequisite_reapproval(pair):
    directory, current, data = pair
    first = data["changes"][0]
    h = current["files"][0]["hunks"][0]
    h.update(id="h-33333333", content_sha256="3" * 64)
    first["hunks"] = [h["id"]]
    first["walkthrough"][0]["hunk"] = h["id"]
    assert import_feedback(directory, reply(directory, [first]), current)["ok"]
    records = read_json(directory / "decisions.json")["decisions"]
    records["C-001"] = {
        "decision": "approved",
        "bound_hunks": [{"id": h["id"], "content_sha256": h["content_sha256"]}],
    }
    assert change_status(data, records, current)["changes"][1]["stale_causes"] == ["C-001"]
    with pytest.raises(ReviewError, match="stale approval"):
        check_release(data, current, records, {})


@pytest.mark.parametrize("relation", ["requires", "conflicts", "release_unit", "related"])
def test_contract_changes_and_reading_links(pair, relation):
    directory, current, data = pair
    a, b = data["changes"]
    if relation == "requires":
        b["requires"] = []
    elif relation == "conflicts":
        b["requires"] = []
        a["conflicts"] = [b["id"]]
    elif relation == "release_unit":
        a["release_unit"] = b["release_unit"] = "shared"
    else:
        b["related"] = [{"id": a["id"], "reason": "Compare results."}]
    assert import_feedback(directory, reply(directory, [a, b]), current)["ok"]
    records = read_json(directory / "decisions.json")["decisions"]
    assert change_status(data, records, current)["changes"][1]["stale"] == (relation != "related")


def test_contention_and_failed_install_preserve_previous_generation(pair, monkeypatch):
    directory, current, data = pair
    before = {p: p.read_bytes() for p in directory.glob("*.json")}
    lock = directory / ".decisions.lock"
    lock.mkdir()
    data["changes"][0]["title"] = "A new title"
    path = reply(directory, data["changes"])
    with pytest.raises(ReviewError, match="writing decisions"):
        import_feedback(directory, path, current)
    assert all(p.read_bytes() == value for p, value in before.items())
    lock.rmdir()
    current["generated_at"] = "updated"

    def fail_last(file, value):
        assert lock.exists()
        if file.name == "changes.json":
            raise OSError("simulated interruption")
        write_json(file, value)

    monkeypatch.setattr(handoff, "write_json", fail_last)
    with pytest.raises(OSError):
        import_feedback(directory, path, current)
    assert all(p.read_bytes() == value for p, value in before.items())
    assert not list(directory.glob(".*.lock"))


def test_scope_and_selection_are_explicit(pair):
    directory, current, data = pair
    context = {
        "base_commit": current["base_commit"],
        "active_change_id": "C-001",
        "active_hunk_id": "h-11111111",
        "active_file": ".env",
        "active_line": 1,
        "selection": {"start_line": 1, "end_line": 1, "selected_text": "SECRET"},
        "open_notes": [{"change_id": "C-002", "text": "unrelated"}],
    }

    def packet(include=False):
        write_json(directory / "live-context.json", context)
        paths = export_feedback(directory, current, ["C-001"], include_selection=include)
        content = read_json(Path(paths["data"]))
        assert "SECRET" not in Path(paths["request"]).read_text() and "unrelated" not in str(content)
        assert len(content["current_diff"][0]["hunks"]) == 1
        return content.get("live_context")

    assert packet(True) is None
    context["active_file"] = "app"
    assert packet(True)["selection"] is None
    context["selection"]["selected_text"] = "row 1"
    assert packet()["selection"] is None
    assert packet(True)["selection"] == context["selection"]


def test_stale_packet_cannot_overwrite_newer_answer(pair):
    directory, current, data = pair

    def request():
        item = export_feedback(directory, current, ["C-001"])
        path = Path(item["data"])
        card = deepcopy(data["changes"][0])
        card["title"] = path.parent.name
        source = path.parent / "feedback-reply.json"
        write_json(source, {"schema_version": 2, "request_id": path.parent.name, "changes": [card]})
        return source

    earlier = request()
    latest = request()
    assert import_feedback(directory, latest, current, automatic=True)["ok"]
    with pytest.raises(ReviewError, match="changed since export"):
        import_feedback(directory, earlier, current, automatic=True)
    assert read_json(directory / "changes.json")["changes"][0]["title"] == latest.parent.name


@pytest.mark.parametrize("mode", ["revert", "split", "merge"])
def test_card_transitions_are_manual_and_archived(pair, mode):
    directory, current, data = pair
    a, b = data["changes"]
    if mode == "revert":
        current["files"][0]["hunks"].pop()
        transitions = {b["id"]: []}
        cards = []
    elif mode == "merge":
        transitions = {a["id"]: ["C-003"], b["id"]: ["C-003"]}
        cards = [change("C-003", a["hunks"] + b["hunks"])]
    else:
        extra = deepcopy(current["files"][0]["hunks"][1])
        extra.update(id="h-33333333", content_sha256="3" * 64)
        current["files"][0]["hunks"].append(extra)
        transitions = {b["id"]: ["C-003", "C-004"]}
        cards = [change("C-003", b["hunks"]), change("C-004", [extra["id"]])]
    file = reply(directory, cards, transitions=transitions)
    with pytest.raises(ReviewError, match="manual"):
        import_feedback(directory, file, current, automatic=True)
    result = import_feedback(directory, file, current, accept_transitions=True)
    assert result["ok"]
    assert read_json(Path(result["history"]))["transitions"] == transitions
    assert "C-002" not in read_json(directory / "decisions.json")["decisions"]
    assert not set(transitions).intersection(
        c["id"] for c in read_json(directory / "changes.json")["changes"]
    )


def test_step_revision_requires_note_and_appears_in_export(pair):
    directory, current, _ = pair
    path = directory / "decisions.json"
    records = read_json(path)
    entry = {"decision": "revise", "note": "", "content_sha256": "1" * 64}
    records["decisions"]["C-001"].update(decision="pending", hunk_decisions={"h-11111111": entry})
    with pytest.raises(ReviewError, match="revision note"):
        parse_decisions(records, current["base_commit"])
    entry["note"] = "Check the guard"
    write_json(path, records)
    result = export_revise(directory, current["base_commit"], current)
    assert "Check the guard" in Path(result["report"]).read_text()


@pytest.mark.parametrize("field,bad", [("approval_contract", {}), ("review_required", "false"), ("decision", [])])
def test_reject_malformed_snapshot(pair, field, bad):
    directory, current, _ = pair
    saved = read_json(directory / "decisions.json")
    saved["decisions"]["C-002"][field] = bad
    with pytest.raises(ReviewError, match="invalid"):
        parse_decisions(saved, current["base_commit"])


def test_regenerate_preserves_legacy_approval(pair):
    directory, current, data = pair
    h = current["files"][0]["hunks"][0]
    h.update(id="h-33333333", content_sha256="3" * 64)
    handoff.save_snapshot(directory, current)
    records = read_json(directory / "decisions.json")["decisions"]
    assert records["C-002"]["dependency_hunks"]["C-001"][0]["id"] == "h-11111111"
    assert records["C-001"]["approved_hunks"][0]["id"] == "h-11111111"


@pytest.mark.parametrize("name", ["question", "revision", "revert", "split", "merge"])
def test_examples_preview_then_import(pair, name):
    directory, current, data = pair
    example = read_json(Path(".agents/skills/changeinbox/references") / (name + ".json"))
    a, b = data["changes"]
    b["requires"] = []
    if name in ("split", "revert"):
        data["changes"] = [change("C-001", a["hunks"] + b["hunks"])]
    write_json(directory / "changes.json", data)
    if name in ("question", "revision"):
        note = dict(id="00000000-0000-4000-8000-000000000001", change_id="C-001", kind=name,
                    hunk_id=a["hunks"][0], path="app", line=1, text="Retry?", content_sha256="1" * 64)
        write_json(directory / "feedback.json", dict(base_commit=current["base_commit"], notes=[note]))
    packet = Path(export_feedback(directory, current, [c["id"] for c in data["changes"]])["data"])
    example["request_id"] = packet.parent.name
    if name == "revision":
        current["files"][0]["hunks"][0].update(id="h-33333333", content_sha256="3" * 64)
    if name == "revert":
        current["files"] = []
    draft = packet.parent / "draft.json"
    write_json(draft, example)
    def files():
        return {f: f.read_bytes() for f in directory.rglob("*") if f.is_file()}
    before = files()
    result = import_feedback(directory, draft, current, dry_run=True)
    assert result["ok"] and result["preview"], result
    assert result["manual_required"] == ("transitions" in example)
    assert before == files()
    assert import_feedback(directory, draft, current, accept_transitions=True)["ok"]


def test_validate_reply_cli_is_read_only(repo):
    repo.put("test.py", b"first = 1\n")
    base = repo.commit()
    assert repo.cli("init", "--base", base).returncode == 0
    repo.put("test.py", b"first = 2\n")
    from change_review.hunks import snapshot
    snap = snapshot(repo.root, base)
    card = change("C-001", [snap["files"][0]["hunks"][0]["id"]])
    write_json(repo.review / "changes.json", {"schema_version": 2, "changes": [card]})
    packet = Path(export_feedback(repo.review, snap, ["C-001"])["data"])
    card["title"] = "Review default"
    draft = reply(repo.review, [card], request_id=packet.parent.name)
    before = (repo.review / "changes.json").read_bytes()
    assert repo.cli("validate-reply", str(draft), "--json").returncode == 0
    card["hunks"] = []
    reply(repo.review, [card], request_id=packet.parent.name)
    assert repo.cli("validate-reply", str(draft)).returncode != 0
    assert (repo.review / "changes.json").read_bytes() == before


def test_reply_preview_rejects_missing_answer_late_reply_and_rewrite(pair):
    directory, current, data = pair
    card = data["changes"][0]
    nid = "00000000-0000-4000-8000-000000000001"
    note = dict(id=nid, change_id=card["id"], kind="question", hunk_id=card["hunks"][0],
                path="app", line=1, text="Why?", content_sha256="1" * 64)
    def save():
        write_json(directory / "feedback.json", dict(base_commit=current["base_commit"], notes=[note]))
    save()
    packet = Path(export_feedback(directory, current, [card["id"]])["data"])
    draft = reply(directory, [card], request_id=packet.parent.name)
    with pytest.raises(ReviewError, match="Missing answers"):
        import_feedback(directory, draft, current, dry_run=True)
    card["feedback_answers"] = [{"note_id": nid, "answer": "First"}]
    draft = reply(directory, [card], request_id=packet.parent.name)
    note["requested_id"] = "feedback-cc22dd"
    save()
    with pytest.raises(ReviewError, match="newer request"):
        import_feedback(directory, draft, current, dry_run=True)
    note["requested_id"] = packet.parent.name
    save()
    assert import_feedback(directory, draft, current)["ok"]
    new = Path(export_feedback(directory, current, [card["id"]])["data"])
    assert read_json(new)["open_note_ids"] == []
    card["feedback_answers"][0]["answer"] = "Rewrite"
    with pytest.raises(ReviewError, match="Preserve previous"):
        import_feedback(directory, reply(directory, [card], request_id=new.parent.name), current, dry_run=True)
