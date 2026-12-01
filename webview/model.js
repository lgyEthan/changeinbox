(function (root) {
  "use strict";

  const changeId = /^C-[0-9]{3}$/u;
  const hunkId = /^h-[0-9a-f]{8}(?:-(?:[2-9]|[1-9][0-9]+))?$/u;
  const choices = ["approved", "revise", "rejected", "hold"];
  const badTerminalText = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u;
  const labels = {
    pending: "Pending", approved: "Approved", revise: "Revision requested",
    rejected: "Rejected", hold: "On hold", stale: "Changed · review again",
  };
  const actionLabels = {approved: "Approve", revise: "Request revision", rejected: "Reject", hold: "Hold"};
  const typeLabels = {
    bugfix: "Bug fix", behavior: "Behavior change", perf: "Performance",
    refactor: "Refactor", feature: "Feature", api: "API change",
  };
  const icons = {pending: "○", approved: "✓", revise: "!", rejected: "×", hold: "Ⅱ", stale: "↻"};

  function object(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
  }

  function hasKeys(value, fields) {
    return object(value)
      && Object.keys(value).length === fields.length
      && fields.every((field) => Object.hasOwn(value, field));
  }

  function validHeight(height) {
    return Number.isInteger(height) && height >= 48 && height <= 480;
  }

  function validCommand(cmd) {
    return typeof cmd === "string" && !!cmd.trim() && !badTerminalText.test(cmd);
  }

  function validWebviewMessage(message) {
    if (!object(message)) return false;
    switch (message.type) {
      case "decide":
        return hasKeys(message, ["type", "id", "decision", "note", "overrides"])
          && typeof message.id === "string" && changeId.test(message.id)
          && choices.includes(message.decision) && typeof message.note === "string"
          && (message.decision !== "revise" || !!message.note.trim())
          && hasKeys(message.overrides, ["numeric_impact_unverified"])
          && typeof message.overrides.numeric_impact_unverified === "boolean";
      case "reveal":
        return hasKeys(message, ["type", "hunkId", "line"])
          && typeof message.hunkId === "string" && hunkId.test(message.hunkId)
          && Number.isSafeInteger(message.line) && message.line >= 1;
      case "copyCommand":
        return hasKeys(message, ["type", "cmd"]) && validCommand(message.cmd);
      case "resize":
        return hasKeys(message, ["type", "height"]) && validHeight(message.height);
      default:
        return false;
    }
  }

  function validHostMessage(message) {
    if (!object(message)) return false;
    if (message.type === "theme") {
      return hasKeys(message, ["type", "kind"])
        && ["light", "dark", "high-contrast", "high-contrast-light", 1, 2, 3, 4].includes(message.kind);
    }
    return hasKeys(message, ["type", "change", "hunks", "decision", "stale", "progress"])
      && message.type === "show"
      && object(message.change) && typeof message.change.id === "string" && changeId.test(message.change.id)
      && Array.isArray(message.hunks) && (message.decision === null || object(message.decision))
      && typeof message.stale === "boolean" && object(message.progress);
  }

  function filled(value) {
    if (value == null) return false;
    if (typeof value === "string") return !!value.trim();
    if (typeof value === "object") return Object.keys(value).length > 0;
    return Number.isFinite(value) || typeof value === "boolean";
  }

  function numericGate(change) {
    return change.numeric_impact !== "none" && !change.verified.some(({evidence}) =>
      evidence.kind === "measurement" && filled(evidence.before) && filled(evidence.after));
  }

  function stepNumber(index) {
    return index > 0 && index <= 20 ? String.fromCodePoint(0x245f + index) : String(index);
  }

  function equalResults(left, right) {
    if (left === right) return true;
    if (Array.isArray(left) && Array.isArray(right)) {
      return left.length === right.length && left.every((value, index) => equalResults(value, right[index]));
    }
    return object(left) && object(right) && Object.keys(left).length === Object.keys(right).length
      && Object.keys(left).every((key) => Object.hasOwn(right, key) && equalResults(left[key], right[key]));
  }

  function invariantEvidence(change) {
    if (change.tier !== "C" || change.numeric_impact !== "none" || change.compare.some((row) => row.changes !== "no")) return null;
    return change.verified.find(({evidence}) => ["test", "command", "measurement"].includes(evidence.kind)
      && evidence.ref?.trim() && filled(evidence.before) && filled(evidence.after)
      && equalResults(evidence.before, evidence.after)) || null;
  }

  function currentBindings(change, hunks) {
    const indexed = new Map(hunks.map((hunk) => [hunk.id, hunk.content_sha256]));
    return change.hunks.map((id) => ({id, content_sha256: indexed.get(id)}));
  }

  function isStale(change, hunks, decision) {
    const current = currentBindings(change, hunks);
    if (current.some((item) => !item.content_sha256)) return true;
    if (!decision || decision.decision === "pending") return false;
    const recorded = decision.bound_hunks || [];
    const old = new Map(recorded.map((item) => [item.id, item.content_sha256]));
    return old.size !== recorded.length
      || old.size !== current.length
      || current.some(({id, content_sha256}) => old.get(id) !== content_sha256);
  }

  function makeDecision(message, change, hunks, {stale = false, time = new Date().toISOString()} = {}) {
    if (!validWebviewMessage(message) || message.type !== "decide" || message.id !== change.id) {
      throw new Error("A revision request needs a note.");
    }
    const bound = currentBindings(change, hunks);
    if (message.decision === "approved") {
      if (bound.some((item) => !item.content_sha256)) {
        throw new Error("Link the current hunks to the explanation before approving.");
      }
      if ((stale || numericGate(change)) && !message.overrides.numeric_impact_unverified) {
        throw new Error(stale ? "Confirm that you reviewed the edited hunks." : "Acknowledge the unverified numerical impact.");
      }
    }
    return {
      decision: message.decision,
      note: message.note.trim(),
      decided_at: time,
      bound_hunks: bound.filter((item) => item.content_sha256),
      overrides: {numeric_impact_unverified: message.overrides.numeric_impact_unverified},
    };
  }

  function hunkLocation(hunk) {
    const added = [];
    const removedAt = [];
    let start = 0;
    const rows = hunk.lines;
    while (start < rows.length) {
      if (rows[start].t === " ") {
        start += 1;
        continue;
      }
      let end = start;
      const additions = [];
      while (end < rows.length && rows[end].t !== " ") {
        if (rows[end].t === "+") additions.push(rows[end].new_no);
        end += 1;
      }
      if (additions.length) added.push(...additions);
      else removedAt.push(rows[end]?.new_no || rows[start - 1]?.new_no || Math.max(1, hunk.new_start));
      start = end;
    }
    const anchors = [...added, ...removedAt].map((line) => Math.max(1, line));
    return {
      added, removedAt,
      start: anchors.length ? Math.min(...anchors) : Math.max(1, hunk.new_start),
      end: anchors.length ? Math.max(...anchors) : Math.max(1, hunk.new_start),
    };
  }

  const api = {
    labels, actionLabels, typeLabels, icons, validHeight, validCommand, validWebviewMessage, validHostMessage,
    numericGate, currentBindings, isStale, makeDecision, hunkLocation, stepNumber, invariantEvidence,
  };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ReviewModel = api;
})(globalThis);
