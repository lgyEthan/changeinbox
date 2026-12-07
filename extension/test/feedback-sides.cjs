const assert = require("node:assert/strict");
const {readFile, writeFile} = require("node:fs/promises");
const path = require("node:path");
const vscode = require("vscode");

async function until(test, message) {
  for (let index = 0; index < 220; index++) {
    if (await test()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.fail(message);
}

async function debugRenderer() {
  let port;
  await until(async () => {
    port = await readFile(path.join(process.env.CHANGE_REVIEW_TEST_PROFILE, "DevToolsActivePort"), "utf8")
      .then((value) => value.split("\n")[0], () => null);
    return Number(port) > 0;
  }, "Missing VS Code debug port");
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const workbench = targets.find((target) => target.type === "page" && target.url.includes("workbench"));
  assert.ok(workbench, "Missing VS Code workbench target");
  const socket = new WebSocket(workbench.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, {once: true});
    socket.addEventListener("error", reject, {once: true});
  });
  let id = 0;
  const call = (method, params) => new Promise((resolve, reject) => {
    const key = ++id;
    const timer = setTimeout(() => reject(Error(`No renderer reply for ${method}`)), 4000);
    const receive = (event) => {
      const result = JSON.parse(event.data);
      if (result.id !== key) return;
      clearTimeout(timer);
      socket.removeEventListener("message", receive);
      if (result.error) reject(Error(result.error.message));
      else resolve(result.result);
    };
    socket.addEventListener("message", receive);
    socket.send(JSON.stringify({id: key, method, params}));
  });
  async function key(name, keyCode) {
    const event = {key: name, code: name, windowsVirtualKeyCode: keyCode};
    await call("Input.dispatchKeyEvent", {type: "keyDown", ...event});
    await call("Input.dispatchKeyEvent", {type: "keyUp", ...event});
  }
  const hasPrompt = async (text) => (await call("Runtime.evaluate", {returnByValue: true, expression:
    `Array.from(document.querySelectorAll('.quick-input-widget')).some(el => el.offsetWidth && el.textContent.includes(${JSON.stringify(text)}))`,
  })).result.value;
  return {call, key, hasPrompt, close: () => socket.close()};
}

function card(id, file) {
  return {id, title: `Review ${file.path}`, type: "behavior", tier: "B", tier_reason: "The route or timeout differs.",
    story: file.path, compat_path: null, numeric_impact: "none", hunks: file.hunks.map(({id}) => id),
    headline: {changed: "The service uses new defaults.", impact: "Clients can see updated results.", decision: "Adopt the new defaults?"},
    problem: {as_is: "The previous route timed out early.", trigger_example: null, no_example_reason: "The local fixture records configuration only.",
      solution: "Use the new route file and timeout.", basis: "author_explanation"},
    walkthrough: file.hunks.map(({id}) => ({hunk: id, role: "Read the changed default.", before: "The previous value was shorter."})),
    compare: [], verified: [], unverified: [], requires: [], conflicts: [], alternatives: [], no_alternatives_record: true,
    risk: {symptom: "Clients may time out.", how_to_notice: "Check the first request.", rollback: "easy", rollback_note: "Restore the previous service defaults."},
    checks: [], corrections: [], glossary: [], widget: null};
}

async function run() {
  const root = vscode.workspace.workspaceFolders[0].uri;
  const review = path.join(root.fsPath, ".change-review");
  const command = (name, ...args) => vscode.commands.executeCommand("changeReview." + name, ...args);
  const source = () => vscode.window.tabGroups.all.find((group) => group.viewColumn === vscode.ViewColumn.One).activeTab.input;
  await command("prepare", "HEAD");
  const input = JSON.parse(await readFile(path.join(review, "ai", "review-input.json"), "utf8"));
  const cards = input.files.map((file, index) => card(`C-${String(index + 1).padStart(3, "0")}`, file));
  const reply = path.join(review, "ai", "changes.json");
  await writeFile(reply, JSON.stringify({schema_version: 2, changes: cards}));
  await command("import", vscode.Uri.file(reply));
  const api = await vscode.extensions.getExtension("change-review-tools.changeinbox").activate();
  assert.equal(input.files.find((file) => file.path === "src/renamed-route.mjs").old_path, "src/old-route.mjs");
  const renderer = await debugRenderer();
  const focusDiffSide = async (uri, pane) => {
    await renderer.call("Page.bringToFront");
    await until(async () => {
      if (vscode.window.activeTextEditor?.document.uri.toString() === uri) return true;
      const selector = `.monaco-diff-editor .editor.${pane} .view-lines`;
      const position = (await renderer.call("Runtime.evaluate", {returnByValue: true, expression: `
        Array.from(document.querySelectorAll(${JSON.stringify(selector)})).map(editor => {
          const rect = editor.getBoundingClientRect();
          if (rect.width < 40 || rect.height < 40) return null;
          const x = rect.left + 30, y = rect.top + 20;
          return editor.contains(document.elementFromPoint(x, y)) ? {x, y} : null;
        }).find(Boolean)`})).result.value;
      if (!position) return false;
      await renderer.call("Input.dispatchMouseEvent", {type: "mousePressed", button: "left", clickCount: 1, ...position});
      await renderer.call("Input.dispatchMouseEvent", {type: "mouseReleased", button: "left", clickCount: 1, ...position});
      return false;
    }, "VS Code did not activate the " + pane.toLowerCase() + " diff side of " + uri);
  };
  const saveQuestion = async (label, question) => {
    const request = command("noteLine");
    await until(() => renderer.hasPrompt(label), "Missing note prompt for " + label);
    await renderer.key("ArrowDown", 40);
    await renderer.key("Enter", 13);
    await until(() => renderer.hasPrompt("Explain"), "Missing question input");
    await renderer.call("Input.insertText", {text: question});
    await renderer.key("Enter", 13);
    await request;
    await until(async () => (await api.inspect()).feedback?.includes(question), "The note did not render");
    return JSON.parse(await readFile(path.join(review, "feedback.json"), "utf8")).notes.find((note) => note.text === question);
  };
  try {
    for (const name of ["src/api.mjs", "src/renamed-route.mjs"]) {
      const index = input.files.findIndex((file) => file.path === name);
      const file = input.files[index];
      const current = vscode.Uri.joinPath(root, name);
      const expectedPath = file.old_path ?? file.path;
      const hunk = file.hunks.find((hunk) => hunk.lines.some((row) => row.t === "-" && row.text.includes("timeout = 1000")));
      const removed = hunk.lines.find((row) => row.t === "-" && row.text.includes("timeout = 1000"));
      await command("select", cards[index].id);
      await command("compare", current);
      assert.ok(source() instanceof vscode.TabInputTextDiff);
      const original = source().original;
      assert.equal(original.fsPath, path.join(root.fsPath, expectedPath));
      await focusDiffSide(original.toString(), "original");
      const editor = vscode.window.activeTextEditor;
      editor.selection = new vscode.Selection(removed.old_no - 1, 0, removed.old_no - 1, 0);
      assert.match(editor.document.lineAt(editor.selection.active.line).text, /timeout = 1000/u);
      const question = `What replaces the former timeout in ${name}?`;
      const saved = await saveQuestion("BASE · " + path.basename(expectedPath), question);
      assert.ok((await api.inspect()).feedback.includes(`BASE · ${path.basename(expectedPath)} L${removed.old_no}`));
      assert.ok(saved);
      assert.equal(saved.side, "old");
      assert.equal(saved.path, expectedPath);
      assert.equal(saved.line, removed.old_no);
      assert.equal(saved.offset, removed.old_no - hunk.old_start);
      const handoff = await command("exportFeedback");
      const packet = JSON.parse(await readFile(handoff.data, "utf8"));
      const exported = packet.notes.find((note) => note.id === saved.id);
      assert.equal(exported.side, "old");
      assert.equal(exported.path, expectedPath);
      assert.equal(exported.current_line, removed.old_no);
      await api.inspect("revealBaseNote");
      await until(() => source() instanceof vscode.TabInputText && source().uri.toString() === original.toString(),
        "The card note did not reopen the BASE document");
      const reopened = vscode.window.visibleTextEditors.find((editor) => editor.document.uri.toString() === original.toString());
      assert.equal(reopened.selection.active.line + 1, removed.old_no);
      await api.inspect("compareFile");
      await until(() => source() instanceof vscode.TabInputTextDiff, "The card did not enable diff mode");
      await api.inspect("revealBaseNote");
      await until(() => source() instanceof vscode.TabInputTextDiff && vscode.window.visibleTextEditors.some((editor) =>
        editor.document.uri.toString() === original.toString() && editor.selection.active.line + 1 === removed.old_no),
      "The note did not return to its original line in diff mode");
      if (file.old_path) {
        const added = hunk.lines.find((row) => row.t === "+" && row.text.includes("timeout = 2000"));
        await focusDiffSide(current.toString(), "modified");
        const modified = vscode.window.activeTextEditor;
        modified.selection = new vscode.Selection(added.new_no - 1, 0, added.new_no - 1, 0);
        const working = await saveQuestion("Working tree · " + path.basename(name), "Why use the new timeout after the rename?");
        assert.equal(working.side, "new");
        assert.equal(working.path, name);
        assert.equal(working.line, added.new_no);
        assert.equal(working.offset, added.new_no - hunk.new_start);
        assert.notEqual(working.line, removed.old_no);
        await focusDiffSide(current.toString(), "modified");
        const line = added.new_no - 1;
        const text = modified.document.lineAt(line).text;
        const start = text.indexOf("timeout");
        assert.ok(start >= 0);
        for (const [cmd,kind,label] of [["explainSelection","question","Explain"],["reviseSelection","revision","Revise"],
                                      ["understandSelection","understood",""]]) {
          modified.selection = new vscode.Selection(line,start,line,start+7);
          const pending = command(cmd);
          if (label) {
            await until(() => renderer.hasPrompt(label), "No input for " + cmd);
            await renderer.call("Input.insertText", {text:label+" this selected name"});
            await renderer.key("Enter",13);
          }
          await pending;
          const last = JSON.parse(await readFile(path.join(review,"feedback.json"),"utf8")).notes.at(-1);
          assert.equal(last.kind,kind);
          assert.equal(last.path,name);
          assert.equal(last.selection.selected_text,"timeout");
          assert.equal(last.selection.start_line,added.new_no);
        }
        modified.selection = new vscode.Selection(0,0,line,start+7);
        await assert.rejects(()=>command("understandSelection"),/reviewed line/);
        console.log("Selection actions passed: question, revision, understood, rejected cross-step selection.");
      }
      await api.inspect("compareFile");
      await until(() => source() instanceof vscode.TabInputText, "The card did not restore source mode");
    }
  } finally {
    renderer.close();
  }
  console.log("VS Code feedback passed: BASE notes on modified files, both notes on renamed files, and exact BASE reopening.");
}

exports.debugRenderer = debugRenderer;
exports.run = run;
