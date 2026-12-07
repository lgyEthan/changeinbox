"""Run the same calls against the Git baseline and the edited modules."""

import json
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

config = json.loads(Path(".change-review/config.json").read_text(encoding="utf-8"))
call = """
import json, sys
sys.path.insert(0, sys.argv[1])
from src.energy import calculation_cell, energy_per_atom
print(json.dumps({"atoms": len(calculation_cell()), "eV_per_atom": round(float(energy_per_atom()), 10)}))
"""
with TemporaryDirectory() as work:
    old = Path(work).resolve()
    for name in ("src/copper.py", "src/energy.py"):
        target = old / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(subprocess.check_output(["git", "show", config["base_commit"] + ":" + name]))
    observed = {
        label: json.loads(subprocess.check_output([sys.executable, "-I", "-B", "-c", call, str(folder)]))
        for label, folder in (("before", old), ("after", Path.cwd()))
    }
print(json.dumps(observed), flush=True)
assert observed["before"]["atoms"] == 1 and observed["after"]["atoms"] == 4
assert abs(observed["before"]["eV_per_atom"] - observed["after"]["eV_per_atom"]) < 1e-8
