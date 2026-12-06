import json
import os

import pytest

from change_review.storage import ReviewError, read_json, write_json
from test_validation import change


def test_prepare_before_installing_an_ai_response(repo):
    repo.put("src/endpoint.mjs", b"export const endpoint = '/v1';\n")
    base = repo.commit()
    repo.put("src/endpoint.mjs", b"export const endpoint = '/v2';\n")
    repo.put("image.bin", b"\0image")
    repo.put(".gitignore", b".env\n")
    repo.put(".env", b"SECRET=not-exported")
    res = repo.cli("prepare", "--base", base, "--json")
    assert res.returncode == 0, res.stdout
    exported = json.loads(res.stdout)
    assert exported["count"] == 3
    request = (repo.review / "ai/REQUEST.md").read_text()
    assert "changes.schema.json" in request and "approval" in request
    handoff = (repo.review / "ai/review-input.json").read_bytes()
    data = json.loads(handoff)
    assert data["base_commit"] == base
    assert b"patch_base64" not in handoff and b"not-exported" not in handoff
    assert {file["path"] for file in data["files"]} == {"src/endpoint.mjs", "image.bin", ".gitignore"}
    assert not (repo.review / "changes.json").exists()
    assert b".change-review" not in repo.git("status", "--porcelain", "-uall")


def test_import_is_atomic_when_response_is_invalid_or_stale(repo):
    repo.put("src/endpoint.mjs", b"export const endpoint = '/v1';\n")
    base = repo.commit()
    repo.put("src/endpoint.mjs", b"export const endpoint = '/v2';\n")
    assert repo.cli("prepare", "--base", base).returncode == 0
    payload = json.loads((repo.review / "ai/review-input.json").read_bytes())
    ids = [item["id"] for f in payload["files"] for item in f["hunks"]]
    response = repo.review / "ai/changes.json"
    write_json(response, {"schema_version": 2, "changes": [change("C-001", ids)]})
    good = repo.cli("validate", "--input", str(response), "--json")
    assert good.returncode == 0, good.stdout
    assert not (repo.review / "changes.json").exists()
    imported = repo.cli("import", str(response), "--json")
    assert imported.returncode == 0 and json.loads(imported.stdout)["count"] == 1
    before = (repo.review / "changes.json").read_bytes()
    assert not (repo.review / "decisions.json").exists()
    repo.put("src/endpoint.mjs", b"export const endpoint = '/different';\n")
    stale = repo.cli("import", str(response), "--json")
    assert stale.returncode == 1 and "unknown-hunk" in {e["code"] for e in json.loads(stale.stdout)["errors"]}
    assert (repo.review / "changes.json").read_bytes() == before


def test_feedback_merge_updates_only_target_and_preserves_group_and_answers(repo):
    for path in ("one", "two"):
        repo.put(path, b"before\n")
    base = repo.commit()
    for path in ("one", "two"):
        repo.put(path, b"after\n")
    assert repo.cli("prepare", "--base", base).returncode == 0
    payload = json.loads((repo.review / "ai/review-input.json").read_bytes())
    first, second = [change(f"C-{i:03}", [file["hunks"][0]["id"]])
                     for i, file in enumerate(payload["files"], 1)]
    note_id = "01234567-89ab-cdef-0123-456789abcdef"
    first.update(review_group="Caller and callee", release_unit="Caller ABI", requires=[second["id"]],
                 require_reasons=[{"id": second["id"], "reason": "Consumes output."}],
                 feedback_answers=[{"note_id": note_id, "answer": "Previous reply"}])
    original = {"schema_version": 2, "changes": [first, second]}
    write_json(repo.review / "changes.json", original)
    updated = {k: v for k, v in first.items() if k not in ("review_group", "release_unit", "require_reasons", "feedback_answers")}
    updated.update(requires=[], title="Independent caller")
    reply = repo.review / "ai/reply.json"
    write_json(reply, {"schema_version": 2, "changes": [updated]})
    lock = repo.review / ".cards.lock"
    lock.mkdir()
    busy = repo.cli("import", "--feedback", str(reply), "--json")
    assert busy.returncode and "writing cards" in json.loads(busy.stdout)["error"]
    assert json.loads((repo.review / "changes.json").read_bytes()) == original
    lock.rmdir()
    imported = repo.cli("import", "--feedback", str(reply), "--json")
    assert imported.returncode == 0, imported.stdout
    merged = json.loads((repo.review / "changes.json").read_bytes())["changes"]
    assert merged == [{**updated, "review_group": first["review_group"], "release_unit": "Caller ABI",
                       "require_reasons": [], "feedback_answers": first["feedback_answers"]}, second]


@pytest.mark.skipif(not hasattr(os, "mkfifo"), reason="Requires POSIX named pipes")
def test_review_input_requires_regular_file(tmp_path):
    path = tmp_path / "response.json"
    os.mkfifo(path)
    with pytest.raises(ReviewError, match="regular review file"):
        read_json(path)


def test_prepare_ships_installed_skill_and_fingerprints_content(repo):
    from change_review.authoring import skill_text

    repo.put("module.py", b"default = 1\n")
    base = repo.commit()
    repo.put("module.py", b"default = 2\n")
    review = repo.review / "ai"
    def prepare():
        proc = repo.cli("prepare", "--base", base, "--json")
        assert proc.returncode == 0, proc.stdout
        assert (review / "SKILL.md").read_text() == skill_text()
        assert (review / "REQUEST.md").read_text().endswith(skill_text())
        return read_json(review / "review-input.json")["input_sha256"]
    first = prepare()
    assert len(first) == 64 and first == prepare()
    repo.put("module.py", b"default = 3\n")
    assert first != prepare()


def test_refreshing_author_handoff_preserves_installed_source_until_import(repo):
    repo.put("m.py", b"default = 1\n")
    base = repo.commit()
    repo.put("m.py", b"default = 2\n")
    assert repo.cli("prepare", "--base", base).returncode == 0
    handoff = repo.review / "ai"
    first = read_json(handoff / "review-input.json")
    path = handoff / "changes.json"
    key = first["files"][0]["hunks"][0]["id"]
    write_json(path, {"schema_version": 2, "changes": [change("C-001", [key])]})
    assert repo.cli("import", str(path)).returncode == 0
    source = read_json(repo.review / "hunks.json")
    repo.put("m.py", b"default = 3\n")
    assert repo.cli("prepare").returncode == 0
    assert read_json(repo.review / "hunks.json") == source
    assert read_json(handoff / "review-input.json")["input_sha256"] != first["input_sha256"]
