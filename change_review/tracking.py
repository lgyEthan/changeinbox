"""Propose ownership for saved edits. Only a confirmed preview can change bindings."""

import copy
import hashlib
import json
from collections import defaultdict

from .handoff import _snapshot_parts, exclusions, install_cards
from .hunks import snapshot
from .release import annotations
from .storage import ReviewError, read_json
from .validation import hunks_overlap, parse_decisions


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def owners(cards):
    table = defaultdict(set)
    for card in cards:
        for h in card["hunks"]:
            table[h].add(card["id"])
    return table


def shifted(step, before, after):
    result = copy.deepcopy(step)
    side = "old_start" if after["new_mode"] == "000000" else "new_start"
    delta = after[side] - before[side]
    for point in [result, *result.get("landmarks", [])]:
        if "line" in point:
            point["line"] += delta
    return result


def locate(part):
    return {"id": part["id"], "path": part["path"], "line": max(1, part["new_start"]),
            "kind": part["kind"], "removed": part["new_mode"] == "000000",
            "diff": "\n".join(row["t"] + row["text"] for row in part["lines"])}


def track(directory, base, token=None, assignments=(), reverted=()):
    original = annotations(directory)
    saved = read_json(directory / "hunks.json")
    if saved.get("base_commit") != base:
        raise ReviewError("Stored review belongs to another BASE")
    reviewed = read_json(directory / "reviewed-hunks.json", optional=True)
    old = _snapshot_parts(saved)
    if reviewed and reviewed.get("base_commit") == base:
        old.update(_snapshot_parts(reviewed))
    current = snapshot(directory.parent, base)
    live = _snapshot_parts(current)
    cards = original["changes"]
    table = owners(cards)
    if table.keys() - old.keys():
        # A separate CLI 'hunks' may already have refreshed the index. Its
        # pre-edit records survive in the displaced approval snapshots.
        history = read_json(directory / "decisions.json", optional=True) or {}
        if history.get("base_commit") == base:
            for record in parse_decisions(history, base).values():
                prior = list(record.get("approved_hunks") or [])
                prior.extend(entry.get("approved_hunk") for entry in (record.get("hunk_decisions") or {}).values())
                for part in prior:
                    if isinstance(part, dict) and isinstance(part.get("id"), str) and part["id"] in table and "path" in part:
                        old.setdefault(part["id"], part)
        if table.keys() - old.keys():
            raise ReviewError("Original hunk locations are missing. Refresh the cards with the authoring skill.")
    excluded = exclusions(directory, current)
    missing = table.keys() - live.keys()
    mapping = defaultdict(list)
    edits = []
    unresolved = []
    for hid, part in live.items():
        if hid in table:
            if any(old[hid][k] != part[k] for k in ("path", "old_path", "old_start", "kind", "content_sha256")):
                raise ReviewError(f"{hid}: ambiguous identity. Reclassify this edit before committing.")
            continue
        if hid in excluded:
            # Existing, intentionally unclassified material in a review collection.
            continue
        prior = sorted(h for h in missing if hunks_overlap(old[h], part))
        groups = {tuple(sorted(table[h])) for h in prior}
        if len(groups) > 1:
            affected = sorted({key for group in groups for key in group})
            raise ReviewError(f"{part['path']} {hid}: merged across {', '.join(affected)}. "
                              "Separate the edits or refresh the affected cards together.")
        if prior:
            for h in prior:
                mapping[h].append(hid)
            edits.append({**locate(part), "owners": list(next(iter(groups))), "previous": prior})
        else:
            unresolved.append(locate(part))
    absent = missing - mapping.keys()
    removed = [{**locate(old[h]), "owners": sorted(table[h])} for h in sorted(absent)]
    fingerprint = digest([base, original, saved["files"], reviewed, current["files"], sorted(excluded), removed])
    if token is None:
        if assignments or reverted:
            raise ReviewError("Review the proposed ownership first")
        return {"token": fingerprint, "edits": edits, "unassigned": unresolved, "removed": removed}
    if fingerprint != token:
        raise ReviewError("Files or cards changed since the tracking preview. Refresh and retry.")
    if set(reverted) != absent or len(reverted) != len(absent):
        raise ReviewError("Confirm each disappeared hunk as reverted, or refresh moved code with the authoring skill.")
    assigned = {}
    ids = {card["id"] for card in cards}
    for pair in assignments:
        h, _, owner = pair.partition("=")
        if owner not in ids or h in assigned:
            raise ReviewError("Invalid or duplicate hunk assignment")
        assigned[h] = owner
    if set(assigned) != {u["id"] for u in unresolved}:
        raise ReviewError("Assign every new hunk exactly once or refresh the review with the authoring skill.")
    data = copy.deepcopy(original)
    ko = (read_json(directory / "config.json").get("presentation") or {}).get("locale") == "ko"
    for card in data["changes"]:
        steps = {}
        for step in card["walkthrough"]:
            h = step["hunk"]
            if h in live:
                steps[h] = shifted(step, old[h], live[h])
                continue
            for replacement in mapping[h]:
                # Never carry a line anchor into changed text. Preserve the old
                # explanation only for a one-to-one replacement.
                if len(mapping[h]) == 1 and sum(replacement in values for values in mapping.values()) == 1:
                    steps[replacement] = {k: v for k, v in step.items() if k not in ("line", "landmarks")}
                    steps[replacement]["hunk"] = replacement
                else:
                    steps[replacement] = None
        for h, key in assigned.items():
            if key == card["id"]:
                steps[h] = None
        card["hunks"] = list(steps)
        card["walkthrough"] = [s or {
            "hunk": h,
            "role": "직접 편집한 구간입니다. 변경 내용을 다시 검토하세요." if ko else "Review the manually edited section before approving.",
            "before": "기존 설명과 구간 경계가 다릅니다." if ko else "The boundaries differ from the original walkthrough.",
        } for h, s in steps.items()]
    transitions = {c["id"]: ([c["id"]] if c["hunks"] else []) for c in data["changes"]
                   if any(c["id"] in table[h] for h in absent)}
    retired = {k for k, targets in transitions.items() if not targets}
    data["changes"] = [c for c in data["changes"] if c["id"] not in retired]
    for card in data["changes"]:
        if retired.intersection(card["requires"]):
            raise ReviewError(f"{card['id']} still requires a reverted case. Refresh the linked cards together.")
        # The archived graph retains reading links and exclusions. Neither can
        # target code that is no longer selectable. Hard prerequisites stay intact.
        card["conflicts"] = [key for key in card["conflicts"] if key not in retired]
        if "related" in card:
            card["related"] = [r for r in card["related"] if r["id"] not in retired]
    if snapshot(directory.parent, base)["files"] != current["files"]:
        raise ReviewError("A file changed during tracking. Refresh and retry.")
    return install_cards(directory, data, current, transitions=transitions, edit_log={
        "reverted": sorted(absent), "assigned": assigned,
        "replacements": {k: v for k, v in mapping.items() if v},
        "previous_parts": [old[h] for h in sorted(missing)],
    })
