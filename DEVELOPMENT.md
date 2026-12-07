# Using and building ChangeInbox

## CLI setup

Install the Python wheel from the [release](https://github.com/lgyEthan/changeinbox/releases/tag/v0.3.1) or run `python -m pip install .` at the project root. Python 3.9+ and Git are required. The VSIX includes its own copy of the Python modules. Install the CLI separately for shell commands or a coding assistant that runs them.

Run the following commands in the checkout you want to review. For committed changes, replace `HEAD` with the commit before those changes.

```sh
python -m change_review prepare --base HEAD
```

Use `python -m change_review prepare --locale ko` for a Korean review or `--locale en` for English. The setting persists for later requests and handoffs. An existing card keeps its original text until the author supplies a translation. VS Code uses the editor language to initialize new reviews.

Have the authoring assistant follow `.change-review/ai/REQUEST.md`. It uses a Git snapshot, the schema and a copy of the [ChangeInbox skill](.agents/skills/changeinbox/SKILL.md). When the draft is ready, run the following commands.

```sh
python -m change_review validate --input .change-review/ai/changes.json --json
python -m change_review import .change-review/ai/changes.json
python -m change_review status
```

`validate` checks coverage, shape and cross-card relationships. A valid card can still have an incorrect explanation. In the JSON result, `evidence_capture.ready` counts available probe commands. Inspect the saved output for actual measurements. To inspect a proposed command and confirm whether to run it, use `python -m change_review probe C-001 verified 1 --input .change-review/ai/changes.json`. Read the script first. Evidence is bound to a specific source snapshot. Keep its relative paths intact if transferring it between checkouts.

## Visual comparisons

An image-pair card references two local PNG files by their SHA-256 digests. Store them in .change-review/media/ with the digest as the filename and a .png extension. Each file must be at most 2 MiB and 4096 pixels on either axis. The review budget is 32 MiB for unique images. Include a caption, source, labels and alternative text. A rendered image illustrates geometry. Store measurements separately with their commands and original output. See [the example generator](examples/create_demo.py) and [authoring instructions](.agents/skills/changeinbox/SKILL.md).

## Two ways to continue a review

### Ask about one line

Use **Add note** for a question, a request to revise the code or a record that you understood it. **Copy explanation request** prepares a focused request for an assistant with access to the checkout. The default prompt asks for an explanation. **Copy single-step edit request** is for an explicitly authorized edit to one current step.

An assistant can read the request’s `FEEDBACK.md`, `review-feedback.json`, `changes.schema.json` and `SKILL.md`. It answers open note IDs and preserves earlier replies. Validate a draft before naming it `feedback-reply.json`. Use the actual request directory in place of `REQUEST_ID`.

```sh
python -m change_review export-feedback --change C-003 --json
python -m change_review validate-reply .change-review/ai/REQUEST_ID/draft.json --json
python -m change_review import .change-review/ai/REQUEST_ID/feedback-reply.json --feedback
```

Repeat `--change` to include other cards or omit it to gather open requests. Follow-ups link to their parent notes. A response awaits the reviewer’s decision to resolve it. Automatic import is a machine setting, `changeReview.autoImportAiReplies`, and defaults to off. It covers validated replies bound to the current request. Initial imports and structural changes such as splits or merges require manual review.

### Return to the original development chat

Save your files. **Hand off review** exports a complete snapshot and copies a prompt for the chat that has the design history. **Export Complete Review** opens the summary without copying. Neither command contacts an AI service.

```sh
python -m change_review export-handoff --json
python -m change_review check-handoff ROUND_ID --json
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

## Build and test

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

For desktop integration tests set `VSCODE_EXECUTABLE` to the VS Code Electron executable. Set `CHANGE_REVIEW_TEST_PYTHON` if the interpreter is not available as `python`. These commands use disposable checkouts and separate editor profiles. Some tests exercise clipboard commands.

```sh
npm --prefix extension run test:integration
CHANGE_REVIEW_TEST_DEMO=1 npm --prefix extension run test:integration
CHANGE_REVIEW_TEST_DEMO=1 CHANGE_REVIEW_TEST_LOCALE=ko npm --prefix extension run test:integration
CHANGE_REVIEW_TEST_KEYBOARD=1 npm --prefix extension run test:integration
CHANGE_REVIEW_TEST_NOTE_SIDES=1 npm --prefix extension run test:integration
```

The demo test checks both captured outputs, approval of the first task, a confirmed test, a revision note on the calculation input, a held guide and the resulting handoff. The keyboard suite exercises layout and focus. The note suite covers both sides of a file comparison and renamed files.
