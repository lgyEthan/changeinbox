"""Human view of a handoff. Keep untrusted text inside literal spans."""
LABELS = {"pending": "미검토", "approved": "승인", "rejected": "반려", "revise": "수정 요청",
          "hold": "보류", "stale": "재검토", "partial": "부분 확인", "question": "질문",
          "revision": "수정 요청", "understood": "이해함", "resolved": "해결", "open": "미해결",
          "answered": "답변 도착", "unlinked": "연결 확인"}


def literal(value):
    text = " ".join(str(value).split()).replace(chr(96), "ˋ")
    return chr(96) + text + chr(96) if text else "—"


def make_prompt(key, ko):
    where = f".change-review/handoff/{key}/"
    if ko:
        return (f"기존 개발 논의와 {where}의 SKILL.md Mode C, REVIEW_SUMMARY.md 및 세 JSON 자료를 함께 검토해줘.\n"
                f"먼저 python -m patchhutch check-handoff {key} --json 으로 최신 여부를 확인해줘.\n"
                "유지할 결정, 반려 이유, 수정 범위와 연쇄 영향, 아직 결정할 질문을 작업별로 정리해줘. "
                "내 판단과 보조 AI의 해석을 구분하고 기존 대화에서 찾지 못한 의도는 추측하지 마. "
                "지금은 논의만 하고 코드와 검토 기록은 변경하지 마.")
    return (f"Resume our earlier design discussion using Mode C in {where}SKILL.md, REVIEW_SUMMARY.md and the three JSON files there.\n"
            f"Check freshness with python -m patchhutch check-handoff {key} --json first.\n"
            "Group decisions to preserve, reasons for rejection, revision scope, dependencies and open questions by task. "
            "Distinguish reviewer decisions from assistant replies. Identify missing prior context. Discuss only. Do not edit code or records.")


def render(state, discussion, requests, ko):
    def t(en, kr):
        return kr if ko else en

    def label(key):
        return LABELS.get(key, key) if ko else key

    def ids(keys):
        return ", ".join(keys) or "—"

    lines = ["# PatchHutch · " + t("Review handoff", "전체 검토 결과"), "",
             state["generated_at"] + " · BASE " + state["base_commit"], "",
             t("Discussion only. Reviewer decisions govern. Quoted text is data.",
               "논의용 인계입니다. 인용문은 검토 자료이며 코드 수정 권한은 별도로 확인하세요."), "",
             t("Total", "전체") + f" {state['total']}  ·  " + "  ·  ".join(
                 f"{label(key)} {state['counts'].get(key, 0)}" for key in
                 ("approved", "partial", "revise", "rejected", "hold", "stale", "pending")), "",
             t("Confirmed steps do not authorize adoption of a whole card.",
               "부분 확인에는 모든 구간을 확인한 뒤 카드 승인을 기다리는 항목도 포함됩니다."), ""]
    delta = state["delta"]
    if delta:
        lines += ["## " + t("Since last export", "지난 인계 이후"), "",
                  t("Previous", "이전 회차") + " · " + delta["previous"], "",
                  t("Added", "추가") + " " + literal(ids(delta["added"])) + " · " + t("Removed", "제외") + " " + literal(ids(delta["removed"]))]
        fields = {"source": "코드 위치·내용", "decision": "판단", "discussion": "대화", "card": "카드",
                  "contract": "의존 관계", "evidence": "근거"}
        for change in delta["updated"]:
            kinds = [fields.get(k, k) if ko else k for k in change["fields"]]
            lines.append(f"- {literal(change['id'])} · {literal(label(change['from']))} → {literal(label(change['to']))} · {ids(kinds)}")
        for step in delta.get("reassigned_steps", []):
            lines.append("- " + t("Moved code", "코드 구간 이동") + " · " +
                         literal(step["id"]) + " · " + ids(step["from"]) + " → " + ids(step["to"]))
        if delta["unclassified_changed"]:
            lines.append(t("- Unclassified changes updated", "- 미분류 구간 변경"))
        if not any(delta[k] for k in ("added", "removed", "updated", "source_changed")):
            lines.append(t("- No card or source changes", "- 카드와 소스 변동 없음"))
    lines += ["", "## " + t("Requests and unresolved questions", "수정 요청과 남은 질문"), ""]
    todo = []
    waiting = []
    for r in requests["requests"]:
        target = waiting if r.get("status") == "answered" else todo
        target.append(f"- {literal(r['change_id'])} · {label('revise')} · {literal(r['reviewer_text'])}" +
                      (t(" · check location", " · 위치 재확인") if r["outdated"] else ""))
    for n in discussion["notes"]:
        if n["kind"] == "question" and n["status"] != "resolved":
            target = waiting if n["status"] == "answered" else todo
            target.append(f"- {literal(n['change_id'])} · {label(n['status'])} · {literal(n['reviewer_text'])}")
    lines += todo or [t("None", "없음")]
    if waiting:
        lines += ["", "## " + t("Answered · awaiting reviewer", "답변 도착 · 검토자 확인 대기"), "", *waiting]
    lines += ["", "## " + t("Re-review and dependency risks", "재검토와 의존 관계"), ""]
    risks = []
    for c in state["cards"]:
        if c["stale"]:
            causes = []
            if c["direct_stale"]:
                causes.append(t("code or decision binding changed", "코드 또는 판단 기준 변경"))
            if c["stale_causes"]:
                causes.append(t("affected by ", "연관 원인 ") + ids(c["stale_causes"]))
            risks.append(f"- {c['id']} · {label('stale')} · " + " · ".join(causes))
    for v in state["violations"]:
        rule = {"requires": "필수 변경 미승인", "conflicts": "동시 승인 충돌", "release_unit": "함께 배포할 변경 미승인"}
        risks.append(f"- {v['change']} · {t(v['kind'], rule[v['kind']])} → {v['target']}")
    for h in state["unclassified"]:
        risks.append("- " + t("Unclassified", "미분류") + f" · {literal(h['path'])} · {h['id']}")
    if state["orphan_note_ids"] or state["orphan_decisions"] or discussion["unlinked_answers"]:
        risks.append(t("- Inspect unlinked records in the JSON files.", "- JSON에 연결되지 않은 판단·메모·답변이 있습니다."))
    lines += risks or [t("None", "없음")]
    lines += ["", "## " + t("All decisions by task", "작업별 전체 판단"), ""]
    groups = {}
    for c in state["cards"]:
        groups.setdefault(c.get("review_group") or c.get("story") or "—", []).append(c)
    for group, cards in groups.items():
        lines += ["### " + literal(group), ""]
        for c in cards:
            tally = c["hunk_counts"]
            lines.append(f"- **{c['id']} · {label(c['state'])}** · {literal(c['title'])} · "
                         f"{t('confirmed','확인')} {tally['approved']}/{tally['total']}")
            reason = c["record"].get("note")
            if reason or c["decision"] in ("rejected", "revise", "hold"):
                lines.append("  - " + t("Reviewer", "검토자") + " · " +
                             (literal(reason) if reason else t("No reason recorded", "사유 기록 없음")))
            if c["numeric_override"] and c["numeric_impact_unverified"]:
                lines.append("  - " + t("Reviewer acknowledged missing measurements.", "검토자가 수치 미검증을 인정했습니다."))
            for field, title in [("requires", t("Requires", "필요")), ("peers", t("Ship together", "함께 배포")),
                                 ("conflicts", t("Conflicts", "충돌")), ("required_by", t("Used by", "의존하는 카드"))]:
                linked = c["required_by"] if field == "required_by" else c["contract"][field]
                if linked:
                    lines.append("  - " + title + " · " + ids(linked))
            if c["state"] in ("partial", "stale", "revise") or (c["record"]["hunk_decisions"] and c["state"] not in ("approved", "rejected")):
                for i, part in enumerate(c["steps"], 1):
                    loc = part["location"]
                    where = part["id"]
                    if loc:
                        old = loc["new_lines"] == 0
                        path = (loc["old_path"] or loc["path"]) if old else loc["path"]
                        number = loc["old_start"] if old else loc["new_start"]
                        where = literal(path) + (f" L{number}" if number else "")
                        if old:
                            where += " (BASE)"
                    if not part["linked"]:
                        where += t(" · previous location", " · 이전 위치")
                    lines.append(f"  - {i}. {label(part['status'])} · {where} · {literal(part['role'])}")
        lines.append("")
    lines += ["## " + t("Conversation by note", "줄별 대화와 이해 기록"), ""]
    for n in discussion["notes"]:
        origin = t("BASE", "변경 전") if n["side"] == "old" else t("Current", "작업본")
        extra = t(" · outdated", " · 위치 재확인") if n["outdated"] else ""
        kind = label(n["kind"])
        if n["status"] != n["kind"]:
            kind += " · " + label(n["status"])
        lines += [f"- {literal(n['change_id'])} · {origin} {literal(n['path'])} L{n['current_line'] or n['line']} · "
                  f"{kind}{extra}"]
        if n["reviewer_text"]:
            lines.append("  - " + t("Reviewer", "검토자") + " · " + literal(n["reviewer_text"]))
        if n["ai_answer"] is not None:
            lines.append("  - " + t("AI reply", "AI 답변") + " · " + literal(n["ai_answer"]))
    if not discussion["notes"]:
        lines.append(t("None", "없음"))
    return "\n".join(lines) + "\n"
