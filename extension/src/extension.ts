import * as vscode from "vscode";
import {CaseActions} from "./cases";
import {captureReview, reviewDelta} from "./reviewDelta";
import {createHash, randomBytes} from "node:crypto";
import * as path from "node:path";
import * as fs from "node:fs/promises";
import {Repository, type Change, type Decision, type FeedbackNote, type FeedbackSide, type LiveContext, type Match, type Part,
  defaultFeedbackSide, feedbackLine, feedbackPath, parts} from "./repository";

type State = "pending" | "approved" | "revise" | "rejected" | "hold" | "stale";
type RelatedChange = {id: string; title: string; state: State; reason?: string; when?: string; via?: string};
type HunkDetail = {state: State; note: string; priorDecision?: string; priorHunk?: Part};
type HunkStateSummary = {
  states: Record<string, State>;
  details: Record<string, HunkDetail>;
  counts: Record<State | "total", number>;
  hasOrphanedApproval: boolean;
};
type ReviewStates = {
  states: Record<string, State>;
  directStale: Record<string, boolean>;
  staleCauses: Record<string, string[]>;
  hunkStates: Record<string, HunkStateSummary>;
};
type Request = {type: string; id?: string; hunkId?: string; line?: number; cmd?: string;
  decision?: string; note?: string; kind?: FeedbackNote["kind"]; text?: string; side?: FeedbackSide;
  token?: string; result?: unknown; overrides?: {numeric_impact_unverified: boolean}};
const model = require("../../webview/model.js") as {
  labels: Record<State, string>; actionLabels: Record<"approved" | "revise" | "rejected" | "hold", string>; icons: Record<State, string>; typeLabels: Record<string, string>;
  stepNumber: (n: number) => string;
  hunkLocation: (p: Part) => {start: number; end: number; added: number[]; removedAt: number[]};
  conversation: (c: Change, notes: FeedbackNote[], stale: boolean) => Record<string, number>;
  hunksOverlap: (a: FeedbackNote["anchor"], b: Part) => boolean;
  hunkStates: (c: Change, h: Part[], d?: Decision) => HunkStateSummary;
  isStale: (c: Change, h: Part[], d?: Decision) => boolean;
  approvalContract: (change: Change, ordered: Change[]) => Decision["approval_contract"];
  dependencyHunksSnapshot: (c: Change, ordered: Change[], hunksFor: (item: Change) => Part[]) => Record<string, {id: string; content_sha256: string}[]>;
  computeReviewStates: (ordered: Change[], hunksFor: (item: Change) => Part[], decisions: Record<string, Decision>) => ReviewStates;
  makeDecision: (r: Request, c: Change, h: Part[], options: {stale: boolean; previous?: Decision | null; dependencyHunks?: Record<string, {id: string; content_sha256: string}[]> | null}) => Decision;
  makeHunkDecision: (r: Request, c: Change, h: Part[], previous?: Decision | null, options?: {dependencyHunks?: Record<string, {id: string; content_sha256: string}[]> | null}) => Decision;
  validWebviewMessage: (r: unknown) => r is Request;
  numericGate: (c: Change) => boolean;
  approvalRelations: (change: Change, ordered: Change[], state: (id: string) => State) =>
    {requires: RelatedChange[]; requiredBy: RelatedChange[]; conflicts: RelatedChange[]};
  readingRelations: (change: Change, ordered: Change[], state: (id: string) => State) =>
    {related: RelatedChange[]; relatedBy: RelatedChange[]};
  reviewGroup: (change: Change, ordered: Change[]) => {name?: string; members: Change[]};
  invariantEvidence: (c: Change) => unknown;
};
type DiffPoint = {line: number; sourceLine?: number};
type DiffTargets = {anchors: DiffPoint[]; edits: DiffPoint[]};
type SourceMatch = Match & {landmarks: number[]; before: DiffTargets; after: DiffTargets};
const {diffTargets} = require("../../webview/review-data.js") as {
  diffTargets: (part: Part, anchors: number[], original: boolean) => DiffTargets;
};
const {labels, icons} = model;
const mapLogic = require("../../webview/map.js") as {
  reviewOrder: (c: Change[]) => Change[];
  quickQueue: (c: Change[], state: (id: string) => State, evidence: typeof model.invariantEvidence) => Change[];
};
const commands = "changeReview.";
const panelType = "changeReview.card";
const baseScheme = "change-review-base";
const sourceColumn = vscode.ViewColumn.One;
const cardColumn = vscode.ViewColumn.Two;
const mapActions = new Set(["ready", "toggleSync", "prepare", "import", "importFeedback", "exportFeedback", "exportHandoff", "copyHandoff", "stageHandoff", "copyAiPrompt", "copyEditPrompt", "map", "pin", "next", "previous", "nextPending", "approveQueue"]);
const states = ["pending", "approved", "revise", "hold", "rejected", "stale"] as const;
const markerColor = (state: State) => new vscode.ThemeColor("changeReview." + state + ".overview");
const themeIcons: Record<State, string> = {
  pending: "circle-outline", approved: "pass", revise: "warning", rejected: "error", hold: "debug-pause", stale: "refresh",
};

class Trees<T extends vscode.TreeItem> implements vscode.TreeDataProvider<T> {
  readonly changes = new vscode.EventEmitter<T | undefined>();
  readonly onDidChangeTreeData = this.changes.event;
  readonly parents = new Map<T, T>();
  constructor(private readonly roots: () => T[], private readonly children: (x: T) => T[] = () => []) {}
  getTreeItem(item: T) { return item; }
  getChildren(item?: T) {
    const list = item ? this.children(item) : this.roots();
    if (item) for (const child of list) this.parents.set(child, item);
    return list;
  }
  getParent(item: T) { return this.parents.get(item); }
  refresh() { this.parents.clear(); this.changes.fire(undefined); }
}
class Item extends vscode.TreeItem {
  items: Item[] = [];
}

class Review {
  private repo?: Repository;
  private quickDiff?: vscode.SourceControl;
  private panel?: vscode.WebviewPanel;
  private ready = false;
  private inspections = new Map<string, (result: unknown) => void>();
  private active?: string;
  private pinned = false;
  private map = false;
  private group?: "file" | "state" | "type" | "story" | "review";
  private order: Change[] = [];
  private byPath = new Map<string, SourceMatch[]>();
  private additionalByPath = new Map<string, Part[]>();
  private roots: Item[] = [];
  private dirtyBadgePaths = new Set<string>();
  private selected?: string;
  private sourceHunk?: string;
  private sourceLine?: number;
  private suppressed = false;
  private cursor?: NodeJS.Timeout;
  private scroll?: NodeJS.Timeout;
  private ignoreDiffScrollUntil = 0;
  private reload?: NodeJS.Timeout;
  private sourceReload?: NodeJS.Timeout;
  private pendingSourceFiles = new Set<string>();
  private readonly replyTimers = new Map<string, NodeJS.Timeout>();
  private scanQueued = false;
  private liveContextTimer?: NodeJS.Timeout;
  private lastAutoImportHashes = new Map<string, string>();
  private reviewStates: ReviewStates = {states: {}, directStale: {}, staleCauses: {}, hunkStates: {}};
  private work = Promise.resolve();
  private readonly output = vscode.window.createOutputChannel("PatchHutch");
  private readonly lenses = new vscode.EventEmitter<void>();
  private readonly badges = new vscode.EventEmitter<vscode.Uri[]>();
  private readonly changeTree = new Trees<Item>(() => this.roots, (item) => item.items);
  private readonly summary = new Trees(() => this.summaryItems());
  private readonly view: vscode.TreeView<Item>;
  private readonly bar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 70);
  private readonly colors = Object.fromEntries(states.map((state) => [
    state, vscode.window.createTextEditorDecorationType({
      isWholeLine: true, backgroundColor: new vscode.ThemeColor("changeReview." + state + ".lineBackground"),
      overviewRulerColor: markerColor(state), overviewRulerLane: vscode.OverviewRulerLane.Right,
      ...this.gutterMarker("addition"),
    }),
  ])) as Record<State, vscode.TextEditorDecorationType>;
  private readonly deletion = vscode.window.createTextEditorDecorationType({
    ...this.gutterMarker("deletion"),
    overviewRulerColor: new vscode.ThemeColor("editorGutter.deletedBackground"), overviewRulerLane: vscode.OverviewRulerLane.Left,
  });
  private readonly flash = vscode.window.createTextEditorDecorationType({
    isWholeLine: true, border: "1px solid", borderColor: new vscode.ThemeColor("focusBorder"),
  });
  private readonly signal = new vscode.EventEmitter<void>();
  readonly onChange = this.signal.event;

  private readonly caseActions: CaseActions;

  constructor(private readonly context: vscode.ExtensionContext) {
    this.caseActions = new CaseActions(context);
    const sub = context.subscriptions;
    this.view = vscode.window.createTreeView("changeReview.changes", {treeDataProvider: this.changeTree});
    this.bar.command = "changeReview.changes.focus";
    sub.push(this.view, vscode.window.createTreeView("changeReview.summary", {treeDataProvider: this.summary}),
      vscode.window.createTreeView("changeReview.explorer", {treeDataProvider: this.changeTree, showCollapseAll: true}),
      this.bar, this.output, this.lenses, this.badges, this.changeTree.changes, this.summary.changes, this.signal,
      this.flash, this.deletion, ...Object.values(this.colors));
    const register = (name: string, operation: (...args: any[]) => unknown) =>
      sub.push(vscode.commands.registerCommand(commands + name, (...args: any[]) => this.queue(() => operation(...args))));
    register("open", () => this.open());
    register("prepare", (base?: string) => this.prepareReview(base));
    register("import", (file?: vscode.Uri) => this.importReview(file));
    register("importFeedback", (file?: vscode.Uri) => this.importReview(file, true));
    register("exportHandoff", () => this.developmentHandoff(false));
    register("copyHandoff", () => this.developmentHandoff(true));
    register("stageHandoff", () => this.stageHandoff());
    register("exportFeedback", () => this.exportFeedback());
    register("copyAiPrompt", () => this.copyAiPrompt(false));
    register("copyEditPrompt", () => this.copyAiPrompt(true));
    register("noteLine", () => this.noteAtCursor());
    register("explainSelection", () => this.noteAtCursor("question"));
    register("reviseSelection", () => this.noteAtCursor("revision"));
    register("understandSelection", () => this.noteAtCursor("understood"));
    register("toggleSync", () => this.configureSync(false));
    register("noteStep", async (id: string, hid: string) => {
      const change = this.change(id);
      const part = change && this.repo?.forChange(change).find(h => h.id === hid);
      if (!change || !part) throw Error("Refresh the code location first.");
      await this.select(id, hid, true);
      await this.promptNote(change, part, this.guideLine(change, part) ?? model.hunkLocation(part).start, defaultFeedbackSide(part));
    });
    sub.push(vscode.workspace.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration("changeReview.autoImportAiReplies")) this.publish();
    }));
    register("map", async () => { await this.ensure(); this.showMap(); });
    register("pin", () => this.togglePin());
    register("compare", (uri?: vscode.Uri) => this.compare(uri));
    register("select", (id: string, part?: string, guide = false) => this.select(id, part, guide));
    register("decision", (id: string, state: State) => this.fromLens(id, state));
    register("decideHunk", (id: string, hunkId: string, state: State) => this.decideHunkFromLens(id, hunkId, state));
    register("refresh", async () => { await this.ensure(); await this.scan(); });
    register("caseCommit", () => this.caseAction(false));
    register("trackEdits", () => this.caseAction(true));
    register("caseRegroup", () => this.regroupCase());
    register("caseSeries", () => this.publishSeries());
    register("rebind", async () => {
      const repo = await this.ensure();
      const choice = await vscode.window.showWarningMessage(
        "Update hunk IDs in changes.json for unambiguous edits? Review the explanation before reapproval.", {modal: true}, "Rebind");
      if (choice === "Rebind") {
        await repo.rebind();
        this.update();
        this.publish();
      }
    });
    register("exportUnclassified", async () => {
      const repo = await this.ensure();
      await vscode.window.showTextDocument(await repo.exportUnclassified(), {preview: false});
    });
    for (const [name, direction, pending] of [["next", 1, false], ["previous", -1, false], ["nextPending", 1, true]] as const) {
      register(name, async () => { await this.ensure(); await this.navigate(direction, pending); });
    }
    for (const [name, group] of [["groupFile", "file"], ["groupStory", "story"], ["groupReview", "review"], ["groupState", "state"], ["groupType", "type"]] as const) {
      register(name, () => { this.group = group; this.update(); });
    }
    sub.push(vscode.window.registerWebviewPanelSerializer(panelType, {
      deserializeWebviewPanel: async (panel, state: unknown) => {
        const data = state as {id?: string; mode?: string} | undefined;
        await this.queue(async () => {
          if (this.panel && this.panel !== panel) { panel.dispose(); return; }
          this.install(panel);
          await this.ensure();
          const saved = data?.id ?? this.context.workspaceState.get<string>("activeChange");
          this.active = this.repo?.authored.changes.find(({id}) => id === saved)?.id;
          this.map = data?.mode === "map";
          this.publish();
        });
      },
    }));
    sub.push(vscode.workspace.registerTextDocumentContentProvider(baseScheme, {
      provideTextDocumentContent: (uri) => this.readBase(uri),
    }));
    sub.push(vscode.languages.registerCodeLensProvider({scheme: "file"}, {
      onDidChangeCodeLenses: this.lenses.event, provideCodeLenses: (document) => this.codeLenses(document),
    }));
    sub.push(vscode.window.registerFileDecorationProvider({
      onDidChangeFileDecorations: this.badges.event, provideFileDecoration: (uri) => this.fileBadge(uri),
    }));
    sub.push(vscode.workspace.onDidSaveTextDocument((document) => {
      const filename = this.repo?.relative(document.uri);
      if (filename) this.scheduleScan(filename);
    }));
    const watcher = vscode.workspace.createFileSystemWatcher("**/.change-review/{config,hunks,changes,decisions}.json");
    const defer = (uri: vscode.Uri) => {
      if (!this.repo || path.dirname(uri.fsPath) !== this.repo.data) return;
      clearTimeout(this.reload);
      this.reload = setTimeout(() => void this.queue(() => this.scan()), 180);
    };
    sub.push(watcher, watcher.onDidChange(defer), watcher.onDidCreate(defer), watcher.onDidDelete(defer));
    const feedback = vscode.workspace.createFileSystemWatcher("**/.change-review/feedback.json");
    const reloadFeedback = (uri: vscode.Uri) => void this.queue(async () => {
      if (this.repo?.data === path.dirname(uri.fsPath)) { await this.repo.reloadFeedback(); this.publish(); }
    });
    sub.push(feedback, feedback.onDidChange(reloadFeedback), feedback.onDidCreate(reloadFeedback), feedback.onDidDelete(reloadFeedback));
    const evidence = vscode.workspace.createFileSystemWatcher("**/.change-review/evidence/**/run.json");
    const refreshEvidence = (uri: vscode.Uri) => {
      if (this.repo && uri.fsPath.startsWith(path.join(this.repo.data, "evidence") + path.sep)) {
        clearTimeout(this.reload);
        this.reload = setTimeout(() => void this.queue(() => this.scan()), 180);
      }
    };
    sub.push(evidence, evidence.onDidCreate(refreshEvidence), evidence.onDidDelete(refreshEvidence), evidence.onDidChange(refreshEvidence));
    const sourceWatcher = vscode.workspace.createFileSystemWatcher("**/*");
    const ignoreSegments = new Set([".git", ".change-review"]);
    const onExternalSourceChange = (uri: vscode.Uri) => {
      if (!this.repo) return;
      const filename = this.repo.relative(uri);
      if (!filename || filename.split("/").some((segment) => ignoreSegments.has(segment))) return;
      this.scheduleScan(filename);
    };
    sub.push(sourceWatcher, sourceWatcher.onDidChange(onExternalSourceChange),
      sourceWatcher.onDidCreate(onExternalSourceChange), sourceWatcher.onDidDelete(onExternalSourceChange));
    const aiReplyWatcher = vscode.workspace.createFileSystemWatcher("**/.change-review/ai/feedback-reply.json");
    const aiNestedReplyWatcher = vscode.workspace.createFileSystemWatcher("**/.change-review/ai/feedback-*/feedback-reply.json");
    const onAiOutput = (uri: vscode.Uri) => {
      if (!this.repo || !uri.fsPath.startsWith(path.join(this.repo.data, "ai") + path.sep)) return;
      this.scheduleReply(uri);
    };
    sub.push(aiReplyWatcher, aiReplyWatcher.onDidCreate(onAiOutput), aiReplyWatcher.onDidChange(onAiOutput),
      aiNestedReplyWatcher, aiNestedReplyWatcher.onDidCreate(onAiOutput), aiNestedReplyWatcher.onDidChange(onAiOutput));
    sub.push(vscode.workspace.onDidRenameFiles(() => void this.queue(() => this.repo && this.scan())),
      vscode.workspace.onDidDeleteFiles(() => void this.queue(() => this.repo && this.scan())),
      vscode.window.onDidChangeVisibleTextEditors(() => this.decorate()),
      vscode.window.tabGroups.onDidChangeTabs(() => this.decorate()),
      vscode.window.onDidChangeActiveColorTheme(() => this.theme()),
      vscode.window.onDidChangeTextEditorSelection((event) => {
        this.onCursor(event.textEditor, event.selections[0]?.active.line);
        this.scheduleLiveContext();
      }),
      vscode.window.onDidChangeTextEditorVisibleRanges(({textEditor}) => this.onDiffScroll(textEditor)));
    sub.push({dispose: () => {
      this.quickDiff?.dispose();
      clearTimeout(this.cursor);
      clearTimeout(this.scroll);
      clearTimeout(this.reload);
      clearTimeout(this.sourceReload);
      for (const timer of this.replyTimers.values()) clearTimeout(timer);
      clearTimeout(this.liveContextTimer);
    }});
    const folders = vscode.workspace.workspaceFolders;
    if (context.extensionMode !== vscode.ExtensionMode.Test && folders?.length === 1 && folders[0].uri.scheme === "file") {
      const prepared = new Repository(folders[0].uri, this.pythonRoot());
      void this.queue(async () => {
        if (!(await prepared.opensOnLaunch())) return;
        if (!this.repo) await this.attach(prepared);
        await this.open();
      });
    }
  }

  private queue<T>(run: () => T | PromiseLike<T>) {
    const next = this.work.then(run);
    this.work = next.then(() => undefined, (error: Error) => {
      this.output.appendLine(error.stack ?? String(error));
      if (this.ready) void this.panel?.webview.postMessage({type: "feedback", text: String(error.message)});
      void vscode.window.showErrorMessage("PatchHutch · " + String(error.message ?? error));
    });
    return this.context.extensionMode === vscode.ExtensionMode.Test ? next : this.work;
  }

  private async chooseRepository() {
    if (this.repo) return this.repo;
    if (!vscode.workspace.isTrusted) throw Error("Open a trusted review checkout.");
    const folders = vscode.workspace.workspaceFolders?.filter((f) => f.uri.scheme === "file") ?? [];
    const editor = vscode.window.activeTextEditor?.document.uri;
    const preferred = editor && vscode.workspace.getWorkspaceFolder(editor);
    const ordered = [...new Set([...(preferred ? [preferred] : []), ...folders])];
    const roots: vscode.Uri[] = [];
    for (const folder of ordered) {
      const probe = new Repository(folder.uri, this.pythonRoot());
      try {
        const raw = await probe.git(["rev-parse", "--show-toplevel"]);
        const gitRoot = raw.toString("utf8").replace(/\r?\n$/u, "");
        const canonical = await fs.realpath(folder.uri.fsPath);
        const depth = path.relative(gitRoot, canonical).split(path.sep).filter(Boolean).length;
        let spelling = folder.uri.fsPath;
        for (let i = 0; i < depth; i++) spelling = path.dirname(spelling);
        const root = vscode.Uri.file(path.relative(gitRoot, await fs.realpath(spelling)) === "" ? spelling : gitRoot);
        if (!roots.some((item) => item.fsPath === root.fsPath)) roots.push(root);
      } catch (error) { this.output.appendLine(folder.uri.fsPath + ": " + String(error)); }
    }
    if (!roots.length) throw Error("Open a local Git checkout to start a review.");
    const root = roots.length === 1 ? roots[0] : await vscode.window.showQuickPick(
      roots.map((uri) => ({label: uri.fsPath, uri})), {placeHolder: "Choose a Git checkout"}).then((item) => item?.uri);
    if (!root) throw Error("No review checkout selected.");
    return new Repository(root, this.pythonRoot());
  }

  private async ensure() {
    return this.repo ?? this.attach(await this.chooseRepository());
  }

  private async attach(repo: Repository) {
    if (!(await repo.initialized())) throw Error("Run PatchHutch: Prepare AI Review to select a baseline.");
    await repo.load();
    this.repo = repo;
    this.quickDiff = vscode.scm.createSourceControl("change-review-base", "PatchHutch BASE", repo.root);
    this.quickDiff.inputBox.visible = false;
    this.quickDiff.quickDiffProvider = {
      provideOriginalResource: (uri) => {
        const file = this.changedFile(uri);
        return file && file.old_mode !== "000000" ? this.baselineUri(file.old_path ?? file.path) : undefined;
      },
    };
    await vscode.commands.executeCommand("setContext", "changeReview.active", true);
    this.update();
    return repo;
  }

  private pythonRoot() { return this.context.asAbsolutePath("dist/python"); }
  private async scan(filename?: string) {
    if (!this.repo) return;
    await this.repo.load(filename);
    this.update();
    this.publish();
  }
  private change(id?: string) { return this.repo?.authored.changes.find((c) => c.id === id); }
  private state = (id: string): State => {
    if (Object.hasOwn(this.reviewStates.states, id)) return this.reviewStates.states[id];
    const c = this.change(id);
    const record = this.repo?.decisions.decisions[id];
    if (!c || !this.repo) return "pending";
    if (model.isStale(c, this.repo.forChange(c), record)) return "stale";
    return record && Object.hasOwn(labels, record.decision) ? record.decision as State : "pending";
  };
  private hunkState(owner: string, hunkId: string): State {
    const cardState = this.state(owner);
    const summary = this.reviewStates.hunkStates[owner];
    if (summary && Object.hasOwn(summary.states, hunkId)) return summary.states[hunkId];
    return cardState;
  }
  private staleCauses(id: string): string[] {
    return this.reviewStates.staleCauses[id] ?? [];
  }
  private counts() {
    const values = {pending: 0, approved: 0, revise: 0, rejected: 0, hold: 0, stale: 0, total: this.order.length};
    for (const c of this.order) values[this.state(c.id)] += 1;
    return values;
  }
  private revisionSteps() {
    return Object.values(this.reviewStates.hunkStates).reduce((n, h) => n + h.counts.revise, 0);
  }
  private summaryItems() {
    const counts = this.counts();
    if (this.repo?.presentation.locale === "ko") {
      const outside = this.repo.collection ? "추가 코드 구간" : "미분류 구간";
      return [`승인 ${counts.approved} / 전체 ${counts.total}`, `수정 요청 ${counts.revise} · 구간 ${this.revisionSteps()}`,
        `반려 ${counts.rejected}`, `보류 ${counts.hold}`, `재승인 필요 ${counts.stale}`, `${outside} ${this.repo.unclassified.length}`]
        .map((name) => new Item(name));
    }
    const outside = this.repo?.collection ? "Additional source hunks" : "Unclassified hunks";
    return [`Approve ${counts.approved} / Total ${counts.total}`, `Request revision ${counts.revise} · Steps ${this.revisionSteps()}`, `Reject ${counts.rejected}`,
      `Hold ${counts.hold}`, `Needs reapproval ${counts.stale}`, `${outside} ${this.repo?.unclassified.length ?? 0}`]
      .map((name) => new Item(name));
  }

  private update() {
    if (!this.repo) return;
    const previousPaths = this.dirtyBadgePaths;
    try { this.order = mapLogic.reviewOrder(this.repo.authored.changes); }
    catch (error) { this.output.appendLine(String(error)); this.order = [...this.repo.authored.changes]; }
    this.reviewStates = model.computeReviewStates(this.order, (item) => this.repo!.forChange(item), this.repo.decisions.decisions);
    this.byPath.clear();
    this.additionalByPath.clear();
    const groups = new Map<string, Item>();
    const group = (name: string, closed = false) => {
      let item = groups.get(name);
      if (!item) { item = new Item(name, closed ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.Expanded); groups.set(name, item); }
      return item;
    };
    const ko = this.repo.presentation.locale === "ko";
    const stateNames = ko ? {pending:"미검토", approved:"승인", rejected:"반려", revise:"수정 요청", hold:"보류", stale:"재검토"} : labels;
    const grouping = this.group ?? (this.repo.collection || this.order.some((item) => item.review_group) ? "review" : "file");
    for (const c of this.order) {
      for (const [index, step] of c.walkthrough.entries()) {
        const found = this.repo.matches.get(step.hunk);
        if (!found) continue;
        const list = this.byPath.get(found.part.path) ?? [];
        const line = this.repo.guideLine(step);
        const landmarks = this.repo.guideLandmarks(step)?.map((landmark) => landmark.line) ?? [];
        const targets = line === undefined ? landmarks : [line, ...landmarks];
        list.push({...found, owner: c.id, ordinal: index + 1, line, landmarks,
          before: diffTargets(found.part, targets, true), after: diffTargets(found.part, targets, false)});
        this.byPath.set(found.part.path, list);
      }
      const state = this.state(c.id);
      const hCounts = this.reviewStates.hunkStates[c.id]?.counts;
      const causes = this.staleCauses(c.id);
      let description = stateNames[state];
      if (state === "stale" && causes.length) description += ` (← ${causes.join(", ")})`;
      else if (hCounts && hCounts.total === hCounts.approved && state === "pending") {
        description = this.repo.presentation.locale === "ko" ? "전체 승인 대기" : "Awaiting card approval";
      }
      else if (hCounts && hCounts.total > 1 && (hCounts.approved > 0 && hCounts.approved < hCounts.total || hCounts.revise > 0)) {
        const partsText = [`${hCounts.approved}/${hCounts.total} ${ko ? "확인" : "ok"}`];
        if (hCounts.revise) partsText.push(`${hCounts.revise} ${ko ? "수정 요청" : "revise"}`);
        if (hCounts.stale) partsText.push(`${hCounts.stale} ${ko ? "재검토" : "stale"}`);
        description = partsText.join(" · ");
      }
      const paths = grouping === "file" ? [...new Set(this.repo.forChange(c).map((p) => p.path))] :
        [grouping === "review" ? c.review_group || c.story : grouping === "story" ? c.story : grouping === "state" ? stateNames[state] : model.typeLabels[c.type]];
      for (const name of paths.length ? paths : ["Missing hunk links"]) {
        const item = new Item(c.id + " " + c.title);
        item.id = grouping + ":" + name + ":" + c.id;
        item.description = description;
        item.iconPath = new vscode.ThemeIcon(themeIcons[state]);
        const part = grouping === "file" ? this.repo.forChange(c).find((p) => p.path === name)?.id : undefined;
        item.command = {title: "Open change", command: commands + "select", arguments: [c.id, part]};
        group(name, (grouping === "story" || grouping === "review") && groups.size > 0).items.push(item);
      }
    }
    for (const part of this.repo.unclassified) {
      const additional = this.additionalByPath.get(part.path) ?? [];
      additional.push(part);
      this.additionalByPath.set(part.path, additional);
      const item = new Item(part.path + " · L" + model.hunkLocation(part).start);
      item.description = part.id;
      item.command = {title: "Reveal unclassified hunk", command: commands + "select", arguments: [undefined, part.id]};
      group(this.repo.collection ? "Additional source hunks" : "Unclassified", true).items.push(item);
    }
    this.roots = [...groups.values()];
    this.changeTree.refresh();
    this.summary.refresh();
    this.lenses.fire();
    this.dirtyBadgePaths = new Set([...this.byPath.keys(), ...this.repo.unclassified.map((p) => p.path)]);
    this.badges.fire([...new Set([...previousPaths, ...this.dirtyBadgePaths])].map((p) => this.repo!.file(p)));
    this.decorate();
    const count = this.counts();
    this.bar.text = ko
      ? `승인 ${count.approved}/${count.total} · 수정 요청 ${count.revise} · 구간 ${this.revisionSteps()} · 보류 ${count.hold} · 재검토 ${count.stale}`
      : `Approved ${count.approved}/${count.total} · Revision ${count.revise} · Steps ${this.revisionSteps()} · Hold ${count.hold} · Review again ${count.stale}`;
    this.bar.show();
    this.signal.fire();
  }

  private fileBadge(uri: vscode.Uri): vscode.FileDecoration | undefined {
    const file = this.repo?.relative(uri);
    if (!file) return;
    const ids = [...new Set(this.byPath.get(file)?.map((h) => h.owner))];
    const states = ids.map(this.state);
    const unclassified = this.repo?.unclassified.some((part) => part.path === file);
    if (!states.length && !unclassified) return;
    const state = states.includes("stale") ? "stale" : states.includes("revise") || states.includes("rejected") ? "revise" :
      !unclassified && states.every((s) => s === "approved") ? "approved" : "pending";
    const badge = state === "revise" ? "!" : icons[state];
    return new vscode.FileDecoration(badge, `${labels[state]} · Changed ${ids.length}${unclassified ? " · includes unclassified hunks" : ""}`,
      markerColor(state));
  }

  private row(document: vscode.TextDocument, number: number) {
    return Math.max(0, Math.min(document.lineCount - 1, number - 1));
  }
  private gutterMarker(kind: "addition" | "deletion"): vscode.DecorationRenderOptions {
    const icon = (theme: string) => vscode.Uri.file(path.resolve(__dirname, "..", "icons", `${kind}-${theme}.png`));
    return {gutterIconPath: icon("dark"), gutterIconSize: "70%", light: {gutterIconPath: icon("light")}};
  }
  private decorate() {
    const nativeDiffs = new Map(vscode.window.tabGroups.all.flatMap((group) => {
      const tab = group.activeTab?.input;
      return tab instanceof vscode.TabInputTextDiff ? [[group.viewColumn, tab.modified.toString()] as const] : [];
    }));
    for (const editor of vscode.window.visibleTextEditors) {
      const uri = editor.document.uri.toString();
      const nativeDiff = editor.viewColumn === undefined
        ? [...nativeDiffs.values()].includes(uri)
        : nativeDiffs.get(editor.viewColumn) === uri;
      const relative = nativeDiff ? undefined : this.repo?.relative(editor.document.uri);
      const matches = relative ? this.byPath.get(relative) ?? [] : [];
      const ranges = new Map<State, vscode.Range[]>();
      const removed = new Set<number>();
      const additional = relative ? this.additionalByPath.get(relative) ?? [] : [];
      const hunks = new Map<string, {part: Part; owner?: string}>(additional.map((part) => [part.id, {part}]));
      for (const {part, owner} of matches) {
        if (!hunks.has(part.id) || owner === this.active) hunks.set(part.id, {part, owner});
      }
      for (const {part, owner} of hunks.values()) {
        const range = model.hunkLocation(part);
        const state = owner ? this.hunkState(owner, part.id) : "pending";
        const items = ranges.get(state) ?? [];
        for (const n of range.added) {
          if (n <= editor.document.lineCount) items.push(editor.document.lineAt(this.row(editor.document, n)).range);
        }
        ranges.set(state, items);
        for (const n of range.removedAt) {
          const row = this.row(editor.document, n);
          removed.add(row);
        }
      }
      for (const state of Object.keys(this.colors) as State[]) editor.setDecorations(this.colors[state], ranges.get(state) ?? []);
      editor.setDecorations(this.deletion, [...removed].map((row) => new vscode.Range(row, 0, row, 0)));
    }
  }

  private codeLenses(document: vscode.TextDocument) {
    const relative = this.repo?.relative(document.uri);
    if (!relative) return [];
    const ko = this.repo?.presentation.locale === "ko";
    return (this.byPath.get(relative) ?? []).flatMap(({part, owner, ordinal, line}) => {
      const state = this.hunkState(owner, part.id);
      const c = this.change(owner)!;
      const row = this.row(document, line ?? model.hunkLocation(part).start);
      const range = new vscode.Range(row, 0, row, 0);
      const link = (title: string, command: string, args: unknown[]) =>
        new vscode.CodeLens(range, {title, command: commands + command, arguments: args});
      const step = model.stepNumber(ordinal) + " " + owner + " · " + ordinal + "/" + c.hunks.length;
      const ok = state === "approved";
      const action = ok ? (ko ? "✓ 확인됨" : "✓ Confirmed") :
        state === "revise" ? (ko ? "! 수정 요청" : "! Revision") :
        state === "stale" ? (ko ? "↻ 재확인" : "↻ Review") : (ko ? "✓ 확인" : "✓ Confirm");
      return [
        link(step, "select", [owner, part.id, true]),
        state === "revise" ? link(action, "select", [owner, part.id, true]) :
          link(action, "decideHunk", [owner, part.id, ok ? "pending" : "approved"]),
        link(ko ? "메모" : "Note", "noteStep", [owner, part.id]),
        link(ko ? "카드" : "Card", "select", [owner, part.id, true]),
      ];
    });
  }

  private changedFile(uri: vscode.Uri) {
    const relative = this.repo?.relative(uri);
    return this.repo?.current?.files.find((f) => f.path === relative || f.old_path === relative);
  }
  private baselineUri(name: string) {
    return this.repo!.file(name).with({scheme: baseScheme, query: this.repo!.base});
  }
  private async readBase(uri: vscode.Uri) {
    const repo = await this.ensure();
    if (uri.query === "empty") return "";
    if (uri.query !== repo.base) throw Error("BASE comparison is no longer current.");
    const name = repo.relative(uri.with({scheme: "file", query: ""}));
    if (!name) throw Error("Invalid BASE document path.");
    if (name.includes("\0")) throw Error("Invalid BASE document path.");
    try { return (await repo.git(["cat-file", "blob", repo.base + ":" + name])).toString("utf8"); }
    catch (error) { this.output.appendLine(String(error)); return ""; }
  }
  private async compare(uri?: vscode.Uri, line?: number, preserveFocus = false, side?: FeedbackSide) {
    const repo = await this.ensure();
    uri ??= vscode.window.activeTextEditor?.document.uri;
    if (!uri) return;
    const relative = repo.relative(uri);
    if (!relative) return;
    const f = repo.current?.files.find((file) => file.path === relative) ?? this.changedFile(uri);
    const originalSide = (side ?? (f?.new_mode === "000000" ? "old" : "new")) === "old";
    const left = f?.old_mode === "000000" ? uri.with({scheme: baseScheme, query: "empty"}) : this.baselineUri(f?.old_path ?? relative);
    const right = f?.new_mode === "000000" ? uri.with({scheme: baseScheme, query: "empty"}) : uri;
    const position = new vscode.Position(originalSide ? 0 : Math.max(0, (line ?? 1) - 1), 0);
    const title = this.repo?.presentation.locale === "ko" ? " (변경 전 ↔ 현재)" : " (Before ↔ Current)";
    clearTimeout(this.scroll);
    this.suppressed = true;
    try {
      await vscode.commands.executeCommand("vscode.diff", left, right, path.basename(relative) + title,
        {viewColumn: sourceColumn, preview: true, preserveFocus, selection: new vscode.Range(position, position)});
      if (originalSide && line !== undefined) {
        const original = vscode.window.visibleTextEditors.find((editor) =>
          editor.document.uri.toString() === left.toString() && (editor.viewColumn === sourceColumn || editor.viewColumn === undefined));
        if (original) {
          const row = this.row(original.document, line);
          original.selection = new vscode.Selection(row, 0, row, 0);
          original.revealRange(original.document.lineAt(row).range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
        }
      }
    } finally {
      this.suppressed = false;
      this.ignoreDiffScrollUntil = Date.now() + 250;
    }
    this.decorate();
  }

  private onCursor(editor: vscode.TextEditor, line?: number) {
    clearTimeout(this.cursor);
    if (this.suppressed || this.pinned || !this.panel || this.map || line === undefined) return;
    const diff = this.diffReviewPath(editor);
    const name = diff?.path ?? this.repo?.relative(editor.document.uri);
    if (!name) return;
    clearTimeout(this.scroll);
    this.cursor = setTimeout(() => {
      if (this.pinned || this.map || this.suppressed || editor.selection.active.line !== line) return;
      const list = this.byPath.get(name) ?? [];
      const row = line + 1;
      if (diff?.original) {
        const hit = list.find(m => m.before.anchors.some(a => a.line === row))
          ?? list.find(m => m.part.lines.some(entry => entry.old_no === row));
        if (hit) {
          this.sourceHunk = hit.part.id;
          this.sourceLine = hit.before.anchors.find(a => a.line === row)?.sourceLine
            ?? hit.part.lines.find(entry => entry.old_no === row)?.new_no ?? hit.line;
          this.setActive(hit.owner);
        }
        return;
      }
      const match = list.find(({landmarks}) => landmarks.includes(row))
        ?? list.find(({line: anchor}) => anchor !== undefined && row === anchor)
        ?? list.find(({part}) => {
          const loc = model.hunkLocation(part);
          const lower = Math.min(loc.start, part.new_start || loc.start);
          const upper = Math.max(loc.end, part.new_start + Math.max(1, part.new_lines) - 1);
          return row >= lower && row <= upper;
        });
      if (match && (match.owner !== this.active || match.part.id !== this.sourceHunk || row !== this.sourceLine)) {
        this.sourceHunk = match.part.id;
        this.sourceLine = row;
        this.setActive(match.owner);
      }
    }, 150);
  }

  private diffReviewPath(editor: vscode.TextEditor) {
    const uri = editor.document.uri.toString();
    for (const group of vscode.window.tabGroups.all) {
      if (editor.viewColumn !== undefined && editor.viewColumn !== group.viewColumn) continue;
      const input = group.activeTab?.input;
      if (!(input instanceof vscode.TabInputTextDiff) || input.original.scheme !== baseScheme) continue;
      const modifiedPath = this.repo?.relative(input.modified);
      if (modifiedPath && input.modified.toString() === uri) return {path: modifiedPath, original: false, input, column: group.viewColumn};
      if (input.original.query === "empty" || input.original.toString() !== uri) continue;
      if (modifiedPath) return {path: modifiedPath, original: true, input, column: group.viewColumn};
      // The deleted file is only represented on the BASE side.
      if (input.modified.scheme === baseScheme && input.modified.query === "empty") {
        const formerPath = input.original.with({scheme: "file", query: ""});
        return {path: this.changedFile(formerPath)?.path, original: true, input, column: group.viewColumn};
      }
    }
  }

  private visibleDiffPoint(editor: vscode.TextEditor, points: DiffPoint[]) {
    const ranges = editor.visibleRanges;
    if (!ranges.length) return;
    const center = (ranges[0].start.line + ranges[ranges.length - 1].end.line) / 2;
    let closest: {point: DiffPoint; distance: number} | undefined;
    for (const point of points) {
      const row = this.row(editor.document, point.line);
      if (!ranges.some((range) => row >= range.start.line && row <= range.end.line)) continue;
      const distance = Math.abs(row - center);
      if (!closest || distance < closest.distance ||
          (distance === closest.distance && point.sourceLine === this.sourceLine)) {
        closest = {point, distance};
      }
    }
    return closest;
  }

  private onDiffScroll(editor: vscode.TextEditor) {
    if (!this.canFollowDiff() || !this.diffReviewPath(editor)?.path) return;
    clearTimeout(this.scroll);
    this.scroll = setTimeout(() => {
      if (!this.canFollowDiff() || !vscode.window.visibleTextEditors.includes(editor)) return;
      const file = this.diffReviewPath(editor);
      if (!file?.path) return;
      let nearest: {match: SourceMatch; point: DiffPoint; distance: number} | undefined;
      for (const match of this.byPath.get(file.path) ?? []) {
        const targets = file.original ? match.before : match.after;
        const candidate = this.visibleDiffPoint(editor, targets.anchors) ?? this.visibleDiffPoint(editor, targets.edits);
        if (!candidate) continue;
        if (!nearest || candidate.distance < nearest.distance ||
            (candidate.distance === nearest.distance && nearest.match.owner !== this.active && match.owner === this.active)) {
          nearest = {match, ...candidate};
        }
      }
      if (!nearest) return;
      const {match, point} = nearest;
      let sourceLine = point.sourceLine;
      if (file.original && match.before.anchors.filter((anchor) => anchor.line === point.line).length > 1) {
        // Several inserted landmarks can map to one BASE spacer boundary.
        // The working side can distinguish which of them is actually visible.
        const modified = vscode.window.visibleTextEditors.find((item) => {
          if (item.document.uri.toString() !== file.input.modified.toString()) return false;
          const side = this.diffReviewPath(item);
          return side?.column === file.column && !side.original;
        });
        if (modified) sourceLine = this.visibleDiffPoint(modified, match.after.anchors)?.point.sourceLine ?? sourceLine;
      }
      const sameHunk = match.owner === this.active && match.part.id === this.sourceHunk;
      sourceLine ??= sameHunk ? this.sourceLine : match.line;
      if (!sameHunk || sourceLine !== this.sourceLine) {
        this.sourceHunk = match.part.id;
        this.sourceLine = sourceLine;
        this.setActive(match.owner);
      }
    }, 150);
  }

  private canFollowDiff() {
    return this.panel && !this.map && !this.pinned && !this.suppressed && Date.now() >= this.ignoreDiffScrollUntil;
  }

  private showsDiff() {
    const setting = vscode.workspace.getConfiguration("changeReview", this.repo?.root).get<string>("defaultSourceView");
    return this.context.workspaceState.get("showDiff", setting === "diff");
  }

  private async showHunk(part: Part, line?: number, diff = this.showsDiff(), side = defaultFeedbackSide(part)) {
    const deleted = part.new_mode === "000000";
    const firstDeleted = deleted ? part.lines.find((item) => item.t === "-")?.old_no ?? part.old_start : undefined;
    line ??= firstDeleted ?? model.hunkLocation(part).start;
    const repo = this.repo;
    if (!repo) return;
    clearTimeout(this.cursor);
    clearTimeout(this.scroll);
    this.sourceHunk = part.id;
    this.sourceLine = side === defaultFeedbackSide(part) ? line : undefined;
    const preserveFocus = this.panel?.active === true;
    if (diff) return this.compare(repo.file(part.path), line, preserveFocus, side);
    const file = feedbackPath(part, side);
    const uri = side === "old" ? this.baselineUri(file) : repo.file(file);
    const document = await vscode.workspace.openTextDocument(uri);
    this.suppressed = true;
    try {
      const editor = await vscode.window.showTextDocument(document, {viewColumn: sourceColumn, preview: true, preserveFocus});
      const row = this.row(document, side === "old" && !feedbackLine(part, line, side) ? firstDeleted ?? part.old_start : line);
      const position = new vscode.Position(row, 0);
      editor.selection = new vscode.Selection(position, position);
      editor.revealRange(new vscode.Range(position, position), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
      editor.setDecorations(this.flash, [document.lineAt(row).range]);
      setTimeout(() => editor.setDecorations(this.flash, []), 850);
    } finally { this.suppressed = false; }
  }

  private async select(id?: string, hunk?: string, guide = false) {
    const repo = await this.ensure();
    const change = this.change(id);
    if (!change) {
      const part = hunk && parts(repo.current).get(hunk);
      if (part) await this.showHunk(part);
      return;
    }
    const part = repo.forChange(change).find((p) => p.id === hunk) ?? repo.forChange(change)[0];
    if (part) await this.showHunk(part, this.guideLine(change, part));
    this.ensurePanel();
    this.setActive(change.id, guide ? part?.id : undefined);
  }

  private guideLine(change: Change, part: Part) {
    const step = change.walkthrough.find((item) => this.repo?.matches.get(item.hunk)?.part.id === part.id);
    return step && this.repo?.guideLine(step);
  }
  private async navigate(direction: number, pending: boolean) {
    const order = this.order;
    const start = order.findIndex((c) => c.id === this.active);
    for (let offset = 1; offset <= order.length; offset += 1) {
      const index = ((start < 0 && direction < 0 ? 0 : start) + offset * direction + 2 * order.length) % order.length;
      if (!pending || this.state(order[index].id) === "pending") return this.select(order[index].id);
    }
    void vscode.window.showInformationMessage("No matching changes to open.");
  }

  private baselineSelected() {
    const editor = vscode.window.activeTextEditor;
    const relative = editor && this.repo?.relative(editor.document.uri);
    return relative ? this.byPath.get(relative)?.[0]?.owner : undefined;
  }
  private async prepareReview(explicitBase?: string, selected?: Repository) {
    const repo = selected ?? await this.chooseRepository();
    let base = explicitBase;
    if (base === undefined && !(await repo.initialized())) {
      base = await vscode.window.showInputBox({title: "Choose the baseline before the AI edits",
        value: "HEAD", prompt: "Use HEAD for uncommitted edits. For committed edits, enter the earlier commit or branch.",
        validateInput: (value) => value.trim() ? undefined : "Enter a commit, tag, or branch."});
      if (base === undefined) return;
      base = base.trim();
    }
    const result = await repo.prepare(base);
    if (!this.repo) await this.attach(repo);
    else await this.scan();
    await vscode.window.showTextDocument(vscode.Uri.file(result.request), {preview: false});
    if (this.context.extensionMode !== vscode.ExtensionMode.Test) {
      void Promise.resolve(vscode.window.showInformationMessage(
        result.count + " hunk(s) prepared. Give REQUEST.md, review-input.json, changes.schema.json, and SKILL.md to your AI.",
        "Copy Request", "Show Files",
      )).then(async (action) => {
        if (action === "Copy Request") await vscode.env.clipboard.writeText(await fs.readFile(result.request, "utf8"));
        if (action === "Show Files") await vscode.commands.executeCommand("revealFileInOS", vscode.Uri.file(result.request));
      }).catch((error) => this.output.appendLine(String(error)));
    }
    return result;
  }

  private async importReview(file?: vscode.Uri, feedback = false, silentAuto = false) {
    const repo = await this.ensure();
    const from = file ?? (await vscode.window.showOpenDialog({
      title: feedback ? "Import AI feedback reply" : "Import the AI response", openLabel: "Validate and import",
      defaultUri: vscode.Uri.file(path.join(repo.data, "ai")), filters: {JSON: ["json"]},
      canSelectMany: false, canSelectFolders: false,
    }))?.[0];
    if (!from) return;
    let transitions = false;
    if (feedback && !silentAuto) {
      if (!(await fs.lstat(from.fsPath)).isFile()) throw Error("Choose a regular feedback file.");
      const draft = JSON.parse(await fs.readFile(from.fsPath, "utf8"));
      if (draft.transitions && Object.keys(draft.transitions).length) {
        const summary = Object.entries(draft.transitions).map(([id, targets]) =>
          id + " → " + (Array.isArray(targets) && targets.length ? targets.join(", ") : "∅")).join("\n");
        const ko = repo.presentation.locale === "ko";
        const accept = ko ? "이력 보관 후 반영" : "Archive and apply";
        if (await vscode.window.showWarningMessage(ko ? "카드 구성을 변경합니다." : "Change review card membership?",
          {modal: true, detail: summary}, accept) !== accept) return;
        transitions = true;
      }
    }
    const result = await repo.importCards(from, feedback, silentAuto, transitions);
    await this.scan();
    this.ensurePanel();
    if (!silentAuto && (!feedback || !this.active)) this.showMap();
    if (this.context.extensionMode !== vscode.ExtensionMode.Test) {
      const ko = repo.presentation.locale === "ko";
      const staleCount = this.counts().stale;
      const message = silentAuto
        ? (ko ? `AI 변경·답변을 자동 반영했습니다 (${result.count}장${staleCount ? ` · 재검토 ${staleCount}건` : ""}).`
          : `Auto-synced AI update (${result.count} card(s)${staleCount ? ` · ${staleCount} stale` : ""}).`)
        : "Imported " + result.count + " review card(s). Select a change in the review map.";
      void vscode.window.showInformationMessage(message);
    }
    for (const warning of result.warnings) this.output.appendLine(warning.message);
    return result;
  }

  private scheduleScan(filename: string) {
    this.pendingSourceFiles.add(filename);
    if (this.scanQueued || this.sourceReload) return;
    this.sourceReload = setTimeout(() => {
      this.sourceReload = undefined;
      this.scanQueued = true;
      void this.queue(async () => {
        try {
          const pending = [...this.pendingSourceFiles];
          this.pendingSourceFiles.clear();
          const files = await this.repo?.reviewableFiles(pending);
          if (files?.length) await this.scan(files.length === 1 ? files[0] : undefined);
        } finally {
          this.scanQueued = false;
          const next = this.pendingSourceFiles.values().next().value;
          if (next) this.scheduleScan(next);
        }
      });
    }, 380);
  }

  private scheduleReply(uri: vscode.Uri, attempt = 0) {
    const file = uri.fsPath;
    clearTimeout(this.replyTimers.get(file));
    this.replyTimers.set(file, setTimeout(() => {
      this.replyTimers.delete(file);
      void this.queue(() => this.autoImportAiOutput(uri, attempt));
    }, 260 * (attempt + 1)));
  }

  private async autoImportAiOutput(uri: vscode.Uri, attempt: number) {
    const repo = this.repo;
    if (!repo) return;
    if (!vscode.workspace.getConfiguration("changeReview", repo.root).get("autoImportAiReplies", false)) return;
    const file = uri.fsPath;
    try {
      if (!(await fs.lstat(file)).isFile()) throw Error("Expected a regular reply file");
      const raw = await fs.readFile(file);
      const hash = createHash("sha256").update(raw).digest("hex");
      if (this.lastAutoImportHashes.get(file) === hash) return;
      JSON.parse(raw.toString("utf8"));
      await this.importReview(uri, true, true);
      this.lastAutoImportHashes.set(file, hash);
    } catch (error) {
      const message = String((error as Error).message ?? error);
      if (attempt < 3 && (error instanceof SyntaxError || /writing |ENOENT|EBUSY|EAGAIN|EPERM/u.test(message))) {
        if (!this.replyTimers.has(file)) this.scheduleReply(uri, attempt + 1);
        return;
      }
      this.output.appendLine("AI reply " + file + " · " + message);
      void vscode.window.showWarningMessage("PatchHutch · " + path.basename(path.dirname(file)) + " · " + message);
    }
  }

  private buildLiveContext(includeSelection = false): LiveContext | undefined {
    const repo = this.repo;
    if (!repo || !repo.base) return;
    const editor = vscode.window.activeTextEditor;
    let activeFile: string | null = null;
    let activeSide: FeedbackSide = "new";
    let activeLine: number | null = this.sourceLine ?? null;
    let selection: LiveContext["selection"] = null;
    if (editor) {
      const uri = editor.document.uri;
      if (uri.scheme === baseScheme && uri.query === repo.base) {
        activeSide = "old";
        activeFile = repo.relative(uri.with({scheme: "file", query: ""})) ?? null;
      } else {
        activeFile = repo.relative(uri) ?? null;
      }
      if (activeFile) {
        const sel = editor.selection;
        activeLine = sel.active.line + 1;
        if (includeSelection && !editor.document.isDirty && !sel.isEmpty) {
          const text = editor.document.getText(sel).slice(0, 4000);
          selection = {start_line: sel.start.line + 1, end_line: sel.end.line + 1, selected_text: text};
        }
      }
    }
    const activeChange = this.change(this.active);
    const focused = activeChange && repo.forChange(activeChange).find(part => part.id === this.sourceHunk);
    const inScope = focused && feedbackPath(focused, activeSide) === activeFile && activeLine !== null
      && feedbackLine(focused, activeLine, activeSide);
    if (!inScope) {
      activeFile = null;
      activeLine = null;
      selection = null;
    } else if (selection && (!feedbackLine(focused, selection.start_line, activeSide)
        || !feedbackLine(focused, selection.end_line, activeSide))) selection = null;
    const activeHunkSummary = activeChange ? this.reviewStates.hunkStates[activeChange.id] : undefined;
    const activeCardHunks = activeChange ? activeChange.walkthrough.map((step, index) => {
      const part = repo.matches.get(step.hunk)?.part;
      const hid = part?.id ?? step.hunk;
      const detail = activeHunkSummary?.details[step.hunk] ?? activeHunkSummary?.details[hid];
      return {
        step: index + 1,
        hunk_id: hid,
        path: part?.path ?? null,
        line: repo.guideLine(step) ?? (part ? model.hunkLocation(part).start : null),
        state: detail?.state ?? this.state(activeChange.id),
        note: detail?.note ?? "",
        role: step.role,
      };
    }) : [];
    const openNotes = repo.notes
      .filter((note) => note.change_id === activeChange?.id && note.kind !== "understood" && !note.resolved_at)
      .sort((a, b) => Number(b.change_id === this.active) - Number(a.change_id === this.active))
      .map((note) => {
        const card = this.change(note.change_id);
        const part = card ? repo.forChange(card).find((item) => item.id === note.hunk_id) : undefined;
        const loc = repo.feedbackLocation(note, part);
        return {
          id: note.id, change_id: note.change_id, hunk_id: note.hunk_id,
          path: note.path, side: loc.side, current_line: loc.currentLine, outdated: loc.outdated,
          kind: note.kind, text: note.text,
        };
      });
    const staleCards = this.order
      .filter((item) => this.state(item.id) === "stale")
      .map((item) => ({
        id: item.id,
        direct_stale: this.reviewStates.directStale[item.id] ?? false,
        stale_causes: this.staleCauses(item.id),
      }));
    const reviseCards = this.order
      .map((item) => {
        const rec = repo.decisions.decisions[item.id];
        const hStates = this.reviewStates.hunkStates[item.id]?.states ?? {};
        const reviseHunks = Object.entries(hStates).filter(([, value]) => value === "revise").map(([hid]) => hid);
        if (rec?.decision === "revise" || reviseHunks.length) {
          return {id: item.id, note: rec?.note ?? "", revise_hunks: reviseHunks};
        }
        return null;
      })
      .filter((item): item is {id: string; note: string; revise_hunks: string[]} => item !== null);
    return {
      schema_version: 1,
      updated_at: new Date().toISOString(),
      base_commit: repo.base,
      active_change_id: this.active ?? null,
      active_hunk_id: this.sourceHunk ?? null,
      active_file: activeFile,
      active_side: activeSide,
      active_line: activeLine,
      selection,
      active_card_hunks: activeCardHunks,
      open_notes: openNotes,
      stale_cards: staleCards,
      revise_cards: reviseCards,
    };
  }

  private scheduleLiveContext() {
    if (!this.repo) return;
    clearTimeout(this.liveContextTimer);
    this.liveContextTimer = setTimeout(() => {
      if (this.repo) void this.queue(async () => {
        const latest = this.buildLiveContext();
        if (latest) await this.repo?.writeLiveContext(latest);
      });
    }, 200);
  }

  private automatic() {
    return vscode.workspace.getConfiguration("changeReview", this.repo?.root).get("autoImportAiReplies", false);
  }

  private async configureSync(first: boolean) {
    const cfg = vscode.workspace.getConfiguration("changeReview", this.repo?.root);
    if (first && (this.context.extensionMode === vscode.ExtensionMode.Test ||
        cfg.inspect<boolean>("autoImportAiReplies")?.globalValue !== undefined || this.context.globalState.get("syncAsked"))) return;
    const ko = this.repo?.presentation.locale === "ko";
    const yes = ko ? "자동 반영" : "Automatic";
    const no = ko ? "수동 가져오기" : "Manual";
    const choice = await vscode.window.showInformationMessage(
      ko ? "검증을 통과한 AI 답변을 자동으로 가져올까요?" : "Automatically import validated AI replies?",
      {modal: true, detail: ko ? "이 기기의 모든 검토에 적용됩니다. 외부 전송과 자동 승인은 없습니다."
        : "Applies across reviews on this machine. No external sending or automatic approval."}, yes, no);
    if (choice) await cfg.update("autoImportAiReplies", choice === yes, vscode.ConfigurationTarget.Global);
    await this.context.globalState.update("syncAsked", true);
    this.publish();
  }

  private async markRequested(repo: Repository, data: string) {
    const packet = JSON.parse(await fs.readFile(data, "utf8"));
    if (packet.open_note_ids?.length) {
      await repo.saveFeedback({requestId: packet.request_id, noteIds: packet.open_note_ids});
      this.publish();
    }
  }

  private async developmentHandoff(copy: boolean, terminal?: vscode.Terminal) {
    const repo = await this.ensure();
    const ko = repo.presentation.locale === "ko";
    if (vscode.workspace.textDocuments.some(doc => doc.isDirty && doc.uri.scheme === "file" &&
        vscode.workspace.getWorkspaceFolder(doc.uri)?.uri.fsPath === repo.root.fsPath)) {
      throw Error(ko ? "인계는 디스크의 코드를 기준으로 합니다. 이 폴더의 편집을 저장하거나 정리한 뒤 다시 시도하세요."
        : "The handoff reads files on disk. Finish or save pending edits in this folder first.");
    }
    const result = await repo.exportHandoff();
    const prompt = (ko ? "검토 폴더 " : "Review checkout ") + JSON.stringify(repo.root.fsPath) + "\n" + result.prompt;
    const open = () => vscode.window.showTextDocument(vscode.Uri.file(result.summary),
      {viewColumn: sourceColumn, preview: false, preserveFocus: false});
    if (terminal) {
      if (!/^round-[a-f0-9]{32}$/u.test(result.round_id) || terminal.exitStatus) {
        throw Error(ko ? "인계할 AI 터미널을 다시 선택하세요." : "Select an active AI terminal again.");
      }
      const promptPath = JSON.stringify(path.join(repo.data, "handoff", result.round_id, "PROMPT.txt"))
        .replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]/gu, c => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
      const message = ko ? "기존 개발 대화에서 PatchHutch 인계 지침 " + promptPath + " 파일을 읽고 논의만 이어가 주세요."
        : "In this existing development conversation, read the PatchHutch handoff instructions at " + promptPath + " and continue in discussion mode.";
      terminal.show();
      terminal.sendText(message, false);
    } else if (copy) {
      await vscode.env.clipboard.writeText(prompt);
      if (this.context.extensionMode !== vscode.ExtensionMode.Test) {
        const label = ko ? "전체 검토 결과 열기" : "Open summary";
        void vscode.window.showInformationMessage(ko
          ? "카드 " + result.count + "장의 인계문을 복사했습니다. 기존 개발 채팅에 붙여 넣으세요. 기본은 논의만 진행합니다."
          : "Copied a discussion-only handoff for all " + result.count + " cards. Paste it into the original development chat.",
          label).then(choice => { if (choice === label) void open(); });
      }
    } else {
      await open();
    }
    return {...result, prompt};
  }

  private async stageHandoff() {
    const repo = await this.ensure();
    const ko = repo.presentation.locale === "ko";
    const terminals = vscode.window.terminals.filter(terminal => !terminal.exitStatus);
    if (!terminals.length) {
      void vscode.window.showInformationMessage(ko ? "AI가 실행 중인 터미널을 열거나 개발 채팅 인계문을 복사하세요."
        : "Open the running AI terminal or copy the handoff for your development chat.");
      return;
    }
    const pick = await vscode.window.showQuickPick(terminals.map((terminal, i) =>
      ({terminal, label: (i + 1) + " · " + terminal.name})), {
      title: ko ? "기존 AI 대화가 열려 있는 터미널 선택" : "Select the terminal already running your AI conversation",
      placeHolder: ko ? "인계문을 입력만 합니다. 터미널에서 확인하고 Enter를 누르세요."
        : "The prompt is staged for review. Press Enter yourself in the AI client.",
    });
    if (pick) await this.developmentHandoff(false, pick.terminal);
  }

  private async copyAiPrompt(edit: boolean) {
    const repo = await this.ensure();
    const ko = repo.presentation.locale === "ko";
    const packet = await this.createFeedback(false, true);
    if (edit) {
      const request = JSON.parse(await fs.readFile(packet.data, "utf8"));
      const ids = new Set(request.open_note_ids);
      const edits = request.notes.filter((n: FeedbackNote) => n.kind === "revision" && ids.has(n.id));
      if (edits.length > 1 || edits.some((n: {outdated: boolean}) => n.outdated)) {
        throw Error(ko ? "여러 요청이나 위치가 바뀐 수정은 개발 채팅 인계를 사용하세요."
          : "Use the development handoff for multiple edits or outdated locations.");
      }
      if (!edits.length) {
        throw Error(ko ? "수정할 구간에 수정 요청 메모를 남겨 주세요. 받은 제안을 적용하려면 추가 질문에서 수정 요청으로 저장하세요."
          : "Save a revision note on the step. To apply a previous proposal, add a follow-up revision first.");
      }
    }
    const mode = edit
      ? (ko ? "Mode B에서 요청한 한 구간만 작게 수정하고 검증해줘. 범위가 넓어지면 수정하지 말고 이유를 알려줘. 질문에는 설명으로 답해줘."
        : "Mode B. Apply only the requested small change in one step. If broader edits are needed, explain and stop before editing. Answer questions with explanations.")
      : (ko ? "Mode B. 설명만 요청해. 소스 코드와 검토 판단은 변경하지 마. 이전 대화를 추측하지 마. 수정 요청에는 제안으로 답해줘."
        : "Mode B. Explain only. Do not edit source or decisions. Do not infer prior chat history. Propose changes for revision notes.");
    const automatic = vscode.workspace.getConfiguration("changeReview", repo.root).get("autoImportAiReplies", false);
    const sync = automatic
      ? "VS Code owns import. Write feedback-reply.json atomically beside the request. Do not run import."
      : "Save feedback-reply.json beside the request for manual import.";
    const prompt = [mode, "PatchHutch · " + (this.map ? "" : this.active ?? ""),
      packet.request, "Read adjacent SKILL.md and review-feedback.json. Use only this packet for reviewer scope. " +
      "Its live-context.json excerpt is optional context. Include request_id. Preview with python -m patchhutch validate-reply <draft> --json. " + sync].join("\n");
    await vscode.env.clipboard.writeText(prompt);
    await this.markRequested(repo, packet.data);
    if (this.context.extensionMode !== vscode.ExtensionMode.Test) {
      void vscode.window.showInformationMessage(ko ? "요청문을 복사했습니다. " + mode : "Copied. " + mode);
    }
    return prompt;
  }

  private async createFeedback(offerSelection: boolean, single = false) {
    const repo = await this.ensure();
    await this.configureSync(true);
    const ctx = this.buildLiveContext(offerSelection);
    let include = false;
    if (ctx?.selection) {
      const ko = repo.presentation.locale === "ko";
      const attach = ko ? "선택문 포함" : "Include selection";
      const skip = ko ? "선택문 제외" : "Omit selection";
      const choice = await vscode.window.showInformationMessage(ko ? "선택한 코드도 첨부할까요?" : "Attach selected code?",
        {modal: true, detail: ctx.selection.selected_text}, skip, attach);
      if (!choice) throw Error("Export cancelled");
      include = choice === attach;
      if (!include) ctx.selection = null;
    }
    const change = this.map ? undefined : this.change(this.active);
    const open = new Set(repo.notes.filter((note) => note.kind !== "understood" && !note.resolved_at).map((note) => note.change_id));
    const hunkRevise = new Set(this.order.filter((item) =>
      Object.values(this.reviewStates.hunkStates[item.id]?.states ?? {}).includes("revise")).map((item) => item.id));
    const selected = change ? [change] : this.order.filter((item) =>
      open.has(item.id) || hunkRevise.has(item.id) || repo.decisions.decisions[item.id]?.decision === "revise");
    const ids = single ? selected.map(item => item.id)
      : [...new Set(selected.flatMap((item) => model.reviewGroup(item, this.order).members.map((member) => member.id)))];
    if (ctx) await repo.writeLiveContext(ctx);
    try { return await repo.exportFeedback(ids, include); }
    finally {
      if (include && ctx) await repo.writeLiveContext({...ctx, selection: null});
    }
  }

  private async exportFeedback() {
    const repo = await this.ensure();
    const result = await this.createFeedback(true);
    await vscode.window.showTextDocument(vscode.Uri.file(result.request), {viewColumn: sourceColumn, preview: false});
    if (this.context.extensionMode !== vscode.ExtensionMode.Test) {
      const ko = repo.presentation.locale === "ko";
      const copy = ko ? "요청문 복사" : "Copy request";
      const show = ko ? "첨부할 파일 보기" : "Show attachments";
      void Promise.resolve(vscode.window.showInformationMessage(ko ? "AI에 보낼 검토 자료를 만들었습니다." : "AI feedback is ready.", copy, show))
        .then(async (choice) => {
          if (choice === copy) {
            await vscode.env.clipboard.writeText(await fs.readFile(result.request, "utf8"));
            await this.markRequested(repo, result.data);
          }
          if (choice === show) await vscode.commands.executeCommand("revealFileInOS", vscode.Uri.file(result.request));
        }).catch((error) => this.output.appendLine(String(error)));
    }
    return result;
  }

  private async recordFeedback(change: Change, part: Part, line: number, kind: FeedbackNote["kind"], text: string,
    side = defaultFeedbackSide(part), selection?: FeedbackNote["selection"], parent_id?: string) {
    if (!feedbackLine(part, line, side)) throw Error("Choose a line within the change to attach a note.");
    const {path, old_path, kind: partKind, old_start, old_lines} = part;
    const previousLines = kind === "revision" ? part.lines.filter(r => r.new_no !== null).map(r => r.text) : undefined;
    await this.repo!.saveFeedback({parent_id, selection, previousLines,
      anchor: {path, old_path, kind: partKind, old_start, old_lines}, change_id: change.id, hunk_id: part.id, content_sha256: part.content_sha256,
      path: feedbackPath(part, side), side, line, offset: line - part[side === "old" ? "old_start" : "new_start"], kind, text: text.trim()});
    if (kind === "revision" && change.hunks.includes(part.id)) {
      await this.decideHunk({type: "decideHunk", id: change.id, hunkId: part.id, decision: "revise", note: text.trim()});
      return;
    }
    this.publish();
    this.scheduleLiveContext();
  }

  private async noteAtCursor(preset?: FeedbackNote["kind"]) {
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document.isDirty) throw Error("Save the file and place the cursor on a reviewed code line.");
    const repo = await this.ensure();
    const uri = editor.document.uri;
    const side = uri.scheme === baseScheme && uri.query === repo.base ? "old" : "new";
    const source = repo.relative(side === "old" ? uri.with({scheme: "file", query: ""}) : uri);
    const name = side === "old" ? this.diffReviewPath(editor)?.path ?? repo.current?.files.find((file) =>
      file.old_mode !== "000000" && (file.old_path ?? file.path) === source)?.path : source;
    const range = editor.selection;
    if (preset && range.isEmpty) throw Error("Select code in one reviewed step first.");
    const line = preset ? range.start.line + 1 : range.active.line + 1;
    const end = range.end.line + (range.end.character === 0 ? 0 : 1);
    const matches = (name ? this.byPath.get(name) ?? [] : []).filter(({part}) =>
      feedbackPath(part, side) === source && feedbackLine(part, line, side) && (!preset || feedbackLine(part, end, side)));
    const anchored = matches.filter((item) => item.line === line && defaultFeedbackSide(item.part) === side);
    const candidates = anchored.length ? anchored : matches;
    const match = candidates.find((item) => item.owner === this.active) ?? candidates[0];
    const change = this.change(match?.owner);
    if (!match || !change) throw Error("Choose a reviewed line on either side of the diff.");
    const selection = preset ? {start_line: line, end_line: end,
      selected_text: editor.document.getText(range).replace(/\r?\n$/u, "")} : undefined;
    if (selection && (!selection.selected_text || selection.selected_text.length > 4000)) {
      throw Error("Select 1–4000 characters within one reviewed step.");
    }
    await this.promptNote(change, match.part, line, side, preset, selection);
  }

  private async promptNote(change: Change, part: Part, line: number, side: FeedbackSide,
    preset?: FeedbackNote["kind"], selection?: FeedbackNote["selection"]) {
    const ko = this.repo!.presentation.locale === "ko";
    const kinds: {label: string; noteKind: FeedbackNote["kind"]}[] = [
      {label: ko ? "이해함" : "Understood", noteKind: "understood"},
      {label: ko ? "설명 요청" : "Explain", noteKind: "question"},
      {label: ko ? "수정 요청" : "Revise", noteKind: "revision"},
    ];
    const sourceLabel = side === "old" ? "BASE" : ko ? "작업 트리" : "Working tree";
    const choice = preset ? kinds.find(k => k.noteKind === preset) : await vscode.window.showQuickPick(kinds,
      {title: `${change.id} · ${sourceLabel} · ${path.basename(feedbackPath(part, side))} L${line}`});
    if (!choice) return;
    const text = preset === "understood" ? "" : await vscode.window.showInputBox({
      prompt: choice.label + " · " + change.id + " L" + line + (selection ? "–" + selection.end_line : ""),
      validateInput: (value) => value.length > 4000 ? "Use at most 4000 characters." :
        choice.noteKind !== "understood" && !value.trim() ? (ko ? "요청 내용을 입력하세요." : "Enter the request.") : undefined});
    if (text === undefined) return;
    this.ensurePanel();
    this.setActive(change.id);
    await this.recordFeedback(change, part, line, choice.noteKind, text, side, selection);
  }

  async open() {
    if (!this.repo) {
      const repo = await this.chooseRepository();
      if (!(await repo.initialized())) return this.prepareReview(undefined, repo);
      await this.attach(repo);
    }
    const id = [this.active, this.context.workspaceState.get<string>("activeChange"), this.baselineSelected(),
      this.order.find((change) => this.state(change.id) === "pending")?.id, this.order[0]?.id]
      .find((candidate) => !!this.change(candidate));
    if (id) {
      const opening = !this.panel;
      await this.select(id);
      if (opening) await this.sizeReviewColumns();
    }
    else this.showMap();
  }
  private async sizeReviewColumns() {
    try {
      const layout = await vscode.commands.executeCommand<{orientation: number; groups: {size?: number; groups?: unknown[]}[]}>("vscode.getEditorLayout");
      if (layout?.groups.length === 2 && layout.groups.every((group) => !group.groups?.length)) {
        await vscode.commands.executeCommand("vscode.setEditorLayout", {orientation: layout.orientation, groups: [{size: 0.64}, {size: 0.36}]});
      }
    } catch (error) { this.output.appendLine(String(error)); }
  }
  private ensurePanel() {
    if (this.panel) {
      if (!this.panel.visible) this.panel.reveal(undefined, true);
      return;
    }
    this.install(vscode.window.createWebviewPanel(panelType, "PatchHutch", {viewColumn: cardColumn, preserveFocus: true}, this.webviewOptions()));
  }
  private webviewOptions() {
    return {enableScripts: true, enableCommandUris: false, localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, "dist")]};
  }
  private install(panel: vscode.WebviewPanel) {
    this.panel = panel;
    this.ready = false;
    panel.webview.options = this.webviewOptions();
    const script = panel.webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, "dist", "card.js"));
    const css = panel.webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, "dist", "card.css"));
    const nonce = randomBytes(24).toString("hex");
    panel.webview.html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}' ${panel.webview.cspSource}; img-src data:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1"><link nonce="${nonce}" rel="stylesheet" href="${css}"><title>PatchHutch</title></head>
<body data-test="${this.context.extensionMode === vscode.ExtensionMode.Test}"><div class="panel-layout"><nav class="panel-toolbar" aria-label="Review commands">
<button type="button" data-action="map">All changes</button>
<button type="button" id="compare-file" hidden>Compare file</button>
<span id="review-setup" hidden><button type="button" data-action="prepare">Prepare AI Review</button><button type="button" data-action="import">Import AI Review</button></span>
<span id="dataset-label" hidden></span>
<button type="button" data-action="previous" aria-label="Previous change" title="Previous change">←</button>
<button type="button" data-action="next" aria-label="Next change" title="Next change">→</button>
<button type="button" data-action="pin" id="pin" aria-pressed="false" title="Keep this card open when the cursor moves or the diff scrolls">Pin</button>
<button type="button" data-action="toggleSync" id="sync-mode"></button>
<button type="button" data-action="copyHandoff" id="copy-handoff" hidden>Hand off review</button>
<details class="feedback-menu" hidden><summary>AI feedback</summary><div>
<button type="button" data-action="copyAiPrompt" id="copy-ai-prompt">Copy explanation request</button>
<button type="button" data-action="copyEditPrompt" id="copy-edit-prompt">Copy code edit request</button>
<button type="button" data-action="exportHandoff" id="export-handoff">Export complete review</button>
<button type="button" data-action="stageHandoff" id="stage-handoff">Stage handoff in AI terminal</button>
<button type="button" data-action="exportFeedback" id="export-feedback">Export AI feedback</button>
<button type="button" data-action="importFeedback" id="import-feedback">Import AI reply</button>
</div></details></nav>
<article class="review-card" id="review-card" aria-label="Change review"></article></div>
<script nonce="${nonce}" src="${script}"></script></body></html>`;
    const subscriptions = [
      panel.webview.onDidReceiveMessage((message: unknown) => void this.queue(() => this.onMessage(message))),
      panel.onDidChangeViewState(() => { if (panel.visible && this.ready) this.publish(); }),
    ];
    panel.onDidDispose(() => {
      for (const subscription of subscriptions) subscription.dispose();
      if (this.panel === panel) {
        this.panel = undefined;
        this.ready = false;
      }
    });
  }
  private setActive(id: string, focus?: string) {
    clearTimeout(this.scroll);
    if (this.active !== id) this.selected = undefined;
    this.active = id;
    this.map = false;
    if (focus) this.selected = focus;
    void this.context.workspaceState.update("activeChange", id);
    this.decorate();
    this.publish();
  }
  private showMap() { this.ensurePanel(); this.map = true; this.publish(); }
  private togglePin() {
    this.pinned = !this.pinned;
    clearTimeout(this.scroll);
    if (this.ready) void this.panel?.webview.postMessage({type: "pin", value: this.pinned});
  }
  private theme() {
    if (this.ready) void this.panel?.webview.postMessage({type: "theme", kind: vscode.window.activeColorTheme.kind});
  }
  private notePart(change: Change, note: FeedbackNote) {
    const current = this.repo!.forChange(change);
    const exact = current.find(h => h.id === note.hunk_id && h.content_sha256 === note.content_sha256);
    if (exact) return exact;
    const candidates = current.filter(h => note.anchor && model.hunksOverlap(note.anchor, h));
    return candidates.length === 1 ? candidates[0] : undefined;
  }

  private async continueNote(msg: Request) {
    const repo = this.repo;
    const c = this.change(this.active);
    const note = repo?.notes.find(n => n.id === msg.id && n.change_id === c?.id);
    if (!repo || !c || !note || this.map || note.kind === "understood") return;
    const part = this.notePart(c, note);
    if (!part || !c.hunks.includes(part.id)) throw Error("Refresh the card and link the current step first.");
    const loc = repo.feedbackLocation(note, part);
    if (msg.type === "followUp" && msg.kind && msg.text) {
      const side = loc.outdated ? defaultFeedbackSide(part) : loc.side;
      const line = loc.outdated ? this.guideLine(c, part) ?? model.hunkLocation(part).start : loc.currentLine;
      await this.recordFeedback(c, part, line, msg.kind, msg.text, side, undefined, note.id);
    } else if (msg.type === "resolveStep" && note.kind === "revision" && !note.resolved_at && c.feedback_answers?.some(a => a.note_id === note.id)) {
      if (repo.notes.some(n => n.id !== note.id && !n.resolved_at && n.change_id === c.id && n.kind === "revision" &&
          this.notePart(c, n)?.id === part.id)) throw Error("Review the other open revision for this step first.");
      if (this.hunkState(c.id, part.id) !== "approved") {
        await this.decideHunk({type:"decideHunk", id:c.id, hunkId:part.id, decision:"approved", note:""});
      }
      await repo.saveFeedback(note.id);
      this.publish();
      this.scheduleLiveContext();
    }
  }

  private publish() {
    const panel = this.panel;
    const repo = this.repo;
    if (!panel || !repo || !this.ready) return;
    this.theme();
    const change = this.change(this.active);
    if (!change || this.map) {
      void panel.webview.postMessage({type: "map", ordered: this.order, stories: repo.authored.stories,
        conversations: Object.fromEntries(this.order.map(c => [c.id, model.conversation(c, repo.notes, this.state(c.id) === "stale")])),
        states: Object.fromEntries(this.order.map((c) => [c.id, this.state(c.id)])),
        hunkCounts: Object.fromEntries(this.order.map((c) => [c.id, this.reviewStates.hunkStates[c.id]?.counts ?? null])),
        staleCauses: Object.fromEntries(this.order.map((c) => [c.id, this.staleCauses(c.id)])),
        proofs: Object.fromEntries(this.order.map((c) => [c.id, this.quickProof(repo, c) ?? null])),
        automatic: this.automatic(), presentation: repo.presentation});
      this.scheduleLiveContext();
      return;
    }
    const current = repo.forChange(change);
    const decision = repo.decisions.decisions[change.id];
    const prior = parts(repo.stored);
    const old = decision?.approved_hunks?.length ? decision.approved_hunks :
      (decision?.bound_hunks ?? []).flatMap(({id}) => prior.get(id) ?? []);
    const focusHunk = this.selected;
    this.selected = undefined;
    const view = {...change, walkthrough: change.walkthrough.map((step) => ({
      ...step, hunk: repo.matches.get(step.hunk)?.part.id ?? step.hunk,
      line: repo.guideLine(step),
      landmarks: repo.guideLandmarks(step),
    }))};
    const group = model.reviewGroup(change, this.order);
    const releaseUnit = change.release_unit ? {name: change.release_unit,
      members: this.order.filter((item) => item.release_unit === change.release_unit)
        .map((item) => ({id: item.id, title: item.title, state: this.state(item.id)}))} : undefined;
    const notes = repo.notes.filter((note) => note.change_id === change.id).map((note) => {
      const part = this.notePart(change, note);
      return {...note, ...repo.feedbackLocation(note, part), linked: part && change.hunks.includes(part.id) ? part.id : undefined};
    });
    const members = group.members.map((item) => ({id: item.id, title: item.title, state: this.state(item.id),
      openNotes: repo.notes.filter((note) => note.change_id === item.id && note.kind !== "understood" && !note.resolved_at).length,
      understood: repo.notes.filter((note) => note.change_id === item.id && note.kind === "understood").length,
    }));
    const rawHunkSummary = this.reviewStates.hunkStates[change.id];
    const resolvedHunkStates = rawHunkSummary ? {
      counts: rawHunkSummary.counts,
      hasOrphanedApproval: rawHunkSummary.hasOrphanedApproval,
      states: Object.fromEntries(change.walkthrough.map((step) => {
        const mappedId = repo.matches.get(step.hunk)?.part.id ?? step.hunk;
        return [mappedId, rawHunkSummary.states[step.hunk] ?? this.state(change.id)];
      })),
      details: Object.fromEntries(change.walkthrough.map((step) => {
        const mappedId = repo.matches.get(step.hunk)?.part.id ?? step.hunk;
        return [mappedId, rawHunkSummary.details[step.hunk] ?? {state: this.state(change.id), note: ""}];
      })),
    } : undefined;
    const imagePair = change.widget?.type === "image-pair" ? change.widget : undefined;
    const images = imagePair ? [imagePair.before, imagePair.after].map(image =>
      image?.sha256 ? repo.media[image.sha256] : null) : undefined;
    void panel.webview.postMessage({type: "show", change: view, hunks: current, decision: decision ?? null,
      stale: this.state(change.id) === "stale", progress: {...this.counts(),
        tracking: repo.needsTracking(), canRegroup: true,
        relations: {
          ...model.approvalRelations(change, this.order, this.state),
          ...model.readingRelations(change, this.order, this.state),
        },
        group: {name: group.name, members}, releaseUnit, notes,
        hunkStates: resolvedHunkStates,
        staleCauses: this.staleCauses(change.id),
        directStale: this.reviewStates.directStale[change.id] ?? false,
        focusHunk, sourceHunk: this.sourceHunk, sourceLine: this.sourceLine, showDiff: this.showsDiff(),
        index: this.order.indexOf(change) + 1,
        images, automatic: this.automatic(), evidence: repo.evidence[change.id] ?? [], presentation: repo.presentation,
        reviewDelta: reviewDelta(change, current, repo.evidence[change.id] ?? [], decision,
          new Map(change.hunks.map(id => [id, repo.matches.get(id)?.part.id ?? id]))),
        staleComparisons: {[change.id]: old}, needsRebind: current.length !== change.hunks.length || current.some((p) => !change.hunks.includes(p.id))}});
    this.scheduleLiveContext();
  }

  private async caseAction(track: boolean, id = this.active) {
    const repo = await this.ensure();
    await this.scan();
    try {
      if (track) return await this.caseActions.track(repo);
      if (!id || !this.change(id) || this.map) {
        id = (await vscode.window.showQuickPick(this.order.filter(c => this.state(c.id) === "approved")
          .map(c => ({label: c.id, description: c.title})), {title: repo.presentation.locale === "ko"
            ? "커밋할 승인 케이스 선택" : "Choose an approved case"}))?.label;
      }
      if (id) await this.caseActions.publish(repo, id, key => this.state(key) === "approved");
    } finally {
      await this.scan();
    }
  }

  private async regroupCase(id = this.map ? undefined : this.active) {
    const repo = await this.ensure();
    await this.scan();
    try {
      const movedTo = await this.caseActions.regroup(repo, id);
      if (movedTo) {
        await this.scan();
        if (this.change(movedTo)) await this.select(movedTo);
      }
    } finally {
      await this.scan();
    }
  }

  private async publishSeries() {
    const repo = await this.ensure();
    await this.scan();
    const ko = repo.presentation.locale === "ko";
    const choices = this.order.filter(change => this.state(change.id) === "approved").map(change => ({
      label: change.id, description: change.title, picked: !this.map && change.id === this.active,
    }));
    if (!choices.length) {
      void vscode.window.showInformationMessage(ko ? "승인된 케이스가 없습니다." : "No approved cases.");
      return;
    }
    const picked = await vscode.window.showQuickPick(choices, {canPickMany: true, matchOnDescription: true,
      title: ko ? "커밋할 승인 케이스 선택" : "Select approved cases for ordered commits"});
    if (!picked?.length) return;
    try {
      await this.caseActions.publish(repo, picked[0].label, key => this.state(key) === "approved", picked.map(item => item.label));
    } finally {
      await this.scan();
    }
  }

  private async onMessage(input: unknown) {
    const msg = input as Request;
    if (msg?.type === "inspection" && this.context.extensionMode === vscode.ExtensionMode.Test && msg.token) {
      this.inspections.get(msg.token)?.(msg.result);
      return;
    }
    if (msg && typeof msg === "object" && Object.keys(msg).length === 1 && mapActions.has(msg.type)) {
      if (msg.type === "ready") {
        this.ready = true;
        void this.panel?.webview.postMessage({type: "pin", value: this.pinned});
        this.publish();
      } else if (msg.type === "map") this.showMap();
      else if (msg.type === "toggleSync") await this.configureSync(false);
      else if (msg.type === "pin") this.togglePin();
      else if (msg.type === "prepare") await this.prepareReview();
      else if (msg.type === "import") await this.importReview();
      else if (msg.type === "importFeedback") await this.importReview(undefined, true);
      else if (msg.type === "exportHandoff" || msg.type === "copyHandoff") await this.developmentHandoff(msg.type === "copyHandoff");
      else if (msg.type === "stageHandoff") await this.stageHandoff();
      else if (msg.type === "exportFeedback") await this.exportFeedback();
      else if (msg.type === "copyAiPrompt" || msg.type === "copyEditPrompt") await this.copyAiPrompt(msg.type === "copyEditPrompt");
      else if (msg.type === "approveQueue" && this.map) await this.approveQueue();
      else if (msg.type === "next" || msg.type === "previous" || msg.type === "nextPending") {
        await this.navigate(msg.type === "previous" ? -1 : 1, msg.type === "nextPending");
      }
      return;
    }
    if (msg?.type === "selectChange" && this.map && Object.keys(msg).length === 2 && this.change(msg.id)) {
      await this.select(msg.id);
      return;
    }
    if (!model.validWebviewMessage(input)) { this.output.appendLine("Ignored invalid webview message"); return; }
    if ((msg.type === "caseCommit" || msg.type === "trackEdits") && msg.id === this.active && !this.map) {
      return this.caseAction(msg.type === "trackEdits", msg.id);
    }
    if (msg.type === "caseRegroup" && msg.id === this.active && !this.map) return this.regroupCase(msg.id);
    if (msg.type === "decide" && msg.id === this.active && !this.map) await this.decide(msg);
    if (msg.type === "decideHunk" && msg.id === this.active && !this.map) await this.decideHunk(msg);
    if (msg.type === "openRelated" && !this.map) {
      const change = this.change(this.active);
      const target = this.change(msg.id);
      if (!change || !target) return;
      const relations = model.approvalRelations(change, this.order, this.state);
      const reading = model.readingRelations(change, this.order, this.state);
      const sameRelease = change?.release_unit && target?.release_unit === change.release_unit;
      if (sameRelease || this.staleCauses(change.id).includes(target.id) || [...model.reviewGroup(change, this.order).members,
        ...relations.requires, ...relations.requiredBy, ...relations.conflicts, ...reading.related, ...reading.relatedBy]
        .some((item) => item.id === target.id)) {
        await this.select(target.id);
      }
    }
    if (msg.type === "saveFeedback" && !this.map && msg.id === this.active && msg.kind && msg.line && msg.text !== undefined) {
      const change = this.change(this.active);
      const part = change && this.repo?.forChange(change).find((item) => item.id === msg.hunkId);
      if (change && part) await this.recordFeedback(change, part, msg.line, msg.kind, msg.text, msg.side);
    }
    if (msg.type === "followUp" || msg.type === "resolveStep") {
      await this.continueNote(msg);
      return;
    }
    if (msg.type === "resolveFeedback" && !this.map && msg.id && this.repo?.notes.some((note) => note.id === msg.id && note.change_id === this.active)) {
      await this.repo.saveFeedback(msg.id);
      this.publish();
      this.scheduleLiveContext();
    }
    if (msg.type === "compareHunk" && !this.map) {
      const change = this.change(this.active);
      const part = change && this.repo?.forChange(change).find((hunk) => hunk.id === msg.hunkId);
      if (change && part) {
        const diff = !this.showsDiff();
        const line = this.sourceHunk === part.id ? this.sourceLine : this.guideLine(change, part);
        await this.showHunk(part, line, diff);
        await this.context.workspaceState.update("showDiff", diff);
        this.publish();
      }
    }
    if (msg.type === "reveal") {
      const repo = this.repo;
      const change = this.change(this.active);
      const hunk = repo && change && repo.forChange(change).find((p) => p.id === msg.hunkId);
      if (hunk) {
        const line = msg.line!;
        const changedLine = line >= model.hunkLocation(hunk).start && line <= model.hunkLocation(hunk).end;
        const side = msg.side ?? defaultFeedbackSide(hunk);
        if (feedbackLine(hunk, line, side) || (!msg.side && changedLine)) {
          await this.showHunk(hunk, line, undefined, side);
          this.publish();
        }
      }
    }
    if (msg.type === "copyCommand" && msg.cmd) {
      const change = this.change(this.active);
      const archive = change?.unverified.some((item, index) => item.cmd &&
        /^python(?:3(?:\.\d+)?)?\s/u.test(item.cmd) &&
        msg.cmd === `python -m patchhutch probe ${change.id} unverified ${index + 1}`);
      if (change && (archive || [...change.unverified, ...change.checks].some((item) => item.cmd === msg.cmd))) {
        if (change.checks.some((item) => item.cmd === msg.cmd)) {
          const terminal = vscode.window.createTerminal({name: "PatchHutch check", cwd: this.repo?.root});
          terminal.show();
          terminal.sendText(msg.cmd, false);
        } else {
          await vscode.env.clipboard.writeText(msg.cmd);
          void this.panel?.webview.postMessage({type: "feedback", text: "Command copied. Inspect it before running it."});
        }
      }
    }
  }

  private async fromLens(id: string, state: State) {
    await this.select(id);
    const change = this.change(id);
    if (!change) return;
    let note = "";
    if (state === "revise") {
      const input = await vscode.window.showInputBox({prompt: "Revision note", validateInput: (v) => v.trim() ? undefined : "Enter a note."});
      if (!input) return;
      note = input;
    }
    let override = false;
    if (state === "approved") {
      this.checkConflicts(change);
      const numericMissing = model.numericGate(this.repo!.proof(change).current);
      if (numericMissing || this.state(id) === "stale") {
        if (await vscode.window.showWarningMessage("Approve after reviewing the changed hunks or missing numeric evidence?", {modal: true}, "Approve") !== "Approve") return;
        override = true;
      }
    }
    await this.decide({type: "decide", id, decision: state, note, overrides: {numeric_impact_unverified: override}});
  }

  private async verifyApproval(repo: Repository, ids: string[]) {
    const signature = () => JSON.stringify(ids.map((id) => {
      const change = this.change(id);
      if (!change) return null;
      return [change, repo.forChange(change).map((part) => [part.id, part.content_sha256]),
        repo.evidence[id]?.map((run) => run.id), repo.decisions.decisions[id],
        model.approvalContract(change, this.order), model.dependencyHunksSnapshot(change, this.order, c => repo.forChange(c))];
    }));
    const displayed = signature();
    await this.scan();
    if (displayed !== signature()) throw Error("The review changed on disk. Review the refreshed cards before approving.");
    const files = new Set(ids.flatMap((id) => repo.forChange(this.change(id)!).map((part) => part.path)));
    if (vscode.workspace.textDocuments.some((document) => document.isDirty && files.has(repo.relative(document.uri) ?? ""))) {
      throw Error("Save the reviewed source before approving.");
    }
  }

  private async decide(msg: Request) {
    const repo = await this.ensure();
    const c = this.change(msg.id);
    if (!c) return;
    if (msg.decision === "approved") {
      await this.verifyApproval(repo, [c.id]);
      this.checkConflicts(c);
    }
    const expected = repo.decisions;
    const current = repo.forChange(c);
    if (msg.decision === "rejected" && (current.length !== c.hunks.length || current.some(h => !c.hunks.includes(h.id)))) {
      throw Error(repo.presentation.locale === "ko" ? "변경된 코드를 카드에 다시 연결한 뒤 반려하세요."
        : "Rebind edited code before rejecting this card.");
    }
    const dependencyHunks = msg.decision === "approved"
      ? model.dependencyHunksSnapshot(c, this.order, (item) => repo.forChange(item))
      : null;
    const record = model.makeDecision(msg, repo.proof(c).current, current, {
      stale: this.state(c.id) === "stale",
      previous: expected.decisions[c.id] ?? null,
      dependencyHunks,
    });
    if (record.decision === "approved") {
      record.approved_hunks = current;
      record.approval_contract = model.approvalContract(c, this.order);
      record.dependency_hunks = dependencyHunks ?? {};
      record.review_snapshot = captureReview(c, current, repo.evidence[c.id] ?? [], record.decided_at);
    } else {
      const previous = expected.decisions[c.id];
      if (previous?.review_snapshot) record.review_snapshot = previous.review_snapshot;
      if (previous?.approved_hunks) record.approved_hunks = previous.approved_hunks;
    }
    await repo.persist({[c.id]: record}, expected);
    this.update();
    this.publish();
  }

  private async decideHunk(msg: Request) {
    const repo = await this.ensure();
    const c = this.change(msg.id);
    if (!c || !msg.hunkId || !msg.decision) return;
    const part = repo.forChange(c).find((item) => item.id === msg.hunkId);
    if (!part) throw Error("Rebind edited hunks before recording a per-hunk decision.");
    if (msg.decision === "approved") {
      await this.verifyApproval(repo, [c.id]);
    }
    const expected = repo.decisions;
    const current = repo.forChange(c);
    const dependencyHunks = msg.decision === "approved"
      ? model.dependencyHunksSnapshot(c, this.order, (item) => repo.forChange(item))
      : null;
    const record = model.makeHunkDecision(
      {type: "decideHunk", id: c.id, hunkId: msg.hunkId, decision: msg.decision, note: msg.note ?? ""},
      c, current, expected.decisions[c.id] ?? null, {dependencyHunks},
    );
    const previous = expected.decisions[c.id];
    if (previous?.review_snapshot) record.review_snapshot = previous.review_snapshot;
    if (msg.decision === "approved") {
      record.approval_contract ??= model.approvalContract(c, this.order);
      if (this.staleCauses(c.id).length) record.review_required = true;
    }
    await repo.persist({[c.id]: record}, expected);
    this.update();
    this.publish();
  }

  private async decideHunkFromLens(id: string, hunkId: string, state: State) {
    await this.select(id, hunkId);
    const change = this.change(id);
    if (!change) return;
    let note = "";
    if (state === "revise") {
      const ko = this.repo?.presentation.locale === "ko";
      const input = await vscode.window.showInputBox({
        prompt: ko ? "이 코드 변경점에 대한 수정 요청 메모" : "Revision note for this code step",
        validateInput: (v) => v.trim() ? undefined : (ko ? "수정 요청 내용을 입력하세요." : "Enter a revision note."),
      });
      if (!input) return;
      note = input;
      const part = this.repo?.forChange(change).find((item) => item.id === hunkId);
      if (part) {
        const line = this.guideLine(change, part) ?? model.hunkLocation(part).start;
        await this.recordFeedback(change, part, line, "revision", note);
        return;
      }
    }
    await this.decideHunk({type: "decideHunk", id, hunkId, decision: state, note});
  }

  private checkConflicts(change: Change) {
    const {conflicts} = model.approvalRelations(change, this.order, this.state);
    const incompatible = conflicts.filter((item) => item.state === "approved").map((item) => item.id);
    const ko = this.repo?.presentation.locale === "ko";
    if (incompatible.length) throw Error(ko ? `이미 승인된 ${incompatible.join(", ")}와 충돌합니다.` : `Conflicts with approved ${incompatible.join(", ")}.`);
  }
  private quickProof(repo: Repository, change: Change) {
    const counts = this.reviewStates.hunkStates[change.id]?.counts;
    if (counts?.revise || counts?.hold || counts?.rejected ||
        repo.notes.some(n => n.change_id === change.id && n.kind === "revision" && !n.resolved_at)) return null;
    return repo.invariant(change, model.invariantEvidence);
  }

  private async approveQueue() {
    const repo = await this.ensure();
    const eligible = mapLogic.quickQueue(this.order, this.state, (change) => this.quickProof(repo, change));
    if (!eligible.length) return;
    await this.verifyApproval(repo, eligible.map((item) => item.id));
    const fresh = mapLogic.quickQueue(this.order, this.state, (change) => this.quickProof(repo, change));
    if (eligible.some((item) => !fresh.some((current) => current.id === item.id))) {
      throw Error("The approval queue changed. Review the refreshed queue before approving.");
    }
    const updates: Record<string, Decision> = {};
    for (const c of eligible) {
      const current = repo.forChange(c);
      const msg = {type: "decide", id: c.id, decision: "approved", note: "", overrides: {numeric_impact_unverified: false}};
      const dependencyHunks = model.dependencyHunksSnapshot(c, this.order, (item) => repo.forChange(item));
      updates[c.id] = {
        ...model.makeDecision(msg, c, current, {stale: false, previous: repo.decisions.decisions[c.id] ?? null, dependencyHunks}),
        approved_hunks: current, approval_contract: model.approvalContract(c, this.order), dependency_hunks: dependencyHunks,
        review_snapshot: captureReview(c, current, repo.evidence[c.id] ?? []),
      };
    }
    await repo.persist(updates, repo.decisions);
    this.update();
    this.publish();
  }

  async testRebind() {
    await this.repo?.rebind();
    this.update();
    this.publish();
  }

  testInspect(action = "") {
    this.panel?.reveal(this.panel.viewColumn, true);
    const token = randomBytes(12).toString("hex");
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.inspections.delete(token);
        reject(Error("Webview inspection timed out during " + (action || "state check") + " on " + (this.active ?? "map")));
      }, 15000);
      this.inspections.set(token, (value) => {
        clearTimeout(timeout);
        this.inspections.delete(token);
        resolve(value);
      });
      void this.panel?.webview.postMessage({type: "inspect", token, action});
    });
  }

  testClose() { this.panel?.dispose(); }

  testReceive(input: unknown) { return this.onMessage(input); }

  testState() {
    return {active: this.active, ready: this.ready, treeGroups: this.roots.map((item) => item.label), states: Object.fromEntries(this.order.map((c) => [c.id, this.state(c.id)])),
      unclassified: this.repo?.unclassified.length ?? 0};
  }
}

export function activate(context: vscode.ExtensionContext) {
  const review = new Review(context);
  return context.extensionMode === vscode.ExtensionMode.Test ? {state: () => review.testState(), receive: (input: unknown) => review.testReceive(input), rebind: () => review.testRebind(), close: () => review.testClose(), inspect: (action?: string) => review.testInspect(action)} : undefined;
}
