const assert = require("node:assert/strict");
const test = require("node:test");
const {reviewGroup, approvalRelations, readingRelations} = require("../../webview/model.js");
const {reviewOrder} = require("../../webview/map.js");

test("task scope and reading order survive cross-group dependency chains", () => {
  const card = (id, review_group, requires) => ({id, title: id, review_group, requires, story: "Common", conflicts: []});
  const cards = [card("C-009", "Setup", ["C-003"]), card("C-005", "Setup", []),
    card("C-003", "API", ["C-001"]), card("C-001", "Runtime", [])];
  const ordered = reviewOrder(cards);
  assert.deepEqual(ordered, cards);
  assert.deepEqual(reviewGroup(cards[0], ordered).members, cards.slice(0, 2));
  const links = approvalRelations(cards[2], ordered, () => "pending");
  assert.deepEqual(links.requires.map(({id}) => id), ["C-001"]);
  assert.deepEqual(links.requiredBy.map(({id}) => id), ["C-009"]);
  assert.deepEqual(approvalRelations(cards[0], ordered, () => "pending").requires.map(({id}) => id), ["C-003"]);
});

test("companion links preserve both reading directions without changing approval relations", () => {
  const caller = {id: "C-001", title: "Caller", story: "Client", requires: [], conflicts: [],
    related: [{id: "C-002", reason: "Follow the request body into the handler."}]};
  const handler = {id: "C-002", title: "Handler", story: "Runtime", requires: [], conflicts: [],
    related: [{id: "C-001", reason: "Trace the value supplied by the caller."}]};
  const ordered = [caller, handler];
  const state = (id) => id === "C-002" ? "hold" : "pending";
  assert.deepEqual(readingRelations(caller, ordered, state), {
    related: [{id: handler.id, title: handler.title, state: "hold", reason: caller.related[0].reason}],
    relatedBy: [{id: handler.id, title: handler.title, state: "hold", reason: handler.related[0].reason}],
  });
  assert.deepEqual(readingRelations({...caller, related: undefined}, ordered, state).related, []);
  caller.related[0].when = "when the input is an archive";
  assert.equal(readingRelations(caller, ordered, state).related[0].when, caller.related[0].when);
  assert.equal(readingRelations(handler, ordered, state).relatedBy[0].when, caller.related[0].when);
  assert.deepEqual(approvalRelations(caller, ordered, state), {requires: [], requiredBy: [], conflicts: []});
  assert.deepEqual(reviewGroup(caller, ordered).members, [caller]);
});

test("browser accepts host messages and ignores messages from embedded widget windows", () => {
  const fs = require("node:fs");
  const vm = require("node:vm");
  const pin = {setAttribute() {}};
  const compare = {addEventListener() {}};
  let receive;
  const window = {location: {origin: "https://webview.test"}, addEventListener(type, callback) { if (type === "message") receive = callback; }};
  vm.runInNewContext(fs.readFileSync(require.resolve("../src/browser.js"), "utf8"), {
    window, acquireVsCodeApi: () => ({getState() {}, postMessage() {}}), mountReviewCard() {},
    document: {currentScript: {nonce: "test"}, querySelector: () => null, querySelectorAll: () => [], addEventListener() {},
      getElementById: (id) => id === "pin" ? pin : compare},
  });
  receive({origin: window.location.origin, data: {type: "pin", value: false}});
  assert.equal(pin.textContent, "Pin");
  receive({origin: "null", data: {type: "pin", value: true}});
  assert.equal(pin.textContent, "Pin");
  receive({origin: window.location.origin, data: {type: "pin", value: true}});
  assert.equal(pin.textContent, "Unpin");
});

test("a guide follows its original code line when a stable hunk moves", () => {
  const {guideLine} = require("../../webview/review-data.js");
  const step = {hunk: "h-12345678", line: 11};
  const current = {id: step.hunk, new_start: 20, lines: [{new_no: 20}, {new_no: 21}]};
  assert.equal(guideLine(step, current, {new_start: 10}), 21);
  assert.equal(guideLine(step, {...current, id: "h-23456789"}, {new_start: 10}), undefined);
  const deleted = {id: step.hunk, new_mode: "000000", old_start: 10, lines: [{old_no: 11}]};
  assert.equal(guideLine(step, deleted, {old_start: 10}), 11);
});

test("feedback location binds a note to the correct side and rename path", () => {
  const {feedbackLine, feedbackLocation} = require("../../webview/review-data.js");
  const {validWebviewMessage} = require("../../webview/model.js");
  const part = {id: "h-12345678", content_sha256: "hash", path: "new.py", old_path: "old.py",
    new_mode: "100644", old_start: 10, new_start: 20,
    lines: [{old_no: 10, new_no: 20}, {old_no: 11, new_no: null}, {old_no: null, new_no: 21}]};
  const body = {hunk_id: part.id, content_sha256: part.content_sha256, offset: 1};
  const base = {...body, path: "old.py", line: 11, side: "old"};
  const working = {...body, path: "new.py", line: 12, side: "new"};
  assert.deepEqual(feedbackLocation(base, part), {side: "old", currentLine: 11, outdated: false});
  assert.deepEqual(feedbackLocation(working, part), {side: "new", currentLine: 21, outdated: false});
  assert.ok(feedbackLocation({...base, path: "new.py"}, part).outdated);
  assert.ok(feedbackLocation(base, {...part, content_sha256: "different"}).outdated);
  assert.equal(feedbackLine(part, 11, "new"), false);
  assert.deepEqual(feedbackLocation({...base, side: undefined}, undefined, {...part, new_mode: "000000"}),
    {side: "old", currentLine: 11, outdated: true});
  const message = {type: "reveal", hunkId: part.id, line: base.line};
  assert.ok(validWebviewMessage(message));
  assert.ok(validWebviewMessage({...message, side: "old"}));
  assert.equal(validWebviewMessage({...message, side: "previous"}), false);
});

test("the latest bound run governs current measurement evidence", () => {
  const {evidenceView} = require("../../webview/review-data.js");
  const hunk = {id: "h-12345678", content_sha256: "hash"};
  const ref = "python measure.py";
  const change = {hunks: [hunk.id], verified: [{evidence: {kind: "measurement", ref, before: {value: 1}, after: {value: 2}}}], unverified: []};
  const good = {group: "verified", item: 1, hunks: {[hunk.id]: "hash"}, command: ref, input_unchanged: true,
    exit_code: 0, stdout: '{"before":{"value":1},"after":{"value":2}}'};
  const proof = (...runs) => evidenceView(change, [hunk], runs).verified[0];
  assert.equal(proof(good).proof.state, "current");
  assert.equal(proof(good, {...good, hunks: {[hunk.id]: "old"}}).proof.state, "current");
  assert.equal(proof(good, {...good, input_unchanged: false}).proof, undefined);
  assert.equal(proof(good, {...good, input_unchanged: false}).last.state, "invalid");
  assert.equal(proof(good, {...good, exit_code: 1}).last.state, "failed");
  assert.equal(proof(good, {...good, stdout: '{"before":{"value":true},"after":{"value":2}}'}).last.state, "mismatch");
  const aggregate = {...good, stdout: '{"trial":{"value":3}}'};
  assert.equal(proof(aggregate).last.state, "mismatch");
  assert.equal(proof({...aggregate, stdout_sha256: "hash"}).last.state, "mismatch");
});

test("numeric approval needs a comparable quantity in the paired outputs", () => {
  const {numericGate} = require("../../webview/model.js");
  const gate = (before, after) => numericGate({numeric_impact: "possible",
    verified: [{evidence: {kind: "measurement", before, after}}]});
  assert.ok(gate({available: false}, {energy: 1.2}));
  assert.ok(gate("1.2 ms", "4 bytes"));
  assert.ok(gate(true, true));
  assert.equal(gate("0 GiB", "2 GiB"), false);
  assert.equal(gate({energy: [0, -0.1]}, {energy: [0, 0.1]}), false);
});


test("shifted diff anchors use their own side and keep the authored landmark identity", () => {
  const {diffTargets} = require("../../webview/review-data.js");
  const row = (t, old_no, new_no) => ({t, old_no, new_no});
  const hunk = {old_start: 50, new_start: 70, new_mode: "100644", lines: [
    row(" ", 50, 70), row("-", 51, null), row("-", 52, null),
    row("+", null, 71), row("+", null, 72), row(" ", 53, 73),
    row("+", null, 74), row("+", null, 75), row(" ", 54, 76),
    row("-", 55, null), row("-", 56, null), row(" ", 57, 77),
  ]};
  const authored = [71, 72, 74, 75, 77];
  const pairs = (targets) => targets.anchors.map(({line, sourceLine}) => [line, sourceLine]);
  assert.deepEqual(pairs(diffTargets(hunk, authored, true)), [[51, 71], [52, 72], [54, 74], [54, 75], [57, 77]]);
  assert.deepEqual(pairs(diffTargets(hunk, authored, false)), authored.map((line) => [line, line]));
  assert.deepEqual(diffTargets(hunk, [], true).edits.map(({line}) => line), [51, 52, 54, 55, 56]);
  assert.deepEqual(diffTargets(hunk, [], false).edits.map(({line}) => line), [71, 72, 74, 75, 77]);
  const deleted = {old_start: 10, new_start: 0, new_mode: "000000", lines: [row("-", 10, null), row("-", 11, null)]};
  assert.deepEqual(pairs(diffTargets(deleted, [11], true)), [[11, 11]]);
});

test("per-hunk approvals survive partial revision and cascade stale to dependents", () => {
  const {hunkStates, makeHunkDecision, makeDecision, dependencyHunksSnapshot, computeReviewStates, validWebviewMessage} = require("../../webview/model.js");
  const h = (id, sha, oldStart) => ({id, content_sha256: sha, path: "core.py", old_path: null, kind: "text", old_start: oldStart, old_lines: 3, new_start: oldStart, new_lines: 3, lines: []});
  const h1 = h("h-11111111", "a".repeat(64), 10);
  const h2 = h("h-22222222", "b".repeat(64), 30);
  const h3 = h("h-33333333", "c".repeat(64), 50);
  const h4 = h("h-44444444", "d".repeat(64), 10);
  h4.path = "caller.py";
  const c1 = {id: "C-001", title: "Core", hunks: [h1.id, h2.id, h3.id], requires: [], conflicts: [], numeric_impact: "none", verified: []};
  const c2 = {id: "C-002", title: "Caller", hunks: [h4.id], requires: ["C-001"], conflicts: [], numeric_impact: "none", verified: []};
  const ordered = [c1, c2];
  let hunksByCard = {"C-001": [h1, h2, h3], "C-002": [h4]};
  const hunksFor = (c) => hunksByCard[c.id];

  // Approve h1 and h2 individually, mark h3 as revise.
  const msg1 = {type: "decideHunk", id: "C-001", hunkId: h1.id, decision: "approved", note: ""};
  const msg2 = {type: "decideHunk", id: "C-001", hunkId: h2.id, decision: "approved", note: ""};
  const msg3 = {type: "decideHunk", id: "C-001", hunkId: h3.id, decision: "revise", note: "Ambiguous branch"};
  assert.ok(validWebviewMessage(msg1) && validWebviewMessage(msg3));
  let d1 = makeHunkDecision(msg1, c1, hunksFor(c1), null);
  d1 = makeHunkDecision(msg2, c1, hunksFor(c1), d1);
  d1 = makeHunkDecision(msg3, c1, hunksFor(c1), d1);
  const d2 = makeDecision(
    {type: "decide", id: "C-002", decision: "approved", note: "", overrides: {numeric_impact_unverified: false}},
    c2, hunksFor(c2), {stale: false, dependencyHunks: dependencyHunksSnapshot(c2, ordered, hunksFor)},
  );
  const before = computeReviewStates(ordered, hunksFor, {"C-001": d1, "C-002": d2});
  assert.equal(before.hunkStates["C-001"].counts.approved, 2);
  assert.equal(before.hunkStates["C-001"].counts.revise, 1);
  assert.equal(before.states["C-001"], "pending");
  assert.equal(before.states["C-002"], "approved");

  // AI modifies h2 (previously approved) and h3 (revise) -> new IDs overlapping old_start.
  const h2New = h("h-22222229", "e".repeat(64), 30);
  const h3New = h("h-33333339", "f".repeat(64), 50);
  const c1New = {...c1, hunks: [h1.id, h2New.id, h3New.id]};
  const orderedNew = [c1New, c2];
  hunksByCard = {"C-001": [h1, h2New, h3New], "C-002": [h4]};
  const after = computeReviewStates(orderedNew, hunksFor, {"C-001": d1, "C-002": d2});
  assert.equal(after.hunkStates["C-001"].states[h1.id], "approved");
  assert.equal(after.hunkStates["C-001"].states[h2New.id], "stale");
  assert.equal(after.hunkStates["C-001"].details[h2New.id].priorDecision, "approved");
  assert.equal(after.hunkStates["C-001"].states[h3New.id], "stale");
  assert.equal(after.hunkStates["C-001"].details[h3New.id].priorDecision, "revise");
  assert.equal(after.states["C-001"], "stale");
  assert.equal(after.states["C-002"], "stale");
  assert.deepEqual(after.staleCauses["C-002"], ["C-001"]);

  // Even after C-001 is re-approved, C-002 stays stale via dependency_hunks until C-002 is re-approved!
  const d1Reapproved = makeDecision(
    {type: "decide", id: "C-001", decision: "approved", note: "", overrides: {numeric_impact_unverified: true}},
    c1New, hunksFor(c1New), {stale: true, previous: d1},
  );
  const afterC1 = computeReviewStates(orderedNew, hunksFor, {"C-001": d1Reapproved, "C-002": d2});
  assert.equal(afterC1.states["C-001"], "approved");
  assert.equal(afterC1.states["C-002"], "stale");
  assert.deepEqual(afterC1.staleCauses["C-002"], ["C-001"]);
  assert.equal(hunkStates(c1New, hunksFor(c1New), d1Reapproved).counts.approved, 3);
});

test("step approvals cannot renew a dependency or turn into a whole-card decision", () => {
  const m = require("../../webview/model.js");
  const cards = ["C-001", "C-002"].map((id, index) => ({
    id, requires: index ? ["C-001"] : [], conflicts: [], numeric_impact: "none", verified: [],
    hunks: index ? ["h-22222222", "h-33333333"] : ["h-11111111"],
  }));
  const [provider, caller] = cards;
  const parts = c => c.hunks.map((id, i) => ({id, content_sha256: id[2].repeat(64),
    kind: "text", path: c.id, old_start: 10 * i + 1, old_lines: 3}));
  const options = () => ({dependencyHunks: m.dependencyHunksSnapshot(caller, cards, parts)});
  const decide = (decision, previous) => m.makeDecision({
    type: "decide", id: caller.id, decision, note: "", overrides: {numeric_impact_unverified: false},
  }, caller, parts(caller), {...options(), previous});
  const step = (previous, index) => m.makeHunkDecision({
    type: "decideHunk", id: caller.id, hunkId: caller.hunks[index], decision: "approved", note: "",
  }, caller, parts(caller), previous, options());
  const record = decide("approved");
  provider.hunks = ["h-44444444"];
  const updated = step(record, 0);
  assert.deepEqual(updated.dependency_hunks, record.dependency_hunks);
  const state = r => m.computeReviewStates(cards, parts, {[caller.id]: r}).states[caller.id];
  assert.equal(state(updated), "stale");
  assert.equal(state(decide("approved", updated)), "approved");
  assert.equal(state(step(step(null, 0), 1)), "pending");
  caller.hunks[1] = "h-55555555";
  const rejected = decide("rejected", updated);
  assert.equal(state(rejected), "rejected");
  assert.equal(m.hunkStates(caller, parts(caller), rejected).counts.rejected, 2);
});

test("revision notes are mandatory and block tier C bulk approval", () => {
  const {validWebviewMessage} = require("../../webview/model.js");
  const {quickQueue} = require("../../webview/map.js");
  const message = {type:"decideHunk", id:"C-001", hunkId:"h-11111111", decision:"revise", note:"   "};
  assert.equal(validWebviewMessage(message), false);
  assert.ok(validWebviewMessage({...message, note:"Check bounds"}));
  const card = {id:message.id, tier:"C", conflicts:[]};
  const queue = counts => quickQueue([card], () => "pending", () => true, {[card.id]:counts});
  assert.deepEqual(queue({approved:1, revise:1}), []);
  assert.deepEqual(queue({approved:1, revise:0}), [card]);
});

test("feedback inbox counts separate reading, copied, answered and resolved notes by owner", () => {
  const {conversation,validWebviewMessage} = require("../../webview/model.js");
  const row = {id:"01234567-89ab-cdef-0123-456789abcdef",kind:"question",change_id:"C-001"};
  const c = {id:row.change_id,feedback_answers:[{note_id:row.id,answer:"Answer"}]};
  const notes = [row,{...row,kind:"understood"},{...row,id:"closed",resolved_at:"today"},
    {...row,id:"child",parent_id:row.id,kind:"revision",requested_id:"feedback-aa11bb"},
    {...row,id:"draft"},{...row,change_id:"C-002"}];
  assert.deepEqual(conversation(c,notes,true),{draft:1,waiting:1,arrived:1,review:1,resolved:1,question:2,revision:1});
  const follow = {type:"followUp",id:row.id,kind:"question",text:"What if I omit it?"};
  assert.ok(validWebviewMessage(follow));
  for(const bad of [{kind:"understood"},{text:"  "},{id:"bad"},{command:"run"},{text:"x".repeat(4001)}])
    assert.equal(validWebviewMessage({...follow,...bad}),false);
  assert.ok(validWebviewMessage({type:"resolveStep",id:row.id}));
  assert.equal(validWebviewMessage({type:"resolveStep",id:row.id,decision:"approved"}),false);
});

test("publication commands can name only a card, never supply consent or a destination", () => {
  const {validWebviewMessage} = require("../../webview/model.js");
  for (const type of ["caseCommit", "trackEdits"]) {
    const request = {type, id: "C-001"};
    assert.ok(validWebviewMessage(request));
    for (const extra of [{push: true}, {message: "publish"}, {id: "--force"}, {token: "skip"}]) {
      assert.equal(validWebviewMessage({...request, ...extra}), false);
    }
  }
  assert.equal(validWebviewMessage({type: "case-push", id: "C-001"}), false);
});
