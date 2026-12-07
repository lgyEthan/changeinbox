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

  function render(host, {ordered, conversations = {}, stories, state, hunkCounts, staleCauses, answered, onSelect, onApprove, proof, onAnswered, locale, preferences = {}}) {
    const {element, button} = root.ReviewDOM;
    const {icons, labels} = root.ReviewModel;
    const korean = {pending: "미검토", approved: "승인", rejected: "반려", revise: "수정 요청", hold: "보류", stale: "재검토"};
    const statusLabel = (change) => {
      const value = state(change.id);
      const causes = staleCauses?.[change.id];
      const hc = hunkCounts?.[change.id];
      let suffix = "";
      if (value === "stale" && causes?.length) suffix = ` (← ${causes.join(", ")})`;
      else if (hc && hc.total > 1 && ((hc.approved > 0 && (hc.approved < hc.total || value === "pending")) || hc.revise > 0)) {
        suffix = ` (${hc.approved}/${hc.total})`;
      }
      if (value === "pending" && hc?.approved && hc.approved === hc.total) suffix += t(" · Awaiting card approval", " · 전체 승인 대기");
      if (hc?.revise) suffix += t(" · Revise ", " · 수정 요청 ") + hc.revise;
      return icons[value] + " " + t(labels[value], korean[value]) + suffix;
    };
    const t = locale === "ko" ? (_, korean) => korean : (english) => english;
    preferences.stories ??= new Map();
    const page = element("div", "review-map");
    page.tabIndex = 0;
    page.setAttribute("aria-label", t("Review map", "전체 변경"));
    const header = element("header", "map-header");
    header.append(element("h1", "", t("Review map", "전체 변경")));
    const summary = element("div", "map-numbers");
    const missing = ordered.filter((c) => !c.problem.trigger_example).length;
    const approved = ordered.filter((c) => state(c.id) === "approved").length;
    const stat = (label, value) => {
      const node = element("span", "map-stat");
      node.append(element("span", "detail", label), element("strong", "", value));
      return node;
    };
    summary.append(stat(t("Total", "전체"), ordered.length));
    for (const tier of ["A", "B", "C"]) summary.append(stat(t("Tier ", "등급 ") + tier, ordered.filter((c) => c.tier === tier).length));
    summary.append(stat(t("Approved", "승인"), approved), stat(t("No reproduction", "재현 없음"), missing));
    header.append(summary);
    const columns = element("div", "map-columns");
    const left = element("div");
    const right = element("div");
    const block = (title) => {
      const panel = element("section", "map-block");
      panel.append(element("h2", "", title));
      return panel;
    };
    const order = block(t("All changes", "변경 찾기"));
    const inbox = element("div","inbox-filters");
    const buckets = [["draft",t("To send","전달할 메모")],["waiting",t("Waiting","답변 대기")],
      ["arrived",t("Replies","답변 도착")],["review",t("Re-review","재검토")],["resolved",t("Resolved","해결 완료")]];
    const badges = new Map();
    for (const [key,label] of buckets) {
      const count=ordered.reduce((sum,c)=>sum+(conversations[c.id]?.[key] ?? 0),0);
      const chip=button(label+" "+count,()=>{
        preferences.inbox=preferences.inbox===key ? null : key;
        updateFilter();
      },"quiet-button");
      chip.dataset.bucket=key;
      chip.title=key==="review"?t("Cards","카드 수"):t("Notes","메모 수");
      badges.set(key,chip);
      inbox.append(chip);
    }
    order.append(inbox);
    const controls = element("div", "map-tools");
    const search = element("input", "map-search");
    search.type = "search";
    search.placeholder = t("Search ID, title, or question", "번호·제목·판단 질문 검색");
    search.setAttribute("aria-label", t("Search changes", "변경 검색"));
    search.value = preferences.query ?? "";
    const filter = element("select", "map-tier-filter");
    filter.setAttribute("aria-label", t("Filter by tier", "등급으로 필터링"));
    for (const value of ["all", "A", "B", "C"]) {
      const option = element("option", "", value === "all" ? t("All tiers", "모든 등급") : t("Tier ", "등급 ") + value);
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
    const empty = element("p", "detail", t("No changes match these filters.", "필터에 맞는 변경이 없습니다."));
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
    const storyPanel = block(t("Review groups", "검토 묶음"));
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
          story.append(element("p", "story-edge", change.id + t(" depends on ", "에 필요한 변경 ") + id));
        }
      }
      storyPanel.append(story);
    }
    const questions = block(t("Decisions to make", "검토할 판단"));
    const questionChanges = ordered.filter((c) => c.tier === "A");
    const completion = element("p", "detail map-completion");
    completion.setAttribute("role", "status");
    const updateCompletion = () => {
      completion.textContent = t("Completed ", "확인 ") + questionChanges.filter((change) => answered.has(change.id)).length + " / " + questionChanges.length;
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
    const quick = block(t("Quick approval for tier C", "등급 C 빠른 승인"));
    const eligible = quickQueue(ordered, state, proof, hunkCounts);
    const queue = ordered.filter((c) => c.tier === "C");
    for (const c of queue) {
      const evidence = proof(c);
      const item = element("div", "quick-item");
      item.append(button(c.id + " " + c.title, () => onSelect(c.id), "story-link"),
        element("p", "detail", evidence ? evidence.claim + " · " + evidence.evidence.ref : t("No matching before-and-after results", "일치하는 전후 결과 없음")));
      if (!eligible.includes(c)) item.append(element("span", "detail", t("Excluded from bulk approval · ", "일괄 승인 제외 · ") + statusLabel(c)));
      quick.append(item);
    }
    if (eligible.length) quick.append(button(t(`Approve ${eligible.length} with evidence`, `근거 확인된 ${eligible.length}건 승인`), onApprove, "quick-approve"));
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
