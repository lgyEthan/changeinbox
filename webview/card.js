(function (root) {
  "use strict";

  const {element, button, inline, markdown, highlight, number} = root.ReviewDOM;
  const {labels, actionLabels, icons, numericGate, validCommand, validHostMessage, hunkLocation, invariantEvidence} = root.ReviewModel;
  const koreanStatus = {pending: "미검토", approved: "승인", rejected: "반려", revise: "수정 요청", hold: "보류", stale: "재검토"};

  function badge(text, kind = "") {
    return element("span", "badge " + kind, text);
  }

  function section(title, ...contents) {
    const node = element("section", "card-section");
    node.append(element("h2", "", title), ...contents);
    return node;
  }

  function header({change, decision, stale, progress}, t) {
    const node = element("header", "card-header");
    const metadata = element("div", "metadata");
    const state = stale ? "stale" : decision?.decision || "pending";
    const tier = element("span", "", t("Tier ", "등급 ") + change.tier);
    tier.title = change.tier_reason;
    metadata.append(element("span", "change-id", change.id), tier,
      badge(icons[state] + " " + t(labels[state], koreanStatus[state]), "status-" + state));
    const hCounts = progress.hunkStates?.counts;
    if (hCounts && (hCounts.total > 1 || state === "pending" && hCounts.approved)) {
      const parts = [t(`${hCounts.approved}/${hCounts.total} steps ok`, `${hCounts.approved}/${hCounts.total}개 확인`)];
      if (state === "pending" && hCounts.approved === hCounts.total) parts.push(t("Awaiting card approval", "전체 승인 대기"));
      if (hCounts.revise) parts.push(t(`${hCounts.revise} revise`, `수정 ${hCounts.revise}`));
      if (hCounts.stale) parts.push(t(`${hCounts.stale} re-review`, `재검토 ${hCounts.stale}`));
      metadata.append(element("span", "hunk-progress", parts.join(" · ")));
    }
    if (progress.index > 0) {
      const position = element("span", "card-position", progress.index + " / " + progress.total);
      position.setAttribute("aria-label", t(`Change ${progress.index} of ${progress.total}`, `전체 ${progress.total}건 중 ${progress.index}번째`));
      metadata.append(position);
    }
    node.append(metadata, element("h1", "", change.title));
    return node;
  }

  function field(list, label, value, cls = "") {
    const row = element("div", "field-row " + cls);
    row.append(element("dt", "", label), inline(element("dd"), value));
    list.append(row);
  }

  function headlinePanel(change, audit, progress, t, goToEvidence) {
    const list = element("dl", "fields headlines");
    field(list, t("Change", "바뀐 것"), change.headline.changed);
    field(list, t("Impact", "영향"), change.headline.impact);
    field(list, t("Decision", "판단할 것"), change.headline.decision, "question");
    const panel = element("section", "card-section card-summary");
    panel.setAttribute("aria-label", t("At a glance", "변경 요약"));
    const confirmed = audit.current.verified.length;
    const count = t(`Verified ${confirmed} · Planned ${change.unverified.length}`, `검증 ${confirmed}건 · 확인 예정 ${change.unverified.length}건`);
    const evidence = button(count, goToEvidence, "utility-link proof-count");
    evidence.dataset.focusKey = "evidence-link";
    evidence.setAttribute("aria-label", t("View evidence. ", "검증 근거 보기. ") + count);
    const summary = element("div", "review-essentials");
    summary.append(evidence);
    const missing = audit.verified.length - confirmed;
    if (missing) summary.append(element("span", "caution", t(`${missing} claim(s) lack current evidence`, `현재 근거 부족 ${missing}건`)));
    if (numericGate(audit.current)) summary.append(element("span", "caution", t("Numeric impact unverified", "수치 영향 미검증")));
    else if (change.numeric_impact !== "none") summary.append(element("span", "", t("Numeric impact measured", "수치 영향 실측")));
    if (progress.needsRebind) summary.append(element("span", "caution", t("Code links need rebinding", "코드 링크 재연결 필요")));
    panel.append(list, summary);
    return panel;
  }

  function problemPanel(problem, outdated, t, foldable) {
    const list = element("dl", "fields problem-body");
    field(list, t("Baseline", "기존 문제"), problem.as_is);
    if (problem.trigger_example) {
      const sample = problem.trigger_example;
      field(list, t("Input", "같은 입력"), sample.input);
      field(list, t("Same input", "전후 결과"), sample.old_result + " → " + sample.new_result);
    }
    field(list, t("Approach", "해결 방법"), problem.solution);
    const title = t("Problem and approach", "문제와 해결");
    const panel = foldable ? disclosure(title, "problem") : section(title);
    if (foldable && problem.trigger_example) {
      panel.firstElementChild.append(element("span", "detail problem-preview", t("Same-input example", "같은 입력의 전후 사례")));
    }
    panel.append(list);
    const basis = problem.basis || "author_explanation";
    const basisText = {
      author_explanation: t("Author’s explanation", "작성자 설명"),
      measured: outdated ? t("Previous reproduction", "이전 재현 결과") : t("Reproduced", "실측"),
      inferred: t("Inference", "추정"),
    }[basis];
    const status = element("p", "detail problem-basis", basisText);
    if (problem.no_example_reason) inline(status, " · " + problem.no_example_reason);
    panel.append(status);
    return panel;
  }

  function staleBanner(progress, post, t) {
    const causes = progress.staleCauses ?? [];
    if (!causes.length) return null;
    const box = element("div", "callout warning stale-banner");
    const line = element("p", "");
    line.append(document.createTextNode(t(
      "Re-review required because a linked prerequisite or release-unit change was modified: ",
      "연관된 선행·릴리스 단위 변경이 수정되어 이 카드도 재검토가 필요합니다: ",
    )));
    for (const [index, id] of causes.entries()) {
      if (index > 0) line.append(document.createTextNode(", "));
      const link = button(id, () => post({type: "openRelated", id}), "utility-link stale-cause-link");
      link.dataset.focusKey = "stale-cause-" + id;
      line.append(link);
    }
    box.append(line);
    return box;
  }

  function sinceApproval(delta, reveal, t) {
    if (!delta) return null;
    const box = section(t("Since your last approval", "마지막 승인 이후 바뀐 것"));
    box.classList.add("approval-delta");
    const list = element("ul", "approval-delta-list");
    for (const [key, title] of [["changed", t("Edited", "수정")], ["added", t("Added", "추가")],
      ["removed", t("Removed from this case", "이 케이스에서 빠짐")]]) {
      for (const item of delta[key] ?? []) {
        const place = item.path ? item.path + (item.line ? " L" + item.line : "") : item.id;
        const line = element("li", "");
        line.append(element("strong", "", title + " · "));
        if (key === "removed" || !item.line) line.append(document.createTextNode(place));
        else {
          const link = button(place, () => reveal(item.id, item.line), "utility-link");
          link.dataset.focusKey = "approval-delta-" + item.id;
          line.append(link);
        }
        list.append(line);
      }
    }
    for (const row of delta.sections ?? []) {
      const label = row.key === "explanation" ? t("Explanation updated", "설명 변경") : t("Evidence or AI answer updated", "근거 또는 AI 답변 변경");
      const line = element("li", "");
      const before = row.before.filter(item => !row.after.includes(item));
      const after = row.after.filter(item => !row.before.includes(item));
      if (!before.length && !after.length) line.append(element("strong", "", label));
      else {
        const changes = element("details", "approval-delta-details");
        changes.dataset.detailKey = "approval-delta-" + row.key;
        changes.append(element("summary", "", label));
        for (const [prefix, items] of [[t("Previous · ", "이전 · "), before], [t("Current · ", "현재 · "), after]]) {
          for (const item of items) changes.append(element("p", "", prefix + item));
        }
        line.append(changes);
      }
      list.append(line);
    }
    box.append(list);
    return box;
  }

  function guidePanel(change, hunks, reveal, progress, post, t) {
    const byId = new Map(hunks.map((part) => [part.id, part]));
    const list = element("ol", "walkthrough");
    const hCounts = progress.hunkStates?.counts;
    const headingText = hCounts && hCounts.total > 1
      ? t(`Code walkthrough · ${hCounts.approved}/${hCounts.total} ok`, `코드에서 보기 · ${hCounts.approved}/${hCounts.total}개 확인`)
      : t("Code walkthrough", "코드에서 보기");
    const panel = section(headingText, list);
    if (progress.canRegroup) {
      const organize = button(t("Move code between cases…", "코드를 다른 케이스로 옮기기…"),
        () => post({type: "caseRegroup", id: change.id}), "quiet-button regroup-button");
      organize.dataset.focusKey = "caseRegroup";
      panel.insertBefore(organize, list);
    }
    const steps = new Map();
    const multiHunk = change.hunks.length > 1;
    for (const [index, step] of change.walkthrough.entries()) {
      const hunk = byId.get(step.hunk);
      const hDetail = progress.hunkStates?.details?.[step.hunk];
      const hState = hDetail?.state || "pending";
      const item = element("li", "guide-item");
      item.dataset.hunkState = hState;
      const stepIndex = element("span", "step-index", String(index + 1).padStart(2, "0"));
      stepIndex.setAttribute("aria-hidden", "true");
      item.append(stepIndex);
      const controls = element("div", "guide-controls");
      let addNote;
      if (hunk) {
        const {start, end, added, removedAt} = hunkLocation(hunk);
        const deleted = hunk.new_mode === "000000";
        const firstDeleted = hunk.lines.find((row) => row.t === "-")?.old_no;
        const line = step.line ?? (deleted ? firstDeleted : start) ?? Math.max(1, hunk.old_start);
        const range = "L" + line + (deleted || step.line || end === start ? "" : "–" + end);
        const location = hunk.path.split("/").at(-1) + " " + range;
        const link = button(location, () => reveal(hunk.id, line), "guide-link");
        link.title = hunk.path + " " + range;
        link.dataset.hunkId = hunk.id;
        link.dataset.focusKey = "guide-" + hunk.id;
        if (hunk.id === progress.sourceHunk && (!progress.sourceLine || progress.sourceLine === line)) {
          link.setAttribute("aria-current", "location");
        }
        controls.append(link);
        if (multiHunk || hState === "stale" || hState === "revise") {
          controls.append(badge(icons[hState] + " " + t(labels[hState], koreanStatus[hState]), "guide-hunk-badge status-" + hState));
        }
        if (deleted || (!added.length && removedAt.length)) {
          controls.append(element("span", "detail", t("Deletion", "삭제")));
        }
        if (change.hunks.includes(hunk.id)) {
          const isApproved = hState === "approved";
          const ok = button(isApproved ? t("✓ OK", "✓ 확인함") : t("OK", "구간 확인"), () => {
            post({type: "decideHunk", id: change.id, hunkId: hunk.id, decision: isApproved ? "pending" : "approved", note: ""});
          }, "quiet-button guide-hunk-toggle");
          ok.setAttribute("aria-pressed", String(isApproved));
          ok.dataset.focusKey = "guide-ok-" + hunk.id;
          ok.title = isApproved
            ? t("Undo approval for this code step", "이 코드 변경점의 부분 승인 취소")
            : t("Mark this code step as understood and approved", "이 코드 변경점만 먼저 승인");
          controls.append(ok);
        }
        const side = deleted ? "old_no" : "new_no";
        const noteLine = hunk.lines.some((row) => row[side] === line) ? line : hunk.lines.find((row) => row[side] != null)?.[side];
        if (noteLine) {
          const note = button(t("Add note", "메모"), () => addNote?.(), "utility-link guide-note");
          note.dataset.focusKey = "guide-note-" + hunk.id;
          note.setAttribute("aria-label", t("Add note at ", "메모 추가 ") + location);
          controls.append(note);
          steps.set(hunk.id, {
            item, note, line: noteLine, path: root.ReviewData.feedbackPath(hunk, deleted ? "old" : "new"),
            side: deleted ? "old" : "new",
            setAddNote(callback) { addNote = callback; },
          });
        }
      } else controls.append(element("span", "detail caution", t("Code location unavailable", "코드 링크 재연결 필요")));
      const description = element("div", "guide-copy");
      description.append(inline(element("p", "guide-role"), step.role),
        inline(element("p", "detail guide-before"), t("Before · ", "변경 전 · ") + step.before));
      if (hState === "stale") {
        const msg = hDetail?.priorDecision === "revise"
          ? t("Revision applied — review the updated lines.", "수정 요청이 반영되었습니다 — 변경된 코드를 다시 확인하세요.")
          : t("Modified after approval — review this step again.", "승인 이후 코드가 수정되었습니다 — 이 변경점을 다시 검토하세요.");
        description.append(element("p", "detail caution guide-stale-note", msg));
        if (hDetail?.priorHunk) {
          const priorBox = element("details", "prior-hunk");
          priorBox.dataset.detailKey = "step-prior-" + step.hunk;
          priorBox.append(element("summary", "", t("Lines at prior approval", "이전 승인 당시 코드")));
          const priorAdded = (hDetail.priorHunk.lines || []).filter((row) => row.t === "+");
          if (priorAdded.length) priorBox.append(priorRows(hDetail.priorHunk, priorAdded, "new_no", t));
          else priorBox.append(element("p", "detail", t("No added lines at approval", "이전 승인 당시 추가된 줄 없음")));
          description.append(priorBox);
        }
      } else if (hDetail?.note) {
        description.append(element("p", "detail guide-hunk-note", t("Step note · ", "변경점 메모 · ") + hDetail.note));
      }
      item.append(controls, description);
      if (hunk && step.landmarks?.length) {
        const landmarks = element("ul", "guide-landmarks");
        for (const {line, role} of step.landmarks) {
          const row = element("li");
          const link = button("", () => reveal(hunk.id, line), "utility-link landmark-link");
          link.append(element("code", "", "L" + line), inline(element("span"), role));
          link.title = hunk.path + " L" + line;
          link.dataset.focusKey = "landmark-" + hunk.id + "-" + line;
          if (hunk.id === progress.sourceHunk && progress.sourceLine === line) link.setAttribute("aria-current", "location");
          row.append(link);
          landmarks.append(row);
        }
        item.append(landmarks);
      }
      list.append(item);
    }
    return {panel, steps};
  }

  function comparisonPanel(change, t) {
    const table = element("table", "compare-table");
    const titles = element("tr");
    for (const title of [t("Item", "항목"), t("Baseline", "변경 전"), t("Working tree", "현재"), t("Changed", "차이")]) {
      const th = element("th", "", title);
      th.scope = "col";
      titles.append(th);
    }
    const head = table.createTHead();
    head.append(titles);
    const body = table.createTBody();
    for (const row of change.compare) {
      const tr = element("tr");
      const th = element("th", "", row.item);
      th.scope = "row";
      tr.append(th, element("td", "", row.before), element("td", "", row.after),
        element("td", row.changes === "unknown" ? "uncertain" : "", {yes: t("Yes", "있음"), no: t("No", "없음"), unknown: t("Unmeasured", "미측정")}[row.changes]));
      body.append(tr);
    }
    return section(t("Before and after · Same input", "같은 입력의 전후 비교"), table);
  }

  function commandRow(cmd, post, t) {
    const line = element("div", "command-line");
    const code = element("code", "check-command", cmd);
    line.append(code, button(t("Copy command", "명령 복사"), () => {
      if (validCommand(cmd)) post({type: "copyCommand", cmd});
    }, "quiet-button"));
    return line;
  }

  function showRun(run, t) {
    const label = {current: t("Run record", "실행 기록"), stale: t("Outdated", "이전 코드"), failed: t("Run failed", "실행 실패"),
      invalid: t("Run cannot be validated", "실행 무결성 확인 불가"),
      mismatch: t("Output differs from claim", "출력과 제시한 결과가 다름")}[run.state];
    const details = disclosure(t("Raw output · ", "원본 출력 · ") + label, "run-" + run.id);
    details.classList.add("evidence-run");
    if (run.archive_valid === false) {
      details.append(element("p", "detail caution", t("Archive checksums differ from the run record.", "저장된 파일의 해시가 실행 기록과 다릅니다.")));
    }
    const meta = element("p", "detail", run.executed_at + t(" · Exit code ", " · 종료 코드 ") + run.exit_code +
      (run.independent ? t(" · Independent expectation", " · 독립된 기댓값") : t(" · Dependent check", " · 독립 검증 아님")));
    details.append(meta, element("p", "detail", run.command));
    const hashes = element("dl", "fields proof-values");
    field(hashes, "probe SHA-256", run.probe_sha256);
    for (const [id, hash] of Object.entries(run.hunks)) field(hashes, id, hash);
    details.append(hashes);
    for (const stream of ["stdout", "stderr"]) {
      details.append(element("h4", "", stream), element("pre", "raw-evidence", run[stream] || t("(Empty)", "(출력 없음)")));
    }
    const code = disclosure(t("Probe source · ", "검증 코드 · ") + run.probe_path, "source-" + run.id);
    code.append(element("pre", "raw-evidence probe-source", run.source));
    details.append(code);
    return details;
  }

  function evidencePanel(change, audit, post, widget, t) {
    const panel = section(t("Evidence and remaining checks", "검증 근거와 남은 확인"));
    const heading = panel.querySelector("h2");
    heading.tabIndex = -1;
    heading.dataset.focusKey = "evidence-heading";
    panel.classList.add("evidence-panel");
    const proof = element("div", "proof-group evidence-verified");
    const count = audit.current.verified.length;
    const kinds = {command: t("Run", "명령"), test: t("Test", "테스트"), measurement: t("Measurement", "실측")};
    proof.append(element("h3", "", t("Verified · ", "검증 완료 · ") + count));
    if (!count) proof.append(element("p", "detail", t("No successful run for the current code is archived.", "현재 코드에서 성공한 검증 실행 기록이 없습니다.")));
    for (const {item: {claim, evidence}, history, last, proof: current} of audit.verified) {
      const row = element("div", "proof-record");
      row.append(markdown(claim), element("p", "proof-source detail", kinds[evidence.kind] + " · " + evidence.ref));
      if (!current || !current.independent) {
        const status = current ? t("Dependent check", "독립 검증 아님")
          : last?.state === "failed" ? t("Current run failed", "현재 코드에서 검증 실패")
          : last?.state === "invalid" ? t("Run inputs or archive could not be verified", "실행 입력 또는 기록의 무결성을 확인할 수 없음")
          : last?.state === "mismatch" ? t("Captured output differs from the claimed values", "실행 출력과 제시한 값이 다름")
          : history.length ? t("Outdated run", "이전 코드의 실행 기록")
          : t("No current archived run", "현재 코드에서 실행 기록 없음");
        row.append(element("p", "detail caution", status));
      }
      if (current && evidence.before != null && evidence.after != null && change.widget?.type !== "metrics-table") {
        const values = element("dl", "fields proof-values");
        field(values, t("Baseline", "변경 전"), number(evidence.before));
        field(values, t("Working tree", "현재"), number(evidence.after));
        row.append(values);
      }
      for (const run of [...history].reverse()) row.append(showRun(run, t));
      proof.append(row);
    }
    if (widget) {
      if (audit.verified.length && !count && audit.verified.some((row) => row.history.length)) {
        proof.append(element("p", "detail", t("The widget shows data from a previous run.", "아래 시각화는 이전 실행의 데이터를 보여줍니다.")));
      }
      if (change.widget.type === "custom-html") proof.append(element("p", "detail caution", t("AI-authored widget", "AI가 작성한 시각화")));
      proof.append(widget);
    }
    panel.append(proof);
    if (!change.unverified.length) return panel;
    const pending = element("div", "proof-group evidence-intended");
    pending.append(element("h3", "", t("Planned checks · ", "미검증 · ") + change.unverified.length));
    for (const [index, {item, history}] of audit.unverified.entries()) {
      const row = element("div", "unverified-check");
      row.append(markdown(item.claim), inline(element("p", "detail"), t("Check · ", "확인 방법 · ") + item.how_to_verify));
      if (validCommand(item.cmd)) {
        const archive = /^python(?:3(?:\.\d+)?)?\s/u.test(item.cmd)
          ? "python -m patchhutch probe " + change.id + " unverified " + (index + 1) : item.cmd;
        row.append(commandRow(archive, post, t));
      }
      for (const run of [...history].reverse()) row.append(showRun(run, t));
      pending.append(row);
    }
    panel.append(pending);
    return panel;
  }

  function gloss(container, terms, t) {
    const seen = new Set();
    const ordered = [...terms].sort((left, right) => right.term.length - left.term.length);
    const slash = String.fromCharCode(92);
    const escape = (value) => [...value].map((char) =>
      (".*+?^$(){}|[]" + slash).includes(char) ? slash + char : char).join("");
    if (!ordered.length) return;
    const byTerm = new Map(ordered.map((entry) => [entry.term, entry]));
    const pattern = new RegExp("(?<![A-Za-z0-9_])(?:" + ordered.map(({term}) => escape(term)).join("|") + ")(?![A-Za-z0-9_])", "gu");
    const nodes = [];
    for (const scope of container.querySelectorAll(".headlines, .problem-body, .guide-copy")) {
      const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) nodes.push(walker.currentNode);
    }
    for (const node of nodes) {
      const text = node.textContent;
      const matches = [...text.matchAll(pattern)].filter(([term]) => {
        if (seen.has(term)) return false;
        seen.add(term);
        return true;
      });
      if (!matches.length) continue;
      const replacement = document.createDocumentFragment();
      let offset = 0;
      for (const match of matches) {
        const term = match[0];
        replacement.append(document.createTextNode(text.slice(offset, match.index)));
        const marked = element("span", "gloss-term", term);
        const item = byTerm.get(term);
        const tooltip = element("span", "gloss-tooltip", item.plain + t(" Example: ", " 예시 ") + item.example);
        tooltip.id = "review-gloss-" + ordered.indexOf(item);
        tooltip.setAttribute("role", "tooltip");
        marked.tabIndex = 0;
        marked.dataset.focusKey = tooltip.id;
        marked.setAttribute("aria-describedby", tooltip.id);
        marked.append(tooltip);
        replacement.append(marked);
        offset = match.index + term.length;
      }
      replacement.append(document.createTextNode(text.slice(offset)));
      node.replaceWith(replacement);
    }
  }

  function disclosure(title, key) {
    const node = element("details", "card-section disclosure");
    node.dataset.detailKey = key;
    node.append(element("summary", "", title));
    return node;
  }

  function priorRows(hunk, rows, lineKey, t) {
    const pre = element("pre", "prior-code");
    for (const row of rows) {
      const record = element("span", "prior-line");
      record.append(element("span", "prior-number", row[lineKey]), element("span", "prior-mark", row.t === "-" ? "−" : "+"));
      const code = element("code");
      highlight(code, row.text.replace(/\r$/u, ""), /\.pyi?$/u.test(hunk.path));
      if (row.no_newline) code.append(element("span", "detail", t(" ⟨No final newline⟩", " ⟨파일 끝 줄바꿈 없음⟩")));
      record.append(code);
      pre.append(record);
    }
    return pre;
  }

  function previousPanel(payload, t) {
    const panel = disclosure(t("Previous code", "변경 전 코드"), "prior");
    const displayed = new Set(payload.hunks.map((hunk) => hunk.id));
    const prior = (payload.progress.staleComparisons?.[payload.change.id] || []).filter((hunk) => !displayed.has(hunk.id));
    if (payload.stale && prior.length) {
      panel.append(element("p", "detail", t("Compare the lines at approval with the working file.", "승인 당시 코드와 현재 파일을 비교하세요.")));
      for (const hunk of prior) {
        const node = element("details", "prior-hunk");
        node.dataset.detailKey = "approval-" + hunk.id;
        node.append(element("summary", "", t("At approval · ", "승인 당시 · ") + hunk.path + " L" + hunkLocation(hunk).start));
        const added = hunk.lines.filter((row) => row.t === "+");
        if (added.length) node.append(priorRows(hunk, added, "new_no", t));
        else node.append(element("p", "detail", t("No added lines at approval", "승인 당시 추가된 줄 없음")));
        panel.append(node);
      }
    }
    for (const hunk of payload.hunks) {
      const old = hunk.lines.filter((row) => row.t === "-");
      const sub = element("details", "prior-hunk");
      sub.dataset.detailKey = hunk.id;
      const name = hunk.old_path || hunk.path;
      sub.append(element("summary", "", name + (old.length ? " · L" + old[0].old_no : t(" · No previous lines", " · 변경 전 줄 없음"))));
      if (old.length) sub.append(priorRows(hunk, old, "old_no", t));
      else sub.append(element("p", "detail", t("No lines were removed or replaced.", "삭제하거나 교체한 줄이 없습니다.")));
      panel.append(sub);
    }
    return panel;
  }

  function alternativesPanel(change, t) {
    if (change.no_alternatives_record || !change.alternatives.length) {
      return element("p", "detail", t("No record", "기록 없음"));
    }
    const result = element("dl", "stacked-record");
    for (const {option, rejected_because} of change.alternatives) {
      result.append(inline(element("dt"), option), inline(element("dd"), rejected_because));
    }
    return result;
  }

  function riskPanel(change, t) {
    const risk = change.risk;
    const list = element("dl", "fields");
    field(list, t("Symptom", "증상"), risk.symptom);
    field(list, t("Detection", "확인 방법"), risk.how_to_notice);
    field(list, t("Rollback", "되돌리기"), {easy: t("Easy", "쉬움"), medium: t("Moderate", "보통"), hard: t("Hard", "어려움")}[risk.rollback] + " · " + risk.rollback_note);
    return section(t("Risk and rollback", "위험과 되돌리기"), list);
  }

  function relatedPanel({change, progress}, post, t) {
    const group = progress.group;
    const unit = progress.releaseUnit;
    const relations = progress.relations;
    const entries = new Map();
    const merge = (items, kind) => {
      for (const item of items ?? []) {
        const entry = entries.get(item.id) ?? {...item, links: new Map()};
        entry.links.set(kind, item);
        entries.set(item.id, entry);
      }
    };
    merge(group?.members, "group");
    merge(unit?.members, "release");
    merge(relations?.requires, "requires");
    merge(relations?.requiredBy, "requiredBy");
    merge(relations?.conflicts, "conflicts");
    merge(relations?.related, "related");
    merge(relations?.relatedBy, "relatedBy");
    entries.delete(change.id);
    if (!entries.size && !unit) return null;
    const panel = disclosure(t("Related changes", "관련 변경") + (entries.size ? " · " + entries.size : ""), "relations");
    panel.classList.add("approval-relations");
    if (group?.members.length) {
      const approved = group.members.filter((item) => item.state === "approved").length;
      const attention = group.members.filter((item) => item.openNotes || ["revise", "hold", "rejected", "stale"].includes(item.state)).length;
      const status = t("Approved ", "승인 ") + approved + "/" + group.members.length +
        (attention ? t(" · Follow-up on " + attention + " changes", " · 추가 확인 " + attention + "건") : "");
      const groupSummary = element("div", "group-overview");
      groupSummary.append(element("p", "", t("Review group · ", "검토 묶음 · ") + group.name),
        element("p", "detail group-progress", status));
      panel.append(groupSummary);
    }
    if (unit) {
      const unitSummary = element("div", "release-unit");
      const approved = unit.members.filter((item) => item.state === "approved").length;
      const rejected = unit.members.filter((item) => item.state === "rejected").length;
      unitSummary.append(element("p", "", t("Release unit · ", "릴리스 단위 · ") + unit.name),
        element("p", "detail", t(`Approved ${approved} · Rejected ${rejected} / ${unit.members.length}`,
          `승인 ${approved}건 · 반려 ${rejected}건 / 전체 ${unit.members.length}건`)),
        element("p", "detail", t("Release includes this unit when all members are approved and excludes it when all are rejected. Review order is up to you.",
          "릴리스에는 모든 카드가 승인되면 이 단위가 포함되고, 모두 반려되면 제외됩니다. 검토 순서는 자유입니다.")));
      if (change.release_reason) unitSummary.append(inline(element("p"), change.release_reason));
      panel.append(unitSummary);
    }
    const list = element("ul", "approval-links");
    const names = {
      group: t("Same review group", "같은 검토 묶음"), release: t("Same release unit", "같은 릴리스 단위"),
      requires: t("Dependency of the current change", "현재 변경에 필요한 코드"), requiredBy: t("Uses the current change", "현재 변경을 사용함"),
      conflicts: t("Cannot approve together", "함께 승인할 수 없음"),
      related: t("Read alongside", "함께 읽기"),
    };
    for (const {id, title, state, openNotes, understood, links} of entries.values()) {
      const row = element("li");
      const link = button(id + " · " + title, () => post({type: "openRelated", id}), "utility-link relation");
      if (links.size > Number(links.has("release"))) link.dataset.relatedChange = id;
      if (links.has("release")) link.dataset.releaseChange = id;
      link.dataset.focusKey = "related-" + id;
      row.append(link);
      const meta = [t(labels[state], koreanStatus[state])];
      if (openNotes) meta.push(t(`${openNotes} open notes`, `열린 메모 ${openNotes}건`));
      if (understood) meta.push(t(`${understood} understood`, `이해함 ${understood}건`));
      row.append(element("p", "detail relation-status", meta.join(" · ")));
      const tags = [...links.keys()].filter((key) => key === "group" || key === "release").map((key) => names[key]);
      if (tags.length) row.append(element("p", "detail", tags.join(" · ")));
      for (const [key, {reason, when}] of links) {
        if (key === "group" || key === "release") continue;
        const outgoing = links.get("related");
        if (key === "relatedBy" && outgoing && reason === outgoing.reason && when === outgoing.when) continue;
        let label = key === "relatedBy" ? t(`Read alongside · from ${id}`, `함께 읽기 · ${id}의 참고`) : names[key];
        if (when) {
          const condition = key === "relatedBy" ? t(`Used by ${id} when`, `${id}에서 쓰는 조건`) : t("Required for this option", "이 옵션에서 필요");
          label = condition + " · " + when;
        }
        row.append(inline(element("p", "detail"), label + (reason ? " · " + reason : "")));
      }
      list.append(row);
    }
    panel.append(list);
    return panel;
  }

  function feedbackPanel(payload, drafts, steps, post, reveal, t, followups) {
    const {change, progress} = payload;
    const panel = section(t("Line notes", "줄별 검토 메모"));
    panel.classList.add("feedback-panel");
    const kinds = {understood: t("Understood", "이해함"), question: t("Explain", "설명 요청"), revision: t("Revise", "수정 요청")};
    const notes = progress.notes ?? [];
    const sideLabel = (side) => side === "old" ? "BASE" : t("Working tree", "작업 트리");
    const saved = new Set();
    for (const [hunkId, draft] of drafts) {
      if (draft.sent && notes.some((note) => !draft.sent.has(note.id) && note.line === draft.line
          && note.side === draft.side && note.hunk_id === hunkId && note.kind === draft.kind && note.text === draft.text.trim())) {
        drafts.delete(hunkId);
        saved.add(hunkId);
      }
    }
    for (const [id, step] of steps) {
      step.setAddNote(() => {
        const existing = step.item.querySelector(".feedback-form");
        if (existing) { existing.querySelector("textarea").focus(); return; }
        const draft = {path: step.path, line: step.line, side: step.side, kind: "question", text: ""};
        drafts.set(id, draft);
        addForm(id, draft, step).focus();
      });
    }
    function addForm(hunkId, draft, step) {
      const form = element("form", "feedback-form");
      const validLocation = step && step.path === draft.path && step.line === draft.line && step.side === draft.side;
      const target = element("strong", "feedback-location", sideLabel(draft.side) + " · " + draft.path.split("/").at(-1) + " L" + draft.line);
      const select = element("select");
      select.dataset.focusKey = "feedback-kind-" + hunkId;
      select.setAttribute("aria-label", t("Note type", "메모 종류"));
      for (const [key, label] of Object.entries(kinds)) {
        const option = element("option", "", label);
        option.value = key;
        select.append(option);
      }
      select.value = draft.kind;
      const input = element("textarea");
      input.rows = 3;
      input.maxLength = 4000;
      input.value = draft.text;
      input.required = draft.kind !== "understood";
      input.dataset.focusKey = "feedback-text-" + hunkId;
      input.placeholder = t("What did you understand or what should the AI address?", "이해한 내용이나 AI가 답해야 할 질문을 적으세요.");
      input.setAttribute("aria-label", t("Review note", "검토 메모"));
      const save = element("button", "", t("Save note", "메모 저장"));
      save.type = "submit";
      save.disabled = !validLocation;
      save.dataset.focusKey = "feedback-save-" + hunkId;
      const cancel = button(t("Cancel", "취소"), () => { drafts.delete(hunkId); form.remove(); step?.note.focus(); });
      cancel.dataset.focusKey = "feedback-cancel-" + hunkId;
      form.append(target, select, input, save, cancel);
      if (!validLocation) form.append(element("p", "detail caution", t("The source line changed. Open a new note at its current location.", "코드 위치가 바뀌었습니다. 현재 위치에서 새 메모를 여세요.")));
      input.addEventListener("input", () => { draft.text = input.value; });
      select.addEventListener("change", () => { draft.kind = select.value; input.required = draft.kind !== "understood"; });
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        if (!validLocation) return;
        if (draft.kind !== "understood" && !draft.text.trim()) { input.focus(); return; }
        draft.sent = new Set(notes.map((note) => note.id));
        post({type: "saveFeedback", id: change.id, hunkId, line: draft.line, kind: draft.kind, text: draft.text});
      });
      (validLocation ? step.item : panel).append(form);
      return input;
    }
    for (const [hunkId, draft] of drafts) addForm(hunkId, draft, steps.get(hunkId));
    const parents = new Map();
    const noteNumbers = new Map(notes.map((n, i) => [n.id, i + 1]));
    for (const note of notes) {
      const row = element("article", "line-note");
      const parent = parents.get(note.parent_id);
      if (parent) {
        row.dataset.parent = note.parent_id;
        row.classList.add("follow-up");
      }
      parents.set(note.id, row);
      row.dataset.noteId = note.id;
      row.dataset.side = note.side;
      const location = sideLabel(note.side) + " · " + note.path.split("/").at(-1) + " L" + (note.outdated ? note.line : note.currentLine);
      const link = note.outdated ? element("span", "", location + t(" · Previous source", " · 이전 코드"))
        : button(location, () => reveal(note.hunk_id, note.currentLine, note.side), "guide-link");
      link.title = sideLabel(note.side) + " · " + note.path;
      if (note.outdated) link.tabIndex = -1;
      link.dataset.focusKey = "note-line-" + note.id;
      const answer = change.feedback_answers?.find((item) => item.note_id === note.id)?.answer;
      const status = ["#" + noteNumbers.get(note.id), kinds[note.kind]];
      if (parent) status.push(t("Reply to #", "이어 묻기 #") + noteNumbers.get(note.parent_id));
      if (!note.resolved_at && note.kind !== "understood") {
        status.push(answer ? t("Reply received", "답변 도착") :
          note.requested_id ? t("Waiting · request copied", "답변 대기 · 요청문 복사됨") : t("Ready to send", "전달할 메모"));
      }
      if (note.resolved_at) status.push(t("Resolved", "해결함"));
      row.append(element("p", "detail", status.join(" · ")), link);
      if (note.text) row.append(element("p", "feedback-text", note.text));
      if (note.selection?.selected_text) {
        row.append(element("pre", "thread-code", note.selection.selected_text));
      }
      if (answer) row.append(element("p", "feedback-text ai-reply", t("AI reply · ", "AI 답변 · ") + answer));
      if (!note.resolved_at && note.kind !== "understood") {
        const resolve = button(t("Mark resolved", "해결로 표시"), () => post({type: "resolveFeedback", id: note.id}), "resolve-note");
        resolve.dataset.focusKey = "resolve-note-" + note.id;
        row.append(resolve);
      }
      const part = payload.hunks.find(h => h.id === note.linked);
      if (part && note.outdated && Array.isArray(note.previousLines)) {
        const delta = disclosure(t("Compare requested and current code", "수정 전후 비교"), "revision-" + note.id);
        delta.append(element("strong", "", t("When requested", "요청 당시")),
          element("pre", "thread-code", note.previousLines.join("\n")),
          element("strong", "", t("Current", "현재 코드")),
          element("pre", "thread-code", part.lines.filter(l => l.new_no !== null).map(l => l.text).join("\n")));
        row.append(delta);
      }
      if (answer && part && note.kind !== "understood") {
        const actions = element("div", "feedback-actions");
        const add = button(t("Follow up", "추가 질문"), () => {
          if (!followups.has(note.id)) followups.set(note.id, {kind:"question", text:""});
          showForm().focus();
        }, "quiet-button follow-question");
        actions.append(add);
        if (!note.resolved_at && note.kind === "revision") {
          actions.append(button(t("Resolve and confirm step", "해결 및 이 부분 확인"),
            () => post({type:"resolveStep",id:note.id}), "confirm-revision"));
        }
        row.append(actions);
        function showForm() {
          const existing = row.querySelector(".follow-form textarea");
          if (existing) return existing;
          const draft = followups.get(note.id);
          const form = element("form","feedback-form follow-form");
          const kind = element("select");
          kind.setAttribute("aria-label",t("Follow-up type","후속 메모 종류"));
          for (const key of ["question","revision"]) {
            const option = element("option","",kinds[key]); option.value=key; kind.append(option);
          }
          kind.value=draft.kind;
          kind.onchange=()=>{draft.kind=kind.value;};
          const input=element("textarea");
          input.required=true; input.rows=3; input.maxLength=4000; input.value=draft.text;
          input.dataset.focusKey="follow-text-"+note.id;
          input.setAttribute("aria-label",t("Follow up","추가 질문"));
          input.oninput=()=>{draft.text=input.value;};
          const save=element("button","",t("Save","저장"));save.type="submit";
          const cancel=button(t("Cancel","취소"),()=>{followups.delete(note.id);form.remove();add.focus();});
          form.append(kind,input,save,cancel);
          form.onsubmit=e=>{
            e.preventDefault();
            if (!input.value.trim()) {input.focus();return;}
            post({type:"followUp",id:note.id,kind:kind.value,text:input.value.trim()});
            draft.sent=new Set(notes.map(n=>n.id));
          };
          row.append(form);
          return input;
        }
        const draft=followups.get(note.id);
        if (draft?.sent && notes.some(n=>!draft.sent.has(n.id) && n.parent_id===note.id && n.text===draft.text.trim())) followups.delete(note.id);
        else if (draft) showForm();
      }
      panel.append(row);
    }
    const unanswered = notes.filter(note => note.kind !== "understood" && !note.resolved_at &&
      !change.feedback_answers?.some(a => a.note_id === note.id));
    if (unanswered.length) {
      const actions = element("div", "feedback-actions");
      const copyPrompt = button(t("Copy explanation request", "설명 요청문 복사"), () => post({type: "copyAiPrompt"}), "quiet-button");
      copyPrompt.dataset.focusKey = "copy-ai-prompt-inline";
      actions.append(copyPrompt);
      if (unanswered.some(note => note.kind === "revision")) {
        actions.append(button(t("Copy single-step edit request", "한 구간 수정 요청문 복사"),
          () => post({type: "copyEditPrompt"}), "quiet-button"));
      }
      panel.append(actions);
    }
    return {panel: notes.length || panel.querySelector("form") ? panel : null, saved};
  }

  function extraSections(payload, post, feedback, t) {
    const {change} = payload;
    const group = element("div", "supporting");
    if (change.alternatives.length) {
      const alternatives = disclosure(t("Alternatives considered", "검토한 대안"), "alternatives");
      alternatives.append(alternativesPanel(change, t));
      group.append(alternatives);
    }
    const terms = disclosure(t("Glossary · ", "용어 · ") + change.glossary.length, "terms");
    for (const item of change.glossary) {
      const text = element("p");
      text.append(element("strong", "", item.term + " · "), document.createTextNode(item.plain + t(" Example: ", " 예시 ") + item.example));
      terms.append(text);
    }
    group.append(previousPanel(payload, t));
    if (change.glossary.length) group.append(terms);
    if (change.corrections.length) {
      const correction = disclosure(t("Corrections · ", "정정 · ") + change.corrections.length, "corrections");
      correction.append(correctionsPanel(change.corrections, t));
      group.append(correction);
    }
    if (change.compat_path) {
      const compatibility = disclosure(t("Compatibility", "호환성"), "compatibility");
      compatibility.append(element("p", "detail", change.compat_path));
      group.append(compatibility);
    }
    if (change.checks.length) group.append(checksPanel(change.checks, post, feedback, t));
    return group;
  }

  function checksPanel(checks, post, feedback, t) {
    const block = disclosure(t("Pre-approval checklist", "승인 전 확인"), "checks");
    if (!checks.length) block.append(element("p", "detail", t("No record", "기록 없음")));
    for (const check of checks) {
      const row = element("div", "check-row");
      row.append(
        inline(element("strong"), check.label), element("code", "check-command", check.cmd),
        inline(element("p", "detail"), t("Expected result · ", "기대 결과 · ") + check.expected),
        button(t("Paste into terminal", "터미널에 붙여넣기"), () => {
          if (validCommand(check.cmd)) post({type: "copyCommand", cmd: check.cmd});
          else feedback(t("Check the single-line command.", "한 줄 명령을 확인하세요."));
        }, "quiet-button"),
      );
      block.append(row);
    }
    return block;
  }

  function correctionsPanel(corrections, t) {
    const block = element("div", "corrections callout warning");
    for (const {what_was_wrong, fix} of corrections) {
      block.append(inline(element("p"), t("**Previous explanation** · ", "**이전 설명** · ") + what_was_wrong),
        inline(element("p"), t("**Corrections** · ", "**정정** · ") + fix));
    }
    return block;
  }

  function footer(payload, post, feedback, t) {
    const {change, decision, stale, progress} = payload;
    const node = element("footer", "card-footer");
    const headline = element("div", "decision-top");
    const line = element("p", "progress-text", t("Approved ", "승인 ") + progress.approved + "/" + progress.total);
    headline.append(line);
    if (progress.tracking || progress.needsRebind || (!stale && decision?.decision === "approved")) {
      const track = progress.tracking || progress.needsRebind;
      const type = track ? "trackEdits" : "caseCommit";
      const control = button(track ? t("Link saved edits…", "편집 구간 연결…") : t("Commit / Push…", "커밋 / 푸시…"),
        () => post({type, id: change.id}), track ? "quiet-button" : "primary");
      control.dataset.focusKey = type;
      control.dataset.caseAction = type;
      headline.append(control);
    }
    const override = element("input");
    override.type = "checkbox";
    override.dataset.focusKey = "override";
    override.checked = !stale && !!decision?.overrides?.numeric_impact_unverified;
    const measurementMissing = numericGate(change);
    const requiresOverride = measurementMissing || stale;
    if (requiresOverride) {
      const label = element("label", "override");
      const text = measurementMissing && stale
        ? t("Confirm edited hunks and unverified impact", "편집한 코드와 미검증 수치 영향 확인")
        : measurementMissing ? t("Acknowledge unverified numeric impact", "수치 영향 미검증 확인")
          : t("Confirm edited hunks", "편집한 변경 확인");
      label.append(override, document.createTextNode(text));
      headline.append(label);
    }
    node.append(headline);
    const revision = element("div", "note-field");
    revision.hidden = true;
    const noteRow = element("label");
    const note = element("textarea");
    note.rows = 2;
    note.maxLength = 4000;
    note.dataset.focusKey = "revision-note";
    note.value = decision?.note || "";
    note.placeholder = t("What should change or how to reproduce it", "수정할 내용이나 재현 방법을 적으세요.");
    noteRow.append(element("span", "", t("Revision note", "수정 요청 메모")), note);
    const cancel = button(t("Cancel", "취소"), () => {
      revision.hidden = true;
      note.value = decision?.note || "";
      showMessage("");
      actions.querySelector('[data-decision="revise"]').focus();
    }, "utility-link");
    cancel.dataset.focusKey = "cancel-revision";
    revision.append(noteRow, cancel);
    node.append(revision);
    const actions = element("div", "decision-buttons");
    const conflicts = progress.relations?.conflicts.filter((item) => item.state === "approved").map((item) => item.id) ?? [];
    if (conflicts.length) node.append(element("p", "approval-blocked detail caution", t("Conflicts with approved " + conflicts.join(", ") + ".", "이미 승인된 " + conflicts.join(", ") + "와 충돌합니다.")));
    const status = element("p", "action-message");
    status.setAttribute("role", "status");
    const showMessage = (text) => { status.textContent = text; };
    feedback(showMessage);

    for (const name of ["approved", "revise", "rejected", "hold"]) {
      const className = name === "approved" ? "primary" : name === "rejected" ? "reject-button" : "";
      const action = button(t(actionLabels[name], koreanStatus[name]), () => {
        if (name === "revise" && (revision.hidden || !note.value.trim())) {
          revision.hidden = false;
          note.focus();
          if (!note.value.trim()) showMessage(t("Enter a note for the revision request.", "수정할 내용을 적으세요."));
          return;
        }
        if (name === "approved" && requiresOverride && !override.checked) {
          override.focus();
          return;
        }
        showMessage("");
        post({
          type: "decide", id: change.id, decision: name,
          note: name === "revise" ? note.value : "",
          overrides: {numeric_impact_unverified: name === "approved" && requiresOverride && override.checked},
        });
      }, className);
      action.dataset.decision = name;
      action.dataset.focusKey = "decision-" + name;
      action.disabled = name === "approved" && (conflicts.length > 0 || progress.needsRebind === true);
      action.setAttribute("aria-pressed", String(!stale && decision?.decision === name));
      actions.append(action);
    }
    node.append(status, actions);
    return node;
  }

  function mount(container, {post, nonce, theme = "dark", problemChoices = new Map(), onProblemChoice = () => {}}) {
    let payload;
    const drafts = new Map();
    const followups = new Map();
    const revisionDrafts = new Map();
    let dispose = [];
    let showFeedback = () => {};
    const shortPanel = window.matchMedia("(max-height: 650px)");

    function updateProblemDefault() {
      if (!payload || problemChoices.has(payload.change.id)) return;
      const problem = container.querySelector('[data-detail-key="problem"]');
      if (!problem) return;
      if (shortPanel.matches && problem.open && problem.contains(document.activeElement)) {
        problem.firstElementChild.focus({preventScroll: true});
      }
      problem.open = !shortPanel.matches;
    }
    shortPanel.addEventListener("change", updateProblemDefault);

    function clearDisposable() {
      dispose.forEach((callback) => callback());
      dispose = [];
    }

    function onMessage(message) {
      if (!validHostMessage(message)) {
        console.warn("Ignored invalid PatchHutch message");
        return;
      }
      if (message.type === "theme") {
        const next = [1, 2, 3, 4].includes(message.kind)
          ? ["light", "dark", "high-contrast", "high-contrast-light"][message.kind - 1] : message.kind;
        if (theme !== next) {
          theme = next;
          if (payload?.change.widget?.type === "custom-html") onMessage(payload);
        }
        return;
      }
      const same = payload?.change.id === message.change.id;
      const sameDecision = same && JSON.stringify(payload.decision) === JSON.stringify(message.decision);
      const oldScrollTop = same ? container.querySelector(".card-scroll")?.scrollTop || 0 : 0;
      const openSections = new Set(same
        ? Array.from(container.querySelectorAll("details[open]"), (node) => node.dataset.detailKey) : []);
      let revision = sameDecision && container.querySelector(".note-field:not([hidden]) textarea");
      if (!same) {
        saveRevisionDraft();
        const draft = revisionDrafts.get(message.change.id);
        if (draft?.decision === JSON.stringify(message.decision)) revision = draft;
        revisionDrafts.delete(message.change.id);
      }
      const previousFocus = same && container.contains(document.activeElement) ? document.activeElement : null;
      const oldSelection = previousFocus instanceof HTMLTextAreaElement
        ? [previousFocus.selectionStart, previousFocus.selectionEnd, previousFocus.selectionDirection] : null;
      const sameHunks = same && payload.hunks.length === message.hunks.length && payload.hunks.every((hunk, index) =>
        hunk.id === message.hunks[index].id && hunk.content_sha256 === message.hunks[index].content_sha256);
      const priorOverride = sameDecision && sameHunks && payload.stale === message.stale
        ? container.querySelector(".override input")?.checked : undefined;
      const actionMessage = sameDecision ? container.querySelector(".action-message")?.textContent : "";
      clearDisposable();
      payload = message;
      const reveal = (hunkId, line, side) => post({type: "reveal", hunkId, line, ...(side ? {side} : {})});
      const {change, hunks, progress} = payload;
      const t = progress.presentation?.locale === "ko" ? (_, korean) => korean : (english) => english;
      const body = element("div", "card-scroll");
      body.tabIndex = 0;
      body.dataset.focusKey = "review-body";
      body.setAttribute("aria-label", t("Review details", "검토 내용"));
      const audit = root.ReviewData.evidenceView(change, hunks, progress.evidence ?? []);
      const widget = change.widget ? root.ReviewWidgets.render(change.widget, {
        nonce, theme, t, images: progress.images, onDispose: (callback) => dispose.push(callback),
      }) : null;
      const illustrated = change.widget?.type === "image-pair";
      const proof = evidencePanel(change, audit, post, illustrated ? null : widget, t);
      const proofHeading = proof.querySelector("h2");
      body.append(header(payload, t));
      const banner = staleBanner(progress, post, t);
      if (banner) body.append(banner);
      const delta = sinceApproval(progress.reviewDelta, reveal, t);
      if (delta) body.append(delta);
      body.append(headlinePanel(change, audit, progress, t, () => proofHeading.focus()));
      if (payload.decision?.decision === "revise" && payload.decision.note) {
        body.append(element("p", "detail saved-revision", t("Revision note · ", "수정 요청 메모 · ") + payload.decision.note));
      }
      const outdated = !audit.current.verified.length &&
        audit.verified.some((row) => row.history.some((run) => run.state === "stale"));
      if (illustrated && widget) {
        if (outdated || payload.stale || progress.needsRebind) {
          body.append(element("p", "detail caution", t("Previous images · check against current code", "이전 이미지 · 현재 코드와 대조 필요")));
        }
        body.append(widget);
      }
      const {panel: guide, steps} = guidePanel(change, hunks, reveal, progress, post, t);
      if (!drafts.has(change.id)) drafts.set(change.id, new Map());
      const notes = feedbackPanel(payload, drafts.get(change.id), steps, post, reveal, t, followups);
      if (notes.panel) {
        const counts = root.ReviewModel.conversation(change, progress.notes ?? [], payload.stale);
        const labels = [[t("Open questions","열린 질문"), counts.question], [t("Revisions","수정 요청"), counts.revision],
          [t("Waiting","대기"), counts.waiting], [t("Replies","답변 도착"), counts.arrived],
          [t("To send","전달 전"), counts.draft], [t("Resolved","해결"), counts.resolved]];
        const line=labels.filter(([,n])=>n).map(([label,n])=>label+" "+n).join(" · ");
        if (line) {
          notes.panel.tabIndex=-1;
          const jump=button(line,()=>{notes.panel.scrollIntoView({block:"start"});notes.panel.focus({preventScroll:true});},"thread-summary");
          body.querySelector(".card-header").append(jump);
        }
      }
      const details = disclosure(t("Additional review details", "추가 검토 자료"), "review-details");
      details.append(riskPanel(change, t), extraSections(payload, post, (text) => showFeedback(text), t));
      const problem = problemPanel(change.problem, outdated, t, change.tier !== "C");
      if (change.tier === "C") {
        const evidence = root.ReviewData.invariantEvidence(change, hunks, progress.evidence ?? [], invariantEvidence);
        proofHeading.textContent = t("Behavior-preservation evidence", "동작 유지 검증");
        if (!evidence) proofHeading.after(element("p", "detail caution", t("No matching before-and-after results", "일치하는 전후 결과 없음")));
        details.prepend(problem);
      } else {
        problem.firstElementChild.addEventListener("click", () => {
          problemChoices.set(change.id, !problem.open);
          onProblemChoice();
        });
        body.append(problem);
      }
      body.append(guide);
      if (notes.panel) body.append(notes.panel);
      if (change.compare.length) body.append(comparisonPanel(change, t));
      body.append(proof, details);
      const relations = relatedPanel(payload, post, t);
      if (relations) body.append(relations);
      gloss(body, change.glossary, t);
      for (const item of body.querySelectorAll("details")) item.open = openSections.has(item.dataset.detailKey);
      if (!same && relations && (progress.staleCauses?.length || [
        ...(progress.relations?.requires ?? []), ...(progress.relations?.requiredBy ?? []),
        ...(progress.releaseUnit?.members ?? []),
      ].some((item) => item.id !== change.id && item.state === "stale"))) {
        relations.open = true;
      }
      if (change.tier !== "C") problem.open = problemChoices.get(change.id) ?? !shortPanel.matches;
      const bottom = footer({...payload, change: audit.current}, post, (callback) => { showFeedback = callback; }, t);
      if (revision) {
        bottom.querySelector(".note-field").hidden = false;
        bottom.querySelector(".note-field textarea").value = revision.value;
      }
      const override = bottom.querySelector(".override input");
      if (override && priorOverride !== undefined) override.checked = priorOverride;
      container.replaceChildren(body, bottom);
      body.scrollTop = oldScrollTop;
      showFeedback(notes.saved.size ? t("Line note saved.", "줄별 메모를 저장했습니다.") : actionMessage);
      if (previousFocus) {
        const key = previousFocus.dataset.focusKey;
        const focused = (value) => [...container.querySelectorAll("[data-focus-key]")].find((node) => node.dataset.focusKey === value);
        let target = key ? focused(key) : null;
        let restoreScroll = true;
        const detailsKey = previousFocus.parentElement?.dataset.detailKey;
        if (!target && previousFocus.tagName === "SUMMARY" && detailsKey) {
          target = [...body.querySelectorAll("details")].find((node) => node.dataset.detailKey === detailsKey)?.firstElementChild;
        }
        if (!target && key?.startsWith("feedback-")) {
          const hunkId = key.replace(/^feedback-[a-z]+-/u, "");
          if (notes.saved.has(hunkId)) { target = steps.get(hunkId)?.note; restoreScroll = false; }
        }
        if (!target && key?.startsWith("resolve-note-")) target = focused(key.replace("resolve-note-", "note-line-"));
        target?.focus({preventScroll: restoreScroll});
        if (oldSelection && target instanceof HTMLTextAreaElement) target.setSelectionRange(...oldSelection);
      }
    }

    function saveRevisionDraft() {
      if (!payload) return;
      const editing = container.querySelector(".note-field:not([hidden]) textarea");
      if (editing) revisionDrafts.set(payload.change.id, {value: editing.value, decision: JSON.stringify(payload.decision)});
    }

    function clear() {
      saveRevisionDraft();
      clearDisposable();
      payload = null;
      showFeedback = () => {};
      container.replaceChildren(element("p", "card-empty", "No changes to review in this file."));
    }

    return {onMessage, clear, feedback: (text) => showFeedback(text), dispose() {
      clearDisposable();
      shortPanel.removeEventListener("change", updateProblemDefault);
    }};
  }

  root.mountReviewCard = mount;
})(globalThis);
