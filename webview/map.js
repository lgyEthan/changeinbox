(function (root) {
  "use strict";

  function reviewOrder(changes) {
    return [...changes];
  }

  function quickQueue(ordered, state, proof, counts = {}) {
    const approved = new Set(ordered.filter((c) => state(c.id) === "approved").map((c) => c.id));
    const candidates = ordered.filter((c) => c.tier === "C" && state(c.id) === "pending"
      && !counts[c.id]?.revise && !counts[c.id]?.hold && !counts[c.id]?.rejected && proof(c));
    const relevant = ordered.filter((c) => approved.has(c.id) || candidates.includes(c));
    const queue = [];
    for (const change of candidates) {
      const conflict = relevant.some((other) => change.conflicts.includes(other.id) || other.conflicts.includes(change.id));
      if (!conflict) {
        queue.push(change);
        approved.add(change.id);
      }
    }
    return queue;
  }

  function render(host, {ordered, conversations = {}, stories, state, hunkCounts, staleCauses, answered, onSelect, onApprove, proof, onAnswered, preferences = {}}) {
    const {element, button} = root.ReviewDOM;
    const {icons, labels} = root.ReviewModel;

    const statusLabel = (change) => {
      const value = state(change.id);
      const causes = staleCauses?.[change.id];
      const hc = hunkCounts?.[change.id];
      let suffix = "";
      if (value === "stale" && causes?.length) suffix = ` (← ${causes.join(", ")})`;
      else if (hc && hc.total > 1 && ((hc.approved > 0 && (hc.approved < hc.total || value === "pending")) || hc.revise > 0)) {
        suffix = ` (${hc.approved}/${hc.total})`;
      }
      if (value === "pending" && hc?.approved && hc.approved === hc.total) suffix += " · Awaiting card approval";
      if (hc?.revise) suffix += " · Revise " + hc.revise;
      return icons[value] + " " + labels[value] + suffix;
    };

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
    const order = block("All changes");
    const inbox = element("div","inbox-filters");
    const buckets = [["draft","To send"],["waiting","Waiting"],
      ["arrived","Replies"],["review","Re-review"],["resolved","Resolved"]];
    const badges = new Map();
    for (const [key,label] of buckets) {
      const count=ordered.reduce((sum,c)=>sum+(conversations[c.id]?.[key] ?? 0),0);
      const chip=button(label+" "+count,()=>{
        preferences.inbox=preferences.inbox===key ? null : key;
        updateFilter();
      },"quiet-button");
      chip.dataset.bucket=key;
      chip.title=key==="review"?"Cards":"Notes";
      badges.set(key,chip);
      inbox.append(chip);
    }
    order.append(inbox);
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
      row.dataset.cardId = change.id;
      row.dataset.search = [change.id, change.title, change.review_group, change.story, change.headline.decision].join(" ").toLocaleLowerCase();
      const control = button("", () => onSelect(change.id), "map-entry");
      control.dataset.mapChange = change.id;
      const heading = element("span", "map-entry-heading");
      heading.append(element("code", "", change.id), element("strong", "", change.title),
        element("span", "map-tier", change.tier + " · " + statusLabel(change)));
      const text = element("span");
      text.append(heading, element("span", "map-question", change.headline.decision));
      const stats=buckets.filter(([key])=>conversations[change.id]?.[key] && key!=="review")
        .map(([key,label])=>label+" "+conversations[change.id][key]);
      if (stats.length) text.append(element("span","thread-info",stats.join(" · ")));
      control.append(element("span", "map-number", String(index + 1).padStart(2, "0")), text);
      row.append(control);
      list.append(row);
    }
    const empty = element("p", "detail", "No changes match these filters.");
    order.append(list, empty);
    const updateFilter = () => {
      preferences.query = search.value;
      preferences.tier = filter.value;
      const words = search.value.toLocaleLowerCase().trim().split(/\s+/u);
      for (const [key,chip] of badges) chip.setAttribute("aria-pressed",String(preferences.inbox===key));
      let matches = 0;
      for (const row of list.children) {
        row.hidden = !!(preferences.inbox && !conversations[row.dataset.cardId]?.[preferences.inbox]) || !(filter.value === "all" || filter.value === row.dataset.tier) ||
          !words.every((word) => row.dataset.search.includes(word));
        if (!row.hidden) matches++;
      }
      empty.hidden = matches > 0;
      filteredCount.textContent = matches + " / " + ordered.length;
    };
    search.addEventListener("input", updateFilter);
    filter.addEventListener("change", updateFilter);
    updateFilter();
    const storyPanel = block("Review groups");
    const byStory = new Map(ordered.map((c) => [c.review_group || c.story, []]));
    for (const change of ordered) byStory.get(change.review_group || change.story).push(change);
    const descriptions = new Map((stories || []).map((s) => [s.name, s.description]));
    for (const [name, members] of byStory) {
      const story = element("details", "story-row");
      story.open = preferences.stories.get(name) ?? members.some((change) => change.requires.length > 0);
      story.addEventListener("toggle", () => { if (story.isConnected) preferences.stories.set(name, story.open); });
      story.append(element("summary", "story-summary", name + " · " + members.length));
      const line = element("div", "story-head");

      for (const change of members) line.append(button(change.id, () => onSelect(change.id), "story-link"));
      story.append(line);
      if (descriptions.has(name)) story.append(element("p", "detail", descriptions.get(name)));
      for (const change of members) {
        for (const id of change.requires) {
          story.append(element("p", "story-edge", change.id + " depends on " + id));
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
    const eligible = quickQueue(ordered, state, proof, hunkCounts);
    const queue = ordered.filter((c) => c.tier === "C");
    for (const c of queue) {
      const evidence = proof(c);
      const item = element("div", "quick-item");
      item.append(button(c.id + " " + c.title, () => onSelect(c.id), "story-link"),
        element("p", "detail", evidence ? evidence.claim + " · " + evidence.evidence.ref : "No matching before-and-after results"));
      if (!eligible.includes(c)) item.append(element("span", "detail", "Excluded from bulk approval · " + statusLabel(c)));
      quick.append(item);
    }
    if (eligible.length) quick.append(button(`Approve ${eligible.length} with evidence`, onApprove, "quick-approve"));
    left.append(order);
    if (queue.length) left.append(quick);
    right.append(storyPanel);
    if (questionChanges.length) right.append(questions);
    columns.append(left, right);
    page.append(header, columns);
    host.replaceChildren(page);
  }

  const api = {reviewOrder, quickQueue, render};
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ReviewMap = api;
})(globalThis);
