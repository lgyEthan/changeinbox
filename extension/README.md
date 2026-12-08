# ChangeInbox

**Get a change report from your AI coding agent and push only the changes you approve.**

Review each item beside its Git diff in VS Code. Follow related edits across files, approve an item for a separate commit or leave a note and take it back to the original AI chat.

[See the walkthrough and screenshots](https://github.com/lgyEthan/changeinbox#readme) · [Try the Python example](https://github.com/lgyEthan/changeinbox/tree/v0.4.1/examples) · [한국어 안내](https://github.com/lgyEthan/changeinbox/blob/v0.4.1/README.ko.md)

## Review your first change

1. Open a trusted Git checkout in VS Code 1.100 or later. Install Git and Python 3.9 or later. The extension bundles the review CLI and authoring skill. Set `changeReview.python` to your Python executable if needed.
2. Run **ChangeInbox: Prepare AI Review**. Choose the commit before the edits. Use `HEAD` if all edits are uncommitted.
3. Ask the coding assistant working in this checkout to follow `.change-review/ai/REQUEST.md` and write `.change-review/ai/changes.json`. Inspect the files before sharing them outside your machine.
4. Run **ChangeInbox: Import AI Review** and select that JSON file. Choose a change. Click a numbered step to reach the corresponding code. Use **Compare file** to show the diff.
5. Select **OK** for a step you understand. Use **Add note** for a question or a revision request. Choose **Approve**, **Request revision**, **Reject** or **Hold** for the entire card. Approvals stay local. They do not merge or push code.

## Review saved edits

Choose **Link saved edits…** after saving your work. Assign new blocks and confirm a disappeared change only when you restored the original code. For moved code or a missing prerequisite, refresh the cards. Git-filtered paths and dirty submodules block publication.

## Commit and push an approved item

After approval choose **Commit / Push…**. To exercise the selection, choose **Test isolated code…** after writing your message. Enter and confirm a trusted command. It runs with your permissions in a temporary copy. A failure stops this attempt. Inspect the isolated diff, check the target, and edit the commit message. Include approved dependencies or review the warnings before proceeding alone. **Commit locally** creates a separate branch from BASE. **Commit & push** sends the exact commit to that branch on the configured origin. The current checkout and staging area stay untouched.

If you edit the code, save it and select **Link saved edits…**. Check the proposed ownership, assign detached additions and approve the updated case again. Separate ambiguous changes or refresh the cards before committing.

## Return to the original conversation

**Hand off review** saves the review under `.change-review/handoff/` and copies a discussion prompt. Paste it into your original chat. The assistant needs access to the named review folder. The prompt asks it to check the snapshot and discuss the work first. Authorize edits separately.

For a focused question, use **AI feedback → Copy explanation request**. Import the response with **Import AI reply**. Automatic import of validated replies is optional and off by default. ChangeInbox does not send code to an AI service.

**Alt+J** and **Alt+K** move between changes. **Alt+U** jumps to the next unreviewed card.

[Documentation](https://github.com/lgyEthan/changeinbox) · [Report a problem](https://github.com/lgyEthan/changeinbox/issues) · [MIT license](https://github.com/lgyEthan/changeinbox/blob/main/LICENSE)
