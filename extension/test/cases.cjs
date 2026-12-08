const assert = require("node:assert/strict");
const {execFileSync} = require("node:child_process");
const path = require("node:path");
const vscode = require("vscode");
const {debugRenderer} = require("./feedback-sides.cjs");

exports.run = async ({api, command, root, until}) => {
  const git = (...args) => execFileSync("git", args, {cwd: root.fsPath, encoding: "utf8"}).trim();
  assert.equal(git("remote", "get-url", "--push", "origin"), path.join(path.dirname(root.fsPath), "bare-origin.git"));
  const head = git("rev-parse", "HEAD");
  const staged = git("ls-files", "--stage");
  const driver = await debugRenderer();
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
    const file = vscode.Uri.joinPath(root, "src", "api.mjs");
    const doc = await vscode.workspace.openTextDocument(file);
    const edit = new vscode.WorkspaceEdit();
    edit.insert(file, doc.lineAt(0).range.end, "\nexport const editedByReviewer = true;\n");
    assert.ok(await vscode.workspace.applyEdit(edit));
    await assert.rejects(() => api.receive({type:"caseCommit",id:"C-001"}), /Save all modified/u);
    assert.ok(await doc.save());
    await command("refresh");
    await until(async () => (await api.inspect()).caseAction === "trackEdits", "Edited source was not flagged");
    const linking = api.inspect("caseAction");
    await click("Link and review again");
    await linking;
    await until(async () => (await api.inspect()).caseAction === undefined, "Tracking did not finish");
    assert.equal(api.state().states["C-001"], "stale");
    await api.receive({type:"decide",id:"C-001",decision:"approved",note:"",overrides:{numeric_impact_unverified:true}});
    await until(async () => (await api.inspect()).caseAction === "caseCommit", "Missing reapproved commit action");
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
    assert.match(ref, /^refs\/heads\/changeinbox\/c-001-/u);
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
  } finally { driver.close(); }
};
