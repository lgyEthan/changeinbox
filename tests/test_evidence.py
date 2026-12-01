import hashlib
import json

import pytest

from change_review.hunks import hunk_index, snapshot
from change_review.evidence import current_claims, index_evidence
from change_review.storage import write_json
from test_validation import change


@pytest.mark.parametrize("group", ["verified", "unverified"])
def test_probe_confirmation_bytes_and_binding(repo, group):
    (repo.root / ".git/info/exclude").write_text(".change-review/\n", encoding="utf-8")
    repo.put("model.py", b"value = 1\n")
    base = repo.commit()
    repo.put("model.py", b"value = 2\n")
    assert not repo.cli("init", "--base", base).returncode
    current = snapshot(repo.root, base)
    hunk = next(iter(hunk_index(current).values()))
    c = change("C-001", [hunk["id"]])
    command = "python .change-review/probe.py"
    c["verified"][0]["evidence"]["ref"] = command
    c["unverified"][0]["cmd"] = command
    write_json(repo.review / "changes.json", {"schema_version": 2, "changes": [c]})
    script = b"import os\nos.write(1,b'raw\\xff\\r\\n')\nos.write(2,b'err\\r\\n')\n"
    repo.put(".change-review/probe.py", script)
    declined = repo.cli("probe", "C-001", group, "1", "--json", user_input="no\n")
    assert declined.returncode == 1
    assert not (repo.review / "evidence").exists()
    run = repo.cli("probe", "C-001", group, "1", "--json", user_input="yes\n")
    assert run.returncode == 0, run.stdout
    meta = json.loads(run.stdout)
    archive = repo.review / "evidence/C-001" / meta["id"]
    assert (archive / "stdout").read_bytes() == b"raw\xff\r\n"
    assert (archive / "stderr").read_bytes() == b"err\r\n"
    assert (archive / "probe.py").read_bytes() == script
    assert meta["probe_sha256"] == hashlib.sha256(script).hexdigest()
    assert meta["hunks"] == {hunk["id"]: hunk["content_sha256"]}
    assert meta["independent"] is False
    runs = index_evidence(repo.review, base)["C-001"]
    assert runs[0]["stdout"].endswith("\r\n") and runs[0]["source"] == script.decode()
    if group == "verified":
        assert list(current_claims(c, current, runs)) == c["verified"]
        repo.put("model.py", b"value = 3\n")
        assert not list(current_claims(c, snapshot(repo.root, base), runs))


def test_failed_probe_retains_logs_but_is_not_current(repo):
    repo.put("model.py", b"x = 1\n")
    base = repo.commit()
    repo.put("model.py", b"x = 2\n")
    assert not repo.cli("init", "--base", base).returncode
    current = snapshot(repo.root, base)
    c = change("C-001", list(hunk_index(current)))
    c["verified"][0]["evidence"]["ref"] = "python .change-review/fails.py"
    write_json(repo.review / "changes.json", {"schema_version": 2, "changes": [c]})
    repo.put(".change-review/fails.py", b"print('captured before failure'); raise SystemExit(3)\n")
    run = repo.cli("probe", "C-001", "verified", "1", "--independent", "--json", user_input="yes\n")
    assert run.returncode == 1
    meta = json.loads(run.stdout)
    assert meta["exit_code"] == 3 and meta["stdout"] == "captured before failure\n"
    assert not list(current_claims(c, current, index_evidence(repo.review, base)["C-001"]))
