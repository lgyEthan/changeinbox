"""Run the public example in both languages and compare its visuals to actual output."""

import hashlib
import json
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

from change_review.media import collect_media, read_png
from change_review.storage import read_json
from change_review.validation import validate_changes


@pytest.mark.parametrize("locale", ["en", "ko"])
def test_localized_demo_and_evidence(tmp_path, git_environment, locale):
    pytest.importorskip("ase")
    checkout = tmp_path / "copper-cell"
    generator = Path(__file__).resolve().parents[1] / "examples" / "create_demo.py"
    subprocess.run([sys.executable, "-B", generator, checkout, "--locale", locale], check=True)
    folder = checkout / ".change-review"
    request = (folder / "ai/REQUEST.md").read_text(encoding="utf-8")
    assert ("한국어로 설명" if locale == "ko" else "Explain these Git changes") in request
    review = read_json(folder / "ai/changes.json")
    snapshot = read_json(folder / "hunks.json")
    assert validate_changes(review, snapshot) == {"errors": [], "warnings": []}
    assert sum(len(f["hunks"]) for f in snapshot["files"]) == 5
    copper, test, energy, guide = review["changes"]
    assert test["requires"] == ["C-001"] and guide["requires"] == ["C-003"]
    assert energy["related"][0]["id"] == "C-001" and not energy["requires"]
    widget = copper["widget"]
    assert widget["data_kind"] == "illustrative" and widget["type"] == "image-pair"
    assert ("꼭짓점" if locale == "ko" else "corner") in widget["caption"]
    images, errors = collect_media(folder, review, encode=True)
    assert len(images) == 2 and not errors
    assert all(value.startswith("iVBORw0KGgo") for value in images.values())
    row, = energy["widget"]["rows"]
    assert (row["before"], row["after"]) == (1, 4)
    assert row["data_kind"] == "measured" and row["source"] == energy["verified"][0]["evidence"]["ref"]
    for card in (copper, energy):
        evidence = card["verified"][0]["evidence"]
        probe = evidence["ref"].split()[1]
        observed = json.loads(subprocess.check_output([sys.executable, "-B", probe], cwd=checkout))
        assert observed == {key: evidence[key] for key in ("before", "after")}
    image = folder / "media" / (widget["before"]["sha256"] + ".png")
    image.write_bytes(image.read_bytes() + b"modified")
    assert collect_media(folder, review)[1][0]["code"] == "image-pair"
    subprocess.run([sys.executable, "-B", "-m", "unittest", "discover", "-s", "test"], cwd=checkout, check=True)


def test_language_is_persistent_and_leaves_the_baseline_alone(repo):
    repo.put("client.py", b"timeout = 1000\n")
    base = repo.commit()
    repo.put("client.py", b"timeout = 3000\n")
    assert repo.cli("prepare", "--locale", "ko").returncode == 0
    assert repo.cli("prepare").returncode == 0
    assert "한국어로 설명" in (repo.review / "ai/REQUEST.md").read_text(encoding="utf-8")
    assert repo.cli("prepare", "--locale", "en").returncode == 0
    assert "Explain these Git changes" in (repo.review / "ai/REQUEST.md").read_text(encoding="utf-8")
    assert read_json(repo.review / "config.json")["base_commit"] == base


def test_cell_test_detects_regression_and_scan_can_be_reverted_independently(tmp_path):
    pytest.importorskip("ase")
    root = Path(__file__).resolve().parents[1] / "examples"
    shutil.copytree(root / "after", tmp_path, dirs_exist_ok=True)

    def run():
        return subprocess.run([sys.executable, "-B", "-m", "unittest", "discover", "-s", "test"],
                              cwd=tmp_path, capture_output=True, text=True)

    shutil.copyfile(root / "before/src/copper.py", tmp_path / "src/copper.py")
    result = run()
    assert result.returncode and "FAIL: test_cubic_cell" in result.stderr
    shutil.copyfile(root / "after/src/copper.py", tmp_path / "src/copper.py")
    shutil.copyfile(root / "before/src/energy.py", tmp_path / "src/energy.py")
    assert run().returncode == 0


def test_png_rejects_paths_non_png_and_symlinks(tmp_path):
    folder = tmp_path / "media"
    folder.mkdir()
    raw = b"<svg onload='alert(1)'/>"
    digest = hashlib.sha256(raw).hexdigest()
    file = folder / (digest + ".png")
    file.write_bytes(raw)
    for invalid in ("../secret", "https://example.org/", digest, "0" * 64):
        with pytest.raises(ValueError):
            read_png(tmp_path, invalid)
    try:
        (folder / ("1" * 64 + ".png")).symlink_to(file)
    except OSError:
        pytest.skip("symlinks unavailable")
    with pytest.raises(ValueError, match="regular local PNG"):
        read_png(tmp_path, "1" * 64)
