(function (root) {
  "use strict";

  const {element, button, inline, markdown, highlight, number} = root.ReviewDOM;
  const {labels, actionLabels, icons, typeLabels, numericGate, validCommand, validHostMessage, hunkLocation, stepNumber, invariantEvidence} = root.ReviewModel;
  const impacts = {none: "None", possible: "Possible", confirmed: "Verified"};
  const evidenceKinds = {command: "Run", test: "Test", measurement: "Measurement"};

  function badge(text, kind = "") {
    return element("span", "badge " + kind, text);
  }

  function section(title, ...contents) {
    const node = element("section", "card-section");
    node.append(element("h2", "", title), ...contents);
    return node;
  }

  function header({change, decision, stale}, audit) {
    const node = element("header", "card-header");
    const metadata = element("div", "metadata");
    const state = stale ? "stale" : decision?.decision || "pending";
    const tier = badge("Tier " + change.tier, "tier-badge");
    tier.title = change.tier_reason;
    const confirmed = audit.current.verified.length;
    const outdated = audit.verified.filter((row) => !row.proof && row.history.some((run) => run.state === "stale")).length;
    const count = badge("Verified " + confirmed + " / Planned " + change.unverified.length, "proof-count " + (confirmed ? "" : "warning"));
    metadata.append(element("span", "change-id", change.id), tier,
      badge(icons[state] + " " + labels[state], "status-" + state), count);
    if (outdated) metadata.append(badge("Outdated " + outdated, "warning"));
    const impact = "Numeric impact " + impacts[change.numeric_impact] + (numericGate(audit.current) ? " · Needs verification" : "");
    node.append(metadata, element("h1", "", change.title), element("p", "card-context detail", typeLabels[change.type] + " · " + impact));
    return node;
  }

  function field(list, label, value, cls = "") {
    const row = element("div", "field-row " + cls);
    row.append(element("dt", "", label), inline(element("dd"), value));
    list.append(row);
  }

  function headlinePanel(change) {
    const list = element("dl", "fields headlines");
    field(list, "Change", change.headline.changed);
    field(list, "Impact", change.headline.impact);
    field(list, "Decision", change.headline.decision, "question");
    return section("At a glance", list);
  }

  function problemPanel(problem, outdated) {
    const list = element("dl", "fields problem-body");
    field(list, "Baseline", problem.as_is);
    if (problem.trigger_example) {
      const sample = problem.trigger_example;
      field(list, "Input", sample.input);
      field(list, "Same input", sample.old_result + " → " + sample.new_result);
    } else {
      field(list, "No reproduction", problem.no_example_reason, "missing-example");
    }
    field(list, "Approach", problem.solution);
    const panel = section("Problem and approach", list);
    const basis = problem.basis || "author_explanation";
    const tag = {author_explanation: "Author's explanation", measured: outdated ? "Previous reproduction" : "Reproduced", inferred: "Inference"}[basis];
    panel.querySelector("h2").append(badge(tag + (problem.trigger_example ? "" : " · No reproduction"),
      basis === "measured" ? "" : "warning"));
    return panel;
  }

  function guidePanel(change, hunks, reveal) {
    const byId = new Map(hunks.map((part) => [part.id, part]));
    const list = element("ol", "walkthrough");
    for (const [index, step] of change.walkthrough.entries()) {
      const hunk = byId.get(step.hunk);
      if (!hunk) continue;
      const {start, end, added, removedAt} = hunkLocation(hunk);
      const range = "L" + start + (end === start ? "" : "–" + end);
      const location = hunk.path.split("/").at(-1) + " " + range + (!added.length && removedAt.length ? " · Deleted at" : "");
      const item = element("li", "guide-item");
      const link = button("", () => reveal(hunk.id, start), "guide-link");
      link.title = hunk.path + " " + range + " · Reveal in source";
      link.dataset.hunkId = hunk.id;
      link.append(element("span", "step-index", stepNumber(index + 1)), element("span", "guide-path", location));
      const description = element("span", "guide-copy");
      description.append(inline(element("span", "guide-role"), step.role),
        inline(element("span", "detail guide-before"), "Before · " + step.before));
      item.append(link, description);
      list.append(item);
    }
    return section("Code walkthrough", list);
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
    const label = {current: "Run record", stale: "Outdated", failed: "Run failed"}[run.state];
    const details = disclosure("Raw output · " + label, "run-" + run.id);
    details.classList.add("evidence-run");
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
    const panel = section("Evidence");
    const proof = element("div", "proof-group evidence-verified");
    const count = audit.current.verified.length;
    proof.append(element("h3", "", "✓ Verified · " + count));
    if (!count) proof.append(element("p", "detail", "None"));
    for (const {item: {claim, evidence}, history, proof: current} of audit.verified) {
      const row = element("div", "proof-record");
      const old = history.some((run) => run.state === "stale");
      row.append(markdown(claim), element("p", "proof-source detail", evidenceKinds[evidence.kind] + " · " + evidence.ref));
      if (!current || !current.independent) {
        const status = current ? "Dependent check" : old ? "Outdated · excluded from verified count" : "No current archived run";
        row.append(badge(status, "warning"));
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
      if (change.widget.type === "custom-html") proof.append(badge("AI-authored widget", "warning"));
      proof.append(widget);
    }
    const pending = element("div", "proof-group evidence-intended");
    pending.append(element("h3", "", "○ Planned checks · " + change.unverified.length));
    if (!change.unverified.length) pending.append(element("p", "detail", "None"));
    for (const [index, {item, history}] of audit.unverified.entries()) {
      const row = element("div", "unverified-check");
      row.append(markdown(item.claim), inline(element("p", "detail"), "Check · " + item.how_to_verify));
      if (validCommand(item.cmd)) {
        const archive = /^python(?:3(?:\.\d+)?)?\s/u.test(item.cmd)
          ? "python -m change_review probe " + change.id + " unverified " + (index + 1) : item.cmd;
        row.append(commandRow(archive, post));
      } else row.append(element("p", "detail", "No verification command"));
      for (const run of [...history].reverse()) {
        if (!run.independent) row.append(badge("Dependent check", "warning"));
        row.append(showRun(run));
      }
      pending.append(row);
    }
    panel.append(proof, pending);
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
      panel.append(element("p", "detail", "Earlier approved lines are shown below. Compare them with the working file."));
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

  function dependencies(payload, reveal) {
    const {change, progress} = payload;
    const node = disclosure("Dependencies", "dependencies");
    for (const [key, title] of [["requires", "Requires approval of"], ["conflicts", "Conflicts with"]]) {
      for (const id of change[key]) {
        const target = progress.references?.[id];
        node.append(target ? button(title + " · " + id + " " + target.title, () => reveal(target.hunkId, target.line), "relation")
          : element("p", "detail", title + " · " + id));
      }
    }
    if (!change.requires.length && !change.conflicts.length) node.append(element("p", "detail", "No prerequisites or conflicts"));
    node.append(element("p", "detail", "Tier " + change.tier + " · " + change.tier_reason));
    if (change.compat_path) node.append(element("p", "detail", "Compatibility · " + change.compat_path));
    return node;
  }

  function extraSections(payload, reveal, post, feedback) {
    const {change} = payload;
    const group = element("div", "supporting");
    const alternatives = disclosure("Alternatives considered", "alternatives");
    alternatives.append(alternativesPanel(change));
    const terms = disclosure("Glossary " + change.glossary.length, "terms");
    for (const item of change.glossary) {
      const text = element("p");
      text.append(element("strong", "", item.term + " · "), document.createTextNode(item.plain + " Example: " + item.example));
      terms.append(text);
    }
    if (!change.glossary.length) terms.append(element("p", "detail", "No new terms"));
    group.append(alternatives, previousPanel(payload), terms);
    if (change.corrections.length) {
      const correction = disclosure("Corrections " + change.corrections.length + "", "corrections");
      correction.append(correctionsPanel(change.corrections));
      group.append(correction);
    }
    group.append(dependencies(payload, reveal));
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
    line.setAttribute("aria-live", "polite");
    headline.append(line);
    const override = element("input");
    override.type = "checkbox";
    override.checked = !stale && !!decision?.overrides?.numeric_impact_unverified;
    const measurementMissing = numericGate(change);
    const requiresOverride = measurementMissing || stale;
    if (requiresOverride) {
      const label = element("label", "override");
      label.append(override, document.createTextNode(measurementMissing ? "Acknowledge unverified numeric impact" : "Confirm edited hunks"));
      headline.append(label);
    }
    node.append(headline);
    const noteRow = element("label", "note-field");
    const note = element("textarea");
    note.rows = 2;
    note.value = decision?.note || "";
    note.placeholder = "What should change or how to reproduce it";
    noteRow.append(element("span", "", "Review note required for revisions"), note);
    noteRow.hidden = true;
    node.append(noteRow);
    if (decision?.decision === "revise" && decision.note) {
      node.append(element("p", "current-note", "Revision note · " + decision.note));
    }
    const actions = element("div", "decision-buttons");
    const status = element("p", "action-message");
    status.setAttribute("role", "status");
    status.hidden = true;
    const showMessage = (text) => {
      status.textContent = text;
      status.hidden = !text;
    };
    feedback(showMessage);

    for (const name of ["approved", "revise", "rejected", "hold"]) {
      const className = name === "approved" ? "primary" : name === "rejected" ? "reject-button" : "";
      const action = button(actionLabels[name], () => {
        if (name === "revise" && (noteRow.hidden || !note.value.trim())) {
          noteRow.hidden = false;
          note.focus();
          showMessage("Enter a note for the revision request.");
          return;
        }
        if (name === "approved" && requiresOverride && !override.checked) {
          showMessage(stale ? "Review the current hunks and confirm reapproval." : "Paired measurements are missing. Acknowledge this to approve.");
          override.focus();
          return;
        }
        post({
          type: "decide", id: change.id, decision: name,
          note: name === "revise" || !noteRow.hidden ? note.value : "",
          overrides: {numeric_impact_unverified: name === "approved" && requiresOverride && override.checked},
        });
      }, className);
      action.dataset.decision = name;
      action.setAttribute("aria-pressed", String(!stale && decision?.decision === name));
      actions.append(action);
    }
    if (stale) line.title = "The hunks changed after approval.";
    if (progress.needsRebind) {
      node.append(element("p", "current-note", "Use Rebind Edited Hunks to connect the new locations to their explanations."));
    }
    node.append(status, actions);
    return node;
  }

  function mount(container, {post, nonce, theme = "dark"}) {
    let payload;
    let dispose = [];
    let showFeedback = () => {};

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
        theme = [1, 2, 3, 4].includes(message.kind)
          ? ["light", "dark", "high-contrast", "high-contrast-light"][message.kind - 1] : message.kind;
        if (payload?.change.widget?.type === "custom-html") onMessage(payload);
        return;
      }
      const same = payload?.change.id === message.change.id;
      const oldScrollTop = same ? container.querySelector(".card-scroll")?.scrollTop || 0 : 0;
      const openSections = new Set(same
        ? Array.from(container.querySelectorAll("details[open]"), (node) => node.dataset.detailKey) : []);
      const previousFocus = same && container.contains(document.activeElement)
        ? document.activeElement.dataset.decision : null;
      clearDisposable();
      payload = message;
      const reveal = (hunkId, line) => post({type: "reveal", hunkId, line});
      const {change, hunks} = payload;
      const body = element("div", "card-scroll");
      body.tabIndex = 0;
      body.setAttribute("aria-label", "Review details");
      const audit = root.ReviewData.evidenceView(change, hunks, payload.progress.evidence ?? []);
      body.append(header(payload, audit), headlinePanel(change));
      const outdated = !audit.current.verified.length &&
        audit.verified.some((row) => row.history.some((run) => run.state === "stale"));
      const problem = problemPanel(change.problem, outdated);
      const guide = guidePanel(change, hunks, reveal);
      const compare = change.compare.length ? comparisonPanel(change) : null;
      const widget = change.widget ? root.ReviewWidgets.render(change.widget, {
        nonce, theme, onDispose: (callback) => dispose.push(callback),
      }) : null;
      const proof = evidencePanel(change, audit, post, widget);
      const extra = extraSections(payload, reveal, post, (text) => showFeedback(text));
      if (change.tier === "C") {
        const evidence = root.ReviewData.invariantEvidence(change, hunks, payload.progress.evidence ?? [], invariantEvidence);
        const reason = evidence ? evidence.claim + " · " + evidence.evidence.ref : "No matching before-and-after results";
        const compact = section("Behavior-preservation evidence", element("p", "", reason));
        const matching = audit.verified.find((row) => row.item === evidence);
        if (matching?.proof) compact.append(showRun(matching.proof));
        body.append(guide, compact);
        const rest = disclosure("Additional review details", "tier-c");
        rest.append(problem);
        if (compare) rest.append(compare);
        if (evidence) {
          for (const row of proof.querySelectorAll(".evidence-run")) {
            row.dataset.detailKey += "-detail";
            for (const item of row.querySelectorAll("details")) item.dataset.detailKey += "-detail";
          }
        }
        rest.append(proof, riskPanel(change), extra);
        body.append(rest);
      } else {
        body.append(problem, guide);
        if (compare) body.append(compare);
        body.append(proof, riskPanel(change), extra);
      }
      gloss(body, change.glossary);
      for (const item of body.querySelectorAll("details")) item.open = openSections.has(item.dataset.detailKey);
      const bottom = footer({...payload, change: audit.current}, post, (callback) => { showFeedback = callback; });
      container.replaceChildren(body, bottom);
      body.scrollTop = oldScrollTop;
      if (previousFocus) {
        container.querySelector('button[data-decision="' + previousFocus + '"]')?.focus({preventScroll: true});
      }
    }

    function clear() {
      clearDisposable();
      payload = null;
      showFeedback = () => {};
      container.replaceChildren(element("p", "card-empty", "No changes to review in this file."));
    }

    return {onMessage, clear, feedback: (text) => showFeedback(text), dispose: clearDisposable};
  }

  root.mountReviewCard = mount;
})(globalThis);
