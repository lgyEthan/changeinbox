import * as vscode from "vscode";
import {randomBytes} from "node:crypto";
import * as path from "node:path";
import * as fs from "node:fs/promises";
import {Repository, type Change, type Decision, type Match, type Part, parts} from "./repository";

type State = "pending" | "approved" | "revise" | "rejected" | "hold" | "stale";
type Request = {type: string; id?: string; hunkId?: string; line?: number; cmd?: string;
  decision?: string; note?: string; token?: string; result?: unknown; overrides?: {numeric_impact_unverified: boolean}};
const model = require("../../webview/model.js") as {
  labels: Record<State, string>; actionLabels: Record<"approved" | "revise" | "rejected" | "hold", string>; icons: Record<State, string>; typeLabels: Record<string, string>;
  stepNumber: (n: number) => string;
  hunkLocation: (p: Part) => {start: number; end: number; added: number[]; removedAt: number[]};
  isStale: (c: Change, h: Part[], d?: Decision) => boolean;
  makeDecision: (r: Request, c: Change, h: Part[], options: {stale: boolean}) => Decision;
  validWebviewMessage: (r: unknown) => r is Request;
  numericGate: (c: Change) => boolean;
  invariantEvidence: (c: Change) => unknown;
};
const {labels, icons} = model;
const mapLogic = require("../../webview/map.js") as {
  reviewOrder: (c: Change[]) => Change[];
  quickQueue: (c: Change[], state: (id: string) => State, evidence: typeof model.invariantEvidence) => Change[];
};
const commands = "changeReview.";
const panelType = "changeReview.card";
const baseScheme = "change-review-base";
const mapActions = new Set(["ready", "prepare", "import", "map", "pin", "next", "previous", "nextPending", "approveQueue"]);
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
  private group: "file" | "state" | "type" = "file";
  private order: Change[] = [];
  private byPath = new Map<string, Match[]>();
  private roots: Item[] = [];
  private dirtyBadgePaths = new Set<string>();
  private selected?: string;
  private suppressed = false;
  private cursor?: NodeJS.Timeout;
  private reload?: NodeJS.Timeout;
  private work = Promise.resolve();
  private readonly output = vscode.window.createOutputChannel("ChangeInbox");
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
    }),
  ])) as Record<State, vscode.TextEditorDecorationType>;
  private readonly deletion = vscode.window.createTextEditorDecorationType({
    before: {contentText: "▸", color: new vscode.ThemeColor("gitDecoration.deletedResourceForeground"), margin: "0 0.6ch 0 0"},
  });
  private readonly flash = vscode.window.createTextEditorDecorationType({
    isWholeLine: true, border: "1px solid", borderColor: new vscode.ThemeColor("focusBorder"),
  });
  private readonly signal = new vscode.EventEmitter<void>();
  readonly onChange = this.signal.event;

  constructor(private readonly context: vscode.ExtensionContext) {
    const sub = context.subscriptions;
    this.view = vscode.window.createTreeView("changeReview.changes", {treeDataProvider: this.changeTree});
    this.bar.command = "changeReview.changes.focus";
    sub.push(this.view, vscode.window.createTreeView("changeReview.summary", {treeDataProvider: this.summary}),
      this.bar, this.output, this.lenses, this.badges, this.changeTree.changes, this.summary.changes, this.signal,
      this.flash, this.deletion, ...Object.values(this.colors));
    const register = (name: string, operation: (...args: any[]) => unknown) =>
      sub.push(vscode.commands.registerCommand(commands + name, (...args: any[]) => this.queue(() => operation(...args))));
    register("open", () => this.open());
    register("prepare", (base?: string) => this.prepareReview(base));
    register("import", (file?: vscode.Uri) => this.importReview(file));
    register("map", async () => { await this.ensure(); this.showMap(); });
    register("pin", () => this.togglePin());
    register("compare", (uri?: vscode.Uri) => this.compare(uri));
    register("select", (id: string, part?: string, guide = false) => this.select(id, part, guide));
    register("decision", (id: string, state: State) => this.fromLens(id, state));
    register("refresh", async () => { await this.ensure(); await this.scan(); });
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
    for (const [name, group] of [["groupFile", "file"], ["groupState", "state"], ["groupType", "type"]] as const) {
      register(name, () => { this.group = group; this.update(); });
    }
    sub.push(vscode.window.registerWebviewPanelSerializer(panelType, {
      deserializeWebviewPanel: async (panel, state: unknown) => {
        const data = state as {id?: string; mode?: string} | undefined;
        await this.queue(async () => {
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
      if (filename) void this.queue(() => this.scan(filename));
    }));
    const watcher = vscode.workspace.createFileSystemWatcher("**/.change-review/{config,hunks,changes,decisions}.json");
    const defer = (uri: vscode.Uri) => {
      if (!this.repo || path.dirname(uri.fsPath) !== this.repo.data) return;
      clearTimeout(this.reload);
      this.reload = setTimeout(() => void this.queue(() => this.scan()), 180);
    };
    sub.push(watcher, watcher.onDidChange(defer), watcher.onDidCreate(defer), watcher.onDidDelete(defer));
    const evidence = vscode.workspace.createFileSystemWatcher("**/.change-review/evidence/**/run.json");
    const refreshEvidence = (uri: vscode.Uri) => {
      if (this.repo && uri.fsPath.startsWith(path.join(this.repo.data, "evidence") + path.sep)) {
        clearTimeout(this.reload);
        this.reload = setTimeout(() => void this.queue(() => this.scan()), 180);
      }
    };
    sub.push(evidence, evidence.onDidCreate(refreshEvidence), evidence.onDidDelete(refreshEvidence), evidence.onDidChange(refreshEvidence));
    sub.push(vscode.workspace.onDidRenameFiles(() => void this.queue(() => this.repo && this.scan())),
      vscode.workspace.onDidDeleteFiles(() => void this.queue(() => this.repo && this.scan())),
      vscode.window.onDidChangeVisibleTextEditors(() => this.decorate()),
      vscode.window.onDidChangeActiveColorTheme(() => this.theme()),
      vscode.window.onDidChangeTextEditorSelection((event) => this.onCursor(event.textEditor, event.selections[0]?.active.line)));
    sub.push({dispose: () => { this.quickDiff?.dispose(); clearTimeout(this.cursor); clearTimeout(this.reload); }});
  }

  private queue<T>(run: () => T | PromiseLike<T>) {
    const next = this.work.then(run);
    this.work = next.then(() => undefined, (error: Error) => {
      this.output.appendLine(error.stack ?? String(error));
      if (this.ready) void this.panel?.webview.postMessage({type: "feedback", text: String(error.message)});
      void vscode.window.showErrorMessage("ChangeInbox · " + String(error.message ?? error));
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
    if (!(await repo.initialized())) throw Error("Run ChangeInbox: Prepare AI Review to select a baseline.");
    await repo.load();
    this.repo = repo;
    this.quickDiff = vscode.scm.createSourceControl("change-review-base", "ChangeInbox BASE", repo.root);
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
    const c = this.change(id);
    const record = this.repo?.decisions.decisions[id];
    if (!c || !this.repo) return "pending";
    if (model.isStale(c, this.repo.forChange(c), record)) return "stale";
    return record && Object.hasOwn(labels, record.decision) ? record.decision as State : "pending";
  };
  private counts() {
    const values = {pending: 0, approved: 0, revise: 0, rejected: 0, hold: 0, stale: 0, total: this.order.length};
    for (const c of this.order) values[this.state(c.id)] += 1;
    return values;
  }
  private summaryItems() {
    const counts = this.counts();
    return [`Approve ${counts.approved} / Total ${counts.total}`, `Request revision ${counts.revise}`, `Reject ${counts.rejected}`,
      `Hold ${counts.hold}`, `Needs reapproval ${counts.stale}`, `Unclassified hunk ${this.repo?.unclassified.length ?? 0}`]
      .map((name) => new Item(name));
  }

  private update() {
    if (!this.repo) return;
    const previousPaths = this.dirtyBadgePaths;
    try { this.order = mapLogic.reviewOrder(this.repo.authored.changes); }
    catch (error) { this.output.appendLine(String(error)); this.order = [...this.repo.authored.changes]; }
    this.byPath.clear();
    const groups = new Map<string, Item>();
    const group = (name: string) => {
      let item = groups.get(name);
      if (!item) { item = new Item(name, vscode.TreeItemCollapsibleState.Expanded); groups.set(name, item); }
      return item;
    };
    for (const match of this.repo.matches.values()) {
      const list = this.byPath.get(match.part.path) ?? [];
      list.push(match);
      this.byPath.set(match.part.path, list);
    }
    for (const c of this.order) {
      const state = this.state(c.id);
      const paths = this.group === "file" ? [...new Set(this.repo.forChange(c).map((p) => p.path))] :
        [this.group === "state" ? labels[state] : model.typeLabels[c.type]];
      for (const name of paths.length ? paths : ["Missing hunk links"]) {
        const item = new Item(c.id + " " + c.title);
        item.id = this.group + ":" + name + ":" + c.id;
        item.description = labels[state];
        item.iconPath = new vscode.ThemeIcon(themeIcons[state]);
        const part = this.group === "file" ? this.repo.forChange(c).find((p) => p.path === name)?.id : undefined;
        item.command = {title: "Open change", command: commands + "select", arguments: [c.id, part]};
        group(name).items.push(item);
      }
    }
    for (const part of this.repo.unclassified) {
      const item = new Item(part.path + " · L" + model.hunkLocation(part).start);
      item.description = part.id;
      item.command = {title: "Reveal unclassified hunk", command: commands + "select", arguments: [undefined, part.id]};
      group("Unclassified").items.push(item);
    }
    this.roots = [...groups.values()];
    this.changeTree.refresh();
    this.summary.refresh();
    this.lenses.fire();
    this.dirtyBadgePaths = new Set([...this.byPath.keys(), ...this.repo.unclassified.map((p) => p.path)]);
    this.badges.fire([...new Set([...previousPaths, ...this.dirtyBadgePaths])].map((p) => this.repo!.file(p)));
    this.decorate();
    const count = this.counts();
    this.bar.text = `Approved ${count.approved}/${count.total} · Revision ${count.revise} · Hold ${count.hold} · Review again ${count.stale}`;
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
  private decorate() {
    for (const editor of vscode.window.visibleTextEditors) {
      const relative = this.repo?.relative(editor.document.uri);
      const matches = relative ? this.byPath.get(relative) ?? [] : [];
      const ranges = new Map<State, vscode.Range[]>();
      const removed: vscode.Range[] = [];
      for (const {part, owner} of matches) {
        const range = model.hunkLocation(part);
        const state = this.state(owner);
        const items = ranges.get(state) ?? [];
        for (const n of range.added) {
          if (n <= editor.document.lineCount) items.push(editor.document.lineAt(this.row(editor.document, n)).range);
        }
        ranges.set(state, items);
        for (const n of range.removedAt) {
          const row = this.row(editor.document, n);
          removed.push(new vscode.Range(row, 0, row, 0));
        }
      }
      for (const state of Object.keys(this.colors) as State[]) editor.setDecorations(this.colors[state], ranges.get(state) ?? []);
      editor.setDecorations(this.deletion, removed);
    }
  }

  private codeLenses(document: vscode.TextDocument) {
    const relative = this.repo?.relative(document.uri);
    if (!relative) return [];
    return (this.byPath.get(relative) ?? []).flatMap(({part, owner, ordinal}) => {
      const state = this.state(owner);
      const c = this.change(owner)!;
      const row = this.row(document, model.hunkLocation(part).start);
      const range = new vscode.Range(row, 0, row, 0);
      const link = (title: string, command: string, args: unknown[]) => new vscode.CodeLens(range, {
        title, command: commands + command, arguments: args,
      });
      const marker = model.stepNumber(ordinal);
      if (ordinal !== 1) return [link(marker + " " + owner + " Open card", "select", [owner, part.id, true])];
      const span = c.hunks.length > 1 ? ` (${ordinal}/${c.hunks.length})` : "";
      return [link(`${marker} ${owner}${span} · ${model.typeLabels[c.type]} · ${icons[state]} ${labels[state]}`,
        "select", [owner, part.id, true]),
      ...(["approved", "revise", "rejected", "hold"] as const).map((item) => link(model.actionLabels[item], "decision", [owner, item])),
      link("Open card", "select", [owner, part.id, true])];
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
  private async compare(uri?: vscode.Uri) {
    const repo = await this.ensure();
    uri ??= vscode.window.activeTextEditor?.document.uri;
    if (!uri) return;
    const relative = repo.relative(uri);
    if (!relative) return;
    const f = this.changedFile(uri);
    const left = this.baselineUri(f?.old_path ?? relative);
    const right = f?.new_mode === "000000" ? uri.with({scheme: baseScheme, query: "empty"}) : uri;
    await vscode.commands.executeCommand("vscode.diff", left, right, path.basename(relative) + " (BASE ↔ Working file)");
  }

  private onCursor(editor: vscode.TextEditor, line?: number) {
    clearTimeout(this.cursor);
    if (this.suppressed || this.pinned || !this.panel || this.map || line === undefined) return;
    const name = this.repo?.relative(editor.document.uri);
    if (!name) return;
    this.cursor = setTimeout(() => {
      if (this.pinned || this.map || this.suppressed || editor.selection.active.line !== line) return;
      const match = this.byPath.get(name)?.find(({part}) => {
        const at = model.hunkLocation(part).start;
        return line + 1 >= Math.min(at, part.new_start || at) && line + 1 <= Math.max(at, part.new_start + part.new_lines - 1);
      });
      if (match && match.owner !== this.active) this.setActive(match.owner);
    }, 150);
  }
  private async reveal(part: Part, line = model.hunkLocation(part).start) {
    if (!this.repo) return;
    const deleted = part.new_mode === "000000";
    const uri = deleted ? this.baselineUri(part.old_path ?? part.path) : this.repo.file(part.path);
    const document = await vscode.workspace.openTextDocument(uri);
    this.suppressed = true;
    try {
      const def = this.panel?.viewColumn === vscode.ViewColumn.One ? vscode.ViewColumn.Two : vscode.ViewColumn.One;
      const source = vscode.window.visibleTextEditors.find((e) => e.document.uri.toString() === uri.toString());
      const editor = await vscode.window.showTextDocument(document, {viewColumn: source?.viewColumn ?? def, preview: false});
      const old = part.lines.find((item) => item.t === "-")?.old_no ?? part.old_start;
      const row = this.row(document, deleted ? old : line);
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
      if (part) await this.reveal(part);
      return;
    }
    const part = repo.forChange(change).find((p) => p.id === hunk) ?? repo.forChange(change)[0];
    if (part) await this.reveal(part);
    this.ensurePanel();
    this.setActive(change.id, guide ? part?.id : undefined);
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
        result.count + " hunk(s) prepared. Give REQUEST.md, review-input.json, and changes.schema.json to your AI.",
        "Copy Request", "Show Files",
      )).then(async (action) => {
        if (action === "Copy Request") await vscode.env.clipboard.writeText(await fs.readFile(result.request, "utf8"));
        if (action === "Show Files") await vscode.commands.executeCommand("revealFileInOS", vscode.Uri.file(result.request));
      }).catch((error) => this.output.appendLine(String(error)));
    }
    return result;
  }

  private async importReview(file?: vscode.Uri) {
    const repo = await this.ensure();
    const from = file ?? (await vscode.window.showOpenDialog({
      title: "Import the AI response", openLabel: "Validate and import",
      defaultUri: vscode.Uri.file(path.join(repo.data, "ai")), filters: {JSON: ["json"]},
      canSelectMany: false, canSelectFolders: false,
    }))?.[0];
    if (!from) return;
    const result = await repo.importCards(from);
    await this.scan();
    this.ensurePanel();
    this.showMap();
    if (this.context.extensionMode !== vscode.ExtensionMode.Test) {
      void vscode.window.showInformationMessage("Imported " + result.count + " review card(s). Select a change in the review map.");
    }
    for (const warning of result.warnings) this.output.appendLine(warning.message);
    return result;
  }

  async open() {
    if (!this.repo) {
      const repo = await this.chooseRepository();
      if (!(await repo.initialized())) return this.prepareReview(undefined, repo);
      await this.attach(repo);
    }
    this.ensurePanel();
    const id = [this.active, this.context.workspaceState.get<string>("activeChange"), this.baselineSelected()]
      .find((candidate) => !!this.change(candidate));
    if (this.change(id)) this.setActive(id!);
    else this.showMap();
  }
  private ensurePanel() {
    if (this.panel) { this.panel.reveal(this.panel.viewColumn ?? vscode.ViewColumn.Beside, true); return; }
    this.install(vscode.window.createWebviewPanel(panelType, "ChangeInbox", {viewColumn: vscode.ViewColumn.Beside, preserveFocus: true}, this.webviewOptions()));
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
<meta name="viewport" content="width=device-width,initial-scale=1"><link nonce="${nonce}" rel="stylesheet" href="${css}"><title>ChangeInbox</title></head>
<body data-test="${this.context.extensionMode === vscode.ExtensionMode.Test}"><div class="panel-layout"><nav class="panel-toolbar" aria-label="Review commands">
<span id="dataset-label" hidden></span><button type="button" data-action="prepare">Prepare AI Review</button><button type="button" data-action="import">Import AI Review</button><button type="button" data-action="map">Review map</button><button type="button" data-action="pin" id="pin" aria-pressed="false">Pin card</button>
<button type="button" data-action="previous">Previous</button><button type="button" data-action="next">Next</button>
<button type="button" data-action="nextPending">Next unreviewed</button></nav>
<article class="review-card" id="review-card" aria-label="Change review"></article></div>
<script nonce="${nonce}" src="${script}"></script></body></html>`;
    const subscriptions = [
      panel.webview.onDidReceiveMessage((message: unknown) => void this.queue(() => this.onMessage(message))),
      panel.onDidChangeViewState(() => { if (panel.visible && this.ready) this.publish(); }),
    ];
    panel.onDidDispose(() => {
      for (const subscription of subscriptions) subscription.dispose();
      this.panel = undefined;
      this.ready = false;
    });
  }
  private setActive(id: string, focus?: string) {
    if (this.active !== id) this.selected = undefined;
    this.active = id;
    this.map = false;
    if (focus) this.selected = focus;
    void this.context.workspaceState.update("activeChange", id);
    this.publish();
  }
  private showMap() { this.ensurePanel(); this.map = true; this.publish(); }
  private togglePin() {
    this.pinned = !this.pinned;
    if (this.ready) void this.panel?.webview.postMessage({type: "pin", value: this.pinned});
  }
  private theme() {
    if (this.ready) void this.panel?.webview.postMessage({type: "theme", kind: vscode.window.activeColorTheme.kind});
  }
  private publish() {
    const panel = this.panel;
    const repo = this.repo;
    if (!panel || !repo || !this.ready) return;
    this.theme();
    const change = this.change(this.active);
    if (!change || this.map) {
      void panel.webview.postMessage({type: "map", ordered: this.order, stories: repo.authored.stories,
        states: Object.fromEntries(this.order.map((c) => [c.id, this.state(c.id)])),
        proofs: Object.fromEntries(this.order.map((c) => [c.id, repo.invariant(c, model.invariantEvidence) ?? null])),
        presentation: repo.presentation});
      return;
    }
    const current = repo.forChange(change);
    const decision = repo.decisions.decisions[change.id];
    const prior = parts(repo.stored);
    const old = decision?.approved_hunks?.length ? decision.approved_hunks :
      (decision?.bound_hunks ?? []).flatMap(({id}) => prior.get(id) ?? []);
    const references = Object.fromEntries(this.order.flatMap((item) => {
      const first = repo.forChange(item)[0];
      return first ? [[item.id, {title: item.title, hunkId: first.id, line: model.hunkLocation(first).start}]] : [];
    }));
    const focusHunk = this.selected;
    this.selected = undefined;
    const view = {...change, walkthrough: change.walkthrough.map((step) => ({
      ...step, hunk: repo.matches.get(step.hunk)?.part.id ?? step.hunk,
    }))};
    void panel.webview.postMessage({type: "show", change: view, hunks: current, decision: decision ?? null,
      stale: this.state(change.id) === "stale", progress: {...this.counts(), references, focusHunk, evidence: repo.evidence[change.id] ?? [], presentation: repo.presentation,
        staleComparisons: {[change.id]: old}, needsRebind: current.length !== change.hunks.length || current.some((p) => !change.hunks.includes(p.id))}});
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
      else if (msg.type === "pin") this.togglePin();
      else if (msg.type === "prepare") await this.prepareReview();
      else if (msg.type === "import") await this.importReview();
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
    if (msg.type === "decide" && msg.id === this.active && !this.map) await this.decide(msg);
    if (msg.type === "reveal") {
      const repo = this.repo;
      const change = this.change(this.active);
      const hunk = repo && change && repo.forChange(change).find((p) => p.id === msg.hunkId);
      if (hunk) await this.reveal(hunk, msg.line);
      else if (repo && change) {
        for (const needed of [...change.requires, ...change.conflicts]) {
          if (repo.forChange(this.change(needed) ?? change)[0]?.id === msg.hunkId) { await this.select(needed); break; }
        }
      }
    }
    if (msg.type === "copyCommand" && msg.cmd) {
      const change = this.change(this.active);
      const archive = change?.unverified.some((item, index) => item.cmd &&
        /^python(?:3(?:\.\d+)?)?\s/u.test(item.cmd) &&
        msg.cmd === `python -m change_review probe ${change.id} unverified ${index + 1}`);
      if (change && (archive || [...change.unverified, ...change.checks].some((item) => item.cmd === msg.cmd))) {
        if (change.checks.some((item) => item.cmd === msg.cmd)) {
          const terminal = vscode.window.createTerminal({name: "ChangeInbox check", cwd: this.repo?.root});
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
      const numericMissing = model.numericGate(this.repo!.proof(change).current);
      if (numericMissing || this.state(id) === "stale") {
        if (await vscode.window.showWarningMessage("Approve after reviewing the changed hunks or missing numeric evidence?", {modal: true}, "Approve") !== "Approve") return;
        override = true;
      }
    }
    await this.decide({type: "decide", id, decision: state, note, overrides: {numeric_impact_unverified: override}});
  }

  private async decide(msg: Request) {
    const repo = await this.ensure();
    const c = this.change(msg.id);
    if (!c) return;
    if (msg.decision === "rejected") {
      const dependents = this.order.filter((item) => item.requires.includes(c.id) && this.state(item.id) === "approved");
      if (dependents.length && await vscode.window.showWarningMessage(
        "Approved change(s) " + dependents.map((item) => item.id).join(", ") + " depend on this change.", {modal: true}, "Reject") !== "Reject") return;
    }
    const expected = repo.decisions;
    const current = repo.forChange(c);
    const record = model.makeDecision(msg, repo.proof(c).current, current, {stale: this.state(c.id) === "stale"});
    if (record.decision === "approved") record.approved_hunks = current;
    await repo.persist({[c.id]: record}, expected);
    this.update();
    this.publish();
  }
  private async approveQueue() {
    const repo = await this.ensure();
    const eligible = mapLogic.quickQueue(this.order, this.state, (change) => repo.invariant(change, model.invariantEvidence));
    if (!eligible.length) return;
    const updates: Record<string, Decision> = {};
    for (const c of eligible) {
      const current = repo.forChange(c);
      const msg = {type: "decide", id: c.id, decision: "approved", note: "", overrides: {numeric_impact_unverified: false}};
      updates[c.id] = {...model.makeDecision(msg, c, current, {stale: false}), approved_hunks: current};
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
        reject(Error("Webview inspection timed out"));
      }, 4000);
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
    return {active: this.active, ready: this.ready, states: Object.fromEntries(this.order.map((c) => [c.id, this.state(c.id)])),
      unclassified: this.repo?.unclassified.length ?? 0};
  }
}

export function activate(context: vscode.ExtensionContext) {
  const review = new Review(context);
  return context.extensionMode === vscode.ExtensionMode.Test ? {state: () => review.testState(), receive: (input: unknown) => review.testReceive(input), rebind: () => review.testRebind(), close: () => review.testClose(), inspect: (action?: string) => review.testInspect(action)} : undefined;
}
