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
  hunks: string[]; walkthrough: {hunk: string; role: string; before: string}[];
  requires: string[]; conflicts: string[]; numeric_impact: string;
  headline: {decision: string}; problem: object; compare: {changes: string}[];
  verified: {claim: string; evidence: {kind: string; ref: string; before: unknown; after: unknown}}[];
  unverified: {cmd?: string}[]; checks: {cmd: string}[];
}
export interface Authored {schema_version: number; changes: Change[]; stories?: {name: string; description: string}[]}
export interface Decision {
  decision: string; note: string; bound_hunks: {id: string; content_sha256: string}[];
  approved_hunks?: Part[]; overrides?: {numeric_impact_unverified: boolean};
}
export interface Decisions {base_commit: string; decisions: Record<string, Decision>}
export interface Match {part: Part; original: string; owner: string; ordinal: number}

export interface EvidenceRun {
  group: string; item: number; id: string; independent: boolean; exit_code: number;
  command: string; input_unchanged: boolean; hunks: Record<string, string>;
}
const reviewData = require("../../webview/review-data.js") as {
  parts: (snapshot?: Snapshot) => Map<string, Part>;
  reconcile: (authored: Authored, current: Snapshot | undefined, stored: Snapshot | undefined, previous: Map<string, Part>) =>
    {matches: Map<string, Match>; unclassified: Part[]};
  evidenceView: (change: Change, hunks: Part[], runs?: EvidenceRun[]) => {
    current: Change; verified: {item: Change["verified"][number]; history: (EvidenceRun & {state: string})[]}[];
  };
  invariantEvidence: (change: Change, hunks: Part[], runs: EvidenceRun[] | undefined, predicate: (change: Change) => unknown) => unknown;
};
export const {parts} = reviewData;

async function read<T>(file: string): Promise<T | undefined> {
  try {
    if ((await fs.lstat(file)).isSymbolicLink()) throw Error("Review data must be a regular file: " + file);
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
  base = "";
  evidence: Record<string, EvidenceRun[]> = {};
  presentation: {label?: string} = {};
  matches = new Map<string, Match>();
  unclassified: Part[] = [];
  private previous = new Map<string, Part>();

  constructor(readonly root: vscode.Uri, private readonly pythonRoot: string) {}
  get data() { return path.join(this.root.fsPath, ".change-review"); }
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
    const exe = vscode.workspace.getConfiguration("changeReview", this.root).get("python", "python");
    const git = vscode.workspace.getConfiguration("changeReview", this.root).get("git", "git");
    const env = {...environment(), PYTHONPATH: this.pythonRoot, PYTHONNOUSERSITE: "1", PYTHONDONTWRITEBYTECODE: "1", CHANGE_REVIEW_GIT: git};
    try {
      return (await execute(exe, ["-P", "-m", "change_review", ...args], {
        cwd: this.root.fsPath, env, timeout: 120000, maxBuffer: 128 * 1024 * 1024,
      })).stdout;
    } catch (error) {
      const failure = error as Error & {stderr?: string; stdout?: string};
      // -P was added in Python 3.11. The equivalent -c entry explicitly
      // removes the working directory from sys.path on Python 3.9/3.10.
      if (!/Unknown option: -P/u.test(failure.stderr ?? "")) throw error;
      return (await execute(exe, ["-c", "import runpy, sys; sys.path.pop(0); runpy.run_module('change_review',run_name='__main__')", ...args],
        {cwd: this.root.fsPath, env, timeout: 120000, maxBuffer: 128 * 1024 * 1024})).stdout;
    }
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

  prepare(base?: string) {
    return this.handoff<{request: string; input: string; schema: string; count: number}>(
      ["prepare", ...(base ? ["--base", base] : [])]);
  }

  importCards(file: vscode.Uri) {
    if (file.scheme !== "file") throw Error("Select a local JSON file.");
    return this.handoff<{count: number; warnings: {message: string}[]}>(
      ["import", file.fsPath]);
  }

  async load(filename?: string) {
    await this.safeDirectory();
    const config = await read<{base_commit: string; presentation?: {label?: string}}>(path.join(this.data, "config.json"));
    if (!config || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(config.base_commit)) throw Error("Run change_review init --base <commit> first.");
    if (this.base !== config.base_commit) {
      this.previous.clear();
      this.current = undefined;
    }
    this.base = config.base_commit;
    this.presentation = config.presentation ?? {};
    if (!filename || !this.current) {
      this.evidence = JSON.parse(await this.cli(["evidence", "--json"])).runs;
    }
    const authored = await read<Authored>(path.join(this.data, "changes.json"));
    if (authored && (authored.schema_version !== 2 || !Array.isArray(authored.changes))) {
      throw Error("changes.json must use schema_version 2.");
    }
    this.authored = authored ?? {schema_version: 2, changes: []};
    const stored = await read<Snapshot>(path.join(this.data, "hunks.json"));
    this.stored = stored?.base_commit === this.base ? stored : undefined;
    this.decisions = await this.readDecisions();
    // --file intentionally leaves hunks.json untouched. A full unsaved
    // snapshot uses the same CLI through the internal --no-write option.
    const args = ["hunks", "--json", ...(filename && this.current ? ["--file", filename] : ["--no-write"])];
    const snapshot = JSON.parse(await this.cli(args)) as Snapshot;
    for (const [id, part] of parts(this.current)) this.previous.set(id, part);
    if (filename && this.current) {
      const paths = new Set([filename, ...snapshot.files.flatMap((f) => [f.path, f.old_path])]);
      snapshot.files = this.current.files.filter((f) => !paths.has(f.path) && !paths.has(f.old_path))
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
      const latest = await this.readDecisions();
      for (const id of Object.keys(updates)) {
        if (JSON.stringify(latest.decisions[id]) !== JSON.stringify(expected.decisions[id])) {
          this.decisions = latest;
          throw Error(id + " was updated by another review window. Review the new decision and retry.");
        }
      }
      const next = {base_commit: this.base, decisions: {...latest.decisions, ...updates}};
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

  async rebind() {
    const authoredFile = path.join(this.data, "changes.json");
    const latest = await read<Authored>(authoredFile);
    if (JSON.stringify(latest) !== JSON.stringify(this.authored)) throw Error("changes.json was updated. Refresh first.");
    const next = structuredClone(this.authored);
    for (const change of next.changes) {
      const alias = (id: string) => this.matches.get(id)?.part.id ?? id;
      change.hunks = change.hunks.map(alias);
      change.walkthrough = change.walkthrough.map((step) => ({...step, hunk: alias(step.hunk)}));
    }
    if (JSON.stringify(next) === JSON.stringify(this.authored)) throw Error("No unambiguous edited hunk can be rebound.");
    // Store the pre-edit locations with any existing approvals so they survive reload.
    const approvals: Record<string, Decision> = {};
    const prior = parts(this.stored);
    for (const change of this.authored.changes) {
      const record = this.decisions.decisions[change.id];
      if (record && !record.approved_hunks?.length) {
        const bound = record.bound_hunks.flatMap(({id}) => prior.get(id) ?? []);
        if (bound.length) approvals[change.id] = {...record, approved_hunks: bound};
      }
    }
    if (Object.keys(approvals).length) await this.persist(approvals, this.decisions);
    if (JSON.stringify(await read<Authored>(authoredFile)) !== JSON.stringify(latest)) throw Error("changes.json changed during rebind.");
    await write(authoredFile, next);
    await this.cli(["hunks", "--json"]);
    await this.load();
  }
}
