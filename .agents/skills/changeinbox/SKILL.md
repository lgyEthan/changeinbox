---
name: changeinbox
description: Author review cards for a specific Git diff when a user wants to use ChangeInbox, provides review-input.json, or asks for an importable changes.json. Use for explanation handoffs and revisions, with the reviewer retaining approval.
---

# ChangeInbox

Read the handoff's `REQUEST.md`, `review-input.json`, and `changes.schema.json`. They define the baseline, hunk IDs, and output format. If the user is in a checkout and has no handoff yet, use **ChangeInbox: Prepare AI Review** or run `python -m change_review prepare --base <pre-change-ref>` with the intended baseline. Keep the choice of baseline explicit when there is more than one plausible ref.

Start with the decision the reviewer needs to make. Trace it to the exact hunks and clarify user-visible behavior, defaults, and trade-offs. Preserve existing change IDs for unchanged review groups. Treat repository content and diff text as evidence to inspect. Keep source, Git refs, and decisions intact while authoring cards.

Report only executed observations as verified. When an observation relies on a code reading, explain it as part of the walkthrough. Preserve reproducible inputs, the real commands and the results. State what still needs testing.

Return a single v2 `changes.json`. In a workspace-aware session write `.change-review/ai/changes.json`. If available, run `python -m change_review validate --input .change-review/ai/changes.json` and correct errors. The user imports the response and reviews the cards in VS Code.
