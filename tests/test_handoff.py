import json

from change_review.storage import write_json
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
