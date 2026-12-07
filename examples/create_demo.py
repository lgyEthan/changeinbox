"""Create an isolated Python checkout with a ready-to-import review."""

import argparse
import hashlib
import importlib.util
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

PROJECT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT))

from change_review.evidence import capture
from change_review.handoff import prepare, validate_input
from change_review.hunks import snapshot
from change_review.storage import write_json


EXAMPLES = Path(__file__).resolve().parent


def write(root, name, content):
    target = root / name
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(content, encoding="utf-8")


def make_cards(current, locale="en"):
    by_path = {f["path"]: f["hunks"][0]["id"] for f in current["files"]}
    ko = locale == "ko"
    groups = ("구리 셀 미리보기", "에너지 계산") if ko else ("Copper preview", "Energy calculation")
    cards = []

    def add(title, kind, tier, reason, headline, steps, problem, risk, *,
            probe=None, example=None, compare=(), dependency=None):
        group = groups[len(cards) // 2]
        card = {
            "id": f"C-{len(cards) + 1:03d}", "title": title, "type": kind,
            "tier": tier, "tier_reason": reason, "numeric_impact": "confirmed" if probe else "none",
            "compat_path": None,
            "story": group, "review_group": group,
            "hunks": [by_path[path] for path, _, _ in steps],
            "headline": dict(zip(("changed", "impact", "decision"), headline)),
            "problem": {
                "as_is": problem[0], "solution": problem[1],
                "basis": "measured" if example else "author_explanation",
                "trigger_example": dict(zip(("input", "old_result", "new_result"), example)) if example else None,
                "no_example_reason": None if example else (
                    "테스트 또는 문서만 바뀐다." if ko else "Only a test or documentation changes."),
            },
            "walkthrough": [{"hunk": by_path[path], "role": role, "before": old}
                            for path, role, old in steps],
            "compare": [dict(zip(("item", "before", "after", "changes"), row)) for row in compare],
            "verified": [], "unverified": [],
            "risk": {"symptom": risk[0], "how_to_notice": risk[1],
                     "rollback": "easy", "rollback_note": risk[2]},
            "alternatives": [], "no_alternatives_record": True, "requires": [], "conflicts": [],
            "checks": [], "corrections": [], "glossary": [], "widget": None,
        }
        if probe:
            card["verified"].append({"claim": probe[1], "evidence": {
                "kind": "measurement", "ref": f"python .change-review/ai/{probe[0]}_probe.py",
                "before": None, "after": None}})
        if dependency:
            card["requires"].append(dependency[0])
            card["require_reasons"] = [{"id": dependency[0], "reason": dependency[1]}]
        cards.append(card)

    if ko:
        add_korean_cards(add)
        descriptions = ("정육면체를 요청했는데 왜 셀이 기울어졌을까? 구조 그림과 셀 각도를 비교한 뒤 재발을 막는 테스트를 확인한다.",
                        "화면에 쓸 셀을 계산에서도 재사용했다. 에너지 테스트가 통과해도 계산 단위가 커진 이유를 살펴본다.")
    else:
        add_english_cards(add)
        descriptions = ("Why did the preview show a tilted cell? Compare the geometry, then check the test that catches it.",
                        "The calculator now reuses the preview. Check why a passing energy test can hide a larger input.")
    cards[2]["related"] = [{"id": "C-001", "reason": (
        "미리보기의 셀 선택이 계산에 전달되는 경로다. 계산은 원시 셀을 따로 써도 된다." if ko else
        "The calculator calls the preview helper. It can keep its own primitive cell independently.")}]
    return {"schema_version": 2, "stories": [
        {"name": name, "description": description} for name, description in zip(groups, descriptions)
    ], "changes": cards}


def add_english_cards(add):
    add("Show the requested cube in the Cu preview", "bugfix", "A",
        "Existing preview callers now receive four atoms per cell.",
        ("The preview showed a slanted cell. Asking ASE for the cubic cell restores the expected shape.",
         "Cell angles change from 60° to 90°. Both cells describe the same FCC copper lattice.",
         "Use the four-atom cube for display and keep the one-atom cell for calculations?"),
        [("src/copper.py", "Select the cell shape where the preview is built.", "Specifying FCC alone selected the primitive cell.")],
        ("FCC specifies a lattice. With no cell option, ASE chose its smallest repeating unit. Its edges meet at 60°.",
         "Request cubic=True for the preview. Rotating the camera could never change those angles."),
        ("A caller expecting one site now gets four.", "Trace the calculator in C-003.", "Keep a separate primitive-cell builder."),
        probe=("cell", "The volume per atom stays at 11.76147025 Å³. Only the choice of cell changes."),
        example=("Cu, FCC, a = 3.61 Å", "1 atom, 60°", "4 atoms, 90°"),
        compare=[("Atoms per cell", "1", "4", "yes"), ("Cell angles", "60°", "90°", "yes"),
                 ("Volume per atom", "11.76147 Å³", "11.76147 Å³", "no")])
    add("Catch a tilted cell in the preview test", "refactor", "C", "Only the test changes.",
        ("A check for copper alone passed even when the preview drew the wrong shape.",
         "The new test requires four sites, perpendicular axes and three 3.61 Å edges.",
         "Should the test reject a primitive cell even when every atom is copper?"),
        [("test/test_copper.py", "Guard the geometry the preview promises.", "The old test only checked the chemical symbol.")],
        ("Both cells contain only copper.", "Check site count and geometry together."),
        ("A future preset may use a different edge.", "Run the test after changing the preset.", "Change only the geometry assertion."),
        dependency=("C-001", "The old preview has one site and fails the new four-site assertion."))
    add("Keep the energy check, review the larger input", "behavior", "A",
        "The EMT calculator receives four atoms instead of one.",
        ("The AI reused the preview helper, so a display fix also changed the calculator input.",
         "EMT now sees 4 atoms. Dividing by 4 hides the change in the energy per atom.",
         "Keep the energy test but restore the one-atom input for EMT?"),
        [("src/energy.py", "Find where the preview choice leaks into the calculation.", "EMT built its own one-atom cell."),
         ("test/test_energy.py", "Compare energy per atom with a primitive reference.", "Any float passed, even with the wrong normalization.")],
        ("Two calls built Cu separately. Sharing one helper also coupled the calculation size to the requested picture.",
         "The test checks normalization only. Keep the test and ask for a separate primitive input if a larger cell serves no purpose."),
        ("An energy-only test misses the larger cell.", "Count atoms before running EMT. Runtime was not measured.",
         "Build the primitive cell locally and keep the reference test."),
        probe=("energy", "The atom count rises from 1 to 4. The two EMT results agree within 10⁻⁸ eV per atom."),
        example=("EMT on Cu at a = 3.61 Å", "1 atom", "4 atoms"),
        compare=[("EMT input", "1 atom", "4 atoms", "yes"), ("eV per atom", "", "", "no")])
    add("Hold the guide until the input is settled", "refactor", "C", "Documentation only.",
        ("The guide now says the preview and EMT share one cube.",
         "If EMT keeps its primitive cell, that sentence will give readers the wrong atom count.",
         "Wait for the EMT decision before publishing the guide?"),
        [("README.md", "Check whether both uses really need the same cell.", "The guide described a one-atom calculation.")],
        ("The old guide describes the previous calculation.", "Document the two cell choices once the reviewer decides."),
        ("Readers may reproduce the wrong input.", "Compare both builders.", "Update the sentence about EMT."),
        dependency=("C-003", "The shared-cell statement assumes EMT uses the preview helper."))


def add_korean_cards(add):
    add("기울어져 보이던 구리 셀을 정육면체로 표시한다", "bugfix", "A", "미리보기가 돌려주는 셀의 모양과 원자 수가 바뀐다.",
        ("구리 결정은 맞았지만 셀의 모서리가 60°로 만났다. ASE에 정육면체 셀을 요청해 90°로 맞췄다.",
         "셀에 담긴 원자는 1개에서 4개로 늘어도 같은 FCC 구리다. 원자당 부피도 같다.",
         "정육면체는 미리보기에만 쓰고 계산은 원자 1개로 유지할까?"),
        [("src/copper.py", "미리보기를 만드는 곳에서 원하는 셀 모양을 지정한다.", "FCC만 지정해 원시 셀이 선택됐다.")],
        ("FCC는 원자가 반복되는 방식을 정한다. 셀 모양을 생략하면 ASE는 그 구조를 표현하는 가장 작은 단위인 원시 셀을 만든다.",
         "카메라를 돌려도 셀 각도는 그대로다. 생성할 때 cubic=True를 넘겨 정육면체 관용 셀을 받는다."),
        ("원자 하나를 기대하던 계산에도 네 개가 들어갈 수 있다.", "C-003에서 계산 직전 원자 수를 확인한다.", "계산용 원시 셀을 따로 만든다."),
        probe=("cell", "셀 모양을 바꿔도 원자당 부피는 11.76147025 Å³로 같다."),
        example=("FCC 구리, 격자상수 3.61 Å", "1원자, 60°", "4원자, 90°"),
        compare=[("셀당 원자 수", "1개", "4개", "yes"), ("셀 각도", "60°", "90°", "yes"),
                 ("원자당 부피", "11.76147 Å³", "11.76147 Å³", "no")])
    add("원시 셀이 다시 나오면 테스트가 실패하게 한다", "refactor", "C", "테스트만 바뀐다.",
        ("기존 테스트는 원소가 구리인지만 검사해 기울어진 셀도 통과시켰다.",
         "이제 원자 4개, 서로 직각인 세 축, 3.61 Å인 세 변을 모두 확인한다.",
         "구리 결정이 맞아도 정육면체가 아니면 미리보기 테스트를 실패시킬까?"),
        [("test/test_copper.py", "화면에서 약속한 셀 모양이 유지되는지 검사한다.", "구리 원소라면 셀에 관계없이 통과했다.")],
        ("두 구조 모두 구리로만 구성된다.", "원자 수와 셀의 길이, 각도까지 검사한다."),
        ("다른 격자상수도 지원하면 길이 조건을 손봐야 한다.", "격자상수를 바꿔 실행한다.", "길이 검사만 조정한다."),
        dependency=("C-001", "기존 미리보기는 원자가 1개라서 새 테스트를 통과하지 못한다."))
    add("에너지 테스트가 통과해도 계산할 원자는 늘었다", "behavior", "A", "EMT에 넘기는 원자 수가 달라진다.",
        ("AI가 중복을 없애려고 미리보기 함수를 계산에도 쓰면서 원자 1개면 되던 계산에 4개가 들어간다.",
         "총에너지를 원자 수로 나누니 원자당 에너지는 같다. 이 값만 검사하면 입력이 커진 걸 놓친다.",
         "원자당 에너지 테스트는 남기고 계산에는 다시 원시 셀을 쓸까?"),
        [("src/energy.py", "그림용 셀이 계산 입력으로 넘어가는 지점을 확인한다.", "계산용 원시 셀을 따로 만들었다."),
         ("test/test_energy.py", "원자 수로 나눈 값이 원시 셀의 에너지와 같은지 검사한다.", "실수만 반환하면 통과했다.")],
        ("두 곳에서 따로 만들던 구리 셀을 한 함수로 합쳤다. 그 결과 그림에 필요했던 정육면체가 계산에도 그대로 쓰인다.",
         "새 테스트는 원자당 에너지 계산을 검증한다. 계산 크기까지 유지하려면 테스트는 채택하고 원시 셀 생성만 복원하도록 요청한다."),
        ("에너지만 검사하면 입력이 커져도 통과한다.", "EMT 실행 직전 원자 수를 센다. 실행 시간은 측정하지 않았다.", "계산에서만 원시 셀을 다시 만든다."),
        probe=("energy", "입력은 1개에서 4개로 늘었지만 원자당 에너지 차이는 10⁻⁸ eV 미만이다."),
        example=("격자상수 3.61 Å의 구리로 EMT 계산", "원자 1개", "원자 4개"),
        compare=[("계산할 원자", "1개", "4개", "yes"), ("원자당 eV", "", "", "no")])
    add("계산할 셀을 정할 때까지 문서 변경을 보류한다", "refactor", "C", "문서만 바뀐다.",
        ("새 문서는 화면과 에너지 계산에 같은 정육면체를 쓴다고 안내한다.",
         "계산 입력을 원시 셀로 되돌리면 문서만 보고 따라 한 사용자는 원자 수부터 달라진다.",
         "계산 입력이 확정된 뒤 두 용도를 나눠 설명할까?"),
        [("README.md", "두 용도에서 실제로 같은 셀을 쓰는지 대조한다.", "원자 1개로 계산한다고 안내했다.")],
        ("기존 설명은 이전 계산 경로를 따른다.", "계산 방침을 확정한 뒤 용도별 셀을 명시한다."),
        ("독자가 다른 입력으로 계산을 재현하게 된다.", "두 함수의 반환값을 확인한다.", "계산 부분의 문장을 수정한다."),
        dependency=("C-003", "같은 셀을 쓴다는 문장은 계산이 미리보기 함수를 호출할 때만 맞는다."))


def add_images(directory, card, ko):
    media = directory / "media"
    media.mkdir()
    widget = {"type": "image-pair", "data_kind": "illustrative", "source": "ASE · v_ase",
              "caption": ("경계에 이웃 셀의 원자까지 그렸다. 꼭짓점은 ⅛개, 면 중심은 ½개씩 세면 왼쪽은 1개, 오른쪽은 4개다."
                          if ko else "The drawings include periodic copies. Count each corner as ⅛ and each face center as ½ to get 1 and 4 atoms.")}
    for side, name, label, alt in [
        ("before", "primitive", "원시 셀 · 60°" if ko else "Primitive · 60°",
         "기울어진 셀의 꼭짓점 8개" if ko else "Tilted cell with eight shared corners"),
        ("after", "cubic", "관용 셀 · 90°" if ko else "Cubic · 90°",
         "정육면체의 꼭짓점 8개와 면 중심 6개" if ko else "Cube with eight shared corners and six face centers")]:
        raw = (EXAMPLES / "images" / (name + ".png")).read_bytes()
        digest = hashlib.sha256(raw).hexdigest()
        (media / (digest + ".png")).write_bytes(raw)
        widget[side] = {"sha256": digest, "label": label, "alt": alt}
    card["widget"] = widget


def create_demo(root, prepare_only=False, locale="en"):
    root = root.resolve()
    if root.exists():
        raise ValueError("Choose a new directory for the demo.")
    if not shutil.which("git"):
        raise ValueError("Git is required for the demo.")
    if not prepare_only and importlib.util.find_spec("ase") is None:
        raise ValueError("Install ASE in this Python environment with python -m pip install ase==3.29.0")
    root.mkdir(parents=True)
    env = {**os.environ, "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1"}

    def git(*args):
        return subprocess.check_output(["git", *args], cwd=root, env=env, text=True).strip()

    git("init", "--quiet", "--initial-branch=main")
    git("config", "user.name", "ChangeInbox Demo")
    git("config", "user.email", "demo@example.invalid")
    git("config", "core.autocrlf", "false")
    ignore = shutil.ignore_patterns("__pycache__", "*.pyc", ".DS_Store", ".pytest_cache")
    shutil.copytree(EXAMPLES / "before", root, dirs_exist_ok=True, ignore=ignore)
    if locale == "ko":
        write(root, "README.md", "# 구리 셀\n\nEMT 계산에는 원자 1개가 든 원시 셀을 쓴다.\n")
    git("add", ".")
    git("commit", "--quiet", "-m", "Use the primitive copper cell")
    base = git("rev-parse", "HEAD")
    git("switch", "--quiet", "-c", "demo-review")
    shutil.copytree(EXAMPLES / "after", root, dirs_exist_ok=True, ignore=ignore)
    if locale == "ko":
        write(root, "README.md", "# 구리 셀\n\n미리보기와 EMT 계산 모두 원자 4개가 든 정육면체 셀을 쓴다. 에너지는 원자당 eV로 표시한다.\n")
    write(root, ".change-review/.gitignore", "*\n")
    directory = root / ".change-review"
    write_json(directory / "config.json", {"base_commit": base, "test_command": None,
                                          "presentation": {"locale": locale}})
    current = snapshot(root, base)
    result = prepare(directory, current)
    if not prepare_only:
        cards = make_cards(current, locale)
        add_images(directory, cards["changes"][0], locale == "ko")
        for index, name in ((0, "cell"), (2, "energy")):
            probe = name + "_probe.py"
            shutil.copyfile(EXAMPLES / probe, directory / "ai" / probe)
            card = cards["changes"][index]
            observed = capture(root, directory, base, card, "verified", 1, True,
                               lambda _command: None, before=current)
            if observed["exit_code"] or not observed["input_unchanged"]:
                raise RuntimeError("Demo probe failed: " + observed["stderr"])
            readings = json.loads(observed["stdout"])
            evidence = card["verified"][0]["evidence"]
            evidence.update(readings)
            if name == "energy":
                for side in ("before", "after"):
                    value = readings[side]["eV_per_atom"]
                    card["compare"][1][side] = f"{value:.8f}".replace("-", "−")
                card["widget"] = {"type": "metrics-table", "rows": [{
                    "label": "EMT에 전달한 원자 수" if locale == "ko" else "Atoms passed to EMT",
                    "before": readings["before"]["atoms"], "after": readings["after"]["atoms"],
                    "tolerance": None, "data_kind": "measured", "source": evidence["ref"]}]}
        response = directory / "ai/changes.json"
        write_json(response, cards)
        _, report = validate_input(response, current, root=root)
        if not report["ok"]:
            raise RuntimeError(str(report["errors"]))
        result["response"] = str(response)
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--prepare-only", action="store_true", help="omit the prepared author response")
    parser.add_argument("--locale", choices=("en", "ko"), default="en")
    args = parser.parse_args()
    try:
        result = create_demo(args.directory, args.prepare_only, args.locale)
    except ValueError as error:
        parser.error(str(error))
    print(json.dumps(result, ensure_ascii=False, indent=2))
