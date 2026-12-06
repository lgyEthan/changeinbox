const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {spawnSync, execFileSync} = require("node:child_process");

async function until(read, label) {
  for (let index = 0; index < 100; index += 1) {
    const result = await read();
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail(label);
}

exports.run = async () => {
  const vscode = require("vscode");
  const folder = vscode.workspace.workspaceFolders[0].uri;
  const data = path.join(folder.fsPath, ".change-review/ai");
  const source = vscode.Uri.joinPath(folder, "shifted.js");
  const command = (name, ...args) => vscode.commands.executeCommand("changeReview." + name, ...args);
  await command("prepare", "HEAD");
  const {files} = JSON.parse(fs.readFileSync(path.join(data, "review-input.json"), "utf8"));
  const [addition, replacement, deletion] = files[0].hunks;
  assert.equal(files.length, 1);
  assert.equal(files[0].hunks.length, 3);
  const added = (hunk) => hunk.lines.filter((row) => row.t === "+");
  const removed = (hunk) => hunk.lines.filter((row) => row.t === "-");
  assert.equal(removed(addition).length, 0);
  assert.equal(added(deletion).length, 0);
  const points = [25, 175, 330];
  const [primary, ...landmarks] = points.map((point, index) => ({
    line: added(replacement)[point].new_no, role: "Walkthrough location " + index,
  }));
  const oldLandmarks = points.map((point) => removed(replacement)[point].old_no);
  assert.ok(primary.line > oldLandmarks[0] + 100, "Fixture did not shift the two coordinates");
  const guides = [
    {line: added(addition)[20].new_no},
    {...primary, landmarks},
    {line: deletion.lines.findLast((row) => row.new_no !== null).new_no},
  ];
  const cards = files[0].hunks.map((hunk, index) => ({
    id: "C-00" + (index + 1), title: "Shifted block " + (index + 1),
    type: "behavior", tier: "B", tier_reason: "Changes the reviewed block.", story: "Native diff",
    compat_path: null, numeric_impact: "none", hunks: [hunk.id],
    headline: {changed: "Update a source block.", impact: "The two panes have different line numbers.", decision: "Accept the new block?"},
    problem: {as_is: "The BASE source had different lines.", trigger_example: null, no_example_reason: "Source review fixture.",
      solution: "Review the corresponding block on each side.", basis: "author_explanation"},
    walkthrough: [{hunk: hunk.id, role: "Review the changed block.", before: "Read the BASE block.", ...guides[index]}],
    compare: [], verified: [], unverified: [], alternatives: [], no_alternatives_record: true,
    risk: {symptom: "A wrong source line opens.", how_to_notice: "Compare the highlighted anchor.",
      rollback: "easy", rollback_note: "Restore the BASE lines."},
    requires: [], conflicts: [], checks: [], corrections: [], glossary: [], widget: null,
  }));
  const response = path.join(data, "changes.json");
  fs.writeFileSync(response, JSON.stringify({schema_version: 2, changes: cards}));
  await command("import", vscode.Uri.file(response));
  const api = await vscode.extensions.getExtension("change-review-tools.changeinbox").activate();
  await until(() => api.state().ready, "The review WebView did not start");
  await command("select", "C-001");
  const card = (id, line) => until(async () => {
    const view = await api.inspect();
    return view.id === id && (line === undefined || new RegExp("\\bL" + line + "(?![0-9])", "u").test(view.sourceLocation ?? ""));
  }, "Card or landmark did not follow " + id + (line === undefined ? "" : " L" + line));
  await card("C-001");
  await api.inspect("compareFile");
  const pair = await until(() => vscode.window.tabGroups.all.flatMap((group) => group.tabs)
    .find((tab) => tab.input instanceof vscode.TabInputTextDiff && tab.input.modified.toString() === source.toString())?.input,
  "The native BASE comparison did not open");
  const profile = process.env.CHANGE_REVIEW_SCROLL_PROFILE;
  const port = fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n")[0];
  const pages = () => fetch("http://127.0.0.1:" + port + "/json/list").then((r) => r.json())
    .then((targets) => targets.filter((target) => target.type === "page"));
  const known = new Set((await pages()).map(({id}) => id));
  await vscode.commands.executeCommand("workbench.action.focusSecondEditorGroup");
  await vscode.commands.executeCommand("workbench.action.moveEditorToNewWindow");
  await until(async () => (await pages()).some(({id}) => !known.has(id)), "The card did not detach");
  const editor = (uri) => until(() => vscode.window.visibleTextEditors.find((item) => item.document.uri.toString() === uri.toString()), "Missing native diff side");
  const before = await editor(pair.original);
  const after = await editor(pair.modified);
  const reveal = (side, line) => side.revealRange(side.document.lineAt(line - 1).range, vscode.TextEditorRevealType.InCenter);
  const initialCaret = after.selection.active;
  await new Promise((resolve) => setTimeout(resolve, 400));
  reveal(before, oldLandmarks[1]);
  await card("C-002", landmarks[0].line);
  reveal(after, landmarks[1].line);
  await card("C-002", landmarks[1].line);
  assert.ok(after.selection.active.isEqual(initialCaret), "Viewport following moved the source caret");
  reveal(before, removed(deletion)[40].old_no);
  await card("C-003");
  reveal(after, added(addition)[65].new_no);
  await card("C-001");
  reveal(before, oldLandmarks[2]);
  await card("C-002", landmarks[1].line);
  const originalCursor = new vscode.Position(oldLandmarks[1] - 1, 0);
  before.selection = new vscode.Selection(originalCursor, originalCursor);
  await card("C-002", landmarks[0].line);
  const cursor = new vscode.Position(landmarks[1].line - 1, 0);
  after.selection = new vscode.Selection(cursor, cursor);
  await card("C-002", landmarks[1].line);
  reveal(after, deletion.lines.findLast((row) => row.new_no !== null).new_no);
  await card("C-003");
  reveal(before, addition.lines.findLast((row) => row.old_no !== null).old_no);
  await card("C-001");
  console.log("Shifted native diff passed in a detached review: BASE/current anchors, two landmarks in the same hunk, pure addition/deletion, and caret following.");
};

if (require.main === module) {
  const {VSCODE_EXECUTABLE, CHANGE_REVIEW_TEST_PYTHON = "python"} = process.env;
  if (!VSCODE_EXECUTABLE) throw Error("Set VSCODE_EXECUTABLE to the VS Code Electron executable.");
  const scratch = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "change-review-scroll-"));
  const repo = path.join(scratch, "checkout");
  const profile = path.join(scratch, "profile");
  fs.mkdirSync(repo);
  fs.mkdirSync(path.join(profile, "User"), {recursive: true});
  const git = (...args) => execFileSync("git", args, {cwd: repo, stdio: "pipe"});
  git("init", "-q");
  git("config", "user.name", "Scroll Fixture");
  git("config", "user.email", "fixture@example.invalid");
  const baseline = Array.from({length: 1800}, (_, index) => "// BASE row " + index);
  const write = (lines) => fs.writeFileSync(path.join(repo, "shifted.js"), lines.join("\n") + "\n");
  write(baseline);
  git("add", ".");
  git("commit", "-qm", "BASE");
  const working = [...baseline];
  working.splice(1350, 110);
  working.splice(420, 400, ...Array.from({length: 400}, (_, index) => "// Current replacement " + index));
  working.splice(50, 0, ...Array.from({length: 180}, (_, index) => "// Current insertion " + index));
  write(working);
  fs.writeFileSync(path.join(profile, "User", "settings.json"), JSON.stringify({
    "workbench.startupEditor": "none", "window.restoreWindows": "none", "update.mode": "none",
    "telemetry.telemetryLevel": "off", "security.workspace.trust.enabled": false,
    "extensions.autoUpdate": false, "git.autofetch": false, "changeReview.python": CHANGE_REVIEW_TEST_PYTHON,
    "diffEditor.hideUnchangedRegions.enabled": false,
  }));
  const run = spawnSync(VSCODE_EXECUTABLE, [repo, "--user-data-dir", profile, "--extensions-dir", path.join(scratch, "extensions"),
    "--remote-debugging-port=0", "--remote-debugging-address=127.0.0.1", "--skip-welcome", "--disable-workspace-trust",
    "--extensionDevelopmentPath=" + path.resolve(__dirname, ".."), "--extensionTestsPath=" + __filename,
  ], {env: {...process.env, CHANGE_REVIEW_SCROLL_PROFILE: profile}, stdio: "inherit", timeout: 180000});
  console.log("Shifted-diff integration profile:", scratch);
  if (run.error) console.error(run.error);
  process.exitCode = run.status ?? 1;
}
