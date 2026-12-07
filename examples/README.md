# A one-line preview fix changed the calculator input

[한국어](README.ko.md) · [ChangeInbox](../README.md) · [Run the example](../README.md#try-it-locally)

The request was to **show FCC copper as a cube with 3.61 Å edges**. Both v_ase renders below use the same lattice constant, camera and scale.

| [Before](before/src/copper.py) · primitive cell | [After](after/src/copper.py) · conventional cell |
| --- | --- |
| ![A tilted copper cell with 60-degree angles](images/primitive.png) | ![A cube with copper atoms at the corners and face centers](images/cubic.png) |
| `bulk("Cu", "fcc", a=A)` | `bulk("Cu", "fcc", a=A, cubic=True)` |
| 2.552655 Å edges · 60° angles | 3.61 Å edges · 90° angles |
| 8 corners × ⅛ = **1 atom** | 8 corners × ⅛ + 6 face centers × ½ = **4 atoms** |

**Why are there eight and fourteen spheres?** The drawings include periodic copies on the boundaries. Eight neighboring cells share each corner. Two cells share each face center. The calculation excludes these extra display copies.

With just `fcc`, [ASE](https://docs.ase-lib.org/_modules/ase/build/bulk.html) selects the smallest repeating unit. Rotating it leaves its angles unchanged. Requesting `cubic=True` changes the cell that encloses the lattice. The volume and number of atoms both quadruple, so the volume per atom stays at 11.76147025 Å³.

[Inspect the original VS Code diff](../docs/images/review-diff.png) · [Check what the energy test missed](../docs/images/review-metrics.png) · [Watch the review walkthrough](https://raw.githubusercontent.com/lgyEthan/changeinbox/main/docs/images/workflow.mp4)

## What should we keep?

1. **C-001 · Preview.** Compare the code and open **Verified 1**. Check that the angles change from 60° to 90° and approve the fix.
2. **C-002 · Regression test.** Compare the [old test](before/test/test_copper.py) with the [new one](after/test/test_copper.py). The element check passed for both shapes. Approve the extra checks for site count, perpendicular axes and edge lengths.
3. **C-003 · Energy.** Follow the change from [a separate primitive cell](before/src/energy.py) to [the preview helper](after/src/energy.py#L7). **Verified 1** shows that EMT now receives four atoms. The energies per atom agree within 10⁻⁸ eV. The [energy test](after/test/test_energy.py) checks normalization while leaving input size unconstrained. Confirm the test step and request a revision on line 7 of the implementation. “Please restore the primitive cell for the calculation only.”
4. **C-004 · Documentation.** Hold the [new guide](after/README.md). Its claim about sharing a cell depends on the calculation decision.

Click **Hand off review** and paste the copied prompt into the chat that made the edits. Start by asking whether you can keep the C-003 test while restoring a primitive calculation input. Authorize edits separately once you have agreed on the scope.

## Reproduce the observations

Run these commands in the generated `copper-cell` checkout. The [geometry probe](cell_probe.py) and [calculation probe](energy_probe.py) run the Git baseline and working tree in separate Python processes. These values describe the proposed patch before any requested revisions.

```sh
python .change-review/ai/cell_probe.py
python .change-review/ai/energy_probe.py
```

| Observation | Before | Proposed patch |
| --- | ---: | ---: |
| Preview atoms | 1 | 4 |
| Volume per atom (Å³) | 11.76147025 | 11.76147025 |
| Atoms passed to EMT | 1 | 4 |
| Energy per atom (eV) | −0.0056815114 | −0.0056815114 |

The atom counts alone cannot tell you the runtime or memory cost. After revising the calculation, update the expected input count in the energy probe to reflect the new agreement.

From the ChangeInbox repository root, run both test suites and regenerate the display coordinates.

```sh
(cd examples/before && python -B -m unittest discover -s test -v)
(cd examples/after && python -B -m unittest discover -s test -v)
python -B examples/render_inputs.py ../copper-render-inputs
```

The [regression check](../tests/test_python_demo.py) puts the old preview back in a temporary copy and checks that the new test fails. It then restores the fixed preview, reverts only the calculation and verifies that all four tests pass.

The [render input script](render_inputs.py) writes display-only coordinates. Both PNGs were rendered at 760 × 760 with an orthographic camera in v_ase 0.3.8. The example was written for ChangeInbox. ASE behaves as documented. [Credits](../THIRD_PARTY.md)
