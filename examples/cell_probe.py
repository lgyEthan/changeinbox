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
from src.copper import viewer_cell
atoms = viewer_cell()
print(json.dumps({"atoms": len(atoms), "edge_A": round(float(atoms.cell.lengths()[0]), 6),
                  "angle_deg": round(float(atoms.cell.angles()[0]), 6),
                  "volume_per_atom_A3": round(atoms.get_volume() / len(atoms), 8)}))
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
for side, count, angle, edge in (("before", 1, 60, 2.552655), ("after", 4, 90, 3.61)):
    assert observed[side] == {"atoms": count, "edge_A": edge, "angle_deg": angle,
                              "volume_per_atom_A3": 11.76147025}
