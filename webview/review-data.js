(function (root) {
  "use strict";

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

  function evidenceView(change, hunks, runs = []) {
    const active = new Map(hunks.map((part) => [part.id, part.content_sha256]));
    const byItem = (group) => change[group].map((item, index) => {
      const command = group === "verified" ? item.evidence.ref : item.cmd;
      const history = runs.filter((run) => run.group === group && run.item === index + 1)
        .map((run) => {
          const bindings = Object.entries(run.hunks ?? {});
          const current = run.command === command && run.input_unchanged === true
            && bindings.length === change.hunks.length && active.size === bindings.length
            && change.hunks.every((id) => active.has(id))
            && bindings.every(([id, sha]) => active.get(id) === sha);
          return {...run, state: !current ? "stale" : run.exit_code === 0 ? "current" : "failed"};
        });
      const last = history.findLast((run) => run.state !== "stale");
      return {item, history, proof: last?.state === "current" ? last : undefined};
    });
    const verified = byItem("verified");
    return {verified, unverified: byItem("unverified"),
      current: {...change, verified: verified.filter((row) => row.proof).map(({item}) => item)}};
  }

  function invariantEvidence(change, hunks, runs, isInvariant) {
    const audit = evidenceView(change, hunks, runs);
    for (const row of audit.verified) {
      if (!row.proof?.independent) continue;
      let outputs;
      try { outputs = JSON.parse(row.proof.stdout); }
      catch { continue; }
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

  const api = {parts, reconcile, evidenceView, invariantEvidence};
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ReviewData = api;
})(globalThis);
