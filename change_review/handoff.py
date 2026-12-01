"""Prepare review input for an external author and validate the returned cards."""

from importlib.resources import files

from .storage import ReviewError, read_json, write_json, write_text
from .validation import SCHEMA, validate_changes

AUTHORING = files("change_review").joinpath("authoring.md")


def prepare(directory, current):
    output = directory / "ai"
    if output.is_symlink():
        raise ReviewError("The AI handoff directory must be inside .change-review")
    output.mkdir(exist_ok=True)
    # The installed plugin can inspect the full Git snapshot. The author only
    # needs the changed hunks, without Git's raw binary patches.
    selected = [{key: value for key, value in entry.items() if key != "patch_base64"} for entry in current["files"]]
    payload = {"schema_version": 1, "base_commit": current["base_commit"], "files": selected}
    request = """# Explain these Git changes for review

Read the attached `review-input.json` and `changes.schema.json`. Follow the authoring instructions below.

Return one JSON document named `changes.json`. In a workspace-aware AI, save it to `.change-review/ai/changes.json`.
If you cannot write files, return the JSON as your artifact. The user will import that file in ChangeInbox.

"""
    write_json(directory / "hunks.json", current)
    write_json(output / "review-input.json", payload)
    write_json(output / "changes.schema.json", SCHEMA)
    write_text(output / "REQUEST.md", request + AUTHORING.read_text(encoding="utf-8"))
    return {"ok": True, "request": str(output / "REQUEST.md"), "input": str(output / "review-input.json"),
            "schema": str(output / "changes.schema.json"), "count": sum(len(entry["hunks"]) for entry in selected)}


def validate_input(path, current):
    data = read_json(path)
    result = validate_changes(data, current)
    return data, {**result, "ok": not result["errors"], "checks": [], "checks_requested": False}


def import_cards(directory, path, current):
    data, result = validate_input(path, current)
    result["count"] = 0
    if result["ok"]:
        write_json(directory / "hunks.json", current)
        write_json(directory / "changes.json", data)
        result["count"] = len(data["changes"])
    return result
