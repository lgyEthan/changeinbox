"""Export reviewer notes and merge replies into the existing explanation set."""

import re
from contextlib import nullcontext
from copy import deepcopy
from pathlib import Path
from tempfile import mkdtemp

from .authoring import copy_examples, skill_text
from .evidence import index_evidence, with_current_claims
from .handoff import card_lock, install_cards, validation_report
from .release import annotations
from .storage import ReviewError, is_collection, now, read_json, write_json, write_text
from .validation import SCHEMA, change_status, parse_decisions, schema_errors


def read_notes(directory, base):
    data = read_json(directory / "feedback.json", optional=True)
    if data is None:
        return []
    if not isinstance(data, dict) or data.get("base_commit") != base or not isinstance(data.get("notes"), list):
        raise ReviewError("feedback.json is not bound to the configured BASE")
    seen = set()
    for note in data["notes"]:
        if (not isinstance(note, dict) or any(not isinstance(note.get(key), str) for key in
                ("id", "change_id", "hunk_id", "content_sha256", "path", "text"))
                or type(note.get("line")) is not int or note["line"] < 1
                or ("offset" in note and type(note["offset"]) is not int)
                or ("side" in note and note["side"] not in ("old", "new"))
                or note.get("kind") not in ("understood", "question", "revision")):
            raise ReviewError("feedback.json contains an invalid line note")
        if note["id"] in seen:
            raise ReviewError("feedback.json contains a duplicate note ID")
        seen.add(note["id"])
    return data["notes"]


def note_hunks(snapshot):
    return {hunk["id"]: (entry, hunk) for entry in snapshot["files"] for hunk in entry["hunks"]}


def scoped_context(raw, selected, by_id, base, include_selection):
    if not isinstance(raw, dict) or raw.get("base_commit") != base:
        return None
    card = selected.get(raw.get("active_change_id"))
    hid = raw.get("active_hunk_id")
    if not card or hid not in card["hunks"] or hid not in by_id:
        return None
    entry, part = by_id[hid]
    side = "old" if raw.get("active_side") == "old" else "new"
    path = (entry["old_path"] or entry["path"]) if side == "old" else entry["path"]
    rows = {row[side + "_no"]: row["text"] for row in part["lines"] if row[side + "_no"] is not None}
    line = raw.get("active_line")
    if path != raw.get("active_file") or type(line) is not int or line not in rows:
        return None
    result = {"base_commit": base, "active_change_id": card["id"], "active_hunk_id": hid,
              "active_side": side, "active_file": path, "active_line": line, "selection": None}
    sel = raw.get("selection")
    if include_selection and isinstance(sel, dict):
        start, end = sel.get("start_line"), sel.get("end_line")
        text = sel.get("selected_text")
        if (type(start) is int and type(end) is int and 0 <= end - start < len(rows)
                and all(n in rows for n in range(start, end + 1)) and isinstance(text, str)
                and 0 < len(text) <= 4000 and text.replace("\r\n", "\n") in
                "\n".join(rows[n].rstrip("\r") for n in range(start, end + 1))):
            result["selection"] = {"start_line": start, "end_line": end, "selected_text": text}
    return result


def export_feedback(directory, current, ids, *, include_selection=False):
    base = current["base_commit"]
    data = annotations(directory)
    decisions = parse_decisions(read_json(directory / "decisions.json", optional=True), base)
    notes = read_notes(directory, base)
    changes = {change["id"]: change for change in data["changes"]}
    if set(ids) - changes.keys():
        raise ReviewError("Unknown change requested for feedback export")
    if not ids:
        hunk_revise_ids = [
            key for key, decision in decisions.items()
            if any(entry.get("decision") == "revise" for entry in (decision.get("hunk_decisions") or {}).values())
        ]
        ids = list(dict.fromkeys([*(note["change_id"] for note in notes if note["kind"] != "understood" and not note.get("resolved_at")),
                                  *(key for key, decision in decisions.items() if decision["decision"] == "revise"),
                                  *hunk_revise_ids]))
    selected = {key: changes[key] for key in ids if key in changes}
    if not selected:
        raise ReviewError("Save a review question or select a change to create an AI request")

    by_id = note_hunks(current)
    recorded = {}
    if any("side" not in note and note["change_id"] in selected for note in notes):
        stored = read_json(directory / "hunks.json", optional=True)
        if isinstance(stored, dict) and stored.get("base_commit") == base:
            recorded = note_hunks(stored)
    effective = with_current_claims(data, current, index_evidence(directory, base))
    status = {item["id"]: item for item in change_status(effective, decisions, current)["changes"]}
    scoped = []
    for note in notes:
        if note["change_id"] not in selected:
            continue
        match = by_id.get(note["hunk_id"])
        prior = recorded.get(note["hunk_id"], match)
        side = note.get("side", "old" if prior and prior[0]["new_mode"] == "000000" else "new")
        current_line = None
        if match:
            entry, bound = match
            target_path = (entry["old_path"] or entry["path"]) if side == "old" else entry["path"]
            line = bound[side + "_start"] + note["offset"] if "offset" in note else note["line"]
            if (target_path == note["path"] and bound["content_sha256"] == note["content_sha256"]
                    and any(row[side + "_no"] == line for row in bound["lines"])):
                current_line = line
        note = dict(note)
        note.pop("previousLines", None)
        # Check explicit line selections again against the scoped diff at export.
        selection = note.pop("selection", None)
        if selection and current_line is not None and isinstance(selection, dict):
            delta = current_line - note["line"]
            if all(type(selection.get(k)) is int for k in ("start_line", "end_line")):
                linked = scoped_context({"base_commit": base, "active_change_id": note["change_id"],
                    "active_hunk_id": note["hunk_id"], "active_side": side, "active_file": note["path"],
                    "active_line": current_line, "selection": {**selection, "start_line": selection["start_line"] + delta,
                    "end_line": selection["end_line"] + delta}}, selected, by_id, base, True)
                if linked and linked.get("selection"):
                    note["selection"] = linked["selection"]
        scoped.append({**note, "side": side, "current_line": current_line, "outdated": current_line is None})
    hunk_ids = {key for change in selected.values() for key in change["hunks"]}
    files = []
    for entry in current["files"]:
        visible = [h for h in entry["hunks"] if h["id"] in hunk_ids]
        if visible:
            files.append({**{key: value for key, value in entry.items() if key not in {"patch_base64", "hunks"}},
                          "hunks": visible})

    config = read_json(directory / "config.json", optional=True)
    presentation = config.get("presentation") if isinstance(config, dict) else None
    korean = isinstance(presentation, dict) and presentation.get("locale") == "ko"
    skill = skill_text()
    ai = directory / "ai"
    if ai.is_symlink():
        raise ReviewError("The AI handoff directory must be inside .change-review")
    ai.mkdir(exist_ok=True)
    live_context = scoped_context(read_json(directory / "live-context.json", optional=True),
                                  selected, by_id, base, include_selection)
    target = Path(mkdtemp(prefix="feedback-", dir=ai.resolve()))
    request = target / "FEEDBACK.md"
    packet = target / "review-feedback.json"
    copy_examples(target)
    write_text(target / "SKILL.md", skill)
    write_json(target / "changes.schema.json", SCHEMA)
    packet_data = {
        "schema_version": 1, "request_id": target.name, "base_commit": base, "created_at": now(),
        "cards": list(selected.values()), "review_status": [status[key] for key in selected],
        "card_decisions": {key: decisions[key] for key in selected if key in decisions},
        "notes": scoped, "current_diff": files,
        "open_note_ids": [n["id"] for n in scoped if n["kind"] != "understood" and not n.get("resolved_at")
                          and not any(a["note_id"] == n["id"] for a in selected[n["change_id"]].get("feedback_answers", []))],
    }
    if live_context is not None:
        packet_data["live_context"] = live_context
    write_json(packet, packet_data)
    instructions = [
            "Use the attached SKILL.md. Read this FEEDBACK.md, review-feedback.json and changes.schema.json.",
            "Use the code references, per-hunk approvals, and live VS Code focus to answer each open question.",
            "Only approved decisions indicate acceptance. Understood records comprehension; avoid editing approved hunks unless required, and explain if an approved hunk or prerequisite card must change.",
            "A BASE note refers to old_no and the original path in a rename. A working-tree note refers to new_no and the current path.",
            "For a revision request, explain what needs to change and propose a concrete fix. If I ask you to apply the edit, edit the source files, refresh hunk IDs via `python -m change_review hunks --no-write --json`, and update every affected card.",
            "Return feedback-reply.json beside FEEDBACK.md containing schema_version 2 and the full records for the targeted cards you are updating.",
            "Add feedback_answers entries with the original note_id and a specific answer. Preserve card IDs and current code links.",
            "If a note is outdated, identify the original question and the corresponding current code before making a claim.",
            "When automatic import is enabled VS Code imports the completed reply. Otherwise I will use PatchHutch: Import AI Feedback Reply and close each note after reviewing it."]
    if korean:
        instructions = ["첨부한 SKILL.md를 적용해줘. FEEDBACK.md, review-feedback.json, changes.schema.json을 읽어줘.",
                        "이해함·hunk별 승인 기록과 현재 VS Code 포커스를 맥락으로 참고하고, 열린 질문마다 짚어둔 코드와 호출 경로를 근거로 답해줘.",
                        "이미 승인된 hunk는 꼭 필요한 경우가 아니면 건드리지 말고, 수정이 불가피하면 변경 이유와 영향받는 기존 승인 항목을 분명히 적어줘.",
                        "BASE 메모는 old_no와 이름 변경 전 경로를, 작업 트리 메모는 new_no와 현재 경로를 가리켜.",
                        "수정 요청에는 구체적인 수정안을 제시해줘. 내가 코드 수정도 요청한 경우에는 소스를 직접 수정한 뒤 `python -m change_review hunks --no-write --json`으로 최신 hunk ID·줄 번호를 맞춰 영향받은 카드를 함께 갱신해줘.",
                        "이전 소스에 남긴 메모는 원래 질문과 현재 대응 코드를 찾아 답해줘.",
                        "갱신한 카드의 전체 레코드만 schema_version 2의 feedback-reply.json으로 돌려줘.",
                        "카드 ID와 코드 링크를 유지하고, feedback_answers에 원래 note_id와 각 답변을 적어줘.",
                        "자동 가져오기가 켜져 있으면 VS Code가 답변을 읽고, 꺼져 있으면 내가 AI 답변 가져오기로 읽고, 해결된 메모와 재검토 항목을 직접 확인할게."]
    instructions.append("임시 파일을 같은 요청 폴더에 작성한 뒤 python -m patchhutch validate-reply <임시파일> --json 통과 시에만 최종 이름으로 바꿔줘. open_note_ids만 새로 답하고 기존 답변은 보존해줘."
                        if korean else "Answer open_note_ids, preserve prior replies and run python -m patchhutch validate-reply <draft> --json before renaming the draft.")
    instructions.append(f'Include "request_id": "{target.name}" in the reply envelope. Save feedback-reply.json beside this request.'
                        if not korean else f'답변 최상위에 "request_id": "{target.name}"를 넣고 이 폴더에 feedback-reply.json으로 저장해줘.')
    text = ["# PatchHutch · AI 피드백" if korean else "# PatchHutch · AI feedback", "",
            "## 아래 요청문을 복사해 사용" if korean else "## Copy this request", "", "```text", *instructions,
            "```", "", "## 검토 기록" if korean else "## Review context", "", f"BASE `{base}`", ""]
    if live_context and live_context.get("active_file"):
        side_txt = "BASE" if live_context.get("active_side") == "old" else ("작업 트리" if korean else "Working tree")
        loc = f"{live_context['active_file']}:L{live_context.get('active_line') or 1}"
        focus_title = "### 현재 VS Code에서 보고 있는 위치" if korean else "### Current VS Code focus"
        text.extend([focus_title, "", f"- {live_context.get('active_change_id') or '-'} · {side_txt} · `{loc}`" +
                     (f" · hunk `{live_context['active_hunk_id']}`" if live_context.get("active_hunk_id") else ""), ""])
        selection = live_context.get("selection")
        if isinstance(selection, dict) and selection.get("selected_text"):
            text.extend(["    " + line for line in selection["selected_text"].splitlines()] + [""])
    for key, card in selected.items():
        decision = decisions.get(key, {})
        state = status[key]
        h_counts = state.get("hunk_counts", {})
        h_summary = ""
        if h_counts.get("total", 0) > 1:
            parts_summary = [f"approved {h_counts.get('approved', 0)}/{h_counts['total']}"]
            for kind_name in ("revise", "stale", "hold", "rejected", "pending"):
                if h_counts.get(kind_name):
                    parts_summary.append(f"{kind_name} {h_counts[kind_name]}")
            h_summary = " · Hunks: " + ", ".join(parts_summary)
        stale_causes = state.get("stale_causes") or []
        cause_note = f" (dependency changed: {', '.join(stale_causes)})" if stale_causes else ""
        text.extend([f"### {key} · {card['title']}", "",
                     f"Decision · {'stale' if state.get('stale') else state['decision']}{cause_note}{h_summary}", ""])
        h_states = state.get("hunk_states") or {}
        h_records = decision.get("hunk_decisions") or {}
        if h_counts.get("total", 0) > 1 and any(s != "pending" for s in h_states.values()):
            for idx, step in enumerate(card["walkthrough"], 1):
                hid = step["hunk"]
                hstate = h_states.get(hid, "pending")
                hnote = (h_records.get(hid) or {}).get("note") or ""
                loc_info = by_id.get(hid)
                path_label = f"{loc_info[0]['path']}:L{step.get('line') or loc_info[1]['new_start']}" if loc_info else hid
                text.append(f"- Step {idx:02d} [{hstate}] `{hid}` ({path_label}) · {step['role']}" + (f" — {hnote}" if hnote else ""))
            text.append("")
        if decision.get("note"):
            text.extend(["Reviewer decision note", "", *("    " + line for line in decision["note"].splitlines()), ""])
        for note in scoped:
            if note["change_id"] == key:
                if note.get("parent_id"):
                    text.append("Follow-up to " + str(note["parent_id"]))
                if note.get("selection"):
                    text.extend("    " + row for row in note["selection"]["selected_text"].splitlines())
                mark = " · previous source" if note["outdated"] else ""
                closed = " · resolved" if note.get("resolved_at") else ""
                side = "BASE" if note["side"] == "old" else "작업 트리" if korean else "Working tree"
                text.extend([f"- {note['kind']}{closed}{mark} · {side} · `{note['path']}:L{note['current_line'] or note['line']}` · `{note['id']}`", "",
                             *("    " + line for line in note["text"].splitlines()), ""])
    rendered = "\n".join(text) + "\n"
    write_text(request, rendered)
    write_text(ai / "LATEST_FEEDBACK.md", rendered)
    write_json(ai / "latest-feedback.json", packet_data)
    return {"ok": True, "request": str(request), "data": str(packet), "skill": str(target / "SKILL.md"), "count": len(scoped)}


def import_feedback(directory, source, current, *, automatic=False, accept_transitions=False, dry_run=False):
    reply = read_json(source)
    if not isinstance(reply, dict):
        raise ReviewError("Expected a feedback reply object")
    request_id = reply.pop("request_id", None)
    transitions = reply.pop("transitions", {})
    if not isinstance(transitions, dict) or transitions and (automatic or not (accept_transitions or dry_run)):
        raise ReviewError("Review the proposed card transitions and import manually with --accept-transitions")
    issues = schema_errors(reply)
    if issues:
        return {"ok": False, "count": 0, "errors": [{"code": "schema", "message": issue} for issue in issues],
                "warnings": [], "checks": []}
    manual = bool(transitions)
    with (nullcontext() if dry_run else card_lock(directory)):
        if (automatic or dry_run) and not request_id:
            raise ReviewError("Validation and auto-import require the request_id from the exported packet")
        if request_id is not None:
            if not isinstance(request_id, str) or not re.fullmatch(r"feedback-[a-z0-9_-]{6,64}", request_id):
                raise ReviewError("Invalid request_id")
            folder = directory / "ai" / request_id
            if folder.is_symlink() or folder.parent.is_symlink():
                raise ReviewError("Invalid feedback folder")
            packet = read_json(folder / "review-feedback.json")
            if (not isinstance(packet, dict) or not isinstance(packet.get("cards"), list)
                    or not isinstance(packet.get("notes"), list)
                    or any(not isinstance(c, dict) or not isinstance(c.get("id"), str) for c in packet["cards"])
                    or any(not isinstance(n, dict) or not all(isinstance(n.get(k), str)
                           for k in ("id", "kind", "change_id")) for n in packet["notes"])):
                raise ReviewError("Invalid request packet. Export a new request.")
            if packet.get("base_commit") != current["base_commit"] or packet.get("request_id") != request_id:
                raise ReviewError("This feedback request belongs to a different comparison")
            if "open_note_ids" in packet and (not isinstance(packet["open_note_ids"], list) or
                    any(not isinstance(nid, str) for nid in packet["open_note_ids"])):
                raise ReviewError("Invalid open note IDs")
            requested = {c["id"]: c for c in packet["cards"]}
            installed = {c["id"]: c for c in annotations(directory)["changes"]}
            keys = {c["id"] for c in reply["changes"]} | transitions.keys()
            manual |= not keys <= requested.keys()
            if automatic and (not keys <= requested.keys() or source.parent.resolve() not in
                              {folder.resolve(), folder.parent.resolve()}):
                raise ReviewError("Reply outside request scope. Review and import manually.")
            for key in keys & requested.keys():
                if installed.get(key) != requested[key]:
                    raise ReviewError(f"{key} changed since export. Refresh the request before merging.")
            if automatic or dry_run or "open_note_ids" in packet:
                notes = {n["id"]: n for n in read_notes(directory, current["base_commit"])}
                for n in packet["notes"]:
                    if n["change_id"] in keys and (n["id"] not in notes or any(
                            notes[n["id"]].get(k) != n.get(k)
                            for k in ("resolved_at", "text", "kind", "hunk_id", "change_id"))):
                        raise ReviewError("Reviewer notes changed since export. Refresh the request.")
                selected_notes = {n["id"] for n in packet["notes"] if n["change_id"] in keys}
                for nid in selected_notes:
                    owner = notes[nid].get("requested_id")
                    previous = next(n.get("requested_id") for n in packet["notes"] if n["id"] == nid)
                    if owner and owner not in (request_id, previous):
                        raise ReviewError("A newer request supersedes this reply")
                allowed = {n["id"] for n in packet["notes"] if n["kind"] != "understood" and not n.get("resolved_at")}
                for card in reply["changes"]:
                    prior = {a["note_id"]: a["answer"] for a in installed.get(card["id"], {}).get("feedback_answers", [])}
                    for answer in card.get("feedback_answers", []):
                        nid = answer["note_id"]
                        if nid in prior and prior[nid] != answer["answer"]:
                            raise ReviewError("Preserve previous answers. Use a follow-up note for a new answer.")
                        if nid not in prior and nid not in allowed:
                            raise ReviewError("Answer only open notes in this request")
                if not transitions:
                    included = {a["note_id"] for c in reply["changes"] for a in c.get("feedback_answers", [])}
                    missing = selected_notes.intersection(packet.get("open_note_ids", [])) - included
                    if missing:
                        raise ReviewError("Missing answers for open notes: " + ", ".join(sorted(missing)))
        result = merge_reply(directory, reply, current, transitions=transitions, dry_run=dry_run)
        if dry_run:
            result.update(preview=True, manual_required=manual, request_id=request_id)
        return result


def _shift_untouched_lines(cards, updated_ids, stored, current):
    """Shift walkthrough/landmark line numbers on untouched cards whose hunks moved."""
    if not isinstance(stored, dict) or stored.get("base_commit") != current.get("base_commit"):
        return cards

    def locations(snapshot):
        return {h["id"]: (h, "old" if f["new_mode"] == "000000" else "new")
                for f in snapshot["files"] for h in f["hunks"]}

    recorded, live = locations(stored), locations(current)
    adjusted = []
    for card in cards:
        if card["id"] in updated_ids:
            adjusted.append(card)
            continue
        cloned = None
        for step_index, step in enumerate(card["walkthrough"]):
            hunk_id = step["hunk"]
            if hunk_id not in recorded or hunk_id not in live:
                continue
            old, old_side = recorded[hunk_id]
            actual, side = live[hunk_id]
            if side != old_side or actual["content_sha256"] != old["content_sha256"]:
                continue
            delta = actual[side + "_start"] - old[side + "_start"]
            if not delta:
                continue
            available = {row[side + "_no"] for row in actual["lines"]}
            if cloned is None:
                cloned = deepcopy(card)
            target_step = cloned["walkthrough"][step_index]
            if "line" in target_step and (target_step["line"] + delta) in available:
                target_step["line"] += delta
            for landmark in target_step.get("landmarks", []):
                if (landmark["line"] + delta) in available:
                    landmark["line"] += delta
        adjusted.append(cloned if cloned is not None else card)
    return adjusted


def merge_reply(directory, reply, current, *, transitions=None, dry_run=False):
    original = annotations(directory)
    existing = {card["id"]: card for card in original["changes"]}
    owners = {note["id"]: note["change_id"] for note in read_notes(directory, current["base_commit"])}
    transitions = transitions or {}
    submitted = {c["id"] for c in reply["changes"]}
    successors = set()
    for key, targets in transitions.items():
        if (key not in existing or not isinstance(targets, list) or not all(isinstance(t, str) for t in targets)
                or (key in submitted and key not in targets)
                or len(set(targets)) != len(targets) or not set(targets) <= submitted):
            raise ReviewError("Map each previous card to its submitted successors, or [] for a full revert")
        successors.update(targets)
    retired = transitions.keys() - submitted
    by_id = {}
    for card in reply["changes"]:
        key = card["id"]
        if key in by_id or (key not in existing and key not in successors):
            raise ReviewError("Feedback replies must update existing cards once: " + key)
        if any(owners.get(answer["note_id"]) != key for answer in card.get("feedback_answers", [])):
            raise ReviewError("Feedback replies must answer a note owned by " + key)
        note_ids = [item["note_id"] for item in card.get("feedback_answers", [])]
        if len(note_ids) != len(set(note_ids)):
            raise ReviewError("Feedback replies must answer each note at most once: " + key)
        if key not in existing:
            by_id[key] = card
            continue
        for field in ("review_group", "release_unit", "related"):
            if field not in card and field in existing[key]:
                card[field] = existing[key][field]
        if ("release_reason" not in card and "release_reason" in existing[key]
                and card.get("release_unit") == existing[key].get("release_unit")):
            card["release_reason"] = existing[key]["release_reason"]
        if "require_reasons" not in card and "require_reasons" in existing[key]:
            card["require_reasons"] = [reason for reason in existing[key]["require_reasons"]
                                       if reason["id"] in card["requires"]]
        answers = {item["note_id"]: item for item in existing[key].get("feedback_answers", [])}
        answers.update({item["note_id"]: item for item in card.get("feedback_answers", [])})
        if answers:
            card["feedback_answers"] = list(answers.values())
        by_id[key] = card
    if not by_id and not retired:
        raise ReviewError("The feedback reply contains no updated cards")
    stored = read_json(directory / "hunks.json", optional=True)
    merged_changes = _shift_untouched_lines(
        [by_id.get(card["id"], card) for card in original["changes"] if card["id"] not in retired]
        + [card for key, card in by_id.items() if key not in existing],
        by_id.keys(), stored, current,
    )
    merged = {**original, "changes": merged_changes}
    result = (validation_report(merged, current, collection=is_collection(directory), root=directory.parent)
              if dry_run else install_cards(directory, merged, current, transitions=transitions))
    if (not transitions and not result["ok"] and all(issue["code"] in {"unknown-hunk", "unclassified-hunk", "walkthrough-line"}
                                 for issue in result["errors"])):
        # An unrelated edit should not block a conversation on still-current
        # code. Keep the original snapshot and translate only addressed lines.
        if stored and stored.get("base_commit") == current["base_commit"]:
            raw_merged = {**original, "changes": [by_id.get(card["id"], card) for card in original["changes"]]}
            result = save_explanations(directory, raw_merged, by_id, existing, stored, current, result, dry_run=dry_run)
    if result["ok"]:
        result["count"] = len(by_id) + len(retired)
    return result


def save_explanations(directory, merged, updated, existing, stored, current, failure, *, dry_run=False):
    def locations(snapshot):
        return {h["id"]: (h, "old" if f["new_mode"] == "000000" else "new")
                for f in snapshot["files"] for h in f["hunks"]}

    recorded, live = locations(stored), locations(current)
    for key, card in updated.items():
        if set(card["hunks"]) != set(existing[key]["hunks"]):
            return failure
        for step in card["walkthrough"]:
            hunk_id = step["hunk"]
            if hunk_id not in recorded or hunk_id not in live:
                return failure
            old, old_side = recorded[hunk_id]
            actual, side = live[hunk_id]
            if side != old_side or actual["content_sha256"] != old["content_sha256"]:
                return failure
            for point in [step, *step.get("landmarks", [])]:
                if "line" in point:
                    point["line"] += old[side + "_start"] - actual[side + "_start"]
    report = validation_report(merged, stored, collection=is_collection(directory))
    if not report["ok"]:
        return failure
    if not dry_run:
        report = install_cards(directory, merged, stored)
    report["unresolved_source_changes"] = True
    return report
