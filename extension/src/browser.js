(() => {
  "use strict";
  const api = acquireVsCodeApi();
  const host = document.getElementById("review-card");
  const nonce = document.currentScript.nonce;
  const answered = new Set(api.getState()?.answered ?? []);
  const card = mountReviewCard(host, {nonce, terminalLabel: "Copy command", post: (message) => api.postMessage(message)});
  const preferences = {};
  let current;
  const setLabel = (presentation) => {
    const label = document.getElementById("dataset-label");
    label.textContent = presentation?.label ?? "";
    label.hidden = !label.textContent;
  };
  let theme = "dark";
  function inspect(action) {
    if (action === "approve") host.querySelector('[data-decision="approved"]')?.click();
    if (action === "revise") {
      const button = host.querySelector('[data-decision="revise"]');
      button?.click();
      const note = host.querySelector("textarea");
      if (note) note.value = "Name the route.";
      button?.click();
    }
    if (action === "openOutput") {
      const run = host.querySelector(".evidence-verified .evidence-run, .card-scroll > section .evidence-run");
      if (run) { run.open = true; run.querySelector("details").open = true; }
    }
    if (action === "focusTerm") host.querySelector(".gloss-term")?.focus();
    if (action === "filterC") {
      const filter = host.querySelector(".map-tier-filter");
      filter.value = "C";
      filter.dispatchEvent(new Event("change"));
    }
    if (action === "completeQuestion") host.querySelector(".map-check input")?.click();
    if (action === "foldStory") host.querySelector(".story-summary")?.click();
    if (action === "approveQueue") host.querySelector(".quick-approve")?.click();
    return {
      id: current, count: host.querySelector(".proof-count")?.textContent,
      stale: !!host.querySelector(".proof-record .badge.warning"),
      output: host.querySelector(".evidence-run[open] .raw-evidence")?.textContent,
      source: host.querySelector(".evidence-run[open] details[open] .probe-source")?.textContent,
      glossary: [...host.querySelectorAll(".gloss-term")].length,
      termVisible: !!host.querySelector(".gloss-term:focus") &&
        getComputedStyle(host.querySelector(".gloss-term:focus .gloss-tooltip")).display === "block",
      sections: [...host.querySelectorAll(".card-scroll > section > h2")].map((node) => node.textContent),
      queue: host.querySelector(".quick-approve")?.textContent ?? null,
      results: host.querySelector(".map-result-count")?.textContent,
      completion: host.querySelector(".map-completion")?.textContent,
      storyOpen: host.querySelector(".story-row")?.open,
      label: document.getElementById("dataset-label")?.textContent,
      themeClass: document.body.className,
    };
  }
  window.addEventListener("message", ({data}) => {
    if (data.type === "inspect" && document.body.dataset.test === "true") {
      api.postMessage({type: "inspection", token: data.token, result: inspect(data.action)});
      return;
    }
    if (data.type === "show") {
      setLabel(data.progress.presentation);
      current = data.change.id;
      api.setState({id: current, answered: [...answered]});
      card.onMessage({type: "theme", kind: theme});
      card.onMessage(data);
      if (data.progress.focusHunk) {
        const target = Array.from(host.querySelectorAll(".guide-link")).find((node) => node.dataset.hunkId === data.progress.focusHunk);
        target?.focus({preventScroll: true});
        target?.scrollIntoView({block: "nearest"});
      }
    } else if (data.type === "map") {
      setLabel(data.presentation);
      current = undefined;
      api.setState({mode: "map", answered: [...answered]});
      card.clear();
      ReviewMap.render(host, {ordered: data.ordered, stories: data.stories, state: (id) => data.states[id],
        answered, preferences, proof: (change) => data.proofs[change.id],
        onAnswered: () => api.setState({mode: "map", answered: [...answered]}), onSelect: (id) => api.postMessage({type: "selectChange", id}),
        onApprove: () => api.postMessage({type: "approveQueue"})});
    } else if (data.type === "theme") {
      theme = data.kind;
      if (current) card.onMessage(data);
    } else if (data.type === "feedback") {
      card.feedback(data.text);
    } else if (data.type === "pin") {
      const pin = document.getElementById("pin");
      pin.setAttribute("aria-pressed", String(data.value));
      pin.textContent = data.value ? "Unpin" : "Pin card";
    }
  });
  for (const button of document.querySelectorAll("[data-action]")) {
    button.addEventListener("click", () => api.postMessage({type: button.dataset.action}));
  }
  api.postMessage({type: "ready"});
})();
