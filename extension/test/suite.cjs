const assert = require("node:assert/strict");
const {readFile, writeFile} = require("node:fs/promises");
const path = require("node:path");
const vscode = require("vscode");

async function until(test, message) {
  for (let i = 0; i < 100; i++) {
    if (await test()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.fail(message);
}

function responseFor(input) {
  const changes = input.files.flatMap((file) => file.hunks.map((hunk) => {
    const code = file.path === "src/api.mjs";
    const id = code ? "C-001" : "C-002";
    return {
      id, title: code ? "Use the v2 tasks route" : "Document the tasks route", type: code ? "api" : "refactor",
      tier: code ? "A" : "C", tier_reason: code ? "Current callers get a new URL." : "Documentation only.",
      story: "Tasks route", compat_path: null, numeric_impact: "none", hunks: [hunk.id],
      headline: {changed: code ? "The function returns a URL under /v2." : "The README points to the new route.",
        impact: code ? "The path moves from /v1/tasks to /v2/tasks." : "Runtime output is unaffected.",
        decision: code ? "Should callers switch to /v2/tasks?" : "Is the route description clear enough?"},
      problem: {as_is: "The baseline points to v1.", trigger_example: null, no_example_reason: "Route availability was not tested.",
        solution: "Point callers to v2.", basis: "author_explanation"},
      walkthrough: [{hunk: hunk.id, role: code ? "Select the route returned to callers." : "Tell users where to look.",
        before: code ? "Returned the v1 tasks route." : "No route guidance."}],
      compare: code ? [{item: "Function arguments", before: "none", after: "none", changes: "no"}] : [],
      verified: [], unverified: [], alternatives: [], no_alternatives_record: true,
      risk: {symptom: "A caller receives a 404.", how_to_notice: "Compare HTTP status for both endpoints.",
        rollback: "easy", rollback_note: "Restore the previous URL."},
      requires: [], conflicts: [], checks: [], corrections: [], glossary: [], widget: null,
    };
  }));
  return {schema_version: 2, changes};
}

async function run() {
  const ext = vscode.extensions.getExtension("change-review-tools.changeinbox");
  const root = vscode.workspace.workspaceFolders[0].uri;
  const dir = path.join(root.fsPath, ".change-review");
  const command = (name, ...args) => vscode.commands.executeCommand("changeReview." + name, ...args);
  if (process.env.CHANGE_REVIEW_TEST_DEMO === "1") {
    await command("import", vscode.Uri.file(path.join(dir, "ai", "changes.json")));
    const api = await ext.activate();
    assert.equal(Object.keys(api.state().states).length, 2);
    await until(() => api.state().ready, "The demo Webview did not load");
    await command("select", "C-001");
    await until(async () => (await api.inspect()).id === "C-001", "The example card did not render");
    const dom = await api.inspect("openOutput");
    assert.match(dom.count, /Verified 1/u);
    assert.deepEqual(JSON.parse(dom.output), {
      before: {default: 1000, override: 500}, after: {default: 3000, override: 500},
    });
    await api.inspect("approve");
    await until(() => api.state().states["C-001"] === "approved", "The example could not be approved");
    console.log("Public example passed: Korean cards imported, timeout measurements opened in the Webview, approval saved.");
    return;
  }
  await command("prepare", "HEAD");
  const api = await ext.activate();
  assert.match(await readFile(path.join(dir, "ai/REQUEST.md"), "utf8"), /Return one JSON document/u);
  const raw = JSON.parse(await readFile(path.join(dir, "ai/review-input.json"), "utf8"));
  assert.equal(raw.files.length, 2);
  await readFile(path.join(dir, "ai/changes.schema.json"));
  const response = path.join(dir, "ai/changes.json");
  await writeFile(response, JSON.stringify({schema_version: 1}));
  await assert.rejects(() => command("import", vscode.Uri.file(response)));
  await assert.rejects(() => readFile(path.join(dir, "changes.json")), {code: "ENOENT"});
  await writeFile(response, JSON.stringify(responseFor(raw)));
  await command("import", vscode.Uri.file(response));
  assert.equal(Object.keys(api.state().states).length, 2);
  assert.equal(api.state().unclassified, 0);
  await until(() => api.state().ready, "The Webview did not load");
  await command("select", "C-001");
  await until(async () => (await api.inspect()).id === "C-001", "The imported card did not render");
  const source = vscode.Uri.joinPath(root, "src/api.mjs");
  const codeLens = await vscode.commands.executeCommand("vscode.executeCodeLensProvider", source);
  assert.ok(codeLens.some((item) => item.command.title.includes("C-001")));
  await api.inspect("approve");
  await until(() => api.state().states["C-001"] === "approved", "The Approve button did not update state");
  let decisions = JSON.parse(await readFile(path.join(dir, "decisions.json"), "utf8"));
  assert.equal(decisions.decisions["C-001"].decision, "approved");
  await command("select", "C-002");
  await until(async () => (await api.inspect()).id === "C-002", "The documentation card did not render");
  await api.inspect("revise");
  await until(() => api.state().states["C-002"] === "revise", "The revision button did not update state");
  decisions = JSON.parse(await readFile(path.join(dir, "decisions.json"), "utf8"));
  assert.equal(decisions.decisions["C-002"].note, "Name the route.");
  const editor = await vscode.window.showTextDocument(source, vscode.ViewColumn.One);
  await editor.edit((edit) => edit.replace(editor.document.lineAt(0).range, "export const getPath = () => '/v3/tasks';"));
  await editor.document.save();
  await until(() => api.state().states["C-001"] === "stale", "Edited source did not invalidate approval");
  console.log("VS Code passed: fresh Git checkout → handoff → validated JSON import → JavaScript CodeLens → approve or revise → stale on edit");
}

exports.run = run;
