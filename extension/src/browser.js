(() => {
  "use strict";
  const api = acquireVsCodeApi();
  const host = document.getElementById("review-card");
  const nonce = document.currentScript.nonce;
  const savedState = api.getState();
  const answered = new Set(savedState?.answered ?? []);
  const problemChoices = new Map(savedState?.problemChoices ?? []);
  let current;
  const saveState = () => api.setState({
    ...(current ? {id: current} : {mode: "map"}), answered: [...answered], problemChoices: [...problemChoices],
  });
  const card = mountReviewCard(host, {
    nonce, post: (message) => api.postMessage(message), problemChoices, onProblemChoice: saveState,
  });
  const preferences = {};
  const menu = document.querySelector(".feedback-menu");
  let sourceHunk;
  const compare = document.getElementById("compare-file");
  compare.addEventListener("click", () => {
    if (sourceHunk) api.postMessage({type: "compareHunk", hunkId: sourceHunk.id});
  });
  let korean = false;
  let pinned = false;
  const showPin = () => {
    const pin = document.getElementById("pin");
    pin.setAttribute("aria-pressed", String(pinned));
    pin.textContent = korean ? (pinned ? "고정 해제" : "고정") : (pinned ? "Unpin" : "Pin");
    pin.title = korean ? "커서 이동이나 diff 스크롤 중에도 이 설명 유지" : "Keep this card open when the cursor moves or the diff scrolls";
  };
  const setLabel = (presentation) => {
    const label = document.getElementById("dataset-label");
    label.textContent = presentation?.label ?? "";
    label.title = label.textContent;
    label.hidden = !label.textContent;
    korean = presentation?.locale === "ko";
    document.documentElement.lang = korean ? "ko" : "en";
    document.querySelector('[data-action="map"]').textContent = korean ? "전체 변경" : "All changes";
    const handoff = document.getElementById("copy-handoff");
    handoff.textContent = korean ? "개발 채팅 인계" : "Hand off review";
    handoff.title = korean ? "모든 카드와 대화를 저장하고, 기존 개발 채팅용 논의 요청문을 복사합니다."
      : "Save all decisions and conversations, then copy a discussion prompt for the original chat.";
    document.getElementById("export-handoff").textContent = korean ? "전체 검토 결과 내보내기" : "Export complete review";
    document.getElementById("stage-handoff").textContent = korean ? "기존 AI 터미널에 인계문 입력" : "Stage handoff in an existing AI terminal";
    const copyPrompt = document.getElementById("copy-ai-prompt");
    if (copyPrompt) copyPrompt.textContent = korean ? "설명 요청문 복사" : "Copy explanation request";
    document.getElementById("copy-edit-prompt").textContent = korean ? "한 구간 수정 요청문 복사" : "Copy single-step edit request";
    document.getElementById("export-feedback").textContent = korean ? "AI 요청 만들기" : "Export AI feedback";
    document.getElementById("import-feedback").textContent = korean ? "AI 답변 가져오기" : "Import AI reply";
    if (menu) menu.querySelector("summary").textContent = korean ? "AI 피드백" : "AI feedback";
    for (const [action, english, translated] of [
      ["previous", "Previous change", "이전 변경"], ["next", "Next change", "다음 변경"],
    ]) {
      const control = document.querySelector('[data-action="' + action + '"]');
      control.title = korean ? translated : english;
      control.setAttribute("aria-label", control.title);
    }
    showPin();
  };
  function syncLabel(automatic) {
    const control = document.getElementById("sync-mode");
    if (!control) return;
    control.textContent = automatic ? (korean ? "● 자동 반영" : "● Auto-import") : (korean ? "○ 수동 가져오기" : "○ Manual");
    control.title = korean ? "AI 답변 가져오기 설정 · 외부 전송 없음" : "Configure reply import. No external sending.";
    control.setAttribute("aria-pressed", String(!!automatic));
  }
  let theme = "dark";
  function inspect(action) {
    if (action === "copyHandoff") document.getElementById("copy-handoff").click();
    if (typeof action === "string" && action.startsWith("follow:")) {
      const row = [...host.querySelectorAll(".line-note")].at(-1);
      row?.querySelector(".follow-question")?.click();
      const input = row?.querySelector(".follow-form textarea");
      if (input) {
        input.value = action.slice(7);
        input.dispatchEvent(new Event("input"));
        input.form.requestSubmit();
      }
    }
    if (action === "confirmRevision") [...host.querySelectorAll(".confirm-revision")].at(-1)?.click();
    if (action === "compareRevision") {
      const details = [...host.querySelectorAll(".line-note details")].at(-1);
      if (details) details.open = true;
    }
    if (typeof action === "string" && action.startsWith("bucket:")) {
      [...host.querySelectorAll("[data-bucket]")].find(n => n.dataset.bucket === action.slice(7))?.click();
    }
    if (action === "compareFile") compare.click();
    if (action === "caseAction") host.querySelector("[data-case-action]")?.click();
    if (action === "caseRegroup") host.querySelector(".regroup-button")?.click();
    if (action === "approve") host.querySelector('[data-decision="approved"]')?.click();
    if (/^related:C-[0-9]{3}$/u.test(action)) host.querySelector(`[data-related-change="${action.slice(8)}"]`)?.click();
    if (/^release:C-[0-9]{3}$/u.test(action)) host.querySelector(`[data-release-change="${action.slice(8)}"]`)?.click();
    if (action === "openLineDraft") {
      host.querySelector(".guide-note")?.click();
      const text = host.querySelector(".feedback-form textarea");
      text.value = "Draft line question";
      text.dispatchEvent(new Event("input"));
      text.setSelectionRange(6, 10);
    }
    if (action === "cancelLineDraft") host.querySelector(".feedback-form button[type=button]")?.click();
    if (action === "openRevisionDraft") {
      host.querySelector('[data-decision="revise"]')?.click();
      const text = host.querySelector(".note-field textarea");
      text.value = "Draft revision";
      text.setSelectionRange(2, 5);
    }
    if (action === "cancelRevisionDraft") host.querySelector('.note-field .utility-link')?.click();
    if (action === "openLandmark") host.querySelector(".landmark-link")?.click();
    if (action === "focusProblem") host.querySelector('[data-detail-key="problem"] > summary')?.focus();
    if (action === "jumpEvidence") host.querySelector(".proof-count")?.click();
    if (action === "saveLineQuestion") {
      host.querySelector(".guide-note")?.click();
      const text = host.querySelector(".feedback-form textarea");
      if (text) { text.value = "Why was this limit chosen?"; text.dispatchEvent(new Event("input")); }
      host.querySelector(".feedback-form button[type=submit]")?.focus();
      host.querySelector(".feedback-form")?.requestSubmit();
    }
    if (action === "resolveLineNote") {
      const button = host.querySelector(".resolve-note");
      button?.focus();
      button?.click();
    }
    if (action === "revealBaseNote") host.querySelector('.line-note[data-side="old"] .guide-link')?.click();
    if (action === "revise") {
      const button = host.querySelector('[data-decision="revise"]');
      button?.click();
      const note = host.querySelector(".note-field textarea");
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
      metricWidths: [...host.querySelectorAll(".metric-comparison rect")].map(r => Number(r.getAttribute("width"))),
      loadedImages: [...host.querySelectorAll(".image-pair img")].filter(img => img.complete && img.naturalWidth > 0).length,
      imageCaption: host.querySelector(".image-pair figcaption")?.textContent ?? "",
      stale: !!host.querySelector(".proof-record .caution"),
      output: host.querySelector(".evidence-run[open] .raw-evidence")?.textContent,
      source: host.querySelector(".evidence-run[open] details[open] .probe-source")?.textContent,
      glossary: [...host.querySelectorAll(".gloss-term")].length,
      termVisible: !!host.querySelector(".gloss-term:focus") &&
        getComputedStyle(host.querySelector(".gloss-term:focus .gloss-tooltip")).display === "block",
      sections: [...host.querySelector(".card-scroll")?.children ?? []]
        .map((node) => node.querySelector(":scope > h2, :scope > summary")?.textContent).filter(Boolean),
      viewportHeight: window.innerHeight,
      problemOpen: host.querySelector('[data-detail-key="problem"]')?.open,
      focusedWindow: document.hasFocus(),
      problemSummaryFocused: document.activeElement?.parentElement?.dataset.detailKey === "problem",
      guideCount: host.querySelectorAll(".guide-item").length,
      relatedOpen: host.querySelector(".approval-relations")?.open,
      relatedIds: [...host.querySelectorAll(".approval-links .relation")].map((node) => node.dataset.focusKey),
      sourceLocation: host.querySelector('[aria-current="location"]')?.textContent,
      focus: document.activeElement?.dataset.focusKey,
      activeValue: document.activeElement?.value,
      activeSelection: document.activeElement?.selectionStart == null ? null
        : [document.activeElement.selectionStart, document.activeElement.selectionEnd],
      queue: host.querySelector(".quick-approve")?.textContent ?? null,
      results: host.querySelector(".map-result-count")?.textContent,
      completion: host.querySelector(".map-completion")?.textContent,
      storyOpen: host.querySelector(".story-row")?.open,
      label: document.getElementById("dataset-label")?.textContent,
      compareLabel: compare.hidden ? null : compare.textContent,
      approvalDisabled: host.querySelector('[data-decision="approved"]')?.disabled,
      blocked: host.querySelector(".approval-blocked")?.textContent,
      relations: host.querySelector(".approval-relations")?.textContent,
      releaseUnit: host.querySelector(".release-unit")?.textContent,
      releaseMembers: [...host.querySelectorAll("[data-release-change]")].map((node) => node.dataset.releaseChange),
      groupProgress: host.querySelector(".group-progress")?.textContent,
      beforeAfter: [...host.querySelectorAll(".line-note details[open] pre")].map(n=>n.textContent),
      syncMode: document.getElementById("sync-mode")?.textContent,
      threads: [...host.querySelectorAll(".line-note")].map(n => ({id:n.dataset.noteId, parent:n.dataset.parent, text:n.textContent})),
      inbox: host.querySelector(".inbox-filters")?.textContent,
      feedback: host.querySelector(".feedback-panel")?.textContent,
      caseAction: host.querySelector("[data-case-action]")?.dataset.caseAction,
      staleBanner: host.querySelector(".stale-banner")?.textContent ?? null,
      approvalDelta: host.querySelector(".approval-delta")?.textContent ?? null,
      regroupAction: !host.querySelector(".regroup-button")?.hidden && !!host.querySelector(".regroup-button"),
      hunkToggles: [...host.querySelectorAll(".guide-hunk-toggle")].map((node) => ({key: node.dataset.focusKey, pressed: node.getAttribute("aria-pressed")})),
      themeClass: document.body.className,
    };
  }
  window.addEventListener("message", ({origin, data}) => {
    // VS Code delivers messages from its same-origin wrapper. Sandboxed widgets have an opaque origin.
    if (origin !== window.location.origin || origin === "null" || !data || typeof data !== "object") return;
    if (data.type === "inspect" && document.body.dataset.test === "true") {
      api.postMessage({type: "inspection", token: data.token, result: inspect(data.action)});
      return;
    }
    if (data.type === "show") {
      setLabel(data.progress.presentation);
      syncLabel(data.progress.automatic);
      sourceHunk = data.hunks.find((hunk) => hunk.id === data.progress.sourceHunk) ?? data.hunks[0];
      compare.hidden = !sourceHunk;
      menu.hidden = false;
      document.getElementById("copy-handoff").hidden = false;
      compare.textContent = data.progress.showDiff
        ? (korean ? "일반 코드 보기" : "View source")
        : (korean ? "파일 전후 비교" : "Compare file");
      compare.title = sourceHunk?.path ?? "";
      document.getElementById("review-setup").hidden = true;
      current = data.change.id;
      saveState();
      card.onMessage({type: "theme", kind: theme});
      card.onMessage(data);
      if (data.progress.focusHunk) {
        const target = Array.from(host.querySelectorAll(".guide-link")).find((node) => node.dataset.hunkId === data.progress.focusHunk);
        const disclosure = target?.closest("details");
        if (disclosure) disclosure.open = true;
        target?.focus({preventScroll: true});
        target?.scrollIntoView({block: "nearest"});
      }
    } else if (data.type === "map") {
      setLabel(data.presentation);
      syncLabel(data.automatic);
      sourceHunk = undefined;
      compare.hidden = true;
      menu.hidden = !data.ordered.length;
      document.getElementById("copy-handoff").hidden = !data.ordered.length;
      document.getElementById("review-setup").hidden = data.ordered.length > 0;
      current = undefined;
      saveState();
      card.clear();
      ReviewMap.render(host, {conversations: data.conversations, ordered: data.ordered, stories: data.stories, state: (id) => data.states[id],
        hunkCounts: data.hunkCounts, staleCauses: data.staleCauses,
        answered, preferences, locale: data.presentation?.locale, proof: (change) => data.proofs[change.id],
        onAnswered: saveState, onSelect: (id) => api.postMessage({type: "selectChange", id}),
        onApprove: () => api.postMessage({type: "approveQueue"})});
    } else if (data.type === "theme") {
      theme = data.kind;
      if (current) card.onMessage(data);
    } else if (data.type === "feedback") {
      card.feedback(data.text);
    } else if (data.type === "pin") {
      pinned = data.value;
      showPin();
    }
  });
  for (const button of document.querySelectorAll("[data-action]")) {
    button.addEventListener("click", () => {
      if (menu?.contains(button) && menu.open) {
        menu.open = false;
        menu.querySelector("summary").focus();
      }
      api.postMessage({type: button.dataset.action});
    });
  }
  document.addEventListener("click", (event) => {
    if (menu?.open && !menu.contains(event.target)) menu.open = false;
  });
  menu?.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && menu.open) {
      menu.open = false;
      menu.querySelector("summary").focus();
    }
  });
  api.postMessage({type: "ready"});
})();
