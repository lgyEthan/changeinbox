(function (root) {
  "use strict";

  const {element, button, inline, markdown, highlight, number} = root.ReviewDOM;
  const {labels, actionLabels, icons, numericGate, validCommand, validHostMessage, hunkLocation, invariantEvidence} = root.ReviewModel;


  function badge(text, kind = "") {
    return element("span", "badge " + kind, text);
  }

  function section(title, ...contents) {
    const node = element("section", "card-section");
    node.append(element("h2", "", title), ...contents);
    return node;
  }

  function header({change, decision, stale, progress}) {
    const node = element("header", "card-header");
    const metadata = element("div", "metadata");
    const state = stale ? "stale" : decision?.decision || "pending";
    const tier = element("span", "", "Tier " + change.tier);
    tier.title = change.tier_reason;
    metadata.append(element("span", "change-id", change.id), tier,
      badge(icons[state] + " " + labels[state], "status-" + state));
    const hCounts = progress.hunkStates?.counts;
    if (hCounts && (hCounts.total > 1 || state === "pending" && hCounts.approved)) {
      const parts = [`${hCounts.approved}/${hCounts.total} steps ok`];
      if (state === "pending" && hCounts.approved === hCounts.total) parts.push("Awaiting card approval");
      if (hCounts.revise) parts.push(`${hCounts.revise} revise`);
      if (hCounts.stale) parts.push(`${hCounts.stale} re-review`);
      metadata.append(element("span", "hunk-progress", parts.join(" · ")));
    }
    if (progress.index > 0) {
      const position = element("span", "card-position", progress.index + " / " + progress.total);
      position.setAttribute("aria-label", `Change ${progress.index} of ${progress.total}`);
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

  function headlinePanel(change, audit, progress, goToEvidence) {
    const list = element("dl", "fields headlines");
    field(list, "Change", change.headline.changed);
    field(list, "Impact", change.headline.impact);
    field(list, "Decision", change.headline.decision, "question");
    const panel = element("section", "card-section card-summary");
    panel.setAttribute("aria-label", "At a glance");
    const confirmed = audit.current.verified.length;
    const count = `Verified ${confirmed} · Planned ${change.unverified.length}`;
    const evidence = button(count, goToEvidence, "utility-link proof-count");
    evidence.dataset.focusKey = "evidence-link";
    evidence.setAttribute("aria-label", "View evidence. " + count);
    const summary = element("div", "review-essentials");
    summary.append(evidence);
    const missing = audit.verified.length - confirmed;
    if (missing) summary.append(element("span", "caution", `${missing} claim(s) lack current evidence`));
    if (numericGate(audit.current)) summary.append(element("span", "caution", "Numeric impact unverified"));
    else if (change.numeric_impact !== "none") summary.append(element("span", "", "Numeric impact measured"));
    if (progress.needsRebind) summary.append(element("span", "caution", "Code links need rebinding"));
    panel.append(list, summary);
    return panel;
  }

  function problemPanel(problem, outdated, foldable) {
    const list = element("dl", "fields problem-body");
    field(list, "Baseline", problem.as_is);
    if (problem.trigger_example) {
      const sample = problem.trigger_example;
      field(list, "Input", sample.input);
      field(list, "Same input", sample.old_result + " → " + sample.new_result);
    }
    field(list, "Approach", problem.solution);
    const title = "Problem and approach";
    const panel = foldable ? disclosure(title, "problem") : section(title);
    if (foldable && problem.trigger_example) {
      panel.firstElementChild.append(element("span", "detail problem-preview", "Same-input example"));
    }
    panel.append(list);
    const basis = problem.basis || "author_explanation";
    const basisText = {
      author_explanation: "Author’s explanation",
      measured: outdated ? "Previous reproduction" : "Reproduced",
      inferred: "Inference",
    }[basis];
    const status = element("p", "detail problem-basis", basisText);
    if (problem.no_example_reason) inline(status, " · " + problem.no_example_reason);
    panel.append(status);
    return panel;
  }

  function staleBanner(progress, post) {
    const causes = progress.staleCauses ?? [];
    if (!causes.length) return null;
    const box = element("div", "callout warning stale-banner");
    const line = element("p", "");
    line.append(document.createTextNode("Re-review required because a linked prerequisite or release-unit change was modified: "));
    for (const [index, id] of causes.entries()) {
      if (index > 0) line.append(document.createTextNode(", "));
      const link = button(id, () => post({type: "openRelated", id}), "utility-link stale-cause-link");
      link.dataset.focusKey = "stale-cause-" + id;
      line.append(link);
    }
    box.append(line);
    return box;
  }

  function guidePanel(change, hunks, reveal, progress, post) {
    const byId = new Map(hunks.map((part) => [part.id, part]));
    const list = element("ol", "walkthrough");
    const hCounts = progress.hunkStates?.counts;
    const headingText = hCounts && hCounts.total > 1
      ? `Code walkthrough · ${hCounts.approved}/${hCounts.total} ok`
      : "Code walkthrough";
    const panel = section(headingText, list);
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
          controls.append(badge(icons[hState] + " " + labels[hState], "guide-hunk-badge status-" + hState));
        }
        if (deleted || (!added.length && removedAt.length)) {
          controls.append(element("span", "detail", "Deletion"));
        }
        if (change.hunks.includes(hunk.id)) {
          const isApproved = hState === "approved";
          const ok = button(isApproved ? "✓ OK" : "OK", () => {
            post({type: "decideHunk", id: change.id, hunkId: hunk.id, decision: isApproved ? "pending" : "approved", note: ""});
          }, "quiet-button guide-hunk-toggle");
          ok.setAttribute("aria-pressed", String(isApproved));
          ok.dataset.focusKey = "guide-ok-" + hunk.id;
          ok.title = isApproved
            ? "Undo approval for this code step"
            : "Mark this code step as understood and approved";
          controls.append(ok);
        }
        const side = deleted ? "old_no" : "new_no";
        const noteLine = hunk.lines.some((row) => row[side] === line) ? line : hunk.lines.find((row) => row[side] != null)?.[side];
        if (noteLine) {
          const note = button("Add note", () => addNote?.(), "utility-link guide-note");
          note.dataset.focusKey = "guide-note-" + hunk.id;
          note.setAttribute("aria-label", "Add note at " + location);
          controls.append(note);
          steps.set(hunk.id, {
            item, note, line: noteLine, path: root.ReviewData.feedbackPath(hunk, deleted ? "old" : "new"),
            side: deleted ? "old" : "new",
            setAddNote(callback) { addNote = callback; },
          });
        }
      } else controls.append(element("span", "detail caution", "Code location unavailable"));
      const description = element("div", "guide-copy");
      description.append(inline(element("p", "guide-role"), step.role),
        inline(element("p", "detail guide-before"), "Before · " + step.before));
      if (hState === "stale") {
        const msg = hDetail?.priorDecision === "revise"
          ? "Revision applied — review the updated lines."
          : "Modified after approval — review this step again.";
        description.append(element("p", "detail caution guide-stale-note", msg));
        if (hDetail?.priorHunk) {
          const priorBox = element("details", "prior-hunk");
          priorBox.dataset.detailKey = "step-prior-" + step.hunk;
          priorBox.append(element("summary", "", "Lines at prior approval"));
          const priorAdded = (hDetail.priorHunk.lines || []).filter((row) => row.t === "+");
          if (priorAdded.length) priorBox.append(priorRows(hDetail.priorHunk, priorAdded, "new_no"));
          else priorBox.append(element("p", "detail", "No added lines at approval"));
          description.append(priorBox);
        }
      } else if (hDetail?.note) {
        description.append(element("p", "detail guide-hunk-note", "Step note · " + hDetail.note));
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

  function comparisonPanel(change) {
    const table = element("table", "compare-table");
    const titles = element("tr");
    for (const title of ["Item", "Baseline", "Working tree", "Changed"]) {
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
        element("td", row.changes === "unknown" ? "uncertain" : "", {yes: "Yes", no: "No", unknown: "Unmeasured"}[row.changes]));
      body.append(tr);
    }
    return section("Before and after · Same input", table);
  }

  function commandRow(cmd, post) {
    const line = element("div", "command-line");
    const code = element("code", "check-command", cmd);
    line.append(code, button("Copy command", () => {
      if (validCommand(cmd)) post({type: "copyCommand", cmd});
    }, "quiet-button"));
    return line;
  }

  function showRun(run) {
    const label = {current: "Run record", stale: "Outdated", failed: "Run failed",
      invalid: "Run cannot be validated",
      mismatch: "Output differs from claim"}[run.state];
    const details = disclosure("Raw output · " + label, "run-" + run.id);
    details.classList.add("evidence-run");
    if (run.archive_valid === false) {
      details.append(element("p", "detail caution", "Archive checksums differ from the run record."));
    }
    const meta = element("p", "detail", run.executed_at + " · Exit code " + run.exit_code +
      (run.independent ? " · Independent expectation" : " · Dependent check"));
    details.append(meta, element("p", "detail", run.command));
    const hashes = element("dl", "fields proof-values");
    field(hashes, "probe SHA-256", run.probe_sha256);
    for (const [id, hash] of Object.entries(run.hunks)) field(hashes, id, hash);
    details.append(hashes);
    for (const stream of ["stdout", "stderr"]) {
      details.append(element("h4", "", stream), element("pre", "raw-evidence", run[stream] || "(Empty)"));
    }
    const code = disclosure("Probe source · " + run.probe_path, "source-" + run.id);
    code.append(element("pre", "raw-evidence probe-source", run.source));
    details.append(code);
    return details;
  }

  function evidencePanel(change, audit, post, widget) {
    const panel = section("Evidence and remaining checks");
    const heading = panel.querySelector("h2");
    heading.tabIndex = -1;
    heading.dataset.focusKey = "evidence-heading";
    panel.classList.add("evidence-panel");
    const proof = element("div", "proof-group evidence-verified");
    const count = audit.current.verified.length;
    const kinds = {command: "Run", test: "Test", measurement: "Measurement"};
    proof.append(element("h3", "", "Verified · " + count));
    if (!count) proof.append(element("p", "detail", "No successful run for the current code is archived."));
    for (const {item: {claim, evidence}, history, last, proof: current} of audit.verified) {
      const row = element("div", "proof-record");
      row.append(markdown(claim), element("p", "proof-source detail", kinds[evidence.kind] + " · " + evidence.ref));
      if (!current || !current.independent) {
        const status = current ? "Dependent check"
          : last?.state === "failed" ? "Current run failed"
          : last?.state === "invalid" ? "Run inputs or archive could not be verified"
          : last?.state === "mismatch" ? "Captured output differs from the claimed values"
          : history.length ? "Outdated run"
          : "No current archived run";
        row.append(element("p", "detail caution", status));
      }
      if (current && evidence.before != null && evidence.after != null && change.widget?.type !== "metrics-table") {
        const values = element("dl", "fields proof-values");
        field(values, "Baseline", number(evidence.before));
        field(values, "Working tree", number(evidence.after));
        row.append(values);
      }
      for (const run of [...history].reverse()) row.append(showRun(run));
      proof.append(row);
    }
    if (widget) {
      if (audit.verified.length && !count && audit.verified.some((row) => row.history.length)) {
        proof.append(element("p", "detail", "The widget shows data from a previous run."));
      }
      if (change.widget.type === "custom-html") proof.append(element("p", "detail caution", "AI-authored widget"));
      proof.append(widget);
    }
    panel.append(proof);
    if (!change.unverified.length) return panel;
    const pending = element("div", "proof-group evidence-intended");
    pending.append(element("h3", "", "Planned checks · " + change.unverified.length));
    for (const [index, {item, history}] of audit.unverified.entries()) {
      const row = element("div", "unverified-check");
      row.append(markdown(item.claim), inline(element("p", "detail"), "Check · " + item.how_to_verify));
      if (validCommand(item.cmd)) {
        const archive = /^python(?:3(?:\.\d+)?)?\s/u.test(item.cmd)
          ? "python -m change_review probe " + change.id + " unverified " + (index + 1) : item.cmd;
        row.append(commandRow(archive, post));
      }
      for (const run of [...history].reverse()) row.append(showRun(run));
      pending.append(row);
    }
    panel.append(pending);
    return panel;
  }

  function gloss(container, terms) {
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
        const tooltip = element("span", "gloss-tooltip", item.plain + " Example: " + item.example);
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

  function priorRows(hunk, rows, lineKey) {
    const pre = element("pre", "prior-code");
    for (const row of rows) {
      const record = element("span", "prior-line");
      record.append(element("span", "prior-number", row[lineKey]), element("span", "prior-mark", row.t === "-" ? "−" : "+"));
      const code = element("code");
      highlight(code, row.text.replace(/\r$/u, ""), /\.pyi?$/u.test(hunk.path));
      if (row.no_newline) code.append(element("span", "detail", " ⟨No final newline⟩"));
      record.append(code);
      pre.append(record);
    }
    return pre;
  }

  function previousPanel(payload) {
    const panel = disclosure("Previous code", "prior");
    const displayed = new Set(payload.hunks.map((hunk) => hunk.id));
    const prior = (payload.progress.staleComparisons?.[payload.change.id] || []).filter((hunk) => !displayed.has(hunk.id));
    if (payload.stale && prior.length) {
      panel.append(element("p", "detail", "Compare the lines at approval with the working file."));
      for (const hunk of prior) {
        const node = element("details", "prior-hunk");
        node.dataset.detailKey = "approval-" + hunk.id;
        node.append(element("summary", "", "At approval · " + hunk.path + " L" + hunkLocation(hunk).start));
        const added = hunk.lines.filter((row) => row.t === "+");
        if (added.length) node.append(priorRows(hunk, added, "new_no"));
        else node.append(element("p", "detail", "No added lines at approval"));
        panel.append(node);
      }
    }
    for (const hunk of payload.hunks) {
      const old = hunk.lines.filter((row) => row.t === "-");
      const sub = element("details", "prior-hunk");
      sub.dataset.detailKey = hunk.id;
      const name = hunk.old_path || hunk.path;
      sub.append(element("summary", "", name + (old.length ? " · L" + old[0].old_no : " · No previous lines")));
      if (old.length) sub.append(priorRows(hunk, old, "old_no"));
      else sub.append(element("p", "detail", "No lines were removed or replaced."));
      panel.append(sub);
    }
    return panel;
  }

  function alternativesPanel(change) {
    if (change.no_alternatives_record || !change.alternatives.length) {
      return element("p", "detail", "No record");
    }
    const result = element("dl", "stacked-record");
    for (const {option, rejected_because} of change.alternatives) {
      result.append(inline(element("dt"), option), inline(element("dd"), rejected_because));
    }
    return result;
  }

  function riskPanel(change) {
    const risk = change.risk;
    const list = element("dl", "fields");
    field(list, "Symptom", risk.symptom);
    field(list, "Detection", risk.how_to_notice);
    field(list, "Rollback", {easy: "Easy", medium: "Moderate", hard: "Hard"}[risk.rollback] + " · " + risk.rollback_note);
    return section("Risk and rollback", list);
  }

  function relatedPanel({change, progress}, post) {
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
    const panel = disclosure("Related changes" + (entries.size ? " · " + entries.size : ""), "relations");
    panel.classList.add("approval-relations");
    if (group?.members.length) {
      const approved = group.members.filter((item) => item.state === "approved").length;
      const attention = group.members.filter((item) => item.openNotes || ["revise", "hold", "rejected", "stale"].includes(item.state)).length;
      const status = "Approved " + approved + "/" + group.members.length +
        (attention ? (" · Follow-up on " + attention + " changes") : "");
      const groupSummary = element("div", "group-overview");
      groupSummary.append(element("p", "", "Review group · " + group.name),
        element("p", "detail group-progress", status));
      panel.append(groupSummary);
    }
    if (unit) {
      const unitSummary = element("div", "release-unit");
      const approved = unit.members.filter((item) => item.state === "approved").length;
      const rejected = unit.members.filter((item) => item.state === "rejected").length;
      unitSummary.append(element("p", "", "Release unit · " + unit.name),
        element("p", "detail", `Approved ${approved} · Rejected ${rejected} / ${unit.members.length}`),
        element("p", "detail", "Release includes this unit when all members are approved and excludes it when all are rejected. Review order is up to you."));
      if (change.release_reason) unitSummary.append(inline(element("p"), change.release_reason));
      panel.append(unitSummary);
    }
    const list = element("ul", "approval-links");
    const names = {
      group: "Same review group", release: "Same release unit",
      requires: "Dependency of the current change", requiredBy: "Uses the current change",
      conflicts: "Cannot approve together",
      related: "Read alongside",
    };
    for (const {id, title, state, openNotes, understood, links} of entries.values()) {
      const row = element("li");
      const link = button(id + " · " + title, () => post({type: "openRelated", id}), "utility-link relation");
      if (links.size > Number(links.has("release"))) link.dataset.relatedChange = id;
      if (links.has("release")) link.dataset.releaseChange = id;
      link.dataset.focusKey = "related-" + id;
      row.append(link);
      const meta = [labels[state]];
      if (openNotes) meta.push(`${openNotes} open notes`);
      if (understood) meta.push(`${understood} understood`);
      row.append(element("p", "detail relation-status", meta.join(" · ")));
      const tags = [...links.keys()].filter((key) => key === "group" || key === "release").map((key) => names[key]);
      if (tags.length) row.append(element("p", "detail", tags.join(" · ")));
      for (const [key, {reason, when}] of links) {
        if (key === "group" || key === "release") continue;
        const outgoing = links.get("related");
        if (key === "relatedBy" && outgoing && reason === outgoing.reason && when === outgoing.when) continue;
        let label = key === "relatedBy" ? `Read alongside · from ${id}` : names[key];
        if (when) {
          const condition = key === "relatedBy" ? `Used by ${id} when` : "Required for this option";
          label = condition + " · " + when;
        }
        row.append(inline(element("p", "detail"), label + (reason ? " · " + reason : "")));
      }
      list.append(row);
    }
    panel.append(list);
    return panel;
  }

  function feedbackPanel(payload, drafts, steps, post, reveal, followups) {
    const {change, progress} = payload;
    const panel = section("Line notes");
    panel.classList.add("feedback-panel");
    const kinds = {understood: "Understood", question: "Explain", revision: "Revise"};
    const notes = progress.notes ?? [];
    const sideLabel = (side) => side === "old" ? "BASE" : "Working tree";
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
      select.setAttribute("aria-label", "Note type");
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
      input.placeholder = "What did you understand or what should the AI address?";
      input.setAttribute("aria-label", "Review note");
      const save = element("button", "", "Save note");
      save.type = "submit";
      save.disabled = !validLocation;
      save.dataset.focusKey = "feedback-save-" + hunkId;
      const cancel = button("Cancel", () => { drafts.delete(hunkId); form.remove(); step?.note.focus(); });
      cancel.dataset.focusKey = "feedback-cancel-" + hunkId;
      form.append(target, select, input, save, cancel);
      if (!validLocation) form.append(element("p", "detail caution", "The source line changed. Open a new note at its current location."));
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
      const link = note.outdated ? element("span", "", location + " · Previous source")
        : button(location, () => reveal(note.hunk_id, note.currentLine, note.side), "guide-link");
      link.title = sideLabel(note.side) + " · " + note.path;
      if (note.outdated) link.tabIndex = -1;
      link.dataset.focusKey = "note-line-" + note.id;
      const answer = change.feedback_answers?.find((item) => item.note_id === note.id)?.answer;
      const status = ["#" + noteNumbers.get(note.id), kinds[note.kind]];
      if (parent) status.push("Reply to #" + noteNumbers.get(note.parent_id));
      if (!note.resolved_at && note.kind !== "understood") {
        status.push(answer ? "Reply received" :
          note.requested_id ? "Waiting · request copied" : "Ready to send");
      }
      if (note.resolved_at) status.push("Resolved");
      row.append(element("p", "detail", status.join(" · ")), link);
      if (note.text) row.append(element("p", "feedback-text", note.text));
      if (note.selection?.selected_text) {
        row.append(element("pre", "thread-code", note.selection.selected_text));
      }
      if (answer) row.append(element("p", "feedback-text ai-reply", "AI reply · " + answer));
      if (!note.resolved_at && note.kind !== "understood") {
        const resolve = button("Mark resolved", () => post({type: "resolveFeedback", id: note.id}), "resolve-note");
        resolve.dataset.focusKey = "resolve-note-" + note.id;
        row.append(resolve);
      }
      const part = payload.hunks.find(h => h.id === note.linked);
      if (part && note.outdated && Array.isArray(note.previousLines)) {
        const delta = disclosure("Compare requested and current code", "revision-" + note.id);
        delta.append(element("strong", "", "When requested"),
          element("pre", "thread-code", note.previousLines.join("\n")),
          element("strong", "", "Current"),
          element("pre", "thread-code", part.lines.filter(l => l.new_no !== null).map(l => l.text).join("\n")));
        row.append(delta);
      }
      if (answer && part && note.kind !== "understood") {
        const actions = element("div", "feedback-actions");
        const add = button("Follow up", () => {
          if (!followups.has(note.id)) followups.set(note.id, {kind:"question", text:""});
          showForm().focus();
        }, "quiet-button follow-question");
        actions.append(add);
        if (!note.resolved_at && note.kind === "revision") {
          actions.append(button("Resolve and confirm step",
            () => post({type:"resolveStep",id:note.id}), "confirm-revision"));
        }
        row.append(actions);
        function showForm() {
          const existing = row.querySelector(".follow-form textarea");
          if (existing) return existing;
          const draft = followups.get(note.id);
          const form = element("form","feedback-form follow-form");
          const kind = element("select");
          kind.setAttribute("aria-label","Follow-up type");
          for (const key of ["question","revision"]) {
            const option = element("option","",kinds[key]); option.value=key; kind.append(option);
          }
          kind.value=draft.kind;
          kind.onchange=()=>{draft.kind=kind.value;};
          const input=element("textarea");
          input.required=true; input.rows=3; input.maxLength=4000; input.value=draft.text;
          input.dataset.focusKey="follow-text-"+note.id;
          input.setAttribute("aria-label","Follow up");
          input.oninput=()=>{draft.text=input.value;};
          const save=element("button","","Save");save.type="submit";
          const cancel=button("Cancel",()=>{followups.delete(note.id);form.remove();add.focus();});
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
      const copyPrompt = button("Copy explanation request", () => post({type: "copyAiPrompt"}), "quiet-button");
      copyPrompt.dataset.focusKey = "copy-ai-prompt-inline";
      actions.append(copyPrompt);
      if (unanswered.some(note => note.kind === "revision")) {
        actions.append(button("Copy single-step edit request",
          () => post({type: "copyEditPrompt"}), "quiet-button"));
      }
      panel.append(actions);
    }
    return {panel: notes.length || panel.querySelector("form") ? panel : null, saved};
  }

  function extraSections(payload, post, feedback) {
    const {change} = payload;
    const group = element("div", "supporting");
    if (change.alternatives.length) {
      const alternatives = disclosure("Alternatives considered", "alternatives");
      alternatives.append(alternativesPanel(change));
      group.append(alternatives);
    }
    const terms = disclosure("Glossary · " + change.glossary.length, "terms");
    for (const item of change.glossary) {
      const text = element("p");
      text.append(element("strong", "", item.term + " · "), document.createTextNode(item.plain + " Example: " + item.example));
      terms.append(text);
    }
    group.append(previousPanel(payload));
    if (change.glossary.length) group.append(terms);
    if (change.corrections.length) {
      const correction = disclosure("Corrections · " + change.corrections.length, "corrections");
      correction.append(correctionsPanel(change.corrections));
      group.append(correction);
    }
    if (change.compat_path) {
      const compatibility = disclosure("Compatibility", "compatibility");
      compatibility.append(element("p", "detail", change.compat_path));
      group.append(compatibility);
    }
    if (change.checks.length) group.append(checksPanel(change.checks, post, feedback));
    return group;
  }

  function checksPanel(checks, post, feedback) {
    const block = disclosure("Pre-approval checklist", "checks");
    if (!checks.length) block.append(element("p", "detail", "No record"));
    for (const check of checks) {
      const row = element("div", "check-row");
      row.append(
        inline(element("strong"), check.label), element("code", "check-command", check.cmd),
        inline(element("p", "detail"), "Expected result · " + check.expected),
        button("Paste into terminal", () => {
          if (validCommand(check.cmd)) post({type: "copyCommand", cmd: check.cmd});
          else feedback("Check the single-line command.");
        }, "quiet-button"),
      );
      block.append(row);
    }
    return block;
  }

  function correctionsPanel(corrections) {
    const block = element("div", "corrections callout warning");
    for (const {what_was_wrong, fix} of corrections) {
      block.append(inline(element("p"), "**Previous explanation** · " + what_was_wrong),
        inline(element("p"), "**Corrections** · " + fix));
    }
    return block;
  }

  function footer(payload, post, feedback) {
    const {change, decision, stale, progress} = payload;
    const node = element("footer", "card-footer");
    const headline = element("div", "decision-top");
    const line = element("p", "progress-text", "Approved " + progress.approved + "/" + progress.total);
    headline.append(line);
    const override = element("input");
    override.type = "checkbox";
    override.dataset.focusKey = "override";
    override.checked = !stale && !!decision?.overrides?.numeric_impact_unverified;
    const measurementMissing = numericGate(change);
    const requiresOverride = measurementMissing || stale;
    if (requiresOverride) {
      const label = element("label", "override");
      const text = measurementMissing && stale
        ? "Confirm edited hunks and unverified impact"
        : measurementMissing ? "Acknowledge unverified numeric impact"
          : "Confirm edited hunks";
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
    note.placeholder = "What should change or how to reproduce it";
    noteRow.append(element("span", "", "Revision note"), note);
    const cancel = button("Cancel", () => {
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
    if (conflicts.length) node.append(element("p", "approval-blocked detail caution", ("Conflicts with approved " + conflicts.join(", ") + ".")));
    const status = element("p", "action-message");
    status.setAttribute("role", "status");
    const showMessage = (text) => { status.textContent = text; };
    feedback(showMessage);

    for (const name of ["approved", "revise", "rejected", "hold"]) {
      const className = name === "approved" ? "primary" : name === "rejected" ? "reject-button" : "";
      const action = button(actionLabels[name], () => {
        if (name === "revise" && (revision.hidden || !note.value.trim())) {
          revision.hidden = false;
          note.focus();
          if (!note.value.trim()) showMessage("Enter a note for the revision request.");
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
        console.warn("Ignored invalid ChangeInbox message");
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

      const body = element("div", "card-scroll");
      body.tabIndex = 0;
      body.dataset.focusKey = "review-body";
      body.setAttribute("aria-label", "Review details");
      const audit = root.ReviewData.evidenceView(change, hunks, progress.evidence ?? []);
      const widget = change.widget ? root.ReviewWidgets.render(change.widget, {
        nonce, theme, onDispose: (callback) => dispose.push(callback),
      }) : null;
      const proof = evidencePanel(change, audit, post, widget);
      const proofHeading = proof.querySelector("h2");
      body.append(header(payload));
      const banner = staleBanner(progress, post);
      if (banner) body.append(banner);
      body.append(headlinePanel(change, audit, progress, () => proofHeading.focus()));
      if (payload.decision?.decision === "revise" && payload.decision.note) {
        body.append(element("p", "detail saved-revision", "Revision note · " + payload.decision.note));
      }
      const outdated = !audit.current.verified.length &&
        audit.verified.some((row) => row.history.some((run) => run.state === "stale"));
      const {panel: guide, steps} = guidePanel(change, hunks, reveal, progress, post);
      if (!drafts.has(change.id)) drafts.set(change.id, new Map());
      const notes = feedbackPanel(payload, drafts.get(change.id), steps, post, reveal, followups);
      if (notes.panel) {
        const counts = root.ReviewModel.conversation(change, progress.notes ?? [], payload.stale);
        const labels = [["Open questions", counts.question], ["Revisions", counts.revision],
          ["Waiting", counts.waiting], ["Replies", counts.arrived],
          ["To send", counts.draft], ["Resolved", counts.resolved]];
        const line=labels.filter(([,n])=>n).map(([label,n])=>label+" "+n).join(" · ");
        if (line) {
          notes.panel.tabIndex=-1;
          const jump=button(line,()=>{notes.panel.scrollIntoView({block:"start"});notes.panel.focus({preventScroll:true});},"thread-summary");
          body.querySelector(".card-header").append(jump);
        }
      }
      const details = disclosure("Additional review details", "review-details");
      details.append(riskPanel(change), extraSections(payload, post, (text) => showFeedback(text)));
      const problem = problemPanel(change.problem, outdated, change.tier !== "C");
      if (change.tier === "C") {
        const evidence = root.ReviewData.invariantEvidence(change, hunks, progress.evidence ?? [], invariantEvidence);
        proofHeading.textContent = "Behavior-preservation evidence";
        if (!evidence) proofHeading.after(element("p", "detail caution", "No matching before-and-after results"));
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
      if (change.compare.length) body.append(comparisonPanel(change));
      body.append(proof, details);
      const relations = relatedPanel(payload, post);
      if (relations) body.append(relations);
      gloss(body, change.glossary);
      for (const item of body.querySelectorAll("details")) item.open = openSections.has(item.dataset.detailKey);
      if (!same && relations && (progress.staleCauses?.length || [
        ...(progress.relations?.requires ?? []), ...(progress.relations?.requiredBy ?? []),
        ...(progress.releaseUnit?.members ?? []),
      ].some((item) => item.id !== change.id && item.state === "stale"))) {
        relations.open = true;
      }
      if (change.tier !== "C") problem.open = problemChoices.get(change.id) ?? !shortPanel.matches;
      const bottom = footer({...payload, change: audit.current}, post, (callback) => { showFeedback = callback; });
      if (revision) {
        bottom.querySelector(".note-field").hidden = false;
        bottom.querySelector(".note-field textarea").value = revision.value;
      }
      const override = bottom.querySelector(".override input");
      if (override && priorOverride !== undefined) override.checked = priorOverride;
      container.replaceChildren(body, bottom);
      body.scrollTop = oldScrollTop;
      showFeedback(notes.saved.size ? "Line note saved." : actionMessage);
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
