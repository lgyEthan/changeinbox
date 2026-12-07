"""Exercise both localized review packages and the suggested follow-up in isolation."""
import json
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

from change_review.media import collect_media
from change_review.storage import read_json


EXAMPLE = Path(__file__).resolve().parents[1] / "examples/cotpp"


@pytest.mark.parametrize("language", ["en", "ko"])
def test_binding_review(tmp_path, git_environment, language):
    pytest.importorskip("ase", minversion="3.30.0")
    checkout = tmp_path / "review"
    subprocess.run([sys.executable, "-B", EXAMPLE / "create_demo.py", checkout,
                    "--locale", language], check=True)
    folder = checkout / ".change-review"
    review = read_json(folder / "ai/changes.json")
    card, = review["changes"]
    evidence, = card["verified"]
    reading = evidence["evidence"]
    assert reading["before"]["fixed_CoTPP_atoms"] == 77
    assert reading["after"]["fixed_CoTPP_atoms"] == 0
    assert round(reading["after"]["endpoint_Co_delta_z_A"], 3) == 0.431
    assert ("CO가" if language == "ko" else "Why did") in card["title"]
    images, errors = collect_media(folder, review, encode=True)
    assert len(images) == 2 and not errors
    assert read_json(folder / "config.json")["presentation"]["locale"] == language

    def cli(*args):
        result = subprocess.run([sys.executable, "-B", "-m", "change_review", *args, "--json"],
                                cwd=checkout, text=True, capture_output=True)
        assert result.returncode == 0, result.stdout + result.stderr
        return json.loads(result.stdout)

    cli("import", ".change-review/ai/changes.json")
    cli("validate")
    handoff = cli("export-handoff")
    cli("check-handoff", handoff["round_id"])
    assert ("지금은 논의만" if language == "ko" else "Discuss only") in handoff["prompt"]
    assert not (folder / "decisions.json").exists() or not read_json(folder / "decisions.json")["decisions"]


def test_requested_followup_detects_only_the_old_constraint(tmp_path):
    pytest.importorskip("ase")
    shutil.copy(EXAMPLE / "surface.py", tmp_path)
    shutil.copy(EXAMPLE / "followup/test_constraints.py", tmp_path)
    for version in ("before", "after"):
        shutil.copy(EXAMPLE / version / "migration.py", tmp_path)
        result = subprocess.run([sys.executable, "-B", "test_constraints.py"], cwd=tmp_path,
                                text=True, capture_output=True)
        if version == "before":
            assert result.returncode and "Only the copper slab should be fixed" in result.stderr
        else:
            assert result.returncode == 0, result.stderr
