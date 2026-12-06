(function (root) {
  "use strict";

  const {equalResults} = typeof module === "object" && module.exports ? require("./model.js") : root.ReviewModel;

  function parts(snapshot) {
    const result = new Map();
    for (const file of snapshot?.files ?? []) {
      const {path, old_path, old_mode, new_mode, status} = file;
      for (const hunk of file.hunks) result.set(hunk.id, {...hunk, path, old_path, old_mode, new_mode, status});
    }
    return result;
  }

  function overlaps(before, after) {
    if (before.path !== after.path || before.old_path !== after.old_path || before.kind !== after.kind) return false;
    if (before.kind !== "text") return true;
    const end = (part) => part.old_start + Math.max(1, part.old_lines);
    return before.old_start < end(after) && after.old_start < end(before);
  }

  function reconcile(authored, current, stored, previous = new Map()) {
    const actual = parts(current);
    const recorded = parts(stored);
    const owned = new Set(authored.changes.flatMap((change) => change.hunks));
    const possible = new Map();
    const guesses = new Map();
    const unclassified = [...actual.values()].filter((part) => !owned.has(part.id));
    for (const id of owned) {
      if (actual.has(id)) continue;
      const old = recorded.get(id) ?? previous.get(id);
      if (!old) continue;
      const candidates = unclassified.filter((part) => overlaps(old, part));
      possible.set(id, candidates);
      for (const part of candidates) guesses.set(part.id, (guesses.get(part.id) ?? 0) + 1);
    }
    const matches = new Map();
    for (const change of authored.changes) {
      for (const [index, step] of change.walkthrough.entries()) {
        const options = possible.get(step.hunk);
        const inferred = options?.length === 1 && guesses.get(options[0].id) === 1 ? options[0] : undefined;
        const part = actual.get(step.hunk) ?? inferred;
        if (part) matches.set(step.hunk, {part, original: step.hunk, owner: change.id, ordinal: index + 1});
      }
    }
    return {matches, unclassified};
  }

  function guideLine(step, current, stored) {
    if (!current || step.hunk !== current.id || !Number.isSafeInteger(step.line)) return;
    const deleted = current.new_mode === "000000";
    const start = deleted ? "old_start" : "new_start";
    const side = deleted ? "old_no" : "new_no";
    const line = stored ? step.line + current[start] - stored[start] : step.line;
    return current.lines.some((row) => row[side] === line) ? line : undefined;
  }

  function diffTargets(hunk, lines, original) {
    const authored = hunk.new_mode === "000000" ? "old_no" : "new_no";
    const visible = original ? "old_no" : "new_no";
    const targets = new Set(lines);
    const anchors = [];
    const edits = [];
    const start = Math.max(1, original ? hunk.old_start : hunk.new_start);
    const rows = hunk.lines;
    for (let index = 0; index < rows.length;) {
      const row = rows[index];
      if (row.t === " ") {
        if (targets.has(row[authored]) && row[visible] != null) {
          anchors.push({line: row[visible], sourceLine: row[authored]});
        }
        index += 1;
        continue;
      }
      let end = index + 1;
      while (end < rows.length && rows[end].t !== " ") end += 1;
      const block = rows.slice(index, end);
      const display = block.flatMap((item) => item[visible] == null ? [] : [item[visible]]);
      const source = block.flatMap((item) => item[authored] == null ? [] : [item[authored]]);
      // A wholly added/deleted block is aligned to a spacer on the opposite
      // side. Use the adjacent context line to recognize its boundary.
      const boundary = rows[end]?.[visible] ?? rows[index - 1]?.[visible] ?? start;
      for (const line of display.length ? display : [boundary]) edits.push({line});
      for (const [offset, sourceLine] of source.entries()) {
        if (targets.has(sourceLine)) {
          anchors.push({line: display[offset] ?? display.at(-1) ?? boundary, sourceLine});
        }
      }
      index = end;
    }
    if (!edits.length) edits.push({line: start});
    return {anchors, edits};
  }

  function defaultFeedbackSide(part) {
    return part?.new_mode === "000000" ? "old" : "new";
  }

  function feedbackPath(part, side) {
    return side === "old" ? part.old_path ?? part.path : part.path;
  }

  function feedbackLine(part, line, side) {
    return part.lines.some((row) => row[side === "old" ? "old_no" : "new_no"] === line);
  }

  function feedbackLocation(note, current, stored) {
    const side = note.side ?? defaultFeedbackSide(stored ?? current);
    const line = current && note.offset !== undefined ? current[side + "_start"] + note.offset : note.line;
    const valid = current && current.id === note.hunk_id && current.content_sha256 === note.content_sha256
      && feedbackPath(current, side) === note.path && feedbackLine(current, line, side);
    return {side, currentLine: valid ? line : note.line, outdated: !valid};
  }

  function jsonOutput(run) {
    if (run.stdout_utf8 === false) return;
    try {
      const result = JSON.parse(run.stdout, (key, value) => {
        if (typeof value === "number" && !Number.isFinite(value)) throw Error("Non-finite JSON value");
        return value;
      });
      if (result && typeof result === "object" && !Array.isArray(result)) return result;
    } catch { /* A probe can produce ordinary text. */ }
  }

  function evidenceView(change, hunks, runs = []) {
    const active = new Map(hunks.map((part) => [part.id, part.content_sha256]));
    const byItem = (group) => change[group].map((item, index) => {
      const command = group === "verified" ? item.evidence.ref : item.cmd;
      const history = runs.filter((run) => run.group === group && run.item === index + 1)
        .map((run) => {
          const bindings = Object.entries(run.hunks ?? {});
          const current = run.command === command
            && bindings.length === change.hunks.length && active.size === bindings.length
            && change.hunks.every((id) => active.has(id))
            && bindings.every(([id, sha]) => active.get(id) === sha);
          if (!current) return {...run, state: "stale"};
          if (run.input_unchanged !== true) return {...run, state: "invalid"};
          if (run.exit_code !== 0) return {...run, state: "failed"};
          if (group === "verified" && item.evidence.kind === "measurement") {
            const outputs = jsonOutput(run);
            const keys = ["before", "after"];
            const matches = outputs && keys.every((key) => Object.hasOwn(outputs, key) && equalResults(outputs[key], item.evidence[key]));
            if (!matches) {
              return {...run, state: "mismatch"};
            }
          }
          return {...run, state: "current"};
        });
      const last = history.findLast((run) => run.state !== "stale");
      return {item, history, last, proof: last?.state === "current" ? last : undefined};
    });
    const verified = byItem("verified");
    return {verified, unverified: byItem("unverified"),
      current: {...change, verified: verified.filter((row) => row.proof).map(({item}) => item)}};
  }

  function invariantEvidence(change, hunks, runs, isInvariant) {
    const audit = evidenceView(change, hunks, runs);
    for (const row of audit.verified) {
      if (!row.proof?.independent) continue;
      const outputs = jsonOutput(row.proof);
      if (!outputs || !Object.hasOwn(outputs, "before") || !Object.hasOwn(outputs, "after")) continue;
      const recorded = row.item.evidence;
      // All three comparisons reuse the model's deep result equality.
      const values = [recorded.before, outputs.before, outputs.after, recorded.after];
      const matches = values.slice(1).every((after, index) => isInvariant({...change, verified: [
        {...row.item, evidence: {...recorded, before: values[index], after}},
      ]}));
      if (matches) return row.item;
    }
    return null;
  }

  const api = {parts, reconcile, guideLine, diffTargets, defaultFeedbackSide, feedbackPath, feedbackLine, feedbackLocation, evidenceView, invariantEvidence};
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ReviewData = api;
})(globalThis);
