# ChangeInbox

**English** · [한국어](README.ko.md)

**Review AI edits by task in VS Code.** See what changed beside the Git diff, keep the parts you trust and take specific revision requests back to the AI chat that wrote the code.

[Download the VSIX](https://github.com/lgyEthan/changeinbox/releases/download/v0.3.1/changeinbox-0.3.1.vsix) · [Try the example](#try-it-locally) · [Review your own code](#review-your-own-code) · [CLI and development](DEVELOPMENT.md)

## Why did the copper preview show a tilted box?

You asked for a **cube** showing face-centered cubic copper. The preview came back tilted. The test still passed because it checked only that every atom was copper.

![VS Code showing the one-line change to cubic=True beside a ChangeInbox card with actual renders of the primitive and cubic cells](docs/images/review-diff.png)

`fcc` specifies how the atoms repeat. By default, [ASE’s bulk function](https://docs.ase-lib.org/_modules/ase/build/bulk.html) picks the smallest repeating unit, the **primitive cell**. Its edges meet at 60°. Rotating the camera can never make those edges perpendicular. Asking for `cubic=True` gives the preview a **conventional cell** with 90° angles.

```diff
- return bulk("Cu", "fcc", a=A)
+ return bulk("Cu", "fcc", a=A, cubic=True)
```

With the same lattice constant of 3.61 Å, the cell goes from **one atom to four**. The volume per atom stays at **11.76147025 Å³**. Both pictures show the same crystal, including atoms shared with neighboring cells. [Compare the full renders and count the atoms](examples/README.md).

**Approve the preview fix in C-001.** In C-002, check that the [new regression test](examples/after/test/test_copper.py) requires four sites, perpendicular axes and three 3.61 Å edges. Restoring the old function makes this test fail.

## Why did a display fix change the calculation?

In this example, the AI combined two places that built copper cells. Now the [energy calculation](examples/after/src/energy.py#L7) calls the preview helper too. The EMT calculator receives **four atoms instead of one**. How did that pass the new energy test?

The test divides total energy by the number of atoms. Both versions return **−0.00568151 eV per atom** to eight decimal places. The normalization is correct, but only counting the atoms before calculation reveals the larger input. We did not measure runtime.

![C-003 showing equal energy per atom in the table and a measured change from one to four atoms in the chart](docs/images/review-metrics.png)

### Keep the test and send back one line

In C-003, mark the second step, `test_energy.py`, **OK**. On the first step, add a revision note to line 7 of `energy.py`.

> Keep the four-atom cube for display. Use one atom for the energy calculation.

![The test step is confirmed while the call on line 7 has a revision request](docs/images/review-line-note.png)

C-004 documents a shared cell. Put it **on hold** because that sentence will be wrong if the calculator goes back to one atom. Open **All changes** to see both tasks. The preview has two approvals. The calculation has a revision request and a held guide. You can read the cards in any order.

![Review map with four cards grouped into Copper preview and Energy calculation](docs/images/review-groups.png)

### Return to the chat that made the edits

**Hand off review** saves a local snapshot and copies a prompt. Paste it into the original chat with access to this checkout. The assistant can see which changes you approved, which test you want to keep, the line 7 request and the unresolved documentation decision.

![The exported review summary in VS Code with the open request, decisions by task and step locations](docs/images/review-handoff.png)

The first handoff asks for discussion only. When you agree on the scope, authorize the edit explicitly.

> Keep the preview and the accepted tests. Restore the primitive cell in the calculation only. Add a test that EMT receives one atom. Document the two uses separately and refresh the affected cards.

ChangeInbox never sends a message on your behalf. Approvals are local review decisions. They do not merge or push code.

## Try it locally

You need VS Code 1.100+ and Git. ChangeInbox requires Python 3.9+. Use a **Python 3.10+** virtual environment for this ASE example. The renders are included. You can try it without v_ase, an AI account or an MCP server.

1. Download the VSIX from the [release](https://github.com/lgyEthan/changeinbox/releases/tag/v0.3.1). Run **Extensions: Install from VSIX…** in VS Code.
2. Run these commands in a directory where you can create two new folders.

```sh
git clone --depth 1 --branch v0.3.1 https://github.com/lgyEthan/changeinbox.git
cd changeinbox
python -m pip install ase==3.29.0
python -B examples/create_demo.py ../copper-cell --locale en
code ../copper-cell
```

3. In the `copper-cell` window, run **ChangeInbox: Import AI Review** and choose `.change-review/ai/changes.json`.
4. Select C-001 and click **Compare file**. Open **Verified 1** for the captured output. [Replay the review](examples/README.md).

If `code` is unavailable, use **File → Open Folder…**. Set `changeReview.python` to your Python executable if VS Code cannot find it.

## Review your own code

1. Open a trusted Git checkout and run **ChangeInbox: Prepare AI Review**. Pick `HEAD` for uncommitted edits or the commit immediately before the AI’s first change for committed work.
2. Give the assistant working in that checkout this request.

   > Read .change-review/ai/REQUEST.md and follow the attached ChangeInbox skill in Mode A. Start with the failing input, what went wrong and how the patch fixes it. Group changes by decisions I can make independently and link each step to the diff. For a visual bug, include before and after renders at the same camera and scale. Separate measurements from open questions. Validate .change-review/ai/changes.json. Leave my source and review decisions untouched.

3. Run **ChangeInbox: Import AI Review** and select `changes.json`. Use **Alt+J**, **Alt+K** and **Alt+U** for next, previous and next unreviewed. Pin a card to keep it visible as you scroll.
4. For a line question, use **Add note → Explain** and **Copy explanation request**. For a decision across files, use **Hand off review**. [Compare the two workflows](DEVELOPMENT.md#two-ways-to-continue-a-review).

Review files may contain code, paths, notes and command output. Inspect them before sharing. Screenshots are not attached to handoff prompts automatically. Automatic import of validated replies is off by default.

[MIT license](LICENSE) · [Third-party credits](THIRD_PARTY.md)
