"""Reviewer-owned changes to the partition of the current Git diff."""

from collections import defaultdict
from copy import deepcopy

from .feedback import read_notes
from .handoff import _snapshot_parts, install_cards, validation_report
from .hunks import snapshot
from .release import annotations
from .storage import ReviewError, is_collection, read_json
from .tracking import digest, locate, owners


def next_id(directory, ids):
    history = directory / "history"
    if history.is_symlink():
        raise ReviewError("Review history must be local")
    reserved = set(ids)
    for path in history.glob("*.json"):
        previous = read_json(path).get("previous", {})
        reserved.update(card["id"] for card in previous.get("changes", []))
    for number in range(1, 1000):
        key = f"C-{number:03}"
        if key not in reserved:
            return key
    raise ReviewError("All case IDs are in use")


def rewrite_links(cards, result, source, target, retired):
    """Retain incoming and outgoing release obligations when ownership changes."""
    def replacements(key):
        return ([target] if retired else [source, target]) if key == source else [key]

    for card in result.values():
        card.update(requires=[], require_reasons=[], conflicts=[], related=[])
    for old in cards.values():
        reasons = {r["id"]: r["reason"] for r in old.get("require_reasons", [])}
        for key in replacements(old["id"]):
            current = result[key]
            for field in ("requires", "conflicts"):
                for previous in old[field]:
                    for peer in replacements(previous):
                        if peer == key or peer in current[field]:
                            continue
                        current[field].append(peer)
                        if field == "requires" and previous in reasons:
                            current["require_reasons"].append({"id": peer, "reason": reasons[previous]})
            for relation in old.get("related", []):
                for peer in replacements(relation["id"]):
                    if key != peer and not any(r["id"] == peer for r in current["related"]):
                        current["related"].append({**relation, "id": peer})

    old_units = {card["release_unit"] for key, card in cards.items()
                 if key in (source, target) and card.get("release_unit")}
    unit = cards.get(target, {}).get("release_unit") or cards[source].get("release_unit")
    if unit:
        for key, card in result.items():
            if key in (source, target) or card.get("release_unit") in old_units:
                card["release_unit"] = unit


def regroup_notes(notes, source, target, moved, retired):
    by_id = {n["id"]: n for n in notes}
    children = defaultdict(list)
    for n in notes:
        if n.get("parent_id") in by_id:
            children[n["parent_id"]].append(n["id"])
    transfer = set()
    # Keep an entire conversation together, including notes on outdated anchors.
    for note in notes:
        if note["change_id"] != source or not (retired or note["hunk_id"] in moved):
            continue
        pending = [note["id"]]
        while pending:
            key = pending.pop()
            n = by_id[key]
            if key in transfer or n["change_id"] != source:
                continue
            transfer.add(key)
            pending.extend(children[key])
            if n.get("parent_id") in by_id:
                pending.append(n["parent_id"])
    return [{k: v for k, v in {**n, "change_id": target}.items()
             if k not in ("requested_id", "requested_at")} if n["id"] in transfer else n for n in notes], transfer


def reset_explanation(card, ko):
    # The old claims describe a different selection. The audit keeps them, and
    # the copied walkthrough still links each actual hunk to its old role.
    pick = lambda english, korean: korean if ko else english
    card.update(
        headline={
            "changed": pick("The reviewer changed which code belongs to this case.", "검토자가 이 항목에 속하는 코드를 다시 묶었습니다."),
            "impact": pick("Review the selected code and its tests for this scope.", "새 범위에서 코드와 테스트를 확인하세요."),
            "decision": pick("Is this set of changes ready to be approved together?", "이 변경을 한 항목으로 승인해도 됩니까?"),
        },
        problem={
            "as_is": pick("The previous report covered a different set of changes.", "이전 보고서는 다른 변경 범위를 다뤘습니다."),
            "trigger_example": None,
            "no_example_reason": pick("The new scope has not been checked.", "새 범위의 검증 결과가 아직 없습니다."),
            "solution": pick("Confirm the selected code and update its explanation.", "선택된 코드와 설명을 다시 확인하세요."),
        },
        risk={
            "symptom": pick("The new grouping may omit a required change.", "필요한 변경이 새 항목에서 빠졌을 수 있습니다."),
            "how_to_notice": pick("Run the project's checks for the selected diff.", "선택한 코드에 프로젝트 검증을 실행하세요."),
            "rollback": "medium",
            "rollback_note": pick("Inspect the previous grouping in review history.", "이전 분류는 검토 이력에서 확인하세요."),
        },
        tier_reason=pick("Confirm the effect of the regrouped code.", "다시 묶인 코드가 미치는 영향을 확인하세요."),
        verified=[], alternatives=[], no_alternatives_record=True, widget=None,
        compare=[{"item": pick("Source bytes during this move", "케이스 이동 중 소스 파일"),
                  "before": pick("Working tree", "작업 트리"), "after": pick("Same working tree", "같은 작업 트리"),
                  "changes": "no"}] if card["tier"] == "A" else [],
        unverified=[], checks=[], corrections=[], glossary=[], compat_path=None,
    )
    card.pop("feedback_answers", None)


def regroup(directory, base, source, target, title, hunks, token=None):
    original = annotations(directory)
    cards = {c["id"]: c for c in original["changes"]}
    previous = read_json(directory / "hunks.json")
    current = snapshot(directory.parent, base)
    if previous.get("base_commit") != base or previous.get("files") != current["files"]:
        raise ReviewError("Link saved edits before moving reviewed hunks between cases.")
    if source not in cards or target == source or target and target not in cards:
        raise ReviewError("Choose a source and a different destination case.")
    moved = set(hunks)
    if not moved or len(moved) != len(hunks) or moved - set(cards[source]["hunks"]):
        raise ReviewError("Select distinct hunks in the source case.")
    table = owners(original["changes"])
    if any(table[h] != {source} for h in moved):
        raise ReviewError("A shared hunk needs one recognized owner before it can be moved.")
    if not target:
        title = (title or "").strip()
        if not title or len(title) > 60 or any(ord(c) < 32 for c in title):
            raise ReviewError("Give the new case a one-line title of up to 60 characters.")
        target = next_id(directory, cards)
    else:
        title = cards[target]["title"]

    parts = _snapshot_parts(current)
    if moved - parts.keys():
        raise ReviewError("The selected hunks are missing from the current comparison.")
    config = read_json(directory / "config.json")
    decisions = read_json(directory / "decisions.json", optional=True)
    notes = read_notes(directory, base)
    fingerprint = digest([base, current["files"], original, decisions, notes, config, source, target, title, sorted(moved)])
    if token is not None and token != fingerprint:
        raise ReviewError("The code, cards, or decisions changed. Preview the move again.")

    result = deepcopy(cards)
    incoming = deepcopy([step for step in cards[source]["walkthrough"] if step["hunk"] in moved])
    if target in result:
        result[target]["walkthrough"].extend(incoming)
        impact = (cards[source]["numeric_impact"], cards[target]["numeric_impact"])
        result[target]["tier"] = min(cards[source]["tier"], cards[target]["tier"])
        if any(i != "none" for i in impact):
            result[target].update(numeric_impact="possible", tier="A")
    else:
        result[target] = dict(deepcopy(cards[source]), id=target, title=title, walkthrough=incoming)
    result[source]["walkthrough"] = [s for s in result[source]["walkthrough"] if s["hunk"] not in moved]
    retired = not result[source]["walkthrough"]
    if retired:
        del result[source]
    rewrite_links(cards, result, source, target, retired)
    if not retired:
        for key, other in ((source, target), (target, source)):
            if not any(r["id"] == other for r in result[key]["related"]):
                reason = ("같은 케이스에서 코드 일부를 옮겼습니다." if (config.get("presentation") or {}).get("locale") == "ko"
                          else "The reviewer moved part of the same case here.")
                result[key]["related"].append({"id": other, "reason": reason})
    # Avoid changing the way an unrelated card is serialized solely because the
    # graph rebuild creates empty optional lists.
    for key, card in result.items():
        for field in ("require_reasons", "related"):
            if not card[field] and not cards.get(key, {}).get(field):
                del card[field]

    affected = {source, target} & result.keys()
    for key in affected:
        card = result[key]
        card["hunks"] = [s["hunk"] for s in card["walkthrough"]]
        reset_explanation(card, (config.get("presentation") or {}).get("locale") == "ko")

    draft = {**original, "changes": list(result.values())}
    report = validation_report(draft, current, collection=is_collection(directory))
    if not report["ok"]:
        raise ReviewError("Regrouping would make the case dependencies or review invalid. " +
                          " ".join(e["message"] for e in report["errors"]))
    next_notes, moved_notes = regroup_notes(notes, source, target, moved, retired)
    relation_fields = ("requires", "conflicts", "release_unit")
    updated_relations = [
        {"id": k, **{field: c.get(field) for field in relation_fields}}
        for k, c in result.items()
        if any(c.get(field) != cards.get(k, {}).get(field) for field in relation_fields)
    ]
    plan = {"token": fingerprint, "source": source, "target": target, "title": title,
            "retired": retired, "review_again": sorted(affected), "moved_notes": len(moved_notes),
            "hunks": [locate(parts[h]) for h in cards[source]["hunks"] if h in moved],
            "dependencies": updated_relations}
    if token is None:
        return plan
    if snapshot(directory.parent, base)["files"] != current["files"]:
        raise ReviewError("Code changed during the move. Preview it again.")
    return {**plan, **install_cards(directory, draft, current,
                     transitions={source: [target] if retired else [source, target]},
                     edit_log={"operation": "regroup", "source": source, "target": target,
                               "moved": sorted(moved), "notes": sorted(moved_notes)},
                     regrouped_notes=next_notes, reset_decisions=sorted(affected))}
