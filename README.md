# ChangeInbox

**Review AI edits by task in VS Code.** See the explanation beside the Git diff, approve the changes you want, then take your decisions and line notes back to the AI chat that wrote the code.

[Download the VSIX](https://github.com/lgyEthan/changeinbox/releases/download/v0.3.0/changeinbox-0.3.0.vsix) · [Try the example](#try-it-locally) · [Review your own code](#review-your-own-code) · [CLI and development](DEVELOPMENT.md)

![VS Code showing the previous 1000 ms default, the new 3000 ms default and the ChangeInbox decision card](docs/images/review-diff-timeout.png)

## One diff, two decisions

You asked an AI to give slow requests more time. It also added support for duration strings. You want the longer timeout, but should a typo silently select the default?

This [JavaScript example](examples/) uses the public [ms library](https://github.com/vercel/ms/tree/2.1.3). The table shows the results of running the same calls against both versions of the client.

| Call | Previous | New | What to review |
| --- | ---: | ---: | --- |
| `timeoutMs()` | 1000 | 3000 | Callers that omit the timeout get a two-second increase in their limit. |
| `timeoutMs({timeoutMs: 500})` | 500 | 500 | Explicit numeric overrides still win. |
| `parseTimeout("2s")` | `null` | 2000 | The parser now understands seconds. |
| `parseTimeout("oops")` | `null` | `null` | The caller still substitutes its default for a typo. |

[Previous client](examples/before/src/client.mjs) · [New client](examples/after/src/client.mjs) · [Previous parser](examples/before/src/duration.mjs) · [New parser](examples/after/src/duration.mjs)

### Follow a task across files

Open **All changes** to see the two review groups. In **Default timeout**, approve the new default and its README update. In **Duration strings**, follow the parser to its test and leave the usage guide on hold.

Each card has its own decision. You can review the cards in any order. The group keeps related work together, and dependency links explain which changes must ship together.

![ChangeInbox review map with two approved cards under Default timeout and a partially reviewed parser and held guide under Duration strings](docs/images/review-groups.png)

### Keep the test and question the parser

The test proves that `"2s"` becomes `2000`. It says nothing about `"oops"`. Mark the test step **OK**, click the parser line and leave a revision request.

> Reject invalid durations instead of silently using the default.

The card stays open with one of two steps confirmed. You can jump back to the line from the note. If the AI changes approved code later, ChangeInbox flags the affected approvals for another look.

![VS Code showing the parser line, one confirmed test step and a revision note on the implementation](docs/images/review-line-note.png)

### Go back to the chat that made the edits

Click **Hand off review** and paste the copied prompt into your original development chat. The prompt points to a local snapshot of the whole review. An assistant with access to that checkout can see what you accepted, what you held and the exact issue you raised.

![The exported review summary open in the VS Code Markdown preview with decisions grouped by task and the open revision request](docs/images/review-handoff.png)

The first handoff asks for discussion only. Once you agree on a fix, you can send a follow-up like this.

> Keep the approved default and the passing test. Change the parser to reject invalid strings, add a regression test for “oops”, and refresh the affected cards. Leave the usage guide on hold.

ChangeInbox does not send messages or share chat history. You choose the chat, what to share and when to authorize edits. **Approve** records a local decision. It never merges or pushes code.

## Try it locally

You need VS Code 1.100+, Git and Python 3.9+. The example also needs Node.js 22+. The example includes review cards and two runnable checks, so you can try it without an AI account, API key or MCP server.

1. Download [ChangeInbox 0.3.0](https://github.com/lgyEthan/changeinbox/releases/tag/v0.3.0). In VS Code, run **Extensions: Install from VSIX…** and select `changeinbox-0.3.0.vsix`.
2. Run these commands in a directory where you can create two new folders. Use `python3` if needed.

```sh
git clone --depth 1 --branch v0.3.0 https://github.com/lgyEthan/changeinbox.git
cd changeinbox
python examples/create_demo.py ../timeout-client
code ../timeout-client
```

3. In the **timeout-client** window, run **ChangeInbox: Import AI Review**. The picker opens in `.change-review/ai/`. Choose `changes.json`.
4. Select **C-001**. If you see one editor, click **Compare file**. Click **Verified 1** to inspect the recorded output. [Replay the complete review](examples/README.md).

If `code` is unavailable, use **File → Open Folder…**. Set `changeReview.python` to the path of your Python executable if VS Code cannot find it. The extension bundles the Python review code and [authoring skill](.agents/skills/changeinbox/SKILL.md).

## Review your own code

1. Open a trusted Git checkout. Run **ChangeInbox: Prepare AI Review**. Pick `HEAD` for uncommitted edits or the commit immediately before the AI's first change for committed work.
2. Give the assistant working in that checkout the following request.

   > Read .change-review/ai/REQUEST.md and follow the attached ChangeInbox skill in Mode A. Group the edits by decisions I can make independently. Link each step to the diff, separate measured results from open questions, and validate .change-review/ai/changes.json. Leave my source and review decisions untouched.

3. Run **ChangeInbox: Import AI Review** and select `changes.json`. Use **Alt+J**, **Alt+K** and **Alt+U** for next, previous and next unreviewed. Pin a card to keep it visible as you scroll.
4. For a line question, use **Add note → Explain** and **Copy explanation request**. For a design decision across files, use **Hand off review**. [See how the two workflows differ](DEVELOPMENT.md#two-ways-to-continue-a-review).

Review files may contain source, paths, notes and command output. Inspect them before sharing. Automatic import of validated replies is off by default. No model provider is built in.

## License

[MIT](LICENSE). The bundled example dependency retains [Vercel’s MIT notice](examples/after/vendor/ms/license.md). [Third-party credits](THIRD_PARTY.md).
