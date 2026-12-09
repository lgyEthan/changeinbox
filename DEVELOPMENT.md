# Using and building PatchHutch

## CLI setup

Install the Python wheel from the [release](https://github.com/lgyEthan/patchhutch/releases/tag/v0.5.0) or run `python -m pip install .` at the project root. Python 3.9+ and Git are required. The VSIX includes its own copy of the Python modules. Install the CLI separately for shell commands or a coding assistant that runs them. Use `python -m patchhutch` for new instructions. Existing `python -m change_review` commands remain supported.

Run the following commands in the checkout you want to review. For committed changes, replace `HEAD` with the commit before those changes.

```sh
python -m patchhutch prepare --base HEAD
```

Use `python -m patchhutch prepare --locale ko` for a Korean review or `--locale en` for English. The setting persists for later requests and handoffs. An existing card keeps its original text until the author supplies a translation. VS Code uses the editor language to initialize new reviews.

Have the authoring assistant follow `.change-review/ai/REQUEST.md`. It uses a Git snapshot, the schema and a copy of the [PatchHutch skill](.agents/skills/patchhutch/SKILL.md). When the draft is ready, run the following commands.

```sh
python -m patchhutch validate --input .change-review/ai/changes.json --json
python -m patchhutch import .change-review/ai/changes.json
python -m patchhutch status
```

`validate` checks coverage, shape and cross-card relationships. A valid card can still have an incorrect explanation. In the JSON result, `evidence_capture.ready` counts available probe commands. Inspect the saved output for actual measurements. To inspect a proposed command and confirm whether to run it, use `python -m patchhutch probe C-001 verified 1 --input .change-review/ai/changes.json`. Read the script first. Evidence is bound to a specific source snapshot. Keep its relative paths intact if transferring it between checkouts.

## Visual comparisons

An image-pair card references two local PNG files by their SHA-256 digests. Store them in .change-review/media/ with the digest as the filename and a .png extension. Each file must be at most 2 MiB and 4096 pixels on either axis. The review budget is 32 MiB for unique images. Include a caption, source, labels and alternative text. A rendered image illustrates geometry. Store measurements separately with their commands and original output. See [the example generator](examples/create_demo.py) and [authoring instructions](.agents/skills/patchhutch/SKILL.md).

## Two ways to continue a review

### Ask about one line

Use **Add note** for a question, a request to revise the code or a record that you understood it. **Copy explanation request** prepares a focused request for an assistant with access to the checkout. The default prompt asks for an explanation. **Copy single-step edit request** is for an explicitly authorized edit to one current step.

An assistant can read the request’s `FEEDBACK.md`, `review-feedback.json`, `changes.schema.json` and `SKILL.md`. It answers open note IDs and preserves earlier replies. Validate a draft before naming it `feedback-reply.json`. Use the actual request directory in place of `REQUEST_ID`.

```sh
python -m patchhutch export-feedback --change C-003 --json
python -m patchhutch validate-reply .change-review/ai/REQUEST_ID/draft.json --json
python -m patchhutch import .change-review/ai/REQUEST_ID/feedback-reply.json --feedback
```

Repeat `--change` to include other cards or omit it to gather open requests. Follow-ups link to their parent notes. A response awaits the reviewer’s decision to resolve it. Automatic import is a machine setting, `changeReview.autoImportAiReplies`, and defaults to off. It covers validated replies bound to the current request. Initial imports and structural changes such as splits or merges require manual review.

### Return to the original development chat

Save your files. **Hand off review** exports a complete snapshot and copies a prompt for the chat that has the design history. **Export Complete Review** opens the summary without copying. Neither command contacts an AI service.

```sh
python -m patchhutch export-handoff --json
python -m patchhutch check-handoff ROUND_ID --json
```

Replace `ROUND_ID` with the returned `round_id`. The latest pointer is `.change-review/handoff/LATEST.json`. Each round has a dedicated directory.

| File | Contents |
| --- | --- |
| `REVIEW_SUMMARY.md` | Decisions by task, open questions, dependencies and changes since the previous round |
| `review-state.json` | All cards, individual steps, code locations, stale approvals and unclassified edits |
| `revision-requests.json` | Requests from cards, steps and line notes, with edit authorization set to false |
| `discussion.json` | Reviewer notes, parent links, replies and resolution state |
| `SKILL.md` and `references/` | Instructions for authoring, explanation, discussion and refresh |
| `PROMPT.txt` | Discussion prompt for an assistant working in the checkout |
| `manifest.json` | SHA-256 integrity checks for the handoff files |

The CLI stages a complete round before updating the latest pointer. `check-handoff` returns success for an unchanged, current snapshot. A changed or superseded snapshot returns a nonzero exit code and a delta. The manifest detects changes and does not authenticate the sender. If the assistant lacks file access, share only the material you have inspected. Without the checkout and CLI it cannot verify freshness.

The original chat starts in Mode C for discussion. After explicit authorization, it captures a scoped request, edits the agreed code and uses Mode D to refresh the affected cards. It must preserve your decisions and explain which approvals now need review.

## Grouping and release checks

| Relationship | Meaning |
| --- | --- |
| `review_group` | Read related cards as one task in any order. |
| `related` | Follow a connection without requiring a joint decision. |
| `requires` | An approved card needs its prerequisite for release. |
| `release_unit` | All members must ship together or be rejected together. |
| `conflicts` | The two cards cannot both be approved for release. |

Each ordinary Git hunk belongs to one card. Use `walkthrough[].landmarks` for additional locations inside a large hunk. A review collection (`review_collection: true` in the config) allows shared references for comparative reading and disables release creation.

Step confirmations record progress. The final card decision controls release selection. Source and dependency changes can make prior approvals stale. Reapproving a prerequisite alone does not renew the dependent approval.

`export-revise` produces a Markdown list of revision requests. `apply` is an explicit, separate CLI action. It requires a clean checkout and final decisions, checks coverage and dependencies, and creates a local candidate branch from the selected changes. It may fetch remote state for a warning. Inspect any configured test commands before running it. It does not push, tag or publish.

## Isolated case commits

The 0.4 extension reads saved files against the fixed review BASE. It never stages your checkout. The case diff includes selected text patches at their BASE offsets and selected binary, rename and mode changes. Every selected step must belong to a currently approved card. Files ignored by Git and unsaved editor buffers are outside the disk snapshot. Save all windows before review. Changes on disk after the preview invalidate its token. This protects the confirmed snapshot, not any later work in another editor.

1. Use **Link Saved Edits to Cases** after editing. Review the proposed mapping and explicitly assign detached additions. Confirming updates the walkthrough and preserves earlier decisions for comparison. Reapprove before starting a new preview. Unclassified work in a regular review, missing anchors and cross-case merges require reconciliation. In a collection, originally unclassified material stays outside the selection. Shared hunks require all owners.
2. Use **Commit or Push Approved Case**. Select approved prerequisites or proceed after reading the warnings. The preview lists excluded neighboring edits. It checks declared dependency chains, release units, open revision notes, Python syntax, imports of omitted modules and references to new definitions in existing modules. The import check looks for files at the repository root, under src and beside the importer, including relative imports. It cannot infer all runtime dependencies. Run the project tests on the resulting isolated branch before merging.
3. Enter your commit message. **Commit locally** creates a Git commit using `commit-tree` and a new `patchhutch/<case>-<digest>` ref with BASE as its only parent. This plumbing operation does not run normal commit-message or pre-commit hooks. Follow your project’s signing and hook requirements separately. A distinct selection or tree creates another branch. Identical requests reuse the same commit.
4. **Commit & push** additionally checks the saved state and push destination again. Only that commit is sent to its named branch on the single configured `origin` push URL, using existing Git credentials. Git also transfers any missing BASE history. No automatic tags, force-push or merge. A failed push leaves a local commit available for retry. If origin is missing or ambiguous, local commits remain available.

### Saved edits and checks in 0.4.1

- A collection records initial exclusions in `.change-review/review-scope.json` by path, BASE position and content hash. `hunks` only refreshes the comparison. Later additions require classification. For older collections without a recorded scope, review all unmatched edits before publishing. Earlier anchors survive in `reviewed-hunks.json`. Review history includes the old cards, notes, decisions and explicit edit mappings. Keep this data private.
- The reviewer confirms each disappeared hunk with **Confirm I reverted this edit**. Retiring the last hunk archives the card and removes its navigation and conflict links. A surviving prerequisite reference stops the operation. Ask the author to reclassify moved code or reconcile the missing contract. For CLI use, repeat `--confirm-revert HUNK` on the matching `case-track --token TOKEN` request.
- Python hints compare the proposed tree with available definitions in the full edit. They cover common direct imports, aliases, relative imports, module attributes and simple method calls. Dynamic lookup, changing signatures, shadowing and custom module paths can evade the check or produce false positives.
- **Test isolated code…** runs a command you enter and confirm. The CLI equivalent is `python -m patchhutch case-test --change C-001 --token TOKEN --test-command "python -m pytest -q"`. It materializes the selected tree without Git metadata, runs the command directly with a ten-minute timeout and writes output and exit status to `.change-review/reports/case-test-*.json`. Only run trusted commands and code. A temporary directory provides no security sandbox. Installed packages and your user permissions remain available. Submodule content and external symlinks cannot be reproduced in that folder. Failure stops the current attempt. Starting another preview permits a different test or explicitly proceeding without one.
- Filtered paths, including Git LFS, cannot be committed through this workflow. Use the project’s regular Git process to apply its filters. Staged, unstaged or untracked submodule changes block publication. Resolve them inside the submodule first. A parent push does not publish submodule commits.

For automation inspect `python -m patchhutch case-track --help` and `python -m patchhutch case-plan --change C-001 --json`. Repeat `--change` for each explicitly included case. The separate `case-commit` and `case-push` commands require the same selection and preview token. Push also requires the exact local SHA. Only pass `--accept-risk` after the reviewer accepts the displayed issues. This option cannot bypass stale or missing approval.

## Reviewing regrouped cases and ordered commits

- **Move Code Between Cases** previews a move of complete Git hunks. Confirming changes the review partition and keeps code, the index and Git refs intact. Splits and merges carry forward declared requirements and release units. Inspect the preview and refresh the affected explanations and checks in the original development chat. If two cases share a hunk or a merge would introduce an invalid graph, the operation stops. Previous cards, decisions and notes are under `.change-review/history/`.
- **Since your last approval** captures code, explanation and evidence when you approve the whole case. Earlier decisions provide code-only comparisons when they include an approved code snapshot. A byte-identical code move caused solely by shifted line numbers doesn't change this comparison.
- In a commit series, each incremental diff is relative to the previous commit. A selected prerequisite goes before its dependent, and selected release peers and shared owners go in a single commit. Supplied tests run on the cumulative tree at each step. They stop at the first failure and record the skipped steps. A repository's test itself can still require installed dependencies.
- From the CLI, preview with `case-plan --change C-001 --change C-002 --stack --json`. Use the same selection, `--stack` and preview token for `case-test`, `case-commit` and `case-push`. The final commit uses `--message`. An earlier step can use `--step-message C-001=Message` with the first case ID shown in that step. The local series uses a single new branch ref and leaves the active branch and staging intact.

## Build and test

PyPI publication uses the **Publish PatchHutch to PyPI** workflow on `main`. Pass the published GitHub release tag and the wheel's SHA-256. The workflow downloads that exact wheel, verifies its checksum and publishes it through the `pypi` GitHub environment. The PyPI trusted publisher is scoped to repository `lgyEthan/patchhutch`, workflow `publish-pypi.yml` and environment `pypi`. Running the workflow is a separate action after a release is published.

Use Node.js 22+, npm, Python and pytest. For the copper demo and its tests, use Python 3.10+ with `python -m pip install ase==3.29.0`. Run from the project root.

```sh
python -m pytest -q
npm --prefix extension ci
npm --prefix extension run typecheck
npm --prefix extension run package
node --test extension/test/model.cjs extension/test/watcher.cjs
(cd examples/before && python -B -m unittest discover -s test -v)
(cd examples/after && python -B -m unittest discover -s test -v)
python -m pip wheel --no-deps . -w dist
```

Set `CHANGE_REVIEW_TEST_CASES=1` to exercise real card actions, editing and a push to an isolated bare Git repository. For desktop integration tests set `VSCODE_EXECUTABLE` to the VS Code Electron executable. Set `CHANGE_REVIEW_TEST_PYTHON` if the interpreter is not available as `python`. These commands use disposable checkouts and separate editor profiles. Some tests exercise clipboard commands.

```sh
npm --prefix extension run test:integration
CHANGE_REVIEW_TEST_DEMO=1 npm --prefix extension run test:integration
CHANGE_REVIEW_TEST_DEMO=1 CHANGE_REVIEW_TEST_LOCALE=ko npm --prefix extension run test:integration
CHANGE_REVIEW_TEST_KEYBOARD=1 npm --prefix extension run test:integration
CHANGE_REVIEW_TEST_NOTE_SIDES=1 npm --prefix extension run test:integration
```

The demo test checks both captured outputs, approval of the first task, a confirmed test, a revision note on the calculation input, a held guide and the resulting handoff. The keyboard suite exercises layout and focus. The note suite covers both sides of a file comparison and renamed files.
