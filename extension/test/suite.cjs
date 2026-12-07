const assert = require("node:assert/strict");
const {readFile, writeFile} = require("node:fs/promises");
const path = require("node:path");
const vscode = require("vscode");

async function until(test, message, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await test()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.fail(message);
}

async function checkCompactDisclosure(api, command) {
  const profile = process.env.CHANGE_REVIEW_TEST_PROFILE;
  if (!profile) return;
  let port;
  await until(async () => {
    port = await readFile(path.join(profile, "DevToolsActivePort"), "utf8")
      .then((value) => value.split("\n")[0], () => null);
    return Number(port) > 0;
  }, "The isolated VS Code debug port did not start");
  const targets = await (await fetch("http://127.0.0.1:" + port + "/json/list")).json();
  const page = targets.find((target) => target.type === "page" && target.url.includes("workbench"));
  assert.ok(page, "The VS Code workbench renderer was not available");
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, {once: true});
    socket.addEventListener("error", reject, {once: true});
  });
  let sequence = 0;
  const devtools = (method, params) => new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => {
      socket.removeEventListener("message", receive);
      reject(Error("No response from VS Code renderer for " + method));
    }, 5000);
    function receive(event) {
      const response = JSON.parse(event.data);
      if (response.id !== id) return;
      clearTimeout(timer);
      socket.removeEventListener("message", receive);
      if (response.error) reject(Error(response.error.message));
      else resolve(response.result);
    }
    socket.addEventListener("message", receive);
    socket.send(JSON.stringify({id, method, params}));
  });
  const key = async (key, code, keyCode) => {
    const fields = {key, code, windowsVirtualKeyCode: keyCode};
    const text = key === "Enter" ? "\r" : key;
    await devtools("Input.dispatchKeyEvent", {type: "keyDown", ...fields, text, unmodifiedText: text});
    await devtools("Input.dispatchKeyEvent", {type: "keyUp", ...fields});
  };
  const waitFor = (label, match) => until(async () => match(await api.inspect()), label);
  async function focusCard() {
    await devtools("Page.bringToFront");
    await vscode.commands.executeCommand("workbench.action.focusSecondEditorGroup");
    // Enter the embedded editor through its non-interactive margin before focusing a control.
    const {result} = await devtools("Runtime.evaluate", {expression:
      "Array.from(document.querySelectorAll('iframe')).map(f=>f.getBoundingClientRect().toJSON()).filter(r=>r.width>0 && r.height>0)", returnByValue: true});
    assert.equal(result.value.length, 1, "Expected only the ChangeInbox webview in the test window");
    const rect = result.value[0];
    if (rect) {
      const point = {x: rect.x + 4, y: rect.y + rect.height / 2, button: "left", clickCount: 1};
      await devtools("Input.dispatchMouseEvent", {...point, type: "mousePressed"});
      await devtools("Input.dispatchMouseEvent", {...point, type: "mouseReleased"});
    }
    await until(async () => {
      const state = await api.inspect("focusProblem");
      return state.focusedWindow && state.problemSummaryFocused;
    }, "Focus did not reach the summary in the foreground webview");
  }
  const layout = await vscode.commands.executeCommand("vscode.getEditorLayout");
  const short = (on) => vscode.commands.executeCommand("vscode.setEditorLayout", on
    ? {orientation: 1, groups: [{size: 0.55}, {size: 0.45}]} : layout);
  try {
    await waitFor("The full-height panel did not start expanded", (state) => state.viewportHeight > 650 && state.problemOpen);
    await short(true);
    await waitFor("The shortened panel did not fold its background", (state) => state.viewportHeight <= 650 && state.problemOpen === false);
    await focusCard();
    await key("Enter", "Enter", 13);
    await waitFor("Enter did not open the native summary", (state) => state.problemOpen && state.problemSummaryFocused);
    await command("refresh");
    await waitFor("Refresh lost the open choice or summary focus", (state) => state.problemOpen && state.problemSummaryFocused);
    await short(false);
    await waitFor("A resize lost the open choice", (state) => state.viewportHeight > 650 && state.problemOpen);
    await focusCard();
    await key(" ", "Space", 32);
    await waitFor("Space did not close the native summary", (state) => state.problemOpen === false && state.problemSummaryFocused);
    await command("refresh");
    await waitFor("Refresh reopened the explicitly closed background", (state) => state.problemOpen === false && state.problemSummaryFocused);
    await short(true);
    await waitFor("A brief panel resize lost the closed choice", (state) => state.viewportHeight <= 650 && state.problemOpen === false);
    await short(false);
    await waitFor("The tall panel did not preserve the closed choice", (state) => state.viewportHeight > 650 && state.problemOpen === false);
    console.log("VS Code compact layout passed: actual viewport resized, Enter and Space toggled the native summary, focus and both choices survived refresh.");
  } finally {
    await short(false);
    socket.close();
  }
}

function responseFor(input) {
  const changes = input.files.flatMap((file) => file.hunks.map((hunk) => {
    const code = file.path === "src/api.mjs";
    const id = code ? "C-001" : "C-002";
    const change = {
      id, title: code ? "Use the v2 tasks route" : "Document the tasks route", type: code ? "api" : "refactor",
      tier: code ? "A" : "C", tier_reason: code ? "Current callers get a new URL." : "Documentation only.",
      story: "Tasks route", review_group: code ? "Client" : "Documentation", compat_path: null, numeric_impact: "none", hunks: [hunk.id],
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
    if (code && hunk.new_start > 100) return {
      ...change, id: "C-003", title: "Set the timeout to three seconds", type: "behavior",
      tier_reason: "Requests can wait longer by default.", requires: ["C-001"],
      require_reasons: [{id: "C-001", reason: "The timeout covers requests made to the v2 route."}],
      related: [{id: "C-001", reason: "Find the endpoint whose request budget changes here."}],
      headline: {changed: "Requests can wait three seconds.", impact: "The default changes from 1000 to 3000 ms.",
        decision: "Should requests have a three-second budget?"},
      problem: {...change.problem, as_is: "Requests timed out after one second.", no_example_reason: "This is a test fixture.",
        solution: "Raise the budget to three seconds."},
      walkthrough: [{hunk: hunk.id, role: "Set the default request budget.", before: "The budget was one second.",
        landmarks: [{line: hunk.new_start, role: "Read the guidance before the timeout declaration."}]}],
    };
    if (file.path === "client.env") return {
      ...change, id: "C-004", title: "Configure the client route", type: "behavior", tier: "B",
      tier_reason: "Clients select a different route by default.", story: "Client deployment", review_group: "Deployment",
      headline: {changed: "The client selects the v2 route.", impact: "The default environment points to the v2 service.",
        decision: "Should new client deployments use the v2 route?"},
      problem: {...change.problem, solution: "Set TASK_ROUTE to v2."},
      walkthrough: [{hunk: hunk.id, role: "Set the route used on client startup.", before: "The client started with v1."}],
      conflicts: ["C-003"], related: [{id: "C-001", reason: "Follow TASK_ROUTE to the service endpoint."}],
    };
    return {...change, release_unit: "Route and instructions",
      release_reason: "The application and its documentation publish the same URL.",
      ...(code ? {related: [{id: "C-003", reason: "Continue into the request timing check."}]} : {}),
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
    const ko = process.env.CHANGE_REVIEW_TEST_LOCALE === "ko";
    await command("import", vscode.Uri.file(path.join(dir, "ai", "changes.json")));
    const api = await ext.activate();
    assert.equal(Object.keys(api.state().states).length, 4);
    await until(() => api.state().ready, "The demo Webview did not load");
    await command("select", "C-001");
    await until(async () => (await api.inspect()).id === "C-001", "The example card did not render");
    const dom = await api.inspect("openOutput");
    assert.match(dom.count, ko ? /검증 1건/u : /Verified 1/u);
    await until(async () => (await api.inspect()).loadedImages === 2, "Before and after PNGs did not load");
    assert.ok(dom.imageCaption.includes(ko ? "꼭짓점" : "corner"));
    const geometry = JSON.parse(dom.output);
    assert.equal(geometry.before.atoms, 1);
    assert.equal(geometry.before.angle_deg, 60);
    assert.equal(geometry.after.atoms, 4);
    assert.equal(geometry.after.angle_deg, 90);
    assert.equal(geometry.before.volume_per_atom_A3, geometry.after.volume_per_atom_A3);
    await api.inspect("approve");
    await until(() => api.state().states["C-001"] === "approved", "The example could not be approved");
    await command("select", "C-002");
    await until(async () => (await api.inspect()).id === "C-002", "Preview test did not open");
    await api.inspect("approve");
    await until(() => api.state().states["C-002"] === "approved", "Test approval was lost");
    await command("select", "C-003");
    await until(async () => (await api.inspect()).id === "C-003", "The energy card did not open");
    const energy = await api.inspect("openOutput");
    assert.equal(energy.hunkToggles.length, 2);
    assert.deepEqual(energy.metricWidths, [45, 180]);
    const measured = JSON.parse(energy.output);
    assert.equal(measured.before.atoms, 1);
    assert.equal(measured.after.atoms, 4);
    assert.ok(Math.abs(measured.before.eV_per_atom - measured.after.eV_per_atom) < 1e-8);
    const cards = JSON.parse(await readFile(path.join(dir, "changes.json"), "utf8")).changes;
    const [implementation, test] = cards.find(c => c.id === "C-003").hunks;
    await api.receive({type: "decideHunk", id: "C-003", hunkId: test, decision: "approved", note: ""});
    const text = ko ? "화면에는 4원자 셀을 쓰되 에너지 계산은 1원자 원시 셀로 유지해 주세요." :
      "Keep the four-atom cube for display. Use one atom for the energy calculation.";
    await api.receive({type: "saveFeedback", id: "C-003", hunkId: implementation,
      side: "new", line: 7, kind: "revision", text});
    await command("select", "C-004");
    await until(async () => (await api.inspect()).id === "C-004", "The guide did not open");
    await api.receive({type: "decide", id: "C-004", decision: "hold", note: "",
      overrides: {numeric_impact_unverified: false}});
    const round = await command("exportHandoff");
    const review = JSON.parse(await readFile(round.data, "utf8"));
    assert.deepEqual(review.counts, {approved: 2, partial: 1, hold: 1});
    assert.equal(round.requests, 1);
    assert.match(round.prompt, ko ? /지금은 논의만/u : /Discuss only/u);
    const summary = await readFile(round.summary, "utf8");
    assert.ok(summary.includes(text) && summary.includes(ko ? "확인 1/2" : "confirmed 1/2"));
    assert.ok(summary.includes(ko ? "구리 셀 미리보기" : "Copper preview") && summary.includes(ko ? "에너지 계산" : "Energy calculation"));
    console.log("Public example passed: two PNGs, geometry, EMT chart, task approvals, partial review, line request and discussion handoff.");

    return;
  }
  await command("prepare", "HEAD");
  const api = await ext.activate();
  assert.match(await readFile(path.join(dir, "ai/REQUEST.md"), "utf8"), /Return one JSON document/u);
  const raw = JSON.parse(await readFile(path.join(dir, "ai/review-input.json"), "utf8"));
  assert.equal(raw.files.length, 3);
  await readFile(path.join(dir, "ai/changes.schema.json"));
  const response = path.join(dir, "ai/changes.json");
  await writeFile(response, JSON.stringify({schema_version: 1}));
  await assert.rejects(() => command("import", vscode.Uri.file(response)));
  await assert.rejects(() => readFile(path.join(dir, "changes.json")), {code: "ENOENT"});
  await writeFile(response, JSON.stringify(responseFor(raw)));
  await command("import", vscode.Uri.file(response));
  assert.equal(Object.keys(api.state().states).length, 4);
  assert.equal(api.state().unclassified, 0);
  assert.deepEqual(new Set(api.state().treeGroups), new Set(["Client", "Documentation", "Deployment"]));
  await command("groupFile");
  assert.deepEqual(new Set(api.state().treeGroups), new Set(["src/api.mjs", "README.md", "client.env"]));
  await command("groupReview");
  await until(() => api.state().ready, "The Webview did not load");
  await command("select", "C-001");
  await until(async () => (await api.inspect()).id === "C-001", "The imported card did not render");
  if (process.env.CHANGE_REVIEW_TEST_CASES === "1") {
    await require("./cases.cjs").run({api, command, root, until});
    return;
  }
  await checkCompactDisclosure(api, command);
  const firstCard = await api.inspect();
  assert.match(firstCard.releaseUnit, /Route and instructions.*publish the same URL/su);
  assert.deepEqual(firstCard.releaseMembers, ["C-002"]);
  assert.equal(firstCard.relatedIds.filter((id) => id === "related-C-003").length, 1);
  assert.match(firstCard.relations, /Uses the current change · The timeout covers requests/u);
  assert.match(firstCard.relations, /Read alongside · Continue into the request timing check/u);
  assert.match(firstCard.relations, /Read alongside · from C-003 · Find the endpoint/u);
  assert.match(firstCard.relations, /Read alongside · from C-004 · Follow TASK_ROUTE/u);
  assert.equal(firstCard.relatedOpen, false);
  assert.ok(firstCard.sections.indexOf("Code walkthrough") < firstCard.sections.findIndex((title) => title.startsWith("Related changes")));
  await api.inspect("jumpEvidence");
  assert.equal((await api.inspect()).focus, "evidence-heading");
  await api.inspect("related:C-004");
  await until(async () => (await api.inspect()).id === "C-004", "Could not follow a reading link across review groups");
  const companion = await api.inspect();
  assert.match(companion.relations, /Read alongside · Follow TASK_ROUTE/u);
  assert.equal(companion.releaseUnit, undefined);
  assert.equal(companion.approvalDisabled, false);
  assert.equal(api.state().states["C-004"], "pending");
  await api.inspect("related:C-001");
  await until(async () => (await api.inspect()).id === "C-001", "Could not return through the inverse reading link");
  await api.inspect("release:C-002");
  await until(async () => (await api.inspect()).id === "C-002", "Could not open the cross-group release-unit card");
  await api.inspect("release:C-001");
  await until(async () => (await api.inspect()).id === "C-001", "Could not return through the release-unit link");
  const source = vscode.Uri.joinPath(root, "src/api.mjs");
  const codeLens = await vscode.commands.executeCommand("vscode.executeCodeLensProvider", source);
  assert.ok(codeLens.some((item) => item.command.title.includes("C-001")));
  assert.equal((await api.inspect()).compareLabel, "Compare file");
  await api.inspect("compareFile");
  const sourceGroup = () => vscode.window.tabGroups.all.find((group) => group.viewColumn === vscode.ViewColumn.One);
  await until(() => sourceGroup()?.activeTab?.input instanceof vscode.TabInputTextDiff,
    "The card compare button did not open the native diff in the source column");
  const diff = sourceGroup().activeTab.input;
  assert.equal(diff.modified.fsPath, source.fsPath);
  assert.match((await vscode.workspace.openTextDocument(diff.original)).getText(), /\/v1\/tasks/u);
  assert.match((await vscode.workspace.openTextDocument(diff.modified)).getText(), /\/v2\/tasks/u);
  await command("select", "C-002");
  await until(async () => (await api.inspect()).id === "C-002", "The second card did not render in comparison mode");
  const secondDiff = sourceGroup().activeTab.input;
  assert.ok(secondDiff instanceof vscode.TabInputTextDiff, "Selecting another card left comparison mode");
  assert.equal(secondDiff.modified.fsPath, vscode.Uri.joinPath(root, "README.md").fsPath);
  await command("select", "C-001");
  await until(async () => (await api.inspect()).id === "C-001", "Selecting C-001 did not restore its comparison");
  assert.equal(sourceGroup().activeTab.input.modified.fsPath, source.fsPath);
  assert.equal((await api.inspect()).compareLabel, "View source");
  const diffEditor = vscode.window.visibleTextEditors.find((editor) => editor.document.uri.toString() === source.toString());
  assert.ok(diffEditor, "The current side of the diff is not visible to extensions");
  // Let the initial programmatic reveal settle before changing only the viewport.
  await new Promise((resolve) => setTimeout(resolve, 350));
  const caret = diffEditor.selection.active;
  diffEditor.revealRange(diffEditor.document.lineAt(181).range, vscode.TextEditorRevealType.InCenter);
  await until(() => api.state().active === "C-003", "Scrolling the diff did not switch to its second change");
  assert.ok(diffEditor.selection.active.isEqual(caret), "Following the scroll moved the caret");
  assert.equal(sourceGroup().activeTab.input.modified.fsPath, source.fsPath);
  await until(async () => (await api.inspect()).id === "C-003", "The webview did not receive the scroll selection");
  const dependencyCard = await api.inspect();
  assert.equal(dependencyCard.approvalDisabled, false);
  assert.match(dependencyCard.relations, /timeout covers requests made to the v2 route/u);
  await api.inspect("openLandmark");
  await until(async () => (await api.inspect()).sourceLocation?.includes("Read the guidance"), "The landmark did not stay selected");
  assert.equal(sourceGroup().activeTab.input.modified.fsPath, source.fsPath);
  assert.equal(diffEditor.selection.active.line + 1, raw.files.find((file) => file.path === "src/api.mjs").hunks.at(-1).new_start);
  const decision = (id) => ({type: "decide", id, decision: "approved", note: "", overrides: {numeric_impact_unverified: false}});
  await api.inspect("approve");
  await until(() => api.state().states["C-003"] === "approved", "Group membership imposed an approval order");
  assert.equal(api.state().states["C-001"], "pending");
  await api.inspect("related:C-001");
  await until(async () => (await api.inspect()).id === "C-001", "The prerequisite link did not open its card");
  assert.match((await api.inspect()).relations, /Review group.+C-003/u);
  await command("select", "C-003");
  await until(async () => (await api.inspect()).id === "C-003", "Could not reopen the dependent card");
  await command("pin");
  diffEditor.revealRange(diffEditor.document.lineAt(0).range, vscode.TextEditorRevealType.InCenter);
  await until(() => diffEditor.visibleRanges.some((range) => range.start.line === 0), "The diff did not return to its first line");
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.equal(api.state().active, "C-003", "A pinned card followed the scroll");
  await command("pin");
  diffEditor.revealRange(diffEditor.document.lineAt(90).range, vscode.TextEditorRevealType.InCenter);
  await until(() => diffEditor.visibleRanges.every((range) => range.start.line > 0 && range.end.line < 181),
    "The unchanged part of the file was not visible");
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.equal(api.state().active, "C-003", "The card changed in a section with no edits");
  diffEditor.revealRange(diffEditor.document.lineAt(0).range, vscode.TextEditorRevealType.InCenter);
  await until(() => api.state().active === "C-001", "Scrolling back did not restore the first change");
  await until(async () => (await api.inspect()).id === "C-001", "The webview did not render the first card after scrolling back");
  await api.inspect("compareFile");
  await until(() => sourceGroup()?.activeTab?.input instanceof vscode.TabInputText,
    "The View source button did not restore the source editor");
  await api.inspect("approve");
  await until(() => api.state().states["C-001"] === "approved", "The Approve button did not update state");
  let decisions = JSON.parse(await readFile(path.join(dir, "decisions.json"), "utf8"));
  assert.equal(decisions.decisions["C-001"].decision, "approved");
  await command("select", "C-003");
  await until(async () => (await api.inspect()).id === "C-003", "Could not review after approving the prerequisite");
  const unblocked = await api.inspect();
  assert.equal(unblocked.approvalDisabled, false);
  assert.match(unblocked.relations, /C-001.+Approved/u);
  await api.inspect("openLineDraft");
  await command("refresh");
  const draft = await api.inspect();
  assert.match(draft.focus, /^feedback-text-/u);
  assert.equal(draft.activeValue, "Draft line question");
  assert.deepEqual(draft.activeSelection, [6, 10]);
  await api.inspect("cancelLineDraft");
  assert.match((await api.inspect()).focus, /^guide-note-/u);
  await api.inspect("saveLineQuestion");
  await until(async () => (await api.inspect()).feedback?.includes("Why was this limit chosen?"), "The reviewer line note did not save");
  const afterSave = await api.inspect();
  assert.match(afterSave.groupProgress, /Approved 2\/2.*Follow-up on 1/u);
  assert.match(afterSave.focus, /^guide-note-/u);
  const saved = JSON.parse(await readFile(path.join(dir, "feedback.json"), "utf8"));
  const note = saved.notes[0];
  assert.equal(note.line, 182);
  assert.equal(note.change_id, "C-003");
  assert.equal(note.path, "src/api.mjs");
  assert.equal(note.side, "new");
  // Verify live-context.json syncs active card, file, and open notes automatically.
  await until(async () => {
    try {
      const live = JSON.parse(await readFile(path.join(dir, "live-context.json"), "utf8"));
      return live.active_change_id === "C-003" && live.open_notes.some((item) => item.id === note.id);
    } catch { return false; }
  }, "live-context.json did not sync the active card and open note");
  const promptText = await command("copyAiPrompt");
  assert.match(promptText, /live-context\.json/u);
  assert.match(promptText, /C-003/u);
  const handoff = await command("exportFeedback");
  const context = JSON.parse(await readFile(handoff.data, "utf8"));
  assert.deepEqual(context.cards.map((card) => card.id), ["C-001", "C-003"]);
  assert.equal(context.notes[0].id, note.id);
  assert.equal(context.review_status.find((item) => item.id === "C-001").decision, "approved");
  assert.match(await readFile(handoff.request, "utf8"), /Import AI Feedback Reply/u);
  const reply = path.join(path.dirname(handoff.request), "feedback-reply.json");
  const revised = {...context.cards[1], feedback_answers: [{note_id: note.id, answer: "Three seconds bounds remote polling."}]};
  await writeFile(reply, JSON.stringify({schema_version: 2, changes: [revised]}));
  await command("importFeedback", vscode.Uri.file(reply));
  await until(async () => (await api.inspect()).feedback?.includes("AI reply · Three seconds"), "The imported reply did not appear on its note");
  assert.equal(Object.keys(api.state().states).length, 4);
  assert.equal((JSON.parse(await readFile(path.join(dir, "feedback.json"), "utf8"))).notes[0].resolved_at, undefined);
  assert.equal(api.state().states["C-001"], "approved");
  await api.inspect("resolveLineNote");
  await until(async () => (await api.inspect()).feedback?.includes("Resolved"), "The reviewer's resolution did not save");
  const afterResolve = await api.inspect();
  assert.equal(afterResolve.groupProgress, "Approved 2/2");
  assert.equal(afterResolve.focus, "note-line-" + note.id);
  await command("select", "C-004");
  await until(async () => (await api.inspect()).id === "C-004", "The conflicting client card did not render");
  assert.equal((await api.inspect()).blocked, "Conflicts with approved C-003.");
  await assert.rejects(() => api.receive(decision("C-004")), /Conflicts with approved C-003/u);
  await command("select", "C-002");
  await until(async () => (await api.inspect()).id === "C-002", "The documentation card did not render");
  assert.ok(sourceGroup().activeTab.input instanceof vscode.TabInputText, "Selecting another card left source mode");
  await api.inspect("openRevisionDraft");
  await command("refresh");
  const revisionDraft = await api.inspect();
  assert.equal(revisionDraft.focus, "revision-note");
  assert.equal(revisionDraft.activeValue, "Draft revision");
  assert.deepEqual(revisionDraft.activeSelection, [2, 5]);
  await api.inspect("cancelRevisionDraft");
  assert.equal((await api.inspect()).focus, "decision-revise");
  await api.inspect("revise");
  await until(() => api.state().states["C-002"] === "revise", "The revision button did not update state");
  decisions = JSON.parse(await readFile(path.join(dir, "decisions.json"), "utf8"));
  assert.equal(decisions.decisions["C-002"].note, "Name the route.");
  const transfer = await command("copyHandoff");
  assert.equal(transfer.count, 4);
  assert.equal(await vscode.env.clipboard.readText(), transfer.prompt);
  const allCards = JSON.parse(await readFile(transfer.data, "utf8"));
  assert.equal(allCards.cards.find(c => c.id === "C-002").record.note, "Name the route.");
  const history = JSON.parse(await readFile(path.join(path.dirname(transfer.data), "discussion.json"), "utf8"));
  assert.equal(history.notes.find(n => n.id === note.id).status, "resolved");
  const editor = await vscode.window.showTextDocument(source, vscode.ViewColumn.One);
  assert.ok(await editor.edit((edit) => edit.replace(editor.document.lineAt(0).range, "export const getPath = () => '/v3/tasks';")));
  await assert.rejects(() => command("copyHandoff"), /on disk/);
  assert.ok(await editor.document.save());
  await until(() => api.state().states["C-001"] === "stale", "Edited source did not invalidate approval", 20000);
  // C-003 requires C-001, so editing C-001 must cascade stale to approved C-003 automatically!
  assert.equal(api.state().states["C-003"], "stale", "Dependent approved card did not cascade to stale");
  assert.equal(api.state().states["C-002"], "revise", "Saving another file removed the documentation hunk");
  await command("select", "C-003");
  await until(async () => (await api.inspect()).staleBanner?.includes("C-001"), "Cascaded stale banner did not cite C-001");
  const changed = (await readFile(source.fsPath, "utf8")).replace("timeout = 3000", "timeout = 4000");
  await writeFile(source.fsPath, changed);
  await assert.rejects(() => api.receive(decision("C-003")), /changed on disk|Link the current hunks|Confirm that you reviewed/u);
  assert.equal(api.state().states["C-003"], "stale", "An out-of-editor edit was approved against cached hunks");
  const exported = await command("exportHandoff");
  const summary = JSON.parse(await readFile(exported.data, "utf8"));
  assert.equal(summary.delta.previous, transfer.round_id);
  assert.ok(summary.delta.source_changed);
  assert.equal(summary.cards.find(c => c.id === "C-003").state, "stale");
  console.log("Complete review handoff passed: all four cards, resolved reply, unsaved buffer guard and live delta");
  console.log("VS Code passed: free approval order, group jumps, line note, live-context, copyAiPrompt, scoped AI export, merged reply, reviewer resolution, conflicts and cascading stale");
}

exports.run = run;
