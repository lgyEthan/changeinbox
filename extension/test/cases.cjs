const assert = require("node:assert/strict");
const {execFileSync} = require("node:child_process");
const {readFile, writeFile} = require("node:fs/promises");
const path = require("node:path");
const vscode = require("vscode");
const {debugRenderer} = require("./feedback-sides.cjs");

exports.run = async ({api, command, root, until}) => {
  const git = (...args) => execFileSync("git", args, {cwd: root.fsPath, encoding: "utf8"}).trim();
  assert.equal(git("remote", "get-url", "--push", "origin"), path.join(path.dirname(root.fsPath), "bare-origin.git"));
  const head = git("rev-parse", "HEAD");
  const staged = git("ls-files", "--stage");
  const driver = await debugRenderer();
  const review = path.join(root.fsPath, ".change-review");
  const click = async label => {
    await until(() => driver.hasPrompt(label), "Missing action " + label, 9000).catch(async err => {
      console.log("Picker", (await driver.call("Runtime.evaluate", {expression:
        "document.querySelector('.quick-input-widget')?.innerText", returnByValue:true})).result.value);
      throw err;
    });
    console.log("Selected", label);
    await driver.key("ArrowDown", 40);
    await driver.key("Enter", 13);
  };
  try {
    assert.equal((await api.inspect()).caseAction, undefined);
    await api.inspect("approve");
    await until(async () => (await api.inspect()).caseAction === "caseCommit", "Missing commit action");
    const updated = JSON.parse(await readFile(path.join(review, "changes.json"), "utf8"));
    const route = updated.changes.find(c => c.id === "C-001");
    route.headline.impact = "Calls now use /v2/tasks.";
    route.unverified = [{claim:"The service responds to the new path.", how_to_verify:"Run the route integration check.", cmd:"npm test"}];
    const updatedPath = path.join(review, "ai", "updated.json");
    await writeFile(updatedPath, JSON.stringify(updated));
    await command("import", vscode.Uri.file(updatedPath));
    await command("select", "C-001");
    await until(async () => (await api.inspect()).approvalDelta?.includes("Explanation updated"), "Explanation delta did not render");
    assert.match((await api.inspect()).approvalDelta, /Evidence or AI answer updated/u);
    const file = vscode.Uri.joinPath(root, "src", "api.mjs");
    const doc = await vscode.workspace.openTextDocument(file);
    const edit = new vscode.WorkspaceEdit();
    edit.insert(file, doc.lineAt(0).range.end, "\nexport const editedByReviewer = true;\n");
    assert.ok(await vscode.workspace.applyEdit(edit));
    await assert.rejects(() => api.receive({type:"caseCommit",id:"C-001"}), /Save all modified/u);
    assert.ok(await doc.save());
    await command("refresh");
    await until(async () => (await api.inspect()).caseAction === "trackEdits", "Edited source was not flagged");
    assert.match((await api.inspect()).approvalDelta, /Since your last approval.*Edited.*src\/api\.mjs/u);
    const linking = api.inspect("caseAction");
    await click("Link and review again");
    await linking;
    await until(async () => (await api.inspect()).caseAction === undefined, "Tracking did not finish");
    assert.equal(api.state().states["C-001"], "stale");
    await api.receive({type:"decide",id:"C-001",decision:"approved",note:"",overrides:{numeric_impact_unverified:true}});
    await until(async () => (await api.inspect()).caseAction === "caseCommit", "Missing reapproved commit action");
    assert.equal((await api.inspect()).approvalDelta, null);
    const publishing = api.inspect("caseAction");
    await until(() => driver.hasPrompt("commit message"), "No commit message field");
    await driver.call("Runtime.evaluate", {expression: "document.querySelector('.quick-input-widget input').select()"});
    await driver.call("Input.insertText", {text:"Test reviewer message"});
    await driver.key("Enter", 13);
    await click("Proceed despite warnings");
    await click("Test isolated code");
    await until(() => driver.hasPrompt("Project test command"), "No test command input");
    await driver.call("Input.insertText", {text:process.env.CHANGE_REVIEW_TEST_PYTHON +
      ' -c "from pathlib import Path; s=Path(\'src/api.mjs\').read_text(); assert \'editedByReviewer\' in s and \'timeout = 1000\' in s"'});
    await driver.key("Enter", 13);
    await click("Run this command");
    await click("Test passed");
    await publishing;
    const reports = await vscode.workspace.fs.readDirectory(vscode.Uri.joinPath(root, ".change-review", "reports"));
    assert.ok(reports.some(([name]) => name.startsWith("case-test-")));
    await until(() => git("ls-remote", "--heads", "origin").length > 0, "No isolated push", 30000);
    const [oid, ref] = git("ls-remote", "--heads", "origin").split(/\s+/u);
    assert.match(ref, /^refs\/heads\/patchhutch\/c-001-/u);
    assert.equal(git("show", "-s", "--format=%s", oid), "Test reviewer message");
    const source = git("show", oid+":src/api.mjs");
    assert.ok(source.includes("/v2/tasks") && source.includes("editedByReviewer = true"));
    assert.ok(source.includes("timeout = 1000") && !source.includes("timeout = 3000"));
    assert.equal(git("show", oid+":README.md"), "# Local service");
    assert.equal(git("rev-parse", "HEAD"), head);
    assert.equal(git("ls-files", "--stage"), staged);
    const reset = new vscode.WorkspaceEdit();
    const start = doc.getText().indexOf("timeout = 3000");
    assert.ok(start >= 0);
    reset.replace(file, new vscode.Range(doc.positionAt(start), doc.positionAt(start + 14)), "timeout = 1000");
    assert.ok(await vscode.workspace.applyEdit(reset));
    await doc.save();
    await command("refresh");
    await until(async () => (await api.inspect()).caseAction === "trackEdits", "Revert not detected");
    const reverting = api.inspect("caseAction");
    await click("Confirm I reverted this edit");
    await click("Link and review again");
    await reverting;
    const history = await vscode.workspace.fs.readDirectory(vscode.Uri.joinPath(root, ".change-review", "history"));
    assert.ok(history.length >= 2);
    const records = await Promise.all(history.map(async ([name]) => JSON.parse(Buffer.from(
      await vscode.workspace.fs.readFile(vscode.Uri.joinPath(root, ".change-review", "history", name))).toString())));
    assert.ok(records.some(record => record.transitions?.["C-003"]?.length === 0));
    console.log("Real VS Code case commit passed: dirty guard, multiline edit, reapproval, message, test, override, local bare push and revert.");

    await command("select", "C-001");
    assert.ok((await api.inspect()).regroupAction);
    const regrouping = api.inspect("caseRegroup");
    await until(() => driver.hasPrompt("Select the code steps to move"), "Missing code step picker");
    const checkbox = await driver.call("Runtime.evaluate", {returnByValue: true, expression:
      "(() => { const row = document.querySelector('.quick-input-widget .quick-input-list .monaco-list-row');" +
      "const box = row?.querySelector('input[type=checkbox], [role=checkbox]'); if (!box) return false; box.click(); return true; })()"});
    assert.ok(checkbox.result.value);
    await driver.key("Enter", 13);
    await until(() => driver.hasPrompt("Move the selected steps to"), "Missing destination picker");
    await driver.call("Input.insertText", {text:"C-002"});
    await driver.key("Enter", 13);
    await click("Move and review again");
    await regrouping;
    await until(async () => (await api.inspect()).id === "C-002", "Case was not regrouped in the Extension Host");
    assert.equal(api.state().states["C-001"], undefined);
    assert.notEqual(api.state().states["C-002"], "approved");
    assert.equal(git("rev-parse", "HEAD"), head);
    assert.equal(git("ls-files", "--stage"), staged);
    console.log("Real VS Code regroup passed: code picker, destination, diff preview, fresh review and unchanged staging.");

    const regrouped = JSON.parse(await readFile(path.join(review, "changes.json"), "utf8"));
    regrouped.changes.find(c => c.id === "C-004").requires = ["C-002"];
    await writeFile(updatedPath, JSON.stringify(regrouped));
    await command("import", vscode.Uri.file(updatedPath));
    for (const id of ["C-002", "C-004"]) {
      await command("select", id);
      await api.receive({type:"decide",id,decision:"approved",note:"",overrides:{numeric_impact_unverified:true}});
    }
    const publishingSeries = command("caseSeries");
    await until(() => driver.hasPrompt("Select approved cases for ordered commits"), "Missing series picker");
    const marked = await driver.call("Runtime.evaluate", {returnByValue: true, expression:
      "[...document.querySelectorAll('.quick-input-widget .quick-input-list .monaco-list-row')]" +
      ".filter(r => r.textContent.includes('C-002')).map(r => r.querySelector('input[type=checkbox], [role=checkbox]'))" +
      ".filter(Boolean).map(box => { box.click(); return true; }).length"});
    assert.equal(marked.result.value, 1);
    await driver.key("Enter", 13);
    await until(() => driver.hasPrompt("Commit message · 1"), "Missing prerequisite commit message");
    await driver.key("Enter", 13);
    await until(() => driver.hasPrompt("Write the final commit message"), "Missing final commit message");
    await driver.key("Enter", 13);
    await click("Test every commit");
    await until(() => driver.hasPrompt("Project test command"), "Missing cumulative test command");
    await driver.call("Input.insertText", {text:process.env.CHANGE_REVIEW_TEST_PYTHON +
      ' -c "from pathlib import Path; assert \'/v2/tasks\' in Path(\'src/api.mjs\').read_text(); print(Path(\'client.env\').read_text().strip())"'});
    await driver.key("Enter", 13);
    await click("Run this command");
    await click("Test passed");
    await publishingSeries;
    const remoteStack = git("ls-remote", "--heads", "origin", "patchhutch/stack-*");
    const [seriesTip, seriesRef] = remoteStack.split(/\s+/u);
    assert.match(seriesRef, /^refs\/heads\/patchhutch\/stack-/u);
    assert.equal(git("rev-parse", seriesTip + "^^"), head);
    assert.equal(git("show", seriesTip + "^:client.env"), "TASK_ROUTE=v1");
    assert.equal(git("show", seriesTip + ":client.env"), "TASK_ROUTE=v2");
    console.log("Real VS Code series passed: selected cases, separate messages, per-commit tests and exact bare push.");

    const output = new vscode.EventEmitter();
    let input = "";
    const terminal = vscode.window.createTerminal({name:"Existing AI test chat", pty:{
      onDidWrite: output.event, open() {}, close() {}, handleInput: text => { input += text; },
    }});
    try {
      terminal.show();
      const staging = command("stageHandoff");
      await until(() => driver.hasPrompt("Existing AI test chat"), "Missing existing chat picker");
      await driver.key("Enter", 13);
      await staging;
      await until(() => input.includes("PROMPT.txt"), "The handoff did not reach the selected terminal");
      assert.match(input, /round-[a-f0-9]{32}\/PROMPT\.txt/u);
      assert.doesNotMatch(input, /[\r\n]/u);
    } finally {
      terminal.dispose();
      output.dispose();
    }
    console.log("Real VS Code terminal handoff passed: selected session received one draft line without Enter.");
  } finally { driver.close(); }
};
