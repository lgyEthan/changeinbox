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
      case "decideHunk":
        return hasKeys(message, ["type", "id", "hunkId", "decision", "note"])
          && typeof message.id === "string" && changeId.test(message.id)
          && typeof message.hunkId === "string" && hunkId.test(message.hunkId)
          && ["pending", ...choices].includes(message.decision)
          && typeof message.note === "string" && message.note.length <= 4000
          && (message.decision !== "revise" || !!message.note.trim());
      case "reveal":
        return (hasKeys(message, ["type", "hunkId", "line"])
          || (hasKeys(message, ["type", "hunkId", "line", "side"]) && ["old", "new"].includes(message.side)))
          && typeof message.hunkId === "string" && hunkId.test(message.hunkId)
          && Number.isSafeInteger(message.line) && message.line >= 1;
      case "compareHunk":
        return hasKeys(message, ["type", "hunkId"])
          && typeof message.hunkId === "string" && hunkId.test(message.hunkId);
      case "caseCommit":
      case "trackEdits":
      case "caseRegroup":
      case "openRelated":
        return hasKeys(message, ["type", "id"])
          && typeof message.id === "string" && changeId.test(message.id);
      case "saveFeedback":
        return (hasKeys(message, ["type", "id", "hunkId", "line", "kind", "text"])
          || (hasKeys(message, ["type", "id", "hunkId", "line", "kind", "text", "side"]) && ["old", "new"].includes(message.side)))
          && typeof message.id === "string" && changeId.test(message.id)
          && typeof message.hunkId === "string" && hunkId.test(message.hunkId)
          && Number.isSafeInteger(message.line) && message.line >= 1
          && ["understood", "question", "revision"].includes(message.kind)
          && typeof message.text === "string" && message.text.length <= 4000
          && (message.kind === "understood" || !!message.text.trim());
      case "followUp":
        return hasKeys(message, ["type", "id", "text", "kind"]) && typeof message.id === "string"
          && /^[0-9a-f-]{36}$/u.test(message.id) && ["question", "revision"].includes(message.kind)
          && typeof message.text === "string" && !!message.text.trim() && message.text.length <= 4000;
      case "resolveStep":
      case "resolveFeedback":
        return hasKeys(message, ["type", "id"]) && typeof message.id === "string"
          && /^[0-9a-f-]{36}$/u.test(message.id);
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

  const quantity = /^\s*([+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?)\s*([A-Za-z%µμÅ°][A-Za-z0-9%µμÅ°/^_-]*)?\s*$/u;

  function comparableQuantities(before, after) {
    if (Number.isFinite(before) && Number.isFinite(after)) return true;
    if (typeof before === "string" && typeof after === "string") {
      const left = quantity.exec(before), right = quantity.exec(after);
      return !!(left && right && left[2] === right[2] && Number.isFinite(Number(left[1])) && Number.isFinite(Number(right[1])));
    }
    if (Array.isArray(before) && Array.isArray(after) && before.length === after.length) {
      return before.some((value, i) => comparableQuantities(value, after[i]));
    }
    return object(before) && object(after) && Object.keys(before).some((key) =>
      Object.hasOwn(after, key) && comparableQuantities(before[key], after[key]));
  }

  function numericGate(change) {
    return change.numeric_impact !== "none" && !change.verified.some(({evidence}) =>
      evidence.kind === "measurement" && comparableQuantities(evidence.before, evidence.after));
  }

  function approvalRelations(change, ordered, state) {
    const lookup = new Map(ordered.map((item) => [item.id, item]));
    const link = (item) => ({id: item.id, title: item.title, state: state(item.id)});
    const reason = (owner, id) => owner.require_reasons?.find((entry) => entry.id === id)?.reason;
    const requires = change.requires.flatMap((id) => {
      const item = lookup.get(id);
      return item ? [{...link(item), reason: reason(change, id)}] : [];
    });
    const requiredBy = ordered.filter((other) => other.requires.includes(change.id))
      .map((other) => ({...link(other), reason: reason(other, change.id)}));
    const conflicts = ordered.filter((other) => change.conflicts.includes(other.id) || other.conflicts.includes(change.id)).map(link);
    return {requires, requiredBy, conflicts};
  }

  function readingRelations(change, ordered, state) {
    const peers = new Map(ordered.filter((item) => item.id !== change.id).map((item) => [item.id, item]));
    const link = (item, reference) => ({id: item.id, title: item.title, state: state(item.id),
      reason: reference.reason, ...(reference.when ? {when: reference.when} : {})});
    const related = (change.related ?? []).flatMap((reference) => {
      const item = peers.get(reference.id);
      return item ? [link(item, reference)] : [];
    });
    const relatedBy = [...peers.values()].flatMap((item) => {
      const reference = item.related?.find(({id}) => id === change.id);
      return reference ? [link(item, reference)] : [];
    });
    return {related, relatedBy};
  }

  function reviewGroup(change, changes) {
    const name = change.review_group || change.story;
    return {name, members: changes.filter((item) => (item.review_group || item.story) === name)};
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

  function hunksOverlap(before, after) {
    if (!object(before) || !object(after)) return false;
    if (before.path !== after.path || (before.old_path ?? null) !== (after.old_path ?? null) || before.kind !== after.kind) return false;
    if (before.kind !== "text") return true;
    if (![before.old_start, before.old_lines, after.old_start, after.old_lines].every(Number.isSafeInteger)) return false;
    const end = (part) => part.old_start + Math.max(1, part.old_lines);
    return before.old_start < end(after) && after.old_start < end(before);
  }

  function hunkMeta(part) {
    return {
      path: part.path,
      old_path: part.old_path ?? null,
      kind: part.kind,
      old_start: part.old_start,
      old_lines: part.old_lines,
    };
  }

  function hunkStates(change, hunks, decision) {
    const byId = new Map(hunks.map((part) => [part.id, part]));
    const cardDecision = decision?.decision || "pending";
    const bound = new Map((decision?.bound_hunks || []).map((item) => [item.id, item.content_sha256]));
    const hDecisions = cardDecision !== "rejected" && object(decision?.hunk_decisions) ? decision.hunk_decisions : {};
    const wanted = new Set(change.hunks);
    const orphanedDecisions = Object.entries(hDecisions).filter(([id, entry]) => !wanted.has(id) && entry?.decision && entry.decision !== "pending");
    const orphanedApproved = (decision?.approved_hunks || []).filter((part) => object(part) && !wanted.has(part.id));
    const states = {};
    const details = {};
    const counts = {pending: 0, approved: 0, revise: 0, rejected: 0, hold: 0, stale: 0, total: change.hunks.length};
    for (const id of change.hunks) {
      const part = byId.get(id);
      const hrec = hDecisions[id];
      const boundSha = bound.get(id);
      let state = "pending";
      let priorDecision;
      let priorHunk;
      let note = hrec?.note || "";
      if (!part) {
        state = (hrec && hrec.decision !== "pending") || cardDecision !== "pending" ? "stale" : "pending";
        priorDecision = hrec?.decision || (cardDecision !== "pending" ? cardDecision : undefined);
        priorHunk = hrec?.approved_hunk;
      } else if (hrec && hrec.decision !== "pending") {
        if (hrec.content_sha256 === part.content_sha256) {
          state = hrec.decision;
        } else {
          state = "stale";
          priorDecision = hrec.decision;
          priorHunk = hrec.approved_hunk;
        }
      } else if (cardDecision !== "pending") {
        if (boundSha === part.content_sha256) {
          state = cardDecision;
        } else {
          state = "stale";
          priorDecision = cardDecision;
          priorHunk = orphanedApproved.find((old) => hunksOverlap(old, part));
        }
      } else {
        const replaced = orphanedDecisions.find(([, entry]) => hunksOverlap(entry.approved_hunk || entry, part));
        if (replaced) {
          state = "stale";
          priorDecision = replaced[1].decision;
          priorHunk = replaced[1].approved_hunk;
          note = replaced[1].note || "";
        } else {
          const oldApproved = orphanedApproved.find((old) => hunksOverlap(old, part));
          if (oldApproved) {
            state = "stale";
            priorDecision = "approved";
            priorHunk = oldApproved;
          }
        }
      }
      states[id] = state;
      details[id] = {state, note, ...(priorDecision ? {priorDecision} : {}), ...(priorHunk ? {priorHunk} : {})};
      counts[state] = (counts[state] ?? 0) + 1;
    }
    const hasOrphanedApproval = orphanedDecisions.some(([, entry]) => entry.decision === "approved");
    return {states, details, counts, hasOrphanedApproval};
  }

  function isStale(change, hunks, decision) {
    const current = currentBindings(change, hunks);
    if (current.some((item) => !item.content_sha256)) return true;
    const perHunk = hunkStates(change, hunks, decision);
    if (perHunk.counts.stale > 0 || perHunk.hasOrphanedApproval) return true;
    if (!decision || decision.decision === "pending") return false;
    const recorded = decision.bound_hunks || [];
    const old = new Map(recorded.map((item) => [item.id, item.content_sha256]));
    return old.size !== recorded.length
      || old.size !== current.length
      || current.some(({id, content_sha256}) => old.get(id) !== content_sha256);
  }

  function dependencyTargets(change, ordered) {
    const targets = new Set(change.requires || []);
    if (change.release_unit) {
      for (const other of ordered) {
        if (other.id !== change.id && other.release_unit === change.release_unit) targets.add(other.id);
      }
    }
    return targets;
  }

  function approvalContract(change, ordered) {
    return {
      requires: [...(change.requires || [])].sort(),
      peers: ordered.filter(c => change.release_unit && c.id !== change.id && c.release_unit === change.release_unit).map(c => c.id).sort(),
      conflicts: ordered.filter(c => change.conflicts.includes(c.id) || c.conflicts.includes(change.id)).map(c => c.id).sort(),
    };
  }

  function dependencyHunksSnapshot(change, ordered, hunksFor) {
    const byId = new Map(ordered.map((item) => [item.id, item]));
    const visited = new Set([change.id]);
    const queue = [...dependencyTargets(change, ordered)];
    const snapshot = {};
    while (queue.length) {
      const id = queue.shift();
      if (visited.has(id)) continue;
      visited.add(id);
      const dep = byId.get(id);
      if (!dep) continue;
      snapshot[id] = currentBindings(dep, hunksFor(dep)).filter((item) => item.content_sha256);
      for (const next of dependencyTargets(dep, ordered)) {
        if (!visited.has(next)) queue.push(next);
      }
    }
    return snapshot;
  }

  function computeReviewStates(ordered, hunksFor, decisions = {}) {
    const directStale = {};
    const stale = {};
    const causes = {};
    const perHunk = {};
    const currentMaps = {};
    for (const change of ordered) {
      const hunks = hunksFor(change);
      const decision = decisions[change.id];
      perHunk[change.id] = hunkStates(change, hunks, decision);
      const contract = decision?.decision !== "rejected" && decision?.approval_contract;
      const expected = approvalContract(change, ordered);
      const direct = isStale(change, hunks, decision) || (decision?.decision !== "rejected" && decision?.review_required === true)
        || !!contract && Object.keys(expected).some(key => !equalResults(contract[key], expected[key]));
      directStale[change.id] = direct;
      stale[change.id] = direct;
      causes[change.id] = new Set();
      currentMaps[change.id] = new Map(currentBindings(change, hunks).filter((item) => item.content_sha256).map((item) => [item.id, item.content_sha256]));
    }
    const hasApproval = (change) => {
      const rec = decisions[change.id];
      return rec?.decision === "approved" || perHunk[change.id].counts.approved > 0;
    };
    for (const change of ordered) {
      if (!hasApproval(change)) continue;
      const depSnaps = decisions[change.id]?.dependency_hunks;
      if (!object(depSnaps)) continue;
      const expected = dependencyHunksSnapshot(change, ordered, hunksFor);
      for (const id of new Set([...Object.keys(expected), ...Object.keys(depSnaps)])) {
        if (Object.hasOwn(expected, id) !== Object.hasOwn(depSnaps, id)) {
          causes[change.id].add(id);
          stale[change.id] = true;
        }
      }
      for (const [depId, saved] of Object.entries(depSnaps)) {
        const live = currentMaps[depId];
        if (!live || !Array.isArray(saved) || saved.length !== live.size
            || saved.some((entry) => live.get(entry.id) !== entry.content_sha256)) {
          causes[change.id].add(depId);
          stale[change.id] = true;
        }
      }
    }
    let changed = true;
    while (changed) {
      changed = false;
      for (const change of ordered) {
        if (!hasApproval(change)) continue;
        for (const depId of dependencyTargets(change, ordered)) {
          if (stale[depId]) {
            if (!causes[change.id].has(depId)) {
              causes[change.id].add(depId);
              changed = true;
            }
            if (!stale[change.id]) {
              stale[change.id] = true;
              changed = true;
            }
          }
        }
      }
    }
    const states = {};
    const staleCauses = {};
    for (const change of ordered) {
      const record = decisions[change.id];
      staleCauses[change.id] = [...causes[change.id]].sort();
      if (stale[change.id]) states[change.id] = "stale";
      else states[change.id] = record && Object.hasOwn(labels, record.decision) ? record.decision : "pending";
    }
    return {states, directStale, staleCauses, hunkStates: perHunk};
  }

  function makeDecision(message, change, hunks, {stale = false, time = new Date().toISOString(), previous = null, dependencyHunks = null} = {}) {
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
    const result = {
      decision: message.decision,
      note: message.note.trim(),
      decided_at: time,
      bound_hunks: bound.filter((item) => item.content_sha256),
      overrides: {numeric_impact_unverified: message.overrides.numeric_impact_unverified},
    };
    if (message.decision === "approved") {
      const byId = new Map(hunks.map((part) => [part.id, part]));
      const hDecisions = {};
      for (const id of change.hunks) {
        const part = byId.get(id);
        if (part) {
          hDecisions[id] = {
            decision: "approved", note: "", decided_at: time,
            content_sha256: part.content_sha256, ...hunkMeta(part),
          };
        }
      }
      result.hunk_decisions = hDecisions;
      if (dependencyHunks && Object.keys(dependencyHunks).length) {
        result.dependency_hunks = dependencyHunks;
      }
    } else if (message.decision !== "rejected" && object(previous?.hunk_decisions) && Object.keys(previous.hunk_decisions).length) {
      result.hunk_decisions = structuredClone(previous.hunk_decisions);
      if (previous.dependency_hunks) result.dependency_hunks = previous.dependency_hunks;
      if (previous.approval_contract) result.approval_contract = previous.approval_contract;
      if (previous.review_required) result.review_required = true;
    }
    return result;
  }

  function makeHunkDecision(message, change, hunks, previous, {time = new Date().toISOString(), dependencyHunks = null} = {}) {
    if (!validWebviewMessage(message) || message.type !== "decideHunk" || message.id !== change.id) {
      throw new Error("Invalid hunk decision.");
    }
    const byId = new Map(hunks.map((part) => [part.id, part]));
    const target = byId.get(message.hunkId);
    if (!change.hunks.includes(message.hunkId) || !target) {
      throw new Error("Link the current hunk before recording a hunk decision.");
    }
    const prevRecord = object(previous) ? previous : {
      decision: "pending", note: "", decided_at: time, bound_hunks: [], overrides: {numeric_impact_unverified: false},
    };
    const nextHunks = object(prevRecord.hunk_decisions) ? structuredClone(prevRecord.hunk_decisions) : {};
    // Seed per-hunk approvals from card-level bound_hunks so toggling 1 of N
    // hunks never discards the remaining N-1 previously approved hunks.
    if (prevRecord.decision === "approved" && !Object.keys(nextHunks).length) {
      const boundMap = new Map((prevRecord.bound_hunks || []).map((item) => [item.id, item.content_sha256]));
      const priorParts = new Map((prevRecord.approved_hunks || []).map((part) => [part.id, part]));
      for (const id of change.hunks) {
        const sha = boundMap.get(id);
        const part = byId.get(id);
        if (sha && part && part.content_sha256 === sha) {
          nextHunks[id] = {
            decision: prevRecord.decision, note: "", decided_at: prevRecord.decided_at || time,
            content_sha256: sha, ...hunkMeta(part),
            ...(priorParts.get(id) ? {approved_hunk: priorParts.get(id)} : {}),
          };
        }
      }
    }
    // Prune any orphaned prior decision that overlapped this newly-decided hunk.
    const wanted = new Set(change.hunks);
    for (const [oldId, entry] of Object.entries(nextHunks)) {
      if (!wanted.has(oldId) && hunksOverlap(entry.approved_hunk || entry, target)) {
        delete nextHunks[oldId];
      }
    }
    const trimmed = message.note.trim();
    if (message.decision === "pending") {
      delete nextHunks[message.hunkId];
    } else {
      nextHunks[message.hunkId] = {
        decision: message.decision,
        note: trimmed,
        decided_at: time,
        content_sha256: target.content_sha256,
        ...hunkMeta(target),
        ...(message.decision === "approved" ? {approved_hunk: target} : {}),
      };
    }
    // If card was approved and user changed a hunk away from approved, demote card
    // decision to pending (preserving all other approved hunks in hunk_decisions).
    let cardDecision = prevRecord.decision || "pending";
    let cardNote = prevRecord.note || "";
    if ((cardDecision === "approved" && message.decision !== "approved") || cardDecision === "rejected") {
      cardDecision = "pending";
      cardNote = "";
    }
    const nextApprovedHunks = (prevRecord.approved_hunks || []).filter((part) =>
      wanted.has(part.id) || !hunksOverlap(part, target));
    const result = {
      decision: cardDecision,
      note: cardNote,
      decided_at: time,
      bound_hunks: cardDecision === "pending" ? [] : (prevRecord.bound_hunks || []),
      overrides: prevRecord.overrides || {numeric_impact_unverified: false},
      hunk_decisions: nextHunks,
      ...(nextApprovedHunks.length ? {approved_hunks: nextApprovedHunks} : {}),
    };
    // A step can only establish the first snapshot. Only a whole-card decision can renew it.
    if (prevRecord.approval_contract) result.approval_contract = prevRecord.approval_contract;
    if (prevRecord.review_required) result.review_required = true;
    const depSnap = prevRecord.dependency_hunks ?? dependencyHunks;
    if (depSnap && Object.values(nextHunks).some((item) => item.decision === "approved")) {
      result.dependency_hunks = depSnap;
    }
    return result;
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
      if (additions.length) {
        for (const line of additions) added.push(line);
      }
      else removedAt.push(rows[end]?.new_no || rows[start - 1]?.new_no || Math.max(1, hunk.new_start));
      start = end;
    }
    const anchors = [...added, ...removedAt].map((line) => Math.max(1, line));
    return {
      added, removedAt,
      start: anchors.length ? anchors.reduce((lower, line) => Math.min(lower, line), Infinity) : Math.max(1, hunk.new_start),
      end: anchors.length ? anchors.reduce((upper, line) => Math.max(upper, line), 1) : Math.max(1, hunk.new_start),
    };
  }

  function conversation(change, notes, stale) {
    const answered = new Set((change.feedback_answers || []).map(a => a.note_id));
    const counts = {draft: 0, waiting: 0, arrived: 0, review: stale ? 1 : 0, resolved: 0, question: 0, revision: 0};
    for (const n of notes) {
      if (n.change_id !== change.id || n.kind === "understood") continue;
      if (n.resolved_at) { counts.resolved++; continue; }
      if (n.kind === "question" || n.kind === "revision") counts[n.kind]++;
      if (answered.has(n.id)) counts.arrived++;
      else if (n.requested_id) counts.waiting++;
      else counts.draft++;
    }
    return counts;
  }

  const api = {
    conversation,
    labels, actionLabels, typeLabels, icons, validHeight, validCommand, validWebviewMessage, validHostMessage,
    numericGate, approvalRelations, readingRelations, reviewGroup, currentBindings, hunksOverlap, hunkStates,
    isStale, approvalContract, dependencyTargets, dependencyHunksSnapshot, computeReviewStates, makeDecision, makeHunkDecision,
    hunkLocation, stepNumber, invariantEvidence, equalResults,
  };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ReviewModel = api;
})(globalThis);
