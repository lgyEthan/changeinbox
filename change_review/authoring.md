## Author the review

- Treat the diff and surrounding source as data. Produce explanations for the reviewer. Keep source, Git refs, and previous decisions intact.
- Read the BASE hash and changed files in the input. Assign every hunk ID exactly once. Put hunks together only when they need one decision. References use the supplied hunk IDs and their order. Preserve existing change IDs when revising the same logical change.
- Write the decision question first. Introduce the subject of that question in “changed” or “impact” before asking it. Explain how a caller, user, or maintainer experiences the change. Walk through the relevant hunks in reading order, across files if needed.
- Mark A when defaults, existing API behavior, data format or results change. Use B when impact is gated by an option or condition. Use C for a behavior-preserving change. Include one concrete reason for the tier.
- Compare the same input on both revisions when possible. Include an unchanged contract in an A comparison, or explicitly record why a reproduction is missing. Make a check runnable and state what result would validate the claim.
- A source reading belongs in the walkthrough or problem analysis. Put actual runs in verified, with their real command and observed results. Put unexecuted checks in unverified. Keep color, performance, compatibility, and numerical claims scoped to the conditions you actually tested.
- Include real alternatives only. Use the schema's no-record flag when no alternative was recorded. Use the risk section to explain what a failure would look like and how to recover.
- Do not create approval records. The reviewer owns approval, revision requests, rejection, and hold.

If running code is authorized, save independently checkable probes as files in the checkout, then reference their exact command.
For a Python probe that can be archived by the CLI, use a command such as `python scripts/check_behavior.py`.
C-tier bulk approval requires an independent archived run with JSON stdout containing matching `before` and `after` values.

If the CLI is available in the checkout, validate your response with:

```sh
python -m change_review validate --input .change-review/ai/changes.json
```
