import {createHash} from "node:crypto";
import type {Change, Decision, EvidenceRun, Part} from "./repository";

type Binding = {id: string; content_sha256: string; path?: string; line?: number};
type Section = {digest: string; items: string[]};
type Sections = {explanation: Section; evidence: Section};
export type ReviewSnapshot = {version: 1; at?: string; hunks: Binding[]; sections: Sections};

function hash(value: unknown): string {
  const json = JSON.stringify(value, (_key, item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return item;
    return Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)));
  });
  return createHash("sha256").update(json).digest("hex");
}

function bind({id, content_sha256, path, old_start, new_start, status}: Part): Binding {
  return {id, content_sha256, path, line: Math.max(1, status === "deleted" ? old_start : new_start)};
}

export function captureReview(card: Change, hunks: Part[], runs: EvidenceRun[], at?: string): ReviewSnapshot {
  const {headline, verified, unverified, widget, walkthrough, feedback_answers, ...explanation} = card;
  const summary = headline as {changed?: string; impact?: string; decision: string};
  const steps = walkthrough.map(step => [step.role, step.before, step.landmarks?.map(point => point.role)]);
  const normalizedRuns = runs.map(run => ({...run})).sort((a, b) => a.id.localeCompare(b.id));
  delete (explanation as Partial<Change>).hunks;
  return {version: 1, at, hunks: hunks.map(bind), sections: {
    explanation: {digest: hash([explanation, headline, steps]), items:
      [card.title, summary.changed, summary.impact, summary.decision].filter((item): item is string => Boolean(item))},
    evidence: {digest: hash([verified, unverified, normalizedRuns, widget, feedback_answers]), items: [
      ...verified.map(v => v.claim + " · " + v.evidence.ref),
      ...normalizedRuns.map(run => run.command + " · " + run.id),
    ]},
  }};
}

function validSection(value: unknown): value is Section {
  const entry = value as Section | undefined;
  return Boolean(entry && typeof entry.digest === "string" && /^[a-f0-9]{64}$/u.test(entry.digest) &&
    Array.isArray(entry.items) && entry.items.every(item => typeof item === "string"));
}

function validBinding(value: unknown): value is Binding {
  const row = value as Binding | undefined;
  return Boolean(row && typeof row.id === "string" && typeof row.content_sha256 === "string" &&
    (row.path === undefined || typeof row.path === "string") &&
    (row.line === undefined || Number.isSafeInteger(row.line) && row.line > 0));
}

export function reviewDelta(card: Change, hunks: Part[], runs: EvidenceRun[], decision?: Decision,
  aliases?: ReadonlyMap<string, string>) {
  if (!decision) return;
  const now = captureReview(card, hunks, runs);
  const previous = decision.review_snapshot;
  // Older versions retain the approved code but lack explanation/evidence snapshots.
  const approved = previous?.version === 1 && Array.isArray(previous.hunks)
    ? previous.hunks.filter(validBinding)
    : Array.isArray(decision.approved_hunks) && decision.approved_hunks.length
      ? decision.approved_hunks.filter(validBinding).map(bind)
      : decision.decision === "approved" && Array.isArray(decision.bound_hunks)
        ? decision.bound_hunks.filter(validBinding) : [];
  if (!approved?.length) return;
  const current = new Map(now.hunks.map(item => [item.id, item]));
  const removed: Binding[] = [];
  const changed: Binding[] = [];
  for (const old of approved) {
    const item = current.get(old.id) ?? current.get(aliases?.get(old.id) ?? "");
    if (!item) removed.push(old);
    else {
      if (item.content_sha256 !== old.content_sha256 || item.id !== old.id) changed.push(item);
      current.delete(item.id);
    }
  }
  const sections = (["explanation", "evidence"] as const).flatMap(key => {
    const before = previous?.sections?.[key];
    const after = now.sections[key];
    return validSection(before) && before.digest !== after.digest ? [{key, before: before.items, after: after.items}] : [];
  });
  const added = [...current.values()];
  if (!removed.length && !changed.length && !added.length && !sections.length) return;
  return {changed, added, removed, sections};
}
