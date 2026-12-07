"""Run the same calls against the Git baseline and the edited modules."""

import json
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory

config = json.loads(Path(".change-review/config.json").read_text(encoding="utf-8"))
call = """
const {timeoutMs} = await import(process.argv[1] + "/src/client.mjs");
console.log(JSON.stringify({default: timeoutMs(), override: timeoutMs({timeoutMs: 500})}));
"""
with TemporaryDirectory() as work:
    old = Path(work).resolve()
    for name in ("src/client.mjs", "src/duration.mjs", "vendor/ms/index.js"):
        target = old / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(subprocess.check_output(["git", "show", config["base_commit"] + ":" + name]))
    observed = {
        label: json.loads(subprocess.check_output(["node", "--input-type=module", "-e", call, folder.as_uri()]))
        for label, folder in (("before", old), ("after", Path.cwd()))
    }
print(json.dumps(observed), flush=True)
# Expectations are literal values, independent of the implementation.
assert observed == {"before": {"default": 1000, "override": 500},
                    "after": {"default": 3000, "override": 500}}
