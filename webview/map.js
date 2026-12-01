(function (root) {
  "use strict";

  // Only ready changes participate in each tie-break. A prerequisite always wins.
  function reviewOrder(changes) {
    const pending = new Map(changes.map((change) => [change.id, change]));
    const stories = [...new Set(changes.map((change) => change.story))];
    const result = [];
    let story;
    while (pending.size) {
      const ready = [...pending.values()].filter((change) => change.requires.every((id) => !pending.has(id)));
      if (!ready.length) throw new Error("Change dependencies contain a cycle.");
      ready.sort((a, b) => a.tier.localeCompare(b.tier)
        || Number(b.story === story) - Number(a.story === story)
        || stories.indexOf(a.story) - stories.indexOf(b.story) || a.id.localeCompare(b.id));
      const first = ready[0];
      result.push(first);
      pending.delete(first.id);
      story = first.story;
    }
    return result;
  }

  function quickQueue(ordered, state, proof) {
    const approved = new Set(ordered.filter((c) => state(c.id) === "approved").map((c) => c.id));
    const candidates = ordered.filter((c) => c.tier === "C" && state(c.id) === "pending" && proof(c));
    const relevant = ordered.filter((c) => approved.has(c.id) || candidates.includes(c));
    const queue = [];
    for (const change of candidates) {
      const conflict = relevant.some((other) => change.conflicts.includes(other.id) || other.conflicts.includes(change.id));
      if (!conflict && change.requires.every((id) => approved.has(id))) {
        queue.push(change);
        approved.add(change.id);
      }
    }
    return queue;
  }

  function render(host, {ordered, stories, state, answered, onSelect, onApprove, proof, onAnswered, preferences = {}}) {
    const {element, button} = root.ReviewDOM;
    const {icons, labels} = root.ReviewModel;
    preferences.stories ??= new Map();
    const page = element("div", "review-map");
    page.tabIndex = 0;
    page.setAttribute("aria-label", "Review map");
    const header = element("header", "map-header");
    header.append(element("h1", "", "Review map"));
    const summary = element("div", "map-numbers");
    const missing = ordered.filter((c) => !c.problem.trigger_example).length;
    const approved = ordered.filter((c) => state(c.id) === "approved").length;
    const stat = (label, value) => {
      const node = element("span", "map-stat");
      node.append(element("span", "detail", label), element("strong", "", value));
      return node;
    };
    summary.append(stat("Total", ordered.length));
    for (const tier of ["A", "B", "C"]) summary.append(stat("Tier " + tier, ordered.filter((c) => c.tier === tier).length));
    summary.append(stat("Approve", approved), stat("No reproduction", missing));
    header.append(summary);
    const columns = element("div", "map-columns");
    const left = element("div");
    const right = element("div");
    const block = (title) => {
      const panel = element("section", "map-block");
      panel.append(element("h2", "", title));
      return panel;
    };
    const order = block("Suggested review order");
    order.append(element("p", "detail map-rule", "Prerequisites first, then tiers A, B, and C."));
    const controls = element("div", "map-tools");
    const search = element("input", "map-search");
    search.type = "search";
    search.placeholder = "Search ID, title, or question";
    search.setAttribute("aria-label", "Search changes");
    search.value = preferences.query ?? "";
    const filter = element("select", "map-tier-filter");
    filter.setAttribute("aria-label", "Filter by tier");
    for (const value of ["all", "A", "B", "C"]) {
      const option = element("option", "", value === "all" ? "All tiers" : "Tier " + value);
      option.value = value;
      filter.append(option);
    }
    filter.value = preferences.tier ?? "all";
    const filteredCount = element("span", "detail map-result-count");
    filteredCount.setAttribute("role", "status");
    controls.append(search, filter, filteredCount);
    order.append(controls);
    const list = element("ol", "map-order");
    for (const [index, change] of ordered.entries()) {
      const row = element("li");
      row.dataset.tier = change.tier;
      row.dataset.search = [change.id, change.title, change.story, change.headline.decision].join(" ").toLocaleLowerCase();
      const control = button("", () => onSelect(change.id), "map-entry");
      control.dataset.mapChange = change.id;
      const heading = element("span", "map-entry-heading");
      heading.append(element("code", "", change.id), element("strong", "", change.title),
        element("span", "map-tier", change.tier));
      const text = element("span");
      text.append(heading, element("span", "map-question", change.headline.decision));
      control.append(element("span", "map-number", String(index + 1).padStart(2, "0")), text);
      control.title = icons[state(change.id)] + " " + labels[state(change.id)];
      row.append(control);
      list.append(row);
    }
    const empty = element("p", "detail", "No changes match these filters.");
    order.append(list, empty);
    const updateFilter = () => {
      preferences.query = search.value;
      preferences.tier = filter.value;
      const words = search.value.toLocaleLowerCase().trim().split(/\s+/u);
      let matches = 0;
      for (const row of list.children) {
        row.hidden = !(filter.value === "all" || filter.value === row.dataset.tier) ||
          !words.every((word) => row.dataset.search.includes(word));
        if (!row.hidden) matches++;
      }
      empty.hidden = matches > 0;
      filteredCount.textContent = matches + " / " + ordered.length + "";
    };
    search.addEventListener("input", updateFilter);
    filter.addEventListener("change", updateFilter);
    updateFilter();
    const storyPanel = block("Related changes");
    const byStory = new Map(ordered.map((c) => [c.story, []]));
    for (const change of ordered) byStory.get(change.story).push(change);
    const descriptions = new Map((stories || []).map((s) => [s.name, s.description]));
    for (const [name, members] of byStory) {
      const story = element("details", "story-row");
      story.open = preferences.stories.get(name) ?? members.some((change) => change.requires.length > 0);
      story.addEventListener("toggle", () => { if (story.isConnected) preferences.stories.set(name, story.open); });
      story.append(element("summary", "story-summary", name + " · " + members.length + ""));
      const line = element("div", "story-head");

      for (const change of members) line.append(button(change.id, () => onSelect(change.id), "story-link"));
      story.append(line, element("p", "detail", descriptions.get(name) || members.map((c) => c.tier_reason).join(" ")));
      for (const change of members) {
        for (const id of change.requires) {
          story.append(element("p", "story-edge", id + " → " + change.id + " (prerequisite → dependent)"));
        }
      }
      storyPanel.append(story);
    }
    const questions = block("Decisions to make");
    const questionChanges = ordered.filter((c) => c.tier === "A");
    const completion = element("p", "detail map-completion");
    completion.setAttribute("role", "status");
    const updateCompletion = () => {
      completion.textContent = "Completed " + questionChanges.filter((change) => answered.has(change.id)).length + " / " + questionChanges.length;
    };
    updateCompletion();
    questions.append(completion);
    const checks = element("div", "map-questions");
    questions.append(checks);
    for (const change of questionChanges) {
      const row = element("label", "map-check");
      const input = element("input");
      input.type = "checkbox";
      input.checked = answered.has(change.id);
      input.addEventListener("change", () => {
        if (input.checked) answered.add(change.id);
        else answered.delete(change.id);
        row.classList.toggle("question-complete", input.checked);
        updateCompletion();
        onAnswered?.();
      });
      row.append(input, element("code", "", change.id), element("span", "", change.headline.decision));
      row.classList.toggle("question-complete", input.checked);
      checks.append(row);
    }
    const quick = block("Quick approval for tier C");
    const eligible = quickQueue(ordered, state, proof);
    const queue = ordered.filter((c) => c.tier === "C");
    if (!queue.length) quick.append(element("p", "detail", "No behavior-preserving changes."));
    for (const c of queue) {
      const evidence = proof(c);
      const item = element("div", "quick-item");
      item.append(button(c.id + " " + c.title, () => onSelect(c.id), "story-link"),
        element("p", "detail", evidence ? evidence.claim + " · " + evidence.evidence.ref : "No matching before-and-after results"));
      if (!eligible.includes(c)) item.append(element("span", "detail", "Excluded from bulk approval · " + labels[state(c.id)]));
      quick.append(item);
    }
    if (eligible.length) quick.append(button("Approve " + eligible.length + " with evidence", onApprove, "quick-approve"));
    left.append(order, quick);
    right.append(storyPanel, questions);
    columns.append(left, right);
    page.append(header, columns);
    host.replaceChildren(page);
  }

  const api = {reviewOrder, quickQueue, render};
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ReviewMap = api;
})(globalThis);
