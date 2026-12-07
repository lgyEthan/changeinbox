"""Run the baseline and current migration with the same illustrative model."""
import json
import os
import re
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
from ase.io import read


ROOT = Path(__file__).resolve().parents[3]
BASE = json.loads((ROOT / ".change-review/config.json").read_text(encoding="utf-8"))["base_commit"]


def snapshot(path, revision):
    if revision is None:
        return (ROOT / path).read_bytes()
    return subprocess.check_output(["git", "show", f"{revision}:{path}"], cwd=ROOT)


def measure(revision, scratch):
    scratch.mkdir()
    for path in ("migration.py", "surface.py"):
        (scratch / path).write_bytes(snapshot(path, revision))

    command = [sys.executable, "migration.py"]
    result = subprocess.run(command, cwd=scratch, capture_output=True, encoding="utf-8",
                            env={**os.environ, "PYTHONIOENCODING": "utf-8"})
    if result.returncode:
        raise RuntimeError(result.stderr)
    summary = re.fullmatch(r"(\d+) steps, residual (\S+) eV/Å\s*", result.stdout)
    assert summary, result.stdout
    images = read(scratch / "path.traj", index=":")
    start, endpoint = images[0], images[-1]
    symbols = np.array(start.get_chemical_symbols())
    cu = np.flatnonzero(symbols == "Cu")
    co, = np.flatnonzero(symbols == "Co")
    carbon = len(start) - 2
    nitrogen = np.flatnonzero(symbols == "N")
    film = np.arange(co, carbon)

    # Reattach the revision's calculator for raw and constraint-adjusted forces.
    sys.path.insert(0, str(scratch))
    try:
        from surface import CaptureModel

        endpoint.calc = CaptureModel()
        raw_forces = endpoint.get_forces(apply_constraint=False)
        adjusted_forces = endpoint.get_forces()
    finally:
        sys.path.pop(0)
        sys.modules.pop("surface", None)

    path_displacement = np.array([image.positions - start.positions for image in images])
    fixed = set(endpoint.constraints[0].get_indices())
    assert len(images) == 17
    assert all(set(image.constraints[0].get_indices()) == fixed for image in images)
    assert len(cu) == 300 and set(cu).issubset(fixed)
    assert not fixed.intersection((carbon, carbon + 1))
    assert max(np.linalg.norm(adjusted_forces, axis=1)) < 0.0008
    assert float(summary[2]) < 0.005
    assert np.max(np.abs(path_displacement[:, cu])) == 0
    assert endpoint.get_distance(co, carbon) < start.get_distance(co, carbon)
    return {
        "fixed_Cu_atoms": len(fixed.intersection(cu)),
        "fixed_CoTPP_atoms": len(fixed.intersection(film)),
        "fixed_CO_atoms": len(fixed.intersection(range(carbon, len(start)))),
        "endpoint_Co_delta_z_A": float(path_displacement[-1, co, 2]),
        "path_Cu_max_displacement_A": float(np.max(np.linalg.norm(path_displacement[:, cu], axis=2))),
        "path_CoTPP_max_displacement_A": float(np.max(np.linalg.norm(path_displacement[:, film], axis=2))),
        "start_Co_CO_carbon_distance_A": float(start.get_distance(co, carbon)),
        "endpoint_Co_CO_carbon_distance_A": float(endpoint.get_distance(co, carbon)),
        "endpoint_nearest_N_CO_carbon_distance_A": float(min(endpoint.get_distances(carbon, nitrogen))),
        "endpoint_Co_raw_force_norm_eV_per_A": float(np.linalg.norm(raw_forces[co])),
        "endpoint_Co_adjusted_force_norm_eV_per_A": float(np.linalg.norm(adjusted_forces[co])),
        "endpoint_max_adjusted_force_norm_eV_per_A": float(max(np.linalg.norm(adjusted_forces, axis=1))),
        "NEB_residual_eV_per_A": float(summary[2]),
    }


with TemporaryDirectory(prefix="cotpp-probe-", dir=ROOT / ".change-review") as scratch:
    scratch = Path(scratch)
    before = measure(BASE, scratch / "before")
    after = measure(None, scratch / "after")

assert before["fixed_CoTPP_atoms"] == 77
assert before["endpoint_Co_delta_z_A"] == 0
assert before["endpoint_Co_adjusted_force_norm_eV_per_A"] == 0
assert before["endpoint_Co_raw_force_norm_eV_per_A"] > 0.005
assert after["fixed_CoTPP_atoms"] == 0
# The translated captions refer to these rounded values from the reference paths.
# Refuse to attach them to different results.
assert round(after["endpoint_Co_delta_z_A"], 3) == 0.431
assert round(before["endpoint_Co_raw_force_norm_eV_per_A"], 3) == 0.891
assert round(after["endpoint_Co_raw_force_norm_eV_per_A"], 6) == 0.000126
for run, distance in ((before, 1.886), (after, 1.879)):
    assert round(run["start_Co_CO_carbon_distance_A"], 3) == 6.287
    assert round(run["endpoint_Co_CO_carbon_distance_A"], 3) == distance
assert after["endpoint_Co_raw_force_norm_eV_per_A"] == after["endpoint_Co_adjusted_force_norm_eV_per_A"]
print(json.dumps({"before": before, "after": after}))
