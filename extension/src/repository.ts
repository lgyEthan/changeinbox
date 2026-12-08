import * as vscode from "vscode";
import {execFile} from "node:child_process";
import {randomUUID} from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import {promisify} from "node:util";

const execute = promisify(execFile);
const environment = () => Object.fromEntries(Object.entries(process.env).filter(([name]) =>
  !/^(?:GIT_(?:CONFIG_(?:COUNT|KEY_.*|VALUE_.*|PARAMETERS)|DIR|COMMON_DIR|WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|PREFIX)|PYTHONSAFEPATH)$/u.test(name)));

export interface Hunk {
  id: string;
  content_sha256: string;
  kind: string;
  old_start: number;
  old_lines: number;
  new_start: number;
  new_lines: number;
  section: string;
  lines: {t: string; old_no: number | null; new_no: number | null; text: string}[];
}
export interface ChangedFile {path: string; old_path: string | null; old_mode: string; new_mode: string; status: string; hunks: Hunk[]}
export interface Snapshot {base_commit: string; files: ChangedFile[]}
export interface Part extends Hunk {
  path: string; old_path: string | null; old_mode: string; new_mode: string; status: string;
}
export interface Change {
  id: string; title: string; type: string; tier: string; story: string; tier_reason: string;
  widget?: {type: string; before?: {sha256?: string}; after?: {sha256?: string}} | null;
  hunks: string[]; walkthrough: {hunk: string; role: string; before: string; line?: number; landmarks?: {line: number; role: string}[]}[];
  requires: string[]; conflicts: string[]; numeric_impact: string;
  require_reasons?: {id: string; reason: string}[];
  related?: {id: string; reason: string; when?: string}[];
  review_group?: string;
  release_unit?: string;
  release_reason?: string;
  feedback_answers?: {note_id: string; answer: string}[];
  headline: {decision: string}; problem: object; compare: {changes: string}[];
  verified: {claim: string; evidence: {kind: string; ref: string; before: unknown; after: unknown}}[];
  unverified: {cmd?: string}[]; checks: {cmd: string}[];
}
export interface Authored {schema_version: number; changes: Change[]; stories?: {name: string; description: string}[]}
export interface HunkDecision {
  decision: string; note?: string; decided_at?: string; content_sha256: string;
  path?: string; old_path?: string | null; kind?: string; old_start?: number; old_lines?: number;
  approved_hunk?: Part;
}
export interface Decision {
  review_snapshot?: import("./reviewDelta").ReviewSnapshot;
  decided_at?: string;
  approval_contract?: {requires: string[]; peers: string[]; conflicts: string[]};
  review_required?: boolean;
  decision: string; note: string; bound_hunks: {id: string; content_sha256: string}[];
  approved_hunks?: Part[]; overrides?: {numeric_impact_unverified: boolean};
  hunk_decisions?: Record<string, HunkDecision>;
  dependency_hunks?: Record<string, {id: string; content_sha256: string}[]>;
}
export interface Decisions {base_commit: string; decisions: Record<string, Decision>}
export interface LiveContext {
  schema_version: 1;
  updated_at: string;
  base_commit: string;
  active_change_id: string | null;
  active_hunk_id: string | null;
  active_file: string | null;
  active_side: FeedbackSide;
  active_line: number | null;
  selection: {start_line: number; end_line: number; selected_text: string} | null;
  active_card_hunks: {step: number; hunk_id: string; path: string | null; line: number | null; state: string; note: string; role: string}[];
  open_notes: {id: string; change_id: string; hunk_id: string; path: string; side: FeedbackSide; current_line: number; outdated: boolean; kind: string; text: string}[];
  stale_cards: {id: string; direct_stale: boolean; stale_causes: string[]}[];
  revise_cards: {id: string; note: string; revise_hunks: string[]}[];
}
export type FeedbackSide = "old" | "new";
export interface FeedbackNote {
  id: string;
  change_id: string;
  hunk_id: string;
  content_sha256: string;
  path: string;
  side?: FeedbackSide;
  line: number;
  offset?: number;
  kind: "understood" | "question" | "revision";
  text: string;
  created_at: string;
  resolved_at?: string;
  parent_id?: string;
  requested_id?: string;
  requested_at?: string;
  selection?: NonNullable<LiveContext["selection"]>;
  anchor?: Pick<Part, "old_start" | "old_lines" | "old_path" | "path" | "kind">;
  previousLines?: string[];
}
export interface Match {part: Part; original: string; owner: string; ordinal: number; line?: number}

export interface EvidenceRun {
  group: string; item: number; id: string; independent: boolean; exit_code: number;
  command: string; input_unchanged: boolean; hunks: Record<string, string>;
}
const reviewData = require("../../webview/review-data.js") as {
  parts: (snapshot?: Snapshot) => Map<string, Part>;
  reconcile: (authored: Authored, current: Snapshot | undefined, stored: Snapshot | undefined, previous: Map<string, Part>) =>
    {matches: Map<string, Match>; unclassified: Part[]};
  guideLine: (step: Change["walkthrough"][number], current?: Part, stored?: Part) => number | undefined;
  defaultFeedbackSide: (part: Part) => FeedbackSide;
  feedbackPath: (part: Part, side: FeedbackSide) => string;
  feedbackLine: (part: Part, line: number, side: FeedbackSide) => boolean;
  feedbackLocation: (note: FeedbackNote, current?: Part, stored?: Part) => {side: FeedbackSide; currentLine: number; outdated: boolean};
  evidenceView: (change: Change, hunks: Part[], runs?: EvidenceRun[]) => {
    current: Change; verified: {item: Change["verified"][number]; history: (EvidenceRun & {state: string})[]}[];
  };
  invariantEvidence: (change: Change, hunks: Part[], runs: EvidenceRun[] | undefined, predicate: (change: Change) => unknown) => unknown;
};
export const {parts, defaultFeedbackSide, feedbackPath, feedbackLine} = reviewData;

async function read<T>(file: string): Promise<T | undefined> {
  try {
    if (!(await fs.lstat(file)).isFile()) throw Error("Review data must be a regular file: " + file);
    return JSON.parse(await fs.readFile(file, "utf8")) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

async function write(file: string, value: object) {
  const temporary = file + "." + randomUUID() + ".tmp";
  try {
    await fs.writeFile(temporary, JSON.stringify(value, null, 2) + "\n", {flag: "wx", mode: 0o600});
    await fs.rename(temporary, file);
  } finally {
    await fs.rm(temporary, {force: true});
  }
}

export class Repository {
  current?: Snapshot;
  stored?: Snapshot;
  authored: Authored = {schema_version: 2, changes: []};
  decisions: Decisions = {base_commit: "", decisions: {}};
  notes: FeedbackNote[] = [];
  base = "";
  media: Record<string, string> = {};
  evidence: Record<string, EvidenceRun[]> = {};
  presentation: {label?: string; locale?: string} = {};
  collection = false;
  matches = new Map<string, Match>();
  unclassified: Part[] = [];
  private excluded: Record<string, unknown> = {};
  private recorded = new Map<string, Part>();
  private previous = new Map<string, Part>();
  private lastLiveContextKey = "";

  constructor(readonly root: vscode.Uri, private readonly pythonRoot: string) {}
  get data() { return path.join(this.root.fsPath, ".change-review"); }
  async opensOnLaunch() {
    if (!(await this.initialized())) return false;
    const config = await read<{presentation?: {open_on_launch?: boolean}}>(path.join(this.data, "config.json"));
    return config?.presentation?.open_on_launch === true;
  }
  private async safeDirectory() {
    if ((await fs.lstat(this.data)).isSymbolicLink()) throw Error(".change-review must be inside the checkout");
  }

  relative(uri: vscode.Uri) {
    if (uri.scheme !== "file") return;
    const relative = path.relative(this.root.fsPath, uri.fsPath);
    if (!relative || relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) return;
    const name = relative.split(path.sep).join("/");
    if (![".git", ".change-review"].includes(name.split("/")[0])) return name;
  }

  file(name: string) {
    const target = vscode.Uri.file(path.resolve(this.root.fsPath, name));
    if (this.relative(target) !== name) throw Error("Path is outside the review checkout");
    return target;
  }

  async git(args: string[]) {
    const exe = vscode.workspace.getConfiguration("changeReview", this.root).get("git", "git");
    return (await execute(exe, ["--no-optional-locks", "-c", "core.fsmonitor=false", ...args],
      {cwd: this.root.fsPath, env: environment(), encoding: "buffer", timeout: 30000, maxBuffer: 128 * 1024 * 1024})).stdout;
  }

  private async cli(args: string[]) {
    const timeout = args[0] === "case-test" ? 720000 : 120000;
    const exe = vscode.workspace.getConfiguration("changeReview", this.root).get("python", "python");
    const git = vscode.workspace.getConfiguration("changeReview", this.root).get("git", "git");
    const env = {...environment(), PYTHONPATH: this.pythonRoot, PYTHONNOUSERSITE: "1", PYTHONDONTWRITEBYTECODE: "1", CHANGE_REVIEW_GIT: git};
    try {
      return (await execute(exe, ["-P", "-m", "patchhutch", ...args], {
        cwd: this.root.fsPath, env, timeout, maxBuffer: 128 * 1024 * 1024,
      })).stdout;
    } catch (error) {
      const failure = error as Error & {stderr?: string; stdout?: string};
      // -P was added in Python 3.11. The equivalent -c entry explicitly
      // removes the working directory from sys.path on Python 3.9/3.10.
      if (!/Unknown option: -P/u.test(failure.stderr ?? "")) throw error;
      return (await execute(exe, ["-c", "import runpy, sys; sys.path.pop(0); runpy.run_module('patchhutch',run_name='__main__')", ...args],
        {cwd: this.root.fsPath, env, timeout, maxBuffer: 128 * 1024 * 1024})).stdout;
    }
  }

  async reviewableFiles(files: string[]) {
    const known = new Set(this.current?.files.flatMap(f => [f.path, f.old_path]));
    const candidates = files.filter(file => !known.has(file));
    const ignored = new Set<string>();
    for (let i = 0; i < candidates.length; i += 64) {
      try {
        const output = await this.git(["-c", "core.quotePath=false", "check-ignore", "--", ...candidates.slice(i, i + 64)]);
        for (const name of output.toString().split("\n")) ignored.add(name);
      } catch (error) {
        // Git returns 1 when no named paths are ignored. Unknown paths get a conservative rescan.
        if ((error as {code?: number}).code !== 1) return files;
      }
    }
    return files.filter(file => !ignored.has(file));
  }

  async initialized() {
    return !!(await read<{base_commit: string}>(path.join(this.data, "config.json")));
  }

  private async handoff<T>(args: string[]) {
    try {
      return JSON.parse(await this.cli([...args, "--json"])) as T;
    } catch (error) {
      const stdout = (error as Error & {stdout?: string}).stdout;
      if (stdout) {
        let problem: {error?: string; errors?: {message: string}[]};
        try { problem = JSON.parse(stdout); } catch { throw error; }
        const messages = problem.errors?.map((item) => item.message) ?? [];
        throw Error(problem.error || messages.join("\n") || String(error));
      }
      throw error;
    }
  }

  async caseCommand<T>(action: "plan" | "test" | "track" | "regroup" | "commit" | "push", args: string[]) {
    await this.safeDirectory();
    return this.handoff<T>(["case-" + action, ...args]);
  }

  needsTracking() {
    if (!this.authored.changes.length || !this.current) return false;
    const actual = parts(this.current);
    if (actual.size !== this.recorded.size) return true;
    for (const [id, part] of actual) {
      const old = this.recorded.get(id);
      if (!old || old.content_sha256 !== part.content_sha256 || old.path !== part.path ||
        old.old_path !== part.old_path || old.old_start !== part.old_start || old.new_start !== part.new_start) return true;
    }
    if (this.authored.changes.some(c => c.hunks.some(h => !actual.has(h)))) return true;
    return this.unclassified.some(h => !this.collection || JSON.stringify(this.excluded[h.id]) !==
      JSON.stringify([h.path, h.old_path, h.old_start, h.content_sha256]));
  }

  async prepare(base?: string) {
    const korean = vscode.env.language.toLowerCase().startsWith("ko") && !(await this.initialized());
    return this.handoff<{request: string; input: string; schema: string; count: number}>(
      ["prepare", ...(base ? ["--base", base] : []), ...(korean ? ["--locale", "ko"] : [])]);
  }

  importCards(file: vscode.Uri, feedback = false, automatic = false, transitions = false) {
    if (file.scheme !== "file") throw Error("Select a local JSON file.");
    return this.handoff<{count: number; warnings: {message: string}[]}>(
      ["import", file.fsPath, ...(feedback ? ["--feedback"] : []),
        ...(automatic ? ["--automatic"] : []), ...(transitions ? ["--accept-transitions"] : [])]);
  }

  exportHandoff() {
    return this.handoff<{summary: string; data: string; count: number; prompt: string; round_id: string}>(
      ["export-handoff", "--locale", this.presentation.locale === "ko" ? "ko" : "en"]);
  }

  exportFeedback(ids: string[], includeSelection = false) {
    return this.handoff<{request: string; data: string; count: number}>(
      ["export-feedback", ...(includeSelection ? ["--include-selection"] : []), ...ids.flatMap((id) => ["--change", id])]);
  }

  async load(filename?: string) {
    await this.safeDirectory();
    const config = await read<{base_commit: string; presentation?: {label?: string; locale?: string}; review_collection?: boolean}>(path.join(this.data, "config.json"));
    if (!config || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(config.base_commit)) throw Error("Run python -m patchhutch init --base <commit> first.");
    if (this.base !== config.base_commit) {
      this.previous.clear();
      this.current = undefined;
    }
    this.base = config.base_commit;
    this.presentation = config.presentation ?? {};
    this.collection = config.review_collection === true;
    const scope = this.collection ? await read<{base_commit: string; excluded: Record<string, unknown>}>(
      path.join(this.data, "review-scope.json")) : undefined;
    this.excluded = scope?.base_commit === this.base ? scope.excluded ?? {} : {};
    if (!filename || !this.current) {
      const archive = JSON.parse(await this.cli(["evidence", "--include-media", "--json"]));
      this.evidence = archive.runs;
      this.media = archive.media ?? {};
    }
    const authored = await read<Authored>(path.join(this.data, "changes.json"));
    if (authored && (authored.schema_version !== 2 || !Array.isArray(authored.changes))) {
      throw Error("changes.json must use schema_version 2.");
    }
    this.authored = authored ?? {schema_version: 2, changes: []};
    const stored = await read<Snapshot>(path.join(this.data, "hunks.json"));
    this.stored = stored?.base_commit === this.base ? stored : undefined;
    this.recorded = parts(this.stored);
    this.decisions = await this.readDecisions();
    await this.reloadFeedback();
    // --file intentionally leaves hunks.json untouched. A full unsaved
    // snapshot uses the same CLI through the internal --no-write option.
    const args = ["hunks", "--json", ...(filename && this.current ? ["--file", filename] : ["--no-write"])];
    const snapshot = JSON.parse(await this.cli(args)) as Snapshot;
    for (const [id, part] of parts(this.current)) this.previous.set(id, part);
    if (filename && this.current) {
      const paths = new Set([filename, ...snapshot.files.flatMap((f) => f.old_path ? [f.path, f.old_path] : [f.path])]);
      snapshot.files = this.current.files.filter((f) => !paths.has(f.path) && (!f.old_path || !paths.has(f.old_path)))
        .concat(snapshot.files);
    }
    this.current = snapshot;
    this.reconcile();
  }

  private async readDecisions() {
    const result = await read<Decisions>(path.join(this.data, "decisions.json"));
    if (result && (result.base_commit !== this.base || !result.decisions || typeof result.decisions !== "object")) {
      throw Error("decisions.json is not bound to the configured BASE.");
    }
    return result ?? {base_commit: this.base, decisions: {}};
  }

  private async readFeedback() {
    const result = await read<{base_commit: string; notes: FeedbackNote[]}>(path.join(this.data, "feedback.json"));
    if (result && (result.base_commit !== this.base || !Array.isArray(result.notes) || result.notes.some((note) =>
      !note || typeof note.id !== "string" || typeof note.change_id !== "string" || typeof note.hunk_id !== "string" ||
      typeof note.content_sha256 !== "string" || (note.offset !== undefined && !Number.isSafeInteger(note.offset)) ||
      (note.side !== undefined && note.side !== "old" && note.side !== "new") ||
      typeof note.path !== "string" || typeof note.text !== "string" || !Number.isSafeInteger(note.line) || note.line < 1 ||
      !["question", "revision", "understood"].includes(note.kind)))) {
      throw Error("feedback.json is not bound to the configured BASE.");
    }
    return result?.notes ?? [];
  }

  async reloadFeedback() { this.notes = await this.readFeedback(); }

  feedbackLocation(note: FeedbackNote, current?: Part) {
    return reviewData.feedbackLocation(note, current, this.recorded.get(note.hunk_id) ?? this.previous.get(note.hunk_id));
  }

  async saveFeedback(note: Omit<FeedbackNote, "id" | "created_at"> & {side: FeedbackSide} | string
      | {requestId: string; noteIds: string[]}) {
    await this.safeDirectory();
    const lock = path.join(this.data, ".feedback.lock");
    try { await fs.mkdir(lock); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") throw Error("Another review window is writing notes. Retry after it finishes.");
      throw error;
    }
    try {
      const notes = await this.readFeedback();
      const now = new Date().toISOString();
      if (typeof note === "string") {
        const target = notes.find((entry) => entry.id === note);
        if (!target) throw Error("The feedback note is missing.");
        target.resolved_at ??= now;
      } else if ("requestId" in note) {
        for (const item of notes) {
          if (note.noteIds.includes(item.id) && !item.resolved_at && item.kind !== "understood") {
            item.requested_id = note.requestId;
            item.requested_at = now;
          }
        }
      } else {
        if (note.parent_id && !notes.some(n => n.id === note.parent_id && n.change_id === note.change_id)) {
          throw Error("The parent note is no longer available.");
        }
        notes.push({...note, id: randomUUID(), created_at: now});
      }
      await write(path.join(this.data, "feedback.json"), {base_commit: this.base, notes});
      this.notes = notes;
    } finally { await fs.rmdir(lock); }
  }

  reconcile() {
    const projected = reviewData.reconcile(this.authored, this.current, this.stored, this.previous);
    this.matches = projected.matches;
    this.unclassified = projected.unclassified;
  }

  proof(change: Change) {
    return reviewData.evidenceView(change, this.forChange(change), this.evidence[change.id]);
  }

  invariant(change: Change, predicate: (c: Change) => unknown) {
    return reviewData.invariantEvidence(change, this.forChange(change), this.evidence[change.id], predicate);
  }

  guideLine(step: Change["walkthrough"][number]) {
    return reviewData.guideLine(step, this.matches.get(step.hunk)?.part, this.recorded.get(step.hunk));
  }

  guideLandmarks(step: Change["walkthrough"][number]) {
    return step.landmarks?.flatMap((landmark) => {
      const line = this.guideLine({...step, line: landmark.line});
      return line === undefined ? [] : [{...landmark, line}];
    });
  }

  forChange(change: Change) {
    return change.walkthrough.flatMap((step) => this.matches.get(step.hunk)?.part ?? []);
  }

  async persist(updates: Record<string, Decision>, expected: Decisions) {
    await this.safeDirectory();
    const lock = path.join(this.data, ".decisions.lock");
    try { await fs.mkdir(lock); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") throw Error("Another review window is writing decisions. Retry after it finishes.");
      throw error;
    }
    try {
      const authored = await read<Authored>(path.join(this.data, "changes.json"));
      if (JSON.stringify(authored) !== JSON.stringify(this.authored)) throw Error("Cards changed during review. Refresh and retry.");
      const latest = await this.readDecisions();
      const checked = new Set(Object.keys(updates));
      for (const change of this.authored.changes) {
        if (updates[change.id]?.decision !== "approved") continue;
        for (const other of this.authored.changes) {
          if (change.conflicts.includes(other.id) || other.conflicts.includes(change.id)) checked.add(other.id);
        }
      }
      for (const id of checked) {
        if (JSON.stringify(latest.decisions[id]) !== JSON.stringify(expected.decisions[id])) {
          this.decisions = latest;
          throw Error(id + " was updated by another review window. Review the new decision and retry.");
        }
      }
      const next = {base_commit: this.base, decisions: {...latest.decisions, ...updates}};
      // Keep displaced step judgements outside the active record and AI packets.
      // The archive describes the previous state even if the final write fails.
      const displaced = Object.fromEntries(Object.keys(updates)
        .filter(id => updates[id].decision === "rejected" && latest.decisions[id] && latest.decisions[id].decision !== "rejected")
        .map(id => [id, latest.decisions[id]]));
      if (Object.keys(displaced).length) {
        const history = path.join(this.data, "history");
        await fs.mkdir(history, {recursive: true, mode: 0o700});
        if (!(await fs.lstat(history)).isDirectory()) throw Error("Review history must be a local directory.");
        await write(path.join(history, "before-rejection-" + randomUUID() + ".json"),
          {base_commit: this.base, saved_at: new Date().toISOString(), decisions: displaced});
      }
      await write(path.join(this.data, "decisions.json"), next);
      this.decisions = next;
    } finally {
      await fs.rmdir(lock);
    }
  }

  async exportUnclassified() {
    await this.safeDirectory();
    const output = path.join(this.data, "needs_explanation.json");
    await write(output, {base_commit: this.base, hunks: this.unclassified});
    return vscode.Uri.file(output);
  }

  async writeLiveContext(context: LiveContext) {
    if (!this.base) return;
    await this.safeDirectory();
    const {updated_at: _ignored, ...stable} = context;
    const key = JSON.stringify(stable);
    if (key === this.lastLiveContextKey) return;
    await write(path.join(this.data, "live-context.json"), context);
    this.lastLiveContextKey = key;
  }

  async rebind() {
    await this.safeDirectory();
    const authoredFile = path.join(this.data, "changes.json");
    const latest = await read<Authored>(authoredFile);
    if (JSON.stringify(latest) !== JSON.stringify(this.authored)) throw Error("changes.json was updated. Refresh first.");
    const next = structuredClone(this.authored);
    for (const change of next.changes) {
      const alias = (id: string) => this.matches.get(id)?.part.id ?? id;
      change.hunks = change.hunks.map(alias);
      change.walkthrough = change.walkthrough.map((step) => {
        const hunk = alias(step.hunk);
        const line = this.guideLine(step);
        const landmarks = this.guideLandmarks(step);
        return {...step, hunk, line, landmarks: landmarks?.length ? landmarks : undefined};
      });
    }
    if (JSON.stringify(next) === JSON.stringify(this.authored)) throw Error("No unambiguous edited hunk can be rebound.");
    // Use the same lock ordering, migration and rollback as a feedback import.
    const proposal = path.join(this.data, "rebind-" + randomUUID() + ".json");
    try {
      await write(proposal, {previous: latest, next});
      await this.handoff(["import", proposal, "--rebind"]);
      await this.load();
    } finally { await fs.rm(proposal, {force: true}); }
  }
}
