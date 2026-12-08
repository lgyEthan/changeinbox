# PatchHutch

**Get a change report from your AI coding agent and push only the changes you approve.**

Review each item beside its Git diff in VS Code. Follow related edits across files, approve an item for a separate commit or leave a note and take it back to the original AI chat.

[See the walkthrough and screenshots](https://github.com/lgyEthan/patchhutch#readme) · [Try the Python example](https://github.com/lgyEthan/patchhutch/tree/main/examples) · [한국어 안내](https://github.com/lgyEthan/patchhutch/blob/main/README.ko.md)

At a synchrotron, an accelerator produces the beam and researchers use it to examine a sample inside an experimental hutch. In our logo the accelerator is AI, the sample is a code patch, and the developer examines the evidence before shipping it.

## Review your first change

1. Open a trusted Git checkout in VS Code 1.100 or later. Install Git and Python 3.9 or later. The extension bundles the review CLI and authoring skill. Set `changeReview.python` to your Python executable if needed.
2. Run **PatchHutch: Prepare AI Review**. Choose the commit before the edits. Use `HEAD` if all edits are uncommitted.
3. Ask the coding assistant working in this checkout to follow `.change-review/ai/REQUEST.md` and write `.change-review/ai/changes.json`. Inspect the files before sharing them outside your machine.
4. Run **PatchHutch: Import AI Review** and select that JSON file. Choose a change. Click a numbered step to reach the corresponding code. Use **Compare file** to show the diff.
5. Select **OK** for a step you understand. Use **Add note** for a question or a revision request. Choose **Approve**, **Request revision**, **Reject** or **Hold** for the entire card. Approvals stay local. They do not merge or push code.

Use **Move code between cases…** to split a case or merge it into another. The preview shows the diff, affected cases and moved notes. Reopen a case to see **Since your last approval** when its code, explanation or evidence has changed.

## Review saved edits

Choose **Link saved edits…** after saving your work. Assign new blocks and confirm a disappeared change only when you restored the original code. For moved code or a missing prerequisite, refresh the cards. Git-filtered paths and dirty submodules block publication.

## Commit and push an approved item

After approval choose **Commit / Push…**. To exercise the selection, choose **Test isolated code…** after writing your message. Enter and confirm a trusted command. It runs with your permissions in a temporary copy. A failure stops this attempt. Inspect the isolated diff, check the target, and edit the commit message. Include approved dependencies or review the warnings before proceeding alone. **Commit locally** creates a separate branch from BASE. **Commit & push** sends the exact commit to that branch on the configured origin. The current checkout and staging area stay untouched.

Use **Commit Selected Cases in Order** to review each commit's diff, edit its message and test the cumulative tree at each step.

If you edit the code, save it and select **Link saved edits…**. Check the proposed ownership, assign detached additions and approve the updated case again. Separate ambiguous changes or refresh the cards before committing.

## Return to the original conversation

**Hand off review** saves the review under `.change-review/handoff/` and copies a discussion prompt. Paste it into your original chat. The assistant needs access to the named review folder. The prompt asks it to check the snapshot and discuss the work first. Authorize edits separately.

When that conversation is already running in a VS Code terminal, choose **AI feedback → Stage handoff in an existing AI terminal**. Select the terminal, check the prompt and press Enter in the AI client.

For a focused question, use **AI feedback → Copy explanation request**. Import the response with **Import AI reply**. Automatic import of validated replies is optional and off by default. PatchHutch does not send code to an AI service.

**Alt+J** and **Alt+K** move between changes. **Alt+U** jumps to the next unreviewed card.

## 한국어 빠른 안내

1. **PatchHutch: AI 검토 준비**로 기준 커밋을 고르고, 원래 개발 채팅에 검토 자료 작성을 요청합니다. **AI 검토 가져오기**로 결과를 엽니다.
2. 카드에서 코드와 수정 이유를 확인합니다. **코드를 다른 케이스로 옮기기…**에서 케이스를 나누거나 합치고, 변경된 범위를 다시 승인합니다.
3. 수정할 줄에 메모를 남기고 **개발 채팅 인계**를 눌러 기존 채팅에서 이어갑니다. 기존 AI가 VS Code 터미널에서 실행 중이면 인계문을 해당 터미널에 입력한 뒤 내용을 확인하고 Enter를 누릅니다.
4. 승인한 케이스는 **커밋 / 푸시…**로 올립니다. 여러 케이스를 올릴 때는 **선택한 케이스를 순서대로 커밋**에서 커밋별 diff, 메시지, 테스트를 확인합니다.

[Documentation](https://github.com/lgyEthan/patchhutch) · [Report a problem](https://github.com/lgyEthan/patchhutch/issues) · [MIT license](https://github.com/lgyEthan/patchhutch/blob/main/LICENSE)
