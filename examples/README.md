# A request timeout in two tasks

An AI edits a small JavaScript client. It raises the default timeout and adds support for strings like `"2s"`. Should a typo fall back to the default? You can accept the first task while you work that out.

## Run the demo

Install the [VSIX](https://github.com/lgyEthan/changeinbox/releases/tag/v0.3.0). From the root of the source tree, with Python 3.9+, Git and Node.js 22+ on your path, run the following commands.

```sh
python examples/create_demo.py ../timeout-client
code ../timeout-client
```

Choose a new directory. The generator creates a separate Git repository, commits the baseline and leaves the proposed changes on the `demo-review` working tree. It runs the two checks below and prepares the review locally. No network calls or AI credentials are needed.

In the new window, run **ChangeInbox: Import AI Review** and choose `changes.json` in the folder that opens. To have your own assistant write the cards, create another demo with `--prepare-only` and pass it the generated `.change-review/ai/REQUEST.md` instead.

## Read the edits

| Task | Card | Previous | New | Suggested decision |
| --- | --- | --- | --- | --- |
| Default timeout | C-001 | [1000 ms](before/src/client.mjs) | [3000 ms](after/src/client.mjs) | Approve the default. |
| Default timeout | C-002 | [No duration given](before/README.md) | [Documented override](after/README.md) | Approve the README after checking the number. |
| Duration strings | C-003 | [Numbers only](before/src/duration.mjs) · [one test](before/test/duration.test.mjs) | [String parser](after/src/duration.mjs) · [two tests](after/test/duration.test.mjs) | Confirm the new test. Request a change on the parser. |
| Duration strings | C-004 | [Numeric example](before/docs/timeouts.md) | [Seconds example](after/docs/timeouts.md) | Hold until the invalid-input policy is settled. |

On C-003, choose **OK** beside the test. In `src/duration.mjs`, select the call to `ms` on line 5 and run **Request Changes to Selected Code**. Enter “Reject invalid durations instead of silently using the default.” The saved line note and the confirmed test now belong to the same card.

![Parser line note and test confirmation in the same card](../docs/images/review-line-note.png)

Open **All changes** to see the groups. Choose **Hand off review** to copy a prompt, or **ChangeInbox: Export Complete Review** to open the summary without copying. For the decisions above, expect two approved cards, one partial card, one held card and one revision request. Confirming a test step does not approve the parser.

## Reproduce the observations

Run the tests from the ChangeInbox source root.

```sh
node --test examples/before/test/duration.test.mjs examples/after/test/duration.test.mjs
```

The generator also runs [timeout_probe.py](timeout_probe.py) and [duration_probe.py](duration_probe.py) against both Git revisions. To repeat them from inside the generated **timeout-client** checkout, run the following commands.

```sh
python .change-review/ai/timeout_probe.py
python .change-review/ai/duration_probe.py
```

```jsonl
{"before": {"default": 1000, "override": 500}, "after": {"default": 3000, "override": 500}}
{"before": {"seconds": null, "number": 500, "typo": null}, "after": {"seconds": 2000, "number": 500, "typo": null}}
```

These checks call the actual client and parser. They measure returned values in milliseconds. They do not time an HTTP request. The parser returns `null` for `"oops"` in both versions, which is why the client falls back to the default.

## Source and license

The client, changes, tests and review narrative were written for this project. The generator includes an unmodified copy of [vercel/ms 2.1.3](https://github.com/vercel/ms/tree/2.1.3) in both Git revisions so its code stays out of the client diff. See the [original license](after/vendor/ms/license.md) and [credits](../THIRD_PARTY.md).
