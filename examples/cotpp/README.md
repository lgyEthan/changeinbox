# The calculation converged. Why did the molecule stay still?

[한국어](README.ko.md) · [Run both examples](../../README.md#try-it-locally) · [Compare the paths](https://raw.githubusercontent.com/lgyEthan/changeinbox/main/examples/cotpp/media/en/comparison.mp4)

A molecule called cobalt tetraphenylporphyrin (CoTPP) sits on a copper surface. Carbon monoxide (CO) approaches from above. The request was to keep the copper still while letting the molecule respond. Follow the **green Co atom** in the middle. The red atom is oxygen in the incoming CO.

![Both binding paths viewed with the same camera and a close-up of the final Co position](media/en/comparison.gif)

## What the reviewer found

The [old setup](before/migration.py#L12) let only the last two atoms move. That worked for incoming CO, but froze all 77 atoms of CoTPP as well as the copper. The optimizer saw a zero force on cobalt because the constraint had already removed it. A convergence message alone could never catch this mistake.

The [new setup](after/migration.py#L12) selects copper by element. The endpoint relaxation and all intermediate images use this same function. Both runs use [one force model](surface.py).

| Reading from the two runs | Before | After |
| --- | ---: | ---: |
| Fixed CoTPP atoms | 77 | 0 |
| Cobalt lift at the endpoint | 0.000 Å | +0.431 Å |
| Cobalt force before applying constraints | 0.891 eV/Å | 0.000126 eV/Å |
| Cobalt force passed to the optimizer | 0 eV/Å | 0.000126 eV/Å |
| Largest displacement among all 300 Cu atoms | 0 Å | 0 Å |

[Full structure at binding](media/structure.png) · [Camera, visible atoms and bonds](scene.json) · [Measurement script](probe.py)

## Ask for the missing test

1. In the `co-binding` checkout, import `.change-review/ai/changes.json`. Open C-001, compare the file and inspect the evidence. The [demo generator](create_demo.py) runs both revisions and saves fresh output under `.change-review/evidence/`. The two card animations are pre-rendered.
2. On `migration.py` line 12, add a revision note. “Keep all 300 Cu atoms fixed. Add a test that fails if CoTPP is frozen again.”
3. Click **Hand off review** and paste the prompt into the original development chat. Once the chat has checked the snapshot, authorize the test separately.
4. Ask it to run the same test on the original and revised code, preserve the constraint fix, and refresh C-001. Import its reply and inspect the new step before resolving the note or approving.

[One possible reply in code](followup/test_constraints.py) checks the actual set of fixed atom indices in both starting structures. Counting 300 alone would miss a swap between copper and a molecule atom. The test is deliberately absent from the first diff. To repeat the measurements without a chat, run the probe in the generated checkout before making more edits.

```sh
python .change-review/ai/probes/cotpp_co.py
```

From the ChangeInbox repository, run the regression test against **both** revisions in temporary directories.

```sh
python -m pip install pytest
python -m pytest -q tests/test_cotpp_example.py
```

## What the movie establishes

The 17 images follow the optimized nudged elastic band (NEB) path, not a time sequence. Both sides start with the same separated geometry and relax their endpoints independently. The movie shows the central region and a 2× detail. A dashed line marks the initial cobalt height. The [v_ase](https://github.com/lgyEthan/v_ase) renders use version 0.5.4. The example needs no renderer installation.

[Seufert and colleagues](https://www.nature.com/articles/nchem.956) describe CO bridging Co and a neighboring nitrogen of supported CoTPP ([Fig. 3d–f](https://mediatum.ub.tum.de/doc/1126394/1126394.pdf#page=7)). The geometry and mechanical model here were constructed for teaching. The model explicitly favors lifting Co as CO approaches. These numbers check how a constraint changes the model’s response. They cannot establish a real displacement, adsorption energy or barrier. The probe reuses the model and is labeled non-independent.
