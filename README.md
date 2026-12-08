# ChangeInbox

**English** · [한국어](README.ko.md)

**Review AI edits by task in VS Code, then take your decisions back to the chat that wrote the code.**

You asked for a small fix. The AI changed the implementation, the tests and the docs. You want to keep the tests, question one line and commit the fixes separately. How do you tell the AI exactly where to pick up?

**Ask for edits → Review the diff by task → Send notes back → Recheck the revision → Commit each approved task**

[Install the VS Code extension](https://github.com/lgyEthan/changeinbox/releases/download/v0.4.1/changeinbox-0.4.1.vsix) · [Download the walkthrough (MP4)](https://raw.githubusercontent.com/lgyEthan/changeinbox/main/docs/images/workflow.mp4) · [Run the examples](#try-it-locally) · [Review your own code](#review-your-own-code)

[![Five VS Code screens show the preview fix, a changed calculation, a line note, decisions by task and the handoff.](docs/images/workflow.gif)](https://raw.githubusercontent.com/lgyEthan/changeinbox/main/docs/images/workflow.mp4)

*Five actual VS Code screenshots, 21.5 seconds.* [Read the task map](docs/images/review-groups.png) · [See the handoff](docs/images/review-handoff.png) · [Jump to the molecular comparison](#when-the-diff-alone-is-hard-to-judge)

## Review your own code

The **[ChangeInbox skill](.agents/skills/changeinbox/SKILL.md)** tells your AI how to turn a Git diff into linked review cards. The **VS Code extension** opens the code beside those cards and records your decisions. The **original chat** retains the design discussion and makes the next edit. They share files in the same checkout. No MCP server or new AI account is required.

### 1. Ask for a change in your usual chat

> Show the copper crystal as a cube in the preview. Add a regression test. Leave the energy calculation alone. Run the tests and leave the edits uncommitted so I can review them.

Already have a large diff? Start at step 2. Keep the commit just before the edits as your baseline throughout the review.

### 2. Ask that same chat to explain the diff by task

In VS Code, open the same trusted Git folder. Run **ChangeInbox: Prepare AI Review** from the Command Palette. Choose `HEAD` for uncommitted changes, or the commit before the first AI edit if the changes are already committed. The extension writes the diff, schema and skill to `.change-review/ai/`.

**Paste into the original chat**

> Read `.change-review/ai/REQUEST.md` and follow the ChangeInbox skill in Mode A. Group the actual diff by decisions I can make separately. Link the implementation, tests and docs. Show the original problem, what changed and how you checked it. Flag anything outside my request. Save and validate `.change-review/ai/changes.json`. Leave the code and my review records untouched.

Run **ChangeInbox: Import AI Review** and choose that `changes.json`. Open **All changes** to choose a task, then **Compare file** to inspect a specific step. Follow the links in any order. Use **Alt+J / Alt+K** to move between cards and **Alt+U** for the next unreviewed change.

### 3. Keep what works and mark the line that needs another pass

In the [copper example](examples/README.md), the preview is fixed. The energy test still passes, but the calculator now receives **four atoms instead of one**. The test compares energy per atom, so it misses the larger input.

| What you decide | What you do in VS Code |
| --- | --- |
| Keep the preview and its test | Approve C-001 and C-002. |
| Keep the energy test, question the implementation | In C-003, mark the test step **OK**. Add a revision note to `energy.py` line 7. |
| Wait on the guide until the code is settled | Hold C-004. If you reject a change, leave a reason for the AI. |

> Keep the four-atom cube for display. Restore the one-atom cell for the calculation. Keep the energy test.

![VS Code showing a confirmed test and a revision note tied to the calculation on line 7](docs/images/review-line-note.png)

**Just want an explanation?** Use **Add note → Explain → Copy explanation request**. Paste it into a chat with access to the folder. A new chat can read the selected code and evidence. It may have no history of the design discussion. Bring its `feedback-reply.json` back with **ChangeInbox: Import AI Feedback Reply**. You decide when to resolve the note.

### 4. Return to the original chat for the next edit

Save your work and click **Hand off review**. ChangeInbox saves a dated snapshot under `.change-review/handoff/` and copies a prompt. **Paste it into the original development chat** with access to this checkout. No message is sent automatically.

![The handoff summary in VS Code includes the requested line change, confirmed steps, approvals and held documentation](docs/images/review-handoff.png)

The copied prompt asks the AI to check that round against the current files and **discuss first**. It should tell you what it will preserve, what it proposes to revise and which decisions are still open. When you agree, send a second message.

> Go ahead with the calculation fix only. Keep the approved preview and both accepted tests. Add a test that checks the calculator receives one atom. Update the guide to distinguish the two uses. Run the tests, refresh the affected cards and tell me what needs another look. Leave decisions, commits and pushes to me.

**Review the reply.** Import the validated `feedback-reply.json` with **Import AI Feedback Reply**. If the AI prepared a complete replacement for new cards, use **Import AI Review** instead. Review changed steps, affected dependencies and any unclassified edits. Answered notes stay open until you resolve them. Repeat the handoff whenever another revision is needed.

### 5. Commit an approved case

**In 0.4.1**, select **Commit / Push…** on an approved card. Check the actual diff, the excluded changes in the same files and the destination. Write your own message. Choose **Commit locally** or **Commit & push**. The latter publishes one isolated branch on `origin`. It never changes the checked-out branch or your staging area. Each distinct selection and tree starts from the review BASE, including its history.

- If C-003 needs C-001, you can include it after approval or proceed alone after acknowledging the warning. An earlier push to a different branch does not put C-001 in this branch.
- Edited code yourself? Save all files and choose **Link saved edits…**. Review the proposed links, including multiline edits. Assign new sections to their case and approve the changed code again. If you restored a section to its original state, confirm the revert after reading the old diff. For moved or mixed edits, cancel and ask the original chat to refresh the cards.
- If a caller needs a new function in an existing module, the preview can point to the case that defines it. Choose **Test isolated code…** before committing to run a trusted command against the selected files and their unchanged dependencies. A failed test stops that attempt. The temporary copy runs with your permissions.
- Git filters including LFS and dirty submodules require attention before publication. Follow the repository’s Git workflow for filtered files. Resolve changes inside each submodule first.
- Check the [publication safeguards and limitations](DEVELOPMENT.md#isolated-case-commits). [Build from source](DEVELOPMENT.md#build-and-test).

### Prefer to commit in the original chat?

Approval is a local review record. It changes neither the Git index nor the source. Rejection also leaves the code in place. After re-review, **hand off again** so the chat sees your latest decisions. Once the fresh round is checked, send a separate commit instruction.

> Commit the approved preview fix and its regression test together. Then commit the calculation fix, its test and the guide only if all three are approved and current. Inspect the staged diff for each commit. Preserve unrelated staged work and leave out held, rejected and unreviewed edits and `.change-review/`. If the changes overlap and cannot be isolated safely, stop and tell me where. Report each SHA, tests and remaining diff. Do not push.

For already committed changes, agree on a branch strategy first. [How handoffs, replies and candidate branches work](DEVELOPMENT.md#two-ways-to-continue-a-review)

## When the diff alone is hard to judge

> Both calculations converged, but the molecule on copper never moved when CO bound. Can you keep the copper fixed and let the molecule relax?

![Real VS Code comparison of migration.py with the ChangeInbox card and the two animated paths at their binding endpoints](docs/images/cotpp-diff.png)

The original Python constraint froze every atom except the last two. CO could approach, but all **77 atoms of the molecule underneath** were locked. Its central cobalt atom still felt a force of **0.891 eV/Å**. The optimizer saw zero.

```diff
- atoms.set_constraint(FixAtoms(indices=range(len(atoms) - 2)))
+ atoms.set_constraint(FixAtoms(mask=[a.symbol == "Cu" for a in atoms]))
```

[![Two paths rendered with v_ase. The green cobalt center rises on the right while the copper stays still on both sides.](examples/cotpp/media/en/comparison.gif)](https://raw.githubusercontent.com/lgyEthan/changeinbox/main/examples/cotpp/media/en/comparison.mp4)

**Watch the green atom at the end.** With only copper fixed, it rises **0.431 Å**. All 300 copper atoms stay in place. These 17 frames follow an illustrative model path. They show how the constraint affects this calculation, not a prediction for a real surface.

[Download the comparison MP4](https://raw.githubusercontent.com/lgyEthan/changeinbox/main/examples/cotpp/media/en/comparison.mp4) · [Inspect the model, measurements and limitations](examples/cotpp/README.md)

**What would you send back?** Select the changed constraint, add a revision note and hand it back to the same chat.

> Keep all 300 Cu atoms fixed. Add a test that fails if CoTPP is frozen again.

![A revision request saved on the changed constraint in VS Code](docs/images/cotpp-note.png)

[See the requested test](examples/cotpp/followup/test_constraints.py). It fails on the original code and passes on the fix. In the replay, importing the reply added a second step to C-001. The card was still pending, ready for a human decision.

## Try it locally

Install the [v0.4.1 VSIX](https://github.com/lgyEthan/changeinbox/releases/tag/v0.4.1) with **Extensions: Install from VSIX…**. Use VS Code 1.100+, Git and an activated **Python 3.11+** virtual environment for these demos. The extension itself requires Python 3.9+. The examples include the rendered media and prepared cards.

```sh
git clone --depth 1 https://github.com/lgyEthan/changeinbox.git
cd changeinbox
python -m pip install . ase==3.30.0
python -B examples/create_demo.py ../copper-cell --locale en
python -B examples/cotpp/create_demo.py ../co-binding --locale en
code ../copper-cell
```

Open `../co-binding` for the movie example. In either folder run **ChangeInbox: Import AI Review** and select `.change-review/ai/changes.json`. Use **File → Open Folder…** if `code` is unavailable. Set `changeReview.python` to the environment’s Python if needed.

The VSIX includes its release skill. Installing the repository with `pip install .` also gives the original chat the CLI and current [skill](.agents/skills/changeinbox/SKILL.md). To prepare with that exact version, run `python -m change_review prepare --base HEAD --locale en` in the project being reviewed instead of the VS Code preparation command. Replace `HEAD` as described above.

Review files may contain code, paths, notes and command output. Inspect them before sharing. Automatic import of validated replies is off by default. Initial reviews and structural changes require manual import.

[CLI and development](DEVELOPMENT.md) · [MIT license](LICENSE) · [Credits](THIRD_PARTY.md)
