"""Create an isolated JavaScript checkout with a ready-to-import review."""

import argparse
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


BASE_SOURCE = """export function timeoutMs(options = {}) {
  return options.timeoutMs ?? 1000;
}
"""
BASE_README = """# Client settings

The client uses a default request timeout.
"""
PROBE = """# Compare real module calls in BASE and the working tree.
import json
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory

config = json.loads(Path(".change-review/config.json").read_text(encoding="utf-8"))
before = subprocess.check_output(["git", "show", config["base_commit"] + ":src/client.mjs"])
after = Path("src/client.mjs").resolve()
call = '''
const {timeoutMs} = await import(process.argv[1]);
console.log(JSON.stringify({default: timeoutMs(), override: timeoutMs({timeoutMs: 500})}));
'''
with TemporaryDirectory() as work:
    old = Path(work) / "before.mjs"
    old.write_bytes(before)
    observed = {
        label: json.loads(subprocess.check_output(["node", "--input-type=module", "-e", call, file.as_uri()]))
        for label, file in (("before", old), ("after", after))
    }
print(json.dumps(observed), flush=True)
# Set expectations from the chosen default and input instead of reusing either module.
assert observed == {"before": {"default": 1000, "override": 500},
                    "after": {"default": 3000, "override": 500}}
"""


def write(root, name, content):
    target = root / name
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(content, encoding="utf-8")


def make_cards(current):
    settings = next(file for file in current["files"] if file["path"] == "src/client.mjs")["hunks"][0]["id"]
    docs = next(file for file in current["files"] if file["path"] == "README.md")["hunks"][0]["id"]
    first = {
        "id": "C-001", "title": "요청 제한 시간의 기본값을 3초로 바꾼다",
        "type": "behavior", "tier": "A", "tier_reason": "인자 없이 호출할 때 반환값이 바뀐다.",
        "numeric_impact": "confirmed", "compat_path": "호출자가 직접 넘긴 제한 시간은 유지된다.",
        "story": "요청 제한 시간", "hunks": [settings],
        "headline": {
            "changed": "호출자가 시간을 지정하지 않으면 3초를 사용한다.",
            "impact": "기본값은 1000→3000ms다. 직접 지정한 500ms는 유지된다.",
            "decision": "timeoutMs()가 생략된 옵션에 3초를 반환하도록 바꿀까?",
        },
        "problem": {
            "as_is": "기준 버전은 호출자가 값을 생략하면 1000을 반환한다.",
            "trigger_example": {"input": "timeoutMs()와 timeoutMs({timeoutMs: 500})",
                                "old_result": "1000ms, 500ms", "new_result": "3000ms, 500ms"},
            "no_example_reason": None, "solution": "생략 시 사용하는 값만 3000ms로 바꾼다.", "basis": "measured",
        },
        "walkthrough": [{"hunk": settings, "role": "값이 없을 때 사용할 제한 시간을 정한다.",
                         "before": "기본값으로 1000ms를 반환했다."}],
        "compare": [
            {"item": "값 생략", "before": "1000ms", "after": "3000ms", "changes": "yes"},
            {"item": "500ms 직접 지정", "before": "500ms", "after": "500ms", "changes": "no"},
        ],
        "verified": [{"claim": "같은 두 호출에서 기본값만 바뀌었다.",
                      "evidence": {"kind": "measurement", "ref": "python .change-review/ai/timeout_probe.py",
                                   "before": None, "after": None}}],
        "unverified": [{"claim": "실제 네트워크 요청이 얼마나 더 오래 대기하는지는 미측정이다.",
                        "how_to_verify": "응답이 2초 걸리는 HTTP 테스트 서버를 두고 호출 종료 시각을 비교한다.",
                        "cmd": None}],
        "risk": {"symptom": "느린 서비스 호출에서 실패가 예전보다 늦게 나타난다.",
                 "how_to_notice": "호출에 설정된 제한 시간과 실제 경과 시간을 함께 기록한다.",
                 "rollback": "easy", "rollback_note": "기본값을 1000ms로 복원하거나 호출부에서 명시한다."},
        "alternatives": [], "no_alternatives_record": True, "requires": [], "conflicts": [],
        "checks": [], "corrections": [], "glossary": [], "widget": None,
    }
    second = {
        "id": "C-002", "title": "README에 새 기본값과 재정의 방법을 적는다",
        "type": "refactor", "tier": "C", "tier_reason": "README만 바뀐다.", "numeric_impact": "none",
        "compat_path": None, "story": "요청 제한 시간", "hunks": [docs],
        "headline": {
            "changed": "README에서 기본 대기 시간과 호출자가 덮어쓰는 방법을 알려 준다.",
            "impact": "실행 코드는 그대로이며 문서의 기본값은 C-001에 의존한다.",
            "decision": "기본값과 재정의 방법을 이 설명대로 함께 공개할까?",
        },
        "problem": {"as_is": "기준 문서에는 기본 시간이나 재정의 방법이 없다.",
                    "trigger_example": None, "no_example_reason": "문서 변경만 검토한다.",
                    "solution": "설정 단위와 예외 조건을 한곳에 적는다.", "basis": "author_explanation"},
        "walkthrough": [{"hunk": docs, "role": "기본 설정과 재정의 방법을 설명한다.",
                         "before": "기본값을 쓴다는 사실만 덧붙였다."}],
        "compare": [], "verified": [], "unverified": [],
        "risk": {"symptom": "문서와 실제 기본 대기 시간이 달라질 수 있다.",
                 "how_to_notice": "코드에서 기본값을 읽어 문서의 숫자와 대조한다.",
                 "rollback": "easy", "rollback_note": "README 문장만 되돌린다."},
        "alternatives": [], "no_alternatives_record": True, "requires": ["C-001"], "conflicts": [],
        "checks": [], "corrections": [], "glossary": [], "widget": None,
    }
    for card in (first, second):
        card["review_group"] = "요청 제한 시간"
    second["require_reasons"] = [{"id": "C-001", "reason": "README의 3000ms 기본값은 호출자가 옵션을 생략했을 때의 반환값과 일치해야 한다."}]
    return {"schema_version": 2, "stories": [{"name": "요청 제한 시간",
        "description": "호출 시 적용되는 기본값과 그 값을 사용자에게 약속하는 README를 함께 읽는다."}], "changes": [first, second]}


def create_demo(root, prepare_only=False):
    root = root.resolve()
    if root.exists():
        raise ValueError("Choose a new directory for the demo.")
    for command in (("git",) if prepare_only else ("git", "node")):
        if not shutil.which(command):
            raise ValueError(f"{command} is required for the demo.")
    root.mkdir(parents=True)
    env = {**os.environ, "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1"}

    def git(*args):
        return subprocess.check_output(["git", *args], cwd=root, env=env, text=True).strip()

    git("init", "--quiet", "--initial-branch=main")
    git("config", "user.name", "ChangeInbox Demo")
    git("config", "user.email", "demo@example.invalid")
    git("config", "core.autocrlf", "false")
    write(root, "README.md", BASE_README)
    write(root, "src/client.mjs", BASE_SOURCE)
    git("add", ".")
    git("commit", "--quiet", "-m", "Baseline request settings")
    base = git("rev-parse", "HEAD")
    git("switch", "--quiet", "-c", "demo-review")
    write(root, "src/client.mjs", BASE_SOURCE.replace("1000", "3000"))
    write(root, "README.md", BASE_README + "The default is 3000 ms. Pass timeoutMs to override it.\n")
    write(root, ".change-review/.gitignore", "*\n")
    directory = root / ".change-review"
    write_json(directory / "config.json", {"base_commit": base, "test_command": None,
                                          "presentation": {"label": "JavaScript demo"}})
    current = snapshot(root, base)
    result = prepare(directory, current)
    if not prepare_only:
        cards = make_cards(current)
        write(root, ".change-review/ai/timeout_probe.py", PROBE)
        observed = capture(root, directory, base, cards["changes"][0], "verified", 1, True,
                           lambda _command: None, before=current)
        if observed["exit_code"] or not observed["input_unchanged"]:
            raise RuntimeError("Demo probe failed: " + observed["stderr"])
        cards["changes"][0]["verified"][0]["evidence"].update(json.loads(observed["stdout"]))
        response = directory / "ai/changes.json"
        write_json(response, cards)
        _, report = validate_input(response, current)
        if not report["ok"]:
            raise RuntimeError(str(report["errors"]))
        result["response"] = str(response)
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--prepare-only", action="store_true", help="omit the prepared author response")
    args = parser.parse_args()
    try:
        result = create_demo(args.directory, args.prepare_only)
    except ValueError as error:
        parser.error(str(error))
    print(json.dumps(result, ensure_ascii=False, indent=2))
