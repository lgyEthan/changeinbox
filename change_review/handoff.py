"""Prepare review input for an external author and validate the returned cards."""

import hashlib
from contextlib import contextmanager, ExitStack
from uuid import uuid4

from .authoring import copy_examples, skill_text
from .evidence import read_probe
from .media import collect_media
from .storage import ReviewError, is_collection, json_text, read_json, write_json, write_text
from .validation import SCHEMA, approval_contracts, dependency_ids, parse_decisions, validate_changes


def prepare(directory, current):
    output = directory / "ai"
    if output.is_symlink():
        raise ReviewError("The AI handoff directory must be inside .change-review")
    output.mkdir(exist_ok=True)
    # The installed plugin can inspect the full Git snapshot. The author only
    # needs the changed hunks, without Git's raw binary patches.
    selected = [{key: value for key, value in entry.items() if key != "patch_base64"} for entry in current["files"]]
    payload = {"schema_version": 1, "base_commit": current["base_commit"], "files": selected}
    payload["comparison"] = "base-to-working-tree"
    payload["input_sha256"] = hashlib.sha256(json_text(selected, indent=None).encode("utf-8")).hexdigest()
    skill = skill_text()
    request = """# Explain these Git changes for review

Read the attached `review-input.json` and `changes.schema.json`. Use the attached SKILL.md. The same instructions are included below for single-document readers.

Save one JSON document (`changes.json`) to `.change-review/ai/changes.json` (Return one JSON document). For executed checks, include the checkout-relative probe files and their original `.change-review/evidence/` records. Keep the same relative layout when returning artifacts from a different checkout.
If you only have the supplied diff, return the cards and describe which checks still need a runnable checkout. The reviewer imports the JSON in PatchHutch.

"""
    config = read_json(directory / "config.json", optional=True) or {}
    presentation = config.get("presentation") or {}
    if isinstance(presentation, dict) and presentation.get("locale") == "ko":
        request = """# 변경 코드를 검토할 수 있도록 한국어로 설명해 주세요

첨부한 SKILL.md의 Mode A를 따르세요. review-input.json과 changes.schema.json을 읽고 작업별로 검토 카드를 작성하세요.
카드 설명과 질문은 한국어로 작성하고 코드, 경로, 식별자와 인용한 메모는 원문을 유지하세요.
changes.json 하나를 .change-review/ai/changes.json에 저장하세요. 실행한 검증은 스크립트와 .change-review/evidence/ 원본을 같은 상대 경로로 보존하세요.
실행 환경이 없으면 남은 검증 방법을 명시하세요. 검토자가 결과를 가져와 승인합니다.

"""
    # Installed cards still refer to their last imported lines until the
    # reviewer accepts a replacement. The handoff always uses current source.
    if not (directory / "changes.json").exists() or not (directory / "hunks.json").exists():
        write_json(directory / "hunks.json", current)
    write_json(output / "review-input.json", payload)
    write_json(output / "changes.schema.json", SCHEMA)
    copy_examples(output)
    write_text(output / "SKILL.md", skill)
    write_text(output / "REQUEST.md", request + skill)
    return {"ok": True, "request": str(output / "REQUEST.md"), "input": str(output / "review-input.json"),
            "schema": str(output / "changes.schema.json"), "skill": str(output / "SKILL.md"), "count": sum(len(entry["hunks"]) for entry in selected)}


def validate_input(path, current, *, collection=False, root=None):
    data = read_json(path)
    return data, validation_report(data, current, collection=collection, root=root)


def validation_report(data, current, *, collection, root=None):
    result = validate_changes(data, current, collection=collection)
    report = {**result, "ok": not result["errors"], "checks": [], "checks_requested": False}
    if root is not None and report["ok"]:
        _, missing = collect_media(root / ".change-review", data)
        report["errors"].extend(missing)
        report["ok"] = not report["errors"]
        ready, unavailable = 0, []
        for card in data["changes"]:
            for number, claim in enumerate(card["verified"], 1):
                try:
                    read_probe(root, claim["evidence"]["ref"])
                except ReviewError as exc:
                    unavailable.append({"change": card["id"], "item": number, "reason": str(exc)})
                else:
                    ready += 1
        report["evidence_capture"] = {"ready": ready, "unavailable": unavailable}
    return report


@contextmanager
def card_lock(directory):
    # All cross-file updates acquire these in the same order as a rebind.
    with ExitStack() as stack:
        for name in ("cards", "decisions", "feedback"):
            lock = directory / f".{name}.lock"
            try:
                lock.mkdir()
            except FileExistsError:
                raise ReviewError(f"Another review window is writing {name}. Retry after it finishes.") from None
            stack.callback(lock.rmdir)
        yield


def write_bundle(updates):
    """Restore the previous generation if a later atomic file replacement fails."""
    previous = {path: read_json(path, optional=True) for path in updates}
    written = []
    try:
        for path, value in updates.items():
            if previous[path] != value:
                write_json(path, value)
                written.append(path)
    except BaseException:
        for path in reversed(written):
            if previous[path] is None:
                path.unlink(missing_ok=True)
            else:
                write_json(path, previous[path])
        raise


def import_cards(directory, path, current, *, rebind=False):
    with card_lock(directory):
        data = read_json(path)
        if rebind:
            if not isinstance(data, dict) or data.get("previous") != read_json(directory / "changes.json"):
                raise ReviewError("The cards changed before rebind. Refresh and retry.")
            data = data.get("next")
        return install_cards(directory, data, current)


def _snapshot_parts(snapshot):
    if not isinstance(snapshot, dict):
        return {}
    result = {}
    for entry in snapshot.get("files", []):
        meta = {key: entry.get(key) for key in ("path", "old_path", "old_mode", "new_mode", "status")}
        for hunk in entry.get("hunks", []):
            result[hunk["id"]] = {**hunk, **meta}
    return result


def _preserve_decision_snapshots(directory, current, original, data):
    """Read the last installed comparison under the decisions lock, before replacing it."""
    base = current["base_commit"]
    stored = read_json(directory / "hunks.json", optional=True)
    decisions_data = read_json(directory / "decisions.json", optional=True)
    records = parse_decisions(decisions_data, base)
    prior = _snapshot_parts(stored if stored and stored.get("base_commit") == base else None)
    live = _snapshot_parts(current)
    old_cards = {c["id"]: c for c in original["changes"]}
    contracts = approval_contracts(original["changes"])
    remaining = {c["id"] for c in data["changes"]}
    for key, record in list(records.items()):
        if key not in remaining:
            del records[key]
            continue
        if key not in old_cards:
            record["review_required"] = True
            continue
        if record["decision"] == "approved" or any(
                item.get("decision") == "approved" for item in (record.get("hunk_decisions") or {}).values()):
            record.setdefault("approval_contract", contracts[key])
            if record.get("dependency_hunks") is None:
                dependencies = {}
                for dep in sorted(dependency_ids(key, contracts)):
                    ids = old_cards.get(dep, {}).get("hunks", [])
                    if not ids or any(hid not in prior for hid in ids):
                        record["review_required"] = True
                    dependencies[dep] = [{"id": hid, "content_sha256": prior[hid]["content_sha256"]}
                                         for hid in ids if hid in prior]
                record["dependency_hunks"] = dependencies
        bound = record.get("bound_hunks") or []
        h_decisions = record.get("hunk_decisions")
        # If any bound hunk disappeared or changed, archive prior snapshots so
        # edited hunks stay distinguishable from untouched approved hunks.
        changed_bound = [
            entry for entry in bound
            if isinstance(entry, dict) and entry.get("id") in prior
            and (entry["id"] not in live or live[entry["id"]]["content_sha256"] != entry.get("content_sha256"))
        ]
        if changed_bound:
            existing_approved = {part.get("id"): part for part in (record.get("approved_hunks") or []) if isinstance(part, dict)}
            if record.get("decision") == "approved":
                for entry in bound:
                    hid = entry.get("id")
                    if hid in prior and hid not in existing_approved:
                        existing_approved[hid] = prior[hid]
                if existing_approved:
                    record["approved_hunks"] = list(existing_approved.values())
                if not isinstance(h_decisions, dict) or not h_decisions:
                    seeded = {}
                    for entry in bound:
                        hid = entry.get("id")
                        part = prior.get(hid)
                        if part:
                            seeded[hid] = {
                                "decision": "approved",
                                "note": "",
                                "decided_at": record.get("decided_at", ""),
                                "content_sha256": entry["content_sha256"],
                                "path": part["path"],
                                "old_path": part["old_path"],
                                "kind": part["kind"],
                                "old_start": part["old_start"],
                                "old_lines": part["old_lines"],
                                "approved_hunk": part,
                            }
                    if seeded:
                        record["hunk_decisions"] = seeded
                        h_decisions = seeded
        if isinstance(h_decisions, dict):
            for hid, entry in h_decisions.items():
                if not isinstance(entry, dict) or hid not in prior:
                    continue
                if hid not in live or live[hid]["content_sha256"] != entry.get("content_sha256"):
                    part = prior[hid]
                    if "approved_hunk" not in entry:
                        entry["approved_hunk"] = part
                    for key in ("path", "old_path", "kind", "old_start", "old_lines"):
                        if key not in entry:
                            entry[key] = part[key]
    return decisions_data


def scope_key(part):
    return [part["path"], part.get("old_path"), part["old_start"], part["content_sha256"]]


def exclusions(directory, current):
    """A regenerated diff cannot enlarge the initially excluded collection scope."""
    if not is_collection(directory):
        return set()
    scope = read_json(directory / "review-scope.json", optional=True)
    if not scope or scope.get("base_commit") != current["base_commit"]:
        return set()
    return {hid for hid, part in _snapshot_parts(current).items()
            if scope.get("excluded", {}).get(hid) == scope_key(part)}


def record_scope(directory, original, data, current, updates):
    path = directory / "review-scope.json"
    previous = read_json(path, optional=True)
    parts = _snapshot_parts(current)
    owned = {h for card in data["changes"] for h in card["hunks"]}
    excluded = exclusions(directory, current)
    if is_collection(directory) and not previous and not original["changes"]:
        excluded = parts.keys() - owned
    updates[path] = {"base_commit": current["base_commit"],
                     "excluded": {h: scope_key(parts[h]) for h in sorted(excluded - owned)}}
    updates[directory / "reviewed-hunks.json"] = current


def save_snapshot(directory, current):
    """Preserve existing review bindings even when only the comparison is regenerated."""
    with card_lock(directory):
        original = read_json(directory / "changes.json", optional=True)
        updates = {}
        if original and not (directory / "reviewed-hunks.json").exists():
            prior = read_json(directory / "hunks.json", optional=True)
            if prior and prior.get("base_commit") == current["base_commit"]:
                updates[directory / "reviewed-hunks.json"] = prior
        if original and (directory / "decisions.json").exists():
            records = _preserve_decision_snapshots(directory, current, original, original)
            updates[directory / "decisions.json"] = records
        updates[directory / "hunks.json"] = current
        write_bundle(updates)


def install_cards(directory, data, current, *, transitions=None, edit_log=None,
                  regrouped_notes=None, reset_decisions=()):
    result = validation_report(data, current, collection=is_collection(directory), root=directory.parent)
    result["count"] = 0
    if result["ok"]:
        original = read_json(directory / "changes.json", optional=True) or {"changes": []}
        # Replacing a full card set must not erase or rewrite an earlier conversation.
        previous_answers = {c["id"]: c.get("feedback_answers", []) for c in original["changes"]}
        if regrouped_notes is not None:
            note_owners = {note["id"]: note["change_id"] for note in regrouped_notes}
            moved_answers = {}
            for key, answers in previous_answers.items():
                for answer in answers:
                    owner = note_owners.get(answer["note_id"], key)
                    moved_answers.setdefault(owner, []).append(answer)
            previous_answers = moved_answers
        for card in data["changes"]:
            previous = previous_answers.get(card["id"], [])
            if previous:
                known = {a["note_id"]: a for a in previous}
                for answer in card.get("feedback_answers", []):
                    if answer["note_id"] in known and answer != known[answer["note_id"]]:
                        raise ReviewError("Cannot overwrite a previous answer. Use a follow-up note.")
                    known[answer["note_id"]] = answer
                card["feedback_answers"] = list(known.values())
        updates = {}
        remaining = {c["id"] for c in data["changes"]}
        removed = [c for c in original["changes"] if c["id"] not in remaining]
        if removed or transitions or edit_log:
            history = directory / "history"
            if history.is_symlink():
                raise ReviewError("Review history must be local")
            history.mkdir(exist_ok=True)
            archive = history / (uuid4().hex + ".json")
            updates[archive] = {"transitions": transitions or {}, "previous": original,
                                "reviewed_hunks": read_json(directory / "reviewed-hunks.json", optional=True),
                                "decisions": read_json(directory / "decisions.json", optional=True),
                                "feedback": read_json(directory / "feedback.json", optional=True),
                                "hunks": read_json(directory / "hunks.json", optional=True)}
            if edit_log:
                updates[archive]["reviewer_edits"] = edit_log
            result["history"] = str(archive)
            feedback = updates[archive]["feedback"]
            if regrouped_notes is not None and feedback is not None:
                updates[directory / "feedback.json"] = {**feedback, "notes": regrouped_notes}
            elif feedback:
                updates[directory / "feedback.json"] = {**feedback, "notes": [
                    n for n in feedback["notes"] if n["change_id"] in remaining]}
        records = _preserve_decision_snapshots(directory, current, original, data)
        if reset_decisions:
            records = records or {"base_commit": current["base_commit"], "decisions": {}}
            for identifier in reset_decisions:
                prior = records["decisions"].get(identifier, {})
                record = {"decision": "pending", "note": "", "bound_hunks": [], "review_required": True}
                if "review_snapshot" in prior:
                    record["review_snapshot"] = prior["review_snapshot"]
                if prior.get("approved_hunks"):
                    record["approved_hunks"] = prior["approved_hunks"]
                records["decisions"][identifier] = record
        if records:
            for targets in (transitions or {}).values():
                for target in targets:
                    prior = records["decisions"].get(target)
                    if prior and prior.get("decision") == "approved":
                        prior["review_required"] = True
            updates[directory / "decisions.json"] = records
        updates[directory / "hunks.json"] = current
        record_scope(directory, original, data, current, updates)
        updates[directory / "changes.json"] = data
        write_bundle(updates)
        result["count"] = len(data["changes"])
    return result
