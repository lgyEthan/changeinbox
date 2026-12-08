"""Immutable review rounds for the original development chat. No AI or network calls."""
import hashlib
import json
import re
import shutil
import tempfile
from pathlib import Path
from collections import Counter
from uuid import uuid4

from . import __version__
from .authoring import copy_examples, skill_text
from .evidence import index_evidence, with_current_claims
from .feedback import note_hunks, read_notes
from .handoff import card_lock
from .hunks import snapshot
from .release import annotations
from .round_summary import make_prompt, render
from .storage import ReviewError, now, read_json, write_json, write_text
from .validation import approval_contracts, change_status, parse_decisions

ROUND = re.compile(r"round-[0-9a-f]{32}")
FILES = ("review-state.json", "revision-requests.json", "discussion.json",
         "REVIEW_SUMMARY.md", "SKILL.md", "PROMPT.txt")


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":"),
                                     allow_nan=False).encode()).hexdigest()


def safe_folder(path):
    if path.is_symlink() or (path.exists() and not path.is_dir()):
        raise ReviewError("Handoff must be a local review directory")
    return path


def location(entry, part):
    return {**{k: entry.get(k) for k in ("path", "old_path", "status")},
            **{k: part.get(k) for k in ("id", "kind", "content_sha256", "old_start",
                                        "old_lines", "new_start", "new_lines")}}


def compact(record):
    # Source snapshots stay in the checkout. Preserve decisions even for vanished steps.
    result = {k: record[k] for k in ("decision", "note", "decided_at", "overrides",
              "bound_hunks", "dependency_hunks", "approval_contract", "review_required") if k in record}
    result["hunk_decisions"] = {
        key: {k: v for k, v in value.items() if k in ("decision", "note", "decided_at",
              "content_sha256", "path", "old_path", "kind", "old_start", "old_lines")}
        for key, value in (record.get("hunk_decisions") or {}).items()}
    return result


def conversation(cards, notes, live):
    answers = {(c["id"], a["note_id"]): a["answer"]
               for c in cards for a in c.get("feedback_answers", [])}
    ownership = {c["id"]: set(c["hunks"]) for c in cards}
    rows = []
    for note in notes:
        row = {k: note[k] for k in ("id", "change_id", "parent_id", "kind", "path", "line",
               "offset", "hunk_id", "content_sha256", "created_at", "resolved_at",
               "requested_id", "requested_at") if k in note}
        match = live.get(note["hunk_id"])
        side = note.get("side", "old" if match and match[0].get("new_mode") == "000000" else "new")
        line = None
        if match and note["hunk_id"] in ownership.get(note["change_id"], ()):
            entry, h = match
            path = (entry.get("old_path") or entry["path"]) if side == "old" else entry["path"]
            candidate = h[side + "_start"] + note["offset"] if "offset" in note else note["line"]
            if (path == note["path"] and h["content_sha256"] == note["content_sha256"]
                    and any(r.get(side + "_no") == candidate for r in h["lines"])):
                line = candidate
        answer = answers.pop((note["change_id"], note["id"]), None)
        status = ("understood" if note["kind"] == "understood" else "resolved" if note.get("resolved_at")
                  else "answered" if answer is not None else "open")
        if isinstance(note.get("selection"), dict):
            row["selected_range"] = {k: note["selection"].get(k) for k in ("start_line", "end_line")}
        rows.append(dict(row, reviewer_text=note["text"], ai_answer=answer, status=status,
                         side=side, current_line=line, outdated=line is None))
    return {"notes": rows, "unlinked_answers": [
        {"change_id": key, "note_id": nid, "ai_answer": answer}
        for (key, nid), answer in answers.items()]}


def capture(directory, base):
    data = annotations(directory)
    current = snapshot(directory.parent, base)
    live = note_hunks(current)
    stored = read_json(directory / "hunks.json", optional=True)
    if stored is not None and (not isinstance(stored, dict) or stored.get("base_commit") != base):
        raise ReviewError("Hunk snapshot belongs to a different BASE")
    try:
        prior = note_hunks(stored) if stored else {}
    except (KeyError, TypeError):
        raise ReviewError("Invalid installed hunk snapshot") from None
    decisions = parse_decisions(read_json(directory / "decisions.json", optional=True), base)
    notes = read_notes(directory, base)
    effective = with_current_claims(data, current, index_evidence(directory, base))
    status = change_status(effective, decisions, current)
    cards = data["changes"]
    authored = {c["id"]: c for c in cards}
    for c in cards:
        guide = [s["hunk"] for s in c["walkthrough"]]
        if sorted(guide) != sorted(c["hunks"]) or len(set(guide)) != len(guide):
            raise ReviewError("Missing or duplicated review steps in " + c["id"])
    if len(authored) != len(cards):
        raise ReviewError("Duplicate card ID. Repair the review before handing it off.")
    contracts = approval_contracts(cards)
    discussion = conversation(cards, notes, live)
    by_card = {key: [] for key in authored}
    for n in discussion["notes"]:
        by_card.setdefault(n["change_id"], []).append(n)
    rows, requests = [], []
    for row in status["changes"]:
        key = row["id"]
        card = authored[key]
        record = compact(decisions.get(key, {}))
        parts = []
        for step in card["walkthrough"]:
            hid = step["hunk"]
            match = live.get(hid) or prior.get(hid)
            parts.append({"id": hid, "role": step["role"], "status": row["hunk_states"].get(hid, "stale"),
                          "location": location(*match) if match else None, "linked": hid in live})
        confirmed = row["hunk_counts"]["approved"]
        state = ("stale" if row["stale"] else "partial" if row["decision"] == "pending" and confirmed
                 else "revise" if row["decision"] == "pending" and row["hunk_counts"]["revise"]
                 else row["decision"])
        entry = dict(row, state=state, record=record, steps=parts, contract=contracts[key],
                     required_by=[c["id"] for c in cards if key in c["requires"]],
                     card_sha256=digest(card), discussion_sha256=digest(by_card[key]),
                     **{k: card[k] for k in ("story", "tier", "review_group", "related", "headline",
                                             "require_reasons", "release_reason") if k in card})
        rows.append(entry)
        if record.get("decision") == "revise":
            requests.append({"source": "card", "change_id": key, "reviewer_text": record["note"],
                             "outdated": row["stale"]})
        for hid, val in record["hunk_decisions"].items():
            if val["decision"] == "revise" and row["decision"] != "rejected":
                requests.append({"source": "step", "change_id": key, "hunk_id": hid,
                                 "reviewer_text": val["note"], "outdated": row["hunk_states"].get(hid) != "revise"})
    # The extension mirrors a line revision into a step decision. Keep both references once.
    for n in discussion["notes"]:
        if n["kind"] != "revision" or n["status"] == "resolved":
            continue
        mirrored = next((r for r in requests if r["source"] == "step" and "note_id" not in r and
                         all(n[k] == r[k] for k in ("change_id", "hunk_id", "reviewer_text"))), None)
        if mirrored is None:
            mirrored = {k: n[k] for k in ("change_id", "hunk_id", "reviewer_text", "outdated")}
            mirrored["source"] = "line"
            requests.append(mirrored)
        mirrored.update(note_id=n["id"], status=n["status"])
    state = {"cards": rows, "counts": dict(Counter(c["state"] for c in rows)),
             "total": len(rows), "violations": status["violations"],
             "unclassified": [location(*live[h]) for h in status["unclassified"]],
             "orphan_decisions": {k: compact(v) for k, v in decisions.items() if k not in authored},
             "orphan_note_ids": [n["id"] for n in discussion["notes"] if n["change_id"] not in authored],
             "source_sha256": digest(current["files"]), "review_sha256": digest([data, decisions, notes]),
             "stories": data.get("stories", [])}
    return {"state": state, "discussion": discussion, "revisions": requests}


def delta(old, state):
    if old is None:
        return None
    before = {c["id"]: c for c in old["cards"]}
    after = {c["id"]: c for c in state["cards"]}
    updates = []

    def source(row):
        return {s["id"]: (s["location"], s["linked"]) for s in row["steps"]}

    def owners(cards):
        result = {}
        for key, card in cards.items():
            for step in card["steps"]:
                result.setdefault(step["id"], []).append(key)
        return {hunk: sorted(keys) for hunk, keys in result.items()}

    prior_owners, current_owners = owners(before), owners(after)
    moved = [{"id": hid, "from": prior_owners[hid], "to": current_owners[hid]}
             for hid in sorted(prior_owners.keys() & current_owners.keys())
             if prior_owners[hid] != current_owners[hid]]
    for key in sorted(before.keys() & after.keys()):
        a, b = before[key], after[key]
        edits = ["source"] if source(a) != source(b) else []
        for name, fields in (
            ("decision", ("record", "state", "stale_causes")),
            ("discussion", ("discussion_sha256",)), ("card", ("card_sha256",)),
            ("contract", ("contract", "required_by")), ("evidence", ("numeric_impact_unverified",))
        ):
            if any(a.get(f) != b.get(f) for f in fields):
                edits.append(name)
        if edits:
            updates.append({"id": key, "from": a["state"], "to": b["state"], "fields": edits,
                            "changed_steps": sorted(h for h in a["hunk_states"].keys() | b["hunk_states"].keys()
                                                    if a["hunk_states"].get(h) != b["hunk_states"].get(h))})
    return {"previous": old["round_id"], "added": sorted(after.keys() - before.keys()),
            "removed": sorted(before.keys() - after.keys()), "updated": updates,
            "reassigned_steps": moved,
            "unclassified_changed": old["unclassified"] != state["unclassified"],
            "source_changed": old["source_sha256"] != state["source_sha256"]}


def read_round(folder, key, base):
    if not isinstance(key, str) or not ROUND.fullmatch(key):
        raise ReviewError("Invalid handoff ID")
    path = safe_folder(folder / key)
    manifest = read_json(path / "manifest.json")
    if (not isinstance(manifest, dict) or manifest.get("round_id") != key or manifest.get("base_commit") != base
            or not isinstance(manifest.get("files"), dict) or set(manifest["files"]) != set(FILES)):
        raise ReviewError("Invalid handoff manifest or BASE")
    for filename in FILES:
        target = path / filename
        if target.is_symlink() or not target.is_file() or hashlib.sha256(target.read_bytes()).hexdigest() != manifest["files"][filename]:
            raise ReviewError("Handoff file changed: " + filename)
    state = read_json(path / "review-state.json")
    if not isinstance(state, dict) or state.get("round_id") != key or state.get("base_commit") != base:
        raise ReviewError("Invalid handoff state")
    if not isinstance(state.get("cards"), list) or not all(
            isinstance(c, dict) and isinstance(c.get("id"), str) and isinstance(c.get("hunk_states"), dict)
            and isinstance(c.get("state"), str) and isinstance(c.get("steps"), list) and all(
                isinstance(s, dict) and isinstance(s.get("id"), str) and {"location", "linked"} <= set(s)
                for s in c["steps"]) for c in state["cards"]):
        raise ReviewError("Invalid handoff cards")
    if not {"unclassified", "source_sha256", "fingerprint"} <= set(state):
        raise ReviewError("Invalid handoff cards")
    return state


def run(directory, base, *, check=None, korean=False):
    with card_lock(directory):
        folder = safe_folder(directory / "handoff")
        latest = read_json(folder / "LATEST.json", optional=True)
        if latest is not None and (not isinstance(latest, dict) or not isinstance(latest.get("round_id"), str)):
            raise ReviewError("Invalid LATEST.json")
        previous = latest["round_id"] if latest else None
        if check is not None:
            key = previous if check == "latest" else check
            if not key:
                raise ReviewError("Export a handoff first")
            saved = read_round(folder, key, base)
            live = capture(directory, base)
            changes = delta(saved, live["state"])
            fresh = saved["fingerprint"] == digest(live)
            return {"ok": fresh and previous == key, "round_id": key, "current": fresh,
                    "latest": previous == key, "delta": changes,
                    "reason": "superseded" if previous != key else "changed" if not fresh else "current"}
        old = read_round(folder, previous, base) if previous else None
        bundle = capture(directory, base)
        key = "round-" + uuid4().hex
        header = {"schema_version": 1, "round_id": key, "base_commit": base,
                  "generated_at": now(), "tool_version": __version__}
        state = dict(bundle["state"], **header, fingerprint=digest(bundle), delta=delta(old, bundle["state"]))
        discussion = {**header, **bundle["discussion"]}
        requests = {**header, "requests": bundle["revisions"], "edit_authorized": False}
        folder.mkdir(mode=0o700, exist_ok=True)
        target = folder / key
        prompt = make_prompt(key, korean)
        with tempfile.TemporaryDirectory(dir=folder, prefix=".building-") as scratch:
            stage = Path(scratch) / key
            stage.mkdir(mode=0o700)
            write_json(stage / "review-state.json", state)
            write_json(stage / "discussion.json", discussion)
            write_json(stage / "revision-requests.json", requests)
            write_text(stage / "SKILL.md", skill_text())
            copy_examples(stage)
            write_text(stage / "PROMPT.txt", prompt)
            write_text(stage / "REVIEW_SUMMARY.md", render(state, discussion, requests, korean))
            write_json(stage / "manifest.json", {**header, "files": {
                name: hashlib.sha256((stage / name).read_bytes()).hexdigest() for name in FILES}})
            stage.rename(target)
        write_json(folder / "LATEST.json", header)
        return {"ok": True, "round_id": key, "count": len(state["cards"]), "requests": len(requests["requests"]),
                "summary": str(target / "REVIEW_SUMMARY.md"), "data": str(target / "review-state.json"),
                "prompt": prompt, "delta": state["delta"]}
