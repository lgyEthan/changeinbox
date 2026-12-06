import json
from pathlib import Path

import pytest

from change_review.authoring import skill_text
from change_review.hunks import hunk_index, snapshot
from change_review.storage import read_json, write_json
from test_validation import change


@pytest.mark.parametrize("locale", ["en", "ko"])
def test_feedback_packet_carries_skill_and_preserves_note_through_reply(repo, locale):
    lines = [f"line {i}\n" for i in range(1, 51)]
    repo.put("code.txt", "".join(lines).encode())
    base = repo.commit()
    assert repo.cli("init", "--base", base).returncode == 0
    lines[39] = "edited line 40\n"
    repo.put("code.txt", "".join(lines).encode())
    hunk, = hunk_index(snapshot(repo.root, base)).values()
    notes = {"base_commit": base, "notes": [{
        "id": "01234567-89ab-cdef-0123-456789abcdef", "change_id": "C-001", "hunk_id": hunk["id"],
        "content_sha256": hunk["content_sha256"], "path": "code.txt", "line": 40,
        "offset": 40 - hunk["new_start"], "kind": "question", "text": "What reads this value?",
    }]}
    write_json(repo.review / "feedback.json", notes)
    card = change("C-001", [hunk["id"]])
    card["numeric_impact"] = "possible"
    card["verified"][0]["evidence"] = {"kind": "measurement", "ref": "pytest tests/bench.py", "before": 25, "after": 20}
    write_json(repo.review / "changes.json", {"schema_version": 2, "changes": [card]})
    write_json(repo.review / "config.json", {"base_commit": base, "presentation": {"locale": locale}})
    repo.put("code.txt", ("inserted\n" + "".join(lines)).encode())
    current = snapshot(repo.root, base)
    inserted, = hunk_index(current).keys() - {hunk["id"]}
    other = change("C-002", [inserted])
    write_json(repo.review / "changes.json", {"schema_version": 2, "changes": [card, other]})

    result = repo.cli("export-feedback", "--json")
    assert result.returncode == 0, result.stdout
    packet = json.loads(result.stdout)
    assert Path(packet["skill"]).read_text(encoding="utf-8") == skill_text()
    request = Path(packet["request"]).read_text(encoding="utf-8")
    expected = "첨부한 SKILL.md를 적용해줘" if locale == "ko" else "Use the attached SKILL.md"
    assert expected in request and "code.txt:L41" in request
    exported = read_json(Path(packet["data"]))
    assert exported["review_status"][0]["numeric_impact_unverified"]
    assert exported["cards"][0]["verified"] == card["verified"]
    assert exported["notes"][0]["current_line"] == 41
    assert exported["notes"][0]["side"] == "new"
    assert exported["notes"][0]["outdated"] is False

    card["feedback_answers"] = [{"note_id": notes["notes"][0]["id"], "answer": "The report reads the updated value."}]
    destination = repo.review / "feedback-reply.json"
    write_json(destination, {"schema_version": 2, "changes": [card]})
    imported = repo.cli("import", str(destination), "--feedback", "--json")
    assert imported.returncode == 0, imported.stdout
    assert read_json(repo.review / "changes.json")["changes"] == [card, other]
    assert read_json(repo.review / "feedback.json") == notes


@pytest.mark.parametrize("renamed", [False, True])
def test_feedback_preserves_both_sides_when_working_tree_lines_move(repo, renamed):
    old_path = "src/old.txt"
    new_path = "src/new.txt" if renamed else old_path
    lines = [f"unique line {i}\n" for i in range(1, 61)]
    repo.put(old_path, "".join(lines).encode())
    base = repo.commit()
    assert repo.cli("init", "--base", base).returncode == 0
    if renamed:
        (repo.root / old_path).unlink()
    lines[39] = "replacement line\n"
    repo.put(new_path, "".join(lines).encode())
    original, = snapshot(repo.root, base)["files"]
    assert original["old_path"] == (old_path if renamed else None)
    hunk = next(hunk for hunk in original["hunks"] if hunk["kind"] == "text")
    write_json(repo.review / "changes.json", {"schema_version": 2, "changes": [change("C-001", [hunk["id"]])]})
    notes = [
        {"id": side, "change_id": "C-001", "hunk_id": hunk["id"], "content_sha256": hunk["content_sha256"],
         "side": side, "path": name, "line": 40, "offset": 40 - hunk[side + "_start"],
         "kind": "question", "text": "Explain this side of the change."}
        for side, name in (("old", old_path), ("new", new_path))
    ]
    write_json(repo.review / "feedback.json", {"base_commit": base, "notes": notes})
    original_feedback = (repo.review / "feedback.json").read_bytes()
    repo.put(new_path, ("inserted before the hunk\n" + "".join(lines)).encode())

    result = repo.cli("export-feedback", "--json")
    assert result.returncode == 0, result.stdout
    paths = json.loads(result.stdout)
    packet = read_json(Path(paths["data"]))
    baseline, working = packet["notes"]
    assert baseline == {**notes[0], "current_line": 40, "outdated": False}
    assert working == {**notes[1], "current_line": 41, "outdated": False}
    assert packet["current_diff"][0]["old_path"] == original["old_path"]
    request = Path(paths["request"]).read_text(encoding="utf-8")
    assert f"BASE · `{old_path}:L40`" in request
    assert f"Working tree · `{new_path}:L41`" in request
    assert (repo.review / "feedback.json").read_bytes() == original_feedback


def test_legacy_deletion_note_retains_base_side_when_outdated(repo):
    content = b"previously present\n"
    source = repo.put("deleted.txt", content)
    base = repo.commit()
    source.unlink()
    assert repo.cli("prepare", "--base", base).returncode == 0
    hunk, = hunk_index(read_json(repo.review / "hunks.json")).values()
    card = change("C-001", [hunk["id"]])
    write_json(repo.review / "changes.json", {"schema_version": 2, "changes": [card]})
    note = {"id": "legacy", "change_id": card["id"], "hunk_id": hunk["id"],
            "content_sha256": hunk["content_sha256"], "path": "deleted.txt", "line": 1,
            "offset": 0, "kind": "question", "text": "Why did this disappear?"}
    write_json(repo.review / "feedback.json", {"base_commit": base, "notes": [note]})

    for current_line in (1, None):
        result = repo.cli("export-feedback", "--json")
        assert result.returncode == 0, result.stdout
        paths = json.loads(result.stdout)
        assert read_json(Path(paths["data"]))["notes"] == [
            {**note, "side": "old", "current_line": current_line, "outdated": current_line is None}]
        assert "BASE · `deleted.txt:L1`" in Path(paths["request"]).read_text(encoding="utf-8")
        source.write_bytes(content)


def test_feedback_reply_preserves_release_reason_only_for_same_unit(repo):
    repo.put("code.txt", b"old\n")
    base = repo.commit()
    repo.put("code.txt", b"new\n")
    assert repo.cli("init", "--base", base).returncode == 0
    card = change("C-001", list(hunk_index(snapshot(repo.root, base))))
    source = repo.review / "feedback-reply.json"
    original = {**card, "release_unit": "first", "release_reason": "The caller and callee agree on the result format."}
    write_json(repo.review / "changes.json", {"schema_version": 2, "changes": [original]})

    def import_card(reply):
        write_json(source, {"schema_version": 2, "changes": [reply]})
        result = repo.cli("import", str(source), "--feedback", "--json")
        assert result.returncode == 0, result.stdout
        return read_json(repo.review / "changes.json")["changes"][0]

    assert import_card(card) == original
    moved = {**card, "release_unit": "second"}
    assert import_card(moved) == moved


def test_answer_on_one_card_survives_an_unrelated_source_edit(repo):
    for name in ("a", "b"):
        repo.put(name, b"base\n")
    base = repo.commit()
    for name in ("a", "b"):
        repo.put(name, b"edit\n")
    assert repo.cli("prepare", "--base", base).returncode == 0
    initial = read_json(repo.review / "hunks.json")
    cards = [change(f"C-{i:03}", [f["hunks"][0]["id"]]) for i, f in enumerate(initial["files"], 1)]
    packet = {"schema_version": 2, "changes": cards}
    name = repo.review / "ai/changes.json"
    write_json(name, packet)
    assert repo.cli("import", str(name)).returncode == 0
    repo.put("b", b"newer edit\n")
    change_a = {**cards[0], "title": "Explain the first change"}
    write_json(name, {"schema_version": 2, "changes": [change_a]})
    reply = repo.cli("import", str(name), "--feedback", "--json")
    assert reply.returncode == 0, reply.stdout
    assert read_json(repo.review / "changes.json")["changes"] == [change_a, cards[1]]
    state = json.loads(repo.cli("status", "--json").stdout)
    assert [s["id"] for s in state["changes"] if s["stale"]] == ["C-002"]
    assert len(state["unclassified"]) == 1
    assert repo.cli("validate").returncode != 0
    # A reply about the stale card must bind current source before import.
    write_json(name, {"schema_version": 2, "changes": [cards[1]]})
    assert repo.cli("import", str(name), "--feedback").returncode != 0


def test_feedback_reply_after_code_edit_shifts_other_cards_and_marks_only_edited_hunk_stale(repo):
    lines = [f"line_{i} = {i}\n" for i in range(1, 101)]
    repo.put("app.py", "".join(lines).encode())
    base = repo.commit()
    lines[4] = "line_5 = 50\n"
    lines[39] = "line_40 = 400\n"
    lines[79] = "line_80 = 800\n"
    repo.put("app.py", "".join(lines).encode())
    assert repo.cli("prepare", "--base", base).returncode == 0
    initial = read_json(repo.review / "hunks.json")
    h1, h2, h3 = initial["files"][0]["hunks"]

    c1 = change("C-001", [h1["id"], h2["id"]])
    c1["walkthrough"][0]["line"] = 5
    c1["walkthrough"][1]["line"] = 40
    c2 = change("C-002", [h3["id"]])
    c2["walkthrough"][0]["line"] = 80
    c2["requires"] = ["C-001"]
    write_json(repo.review / "changes.json", {"schema_version": 2, "changes": [c1, c2]})

    # User approved h1 (kept), marked h2 revise with a note, and approved dependent C-002.
    note_id = "11111111-2222-3333-4444-555555555555"
    write_json(repo.review / "feedback.json", {"base_commit": base, "notes": [{
        "id": note_id, "change_id": "C-001", "hunk_id": h2["id"], "content_sha256": h2["content_sha256"],
        "side": "new", "path": "app.py", "line": 40, "offset": 40 - h2["new_start"],
        "kind": "revision", "text": "Use 401 and add a guard comment.",
    }]})
    write_json(repo.review / "decisions.json", {
        "base_commit": base,
        "decisions": {
            "C-001": {
                "decision": "pending", "note": "", "bound_hunks": [],
                "hunk_decisions": {
                    h1["id"]: {"decision": "approved", "note": "", "content_sha256": h1["content_sha256"]},
                    h2["id"]: {"decision": "revise", "note": "Use 401", "content_sha256": h2["content_sha256"]},
                },
            },
            "C-002": {
                "decision": "approved", "note": "",
                "bound_hunks": [{"id": h3["id"], "content_sha256": h3["content_sha256"]}],
                "dependency_hunks": {"C-001": [
                    {"id": h1["id"], "content_sha256": h1["content_sha256"]},
                    {"id": h2["id"], "content_sha256": h2["content_sha256"]},
                ]},
            },
        },
    })
    write_json(repo.review / "live-context.json", {
        "schema_version": 1, "base_commit": base, "active_change_id": "C-001",
        "active_hunk_id": h2["id"], "active_file": "app.py", "active_side": "new", "active_line": 40,
        "selection": {"start_line": 40, "end_line": 40, "selected_text": "line_40 = 400"},
    })

    # Export feedback includes live-context and writes LATEST_FEEDBACK.md.
    exported = json.loads(repo.cli("export-feedback", "--json").stdout)
    assert "app.py:L40" in Path(exported["request"]).read_text(encoding="utf-8")
    assert "approved 1/2" in (repo.review / "ai" / "LATEST_FEEDBACK.md").read_text(encoding="utf-8")
    assert read_json(Path(exported["data"]))["live_context"]["active_line"] == 40

    # AI edits h2 (inserting 2 lines so h3 in C-002 shifts down by +2!) while leaving h1 untouched.
    lines[39] = "# guard\n# detail\nline_40 = 401\n"
    repo.put("app.py", "".join(lines).encode())
    fresh = snapshot(repo.root, base)
    nh1, nh2, nh3 = fresh["files"][0]["hunks"]
    assert nh1["id"] == h1["id"] and nh2["id"] != h2["id"] and nh3["id"] == h3["id"]

    updated_c1 = change("C-001", [nh1["id"], nh2["id"]])
    updated_c1["walkthrough"][0]["line"] = 5
    updated_c1["walkthrough"][1]["line"] = 42
    updated_c1["feedback_answers"] = [{"note_id": note_id, "answer": "Updated line_40 to 401 with guard comments."}]
    reply_file = repo.review / "ai" / "feedback-reply.json"
    write_json(reply_file, {"schema_version": 2, "changes": [updated_c1]})

    imported = repo.cli("import", str(reply_file), "--feedback", "--json")
    assert imported.returncode == 0, imported.stdout
    installed = read_json(repo.review / "changes.json")["changes"]
    # C-002's walkthrough line was automatically shifted from 80 -> 82!
    assert installed[1]["walkthrough"][0]["line"] == 82

    # Check resulting status:
    # - h1 in C-001 stays approved!
    # - nh2 in C-001 is stale (needs re-review after AI edit)!
    # - C-002 (dependent on C-001) is automatically raised to stale!
    st = json.loads(repo.cli("status", "--json").stdout)
    s1, s2 = st["changes"]
    assert s1["hunk_states"][nh1["id"]] == "approved"
    assert s1["hunk_states"][nh2["id"]] == "stale"
    assert s1["stale"] is True
    assert s2["stale"] is True and s2["stale_causes"] == ["C-001"]
