import base64
import hashlib
import json
import os
from pathlib import Path

import pytest

from change_review.hunks import snapshot


def file_map(data):
    return {file["path"]: file for file in data["files"]}


def test_all_file_operations_reconstruct_worktree_bytes(repo):
    repo.put("move old.py", b"# shared context\n" * 22 + b"last = 1\n")
    repo.put("gone.py", b"deleted\n")
    repo.put("empty-old", b"")
    repo.put("binary.dat", b"old\0\xff" * 3)
    repo.put("crlf.txt", b"old\r\ncontext\r\n")
    repo.put("unterminated.txt", b"old without newline")
    repo.put("legacy.txt", b"label=\xff\n")
    repo.put("script.py", b"# mode only\n")
    if os.name != "nt":
        repo.git("config", "core.filemode", "true")
        (repo.root / "script.py").chmod(0o644)
    repo.put(".gitignore", b"*.ignore\n")
    base = repo.commit("base")

    (repo.root / "move old.py").rename(repo.root / "move new.py")
    repo.put("move new.py", b"# shared context\n" * 22 + b"last = 2\n")
    (repo.root / "gone.py").unlink()
    (repo.root / "empty-old").unlink()
    repo.put("empty-new", b"")
    repo.put("binary.dat", b"new\0\xfe" * 4)
    repo.put("crlf.txt", b"new\r\ncontext\r\n")
    repo.put("unterminated.txt", b"new without newline")
    repo.put("legacy.txt", b"label=\x80\n")
    repo.put("new file.py", b"added but not staged\n")
    repo.put("staged-new.py", b"staged candidate\n")
    repo.git("add", "--", "staged-new.py")
    repo.put("staged-new.py", b"bytes after staging\n")
    repo.put("cache.ignore", b"excluded")
    repo.put(".change-review/notes", b"excluded")
    repo.put("change-review-workbench/local.py", b"ordinary tracked content")
    if os.name != "nt":
        (repo.root / "script.py").chmod(0o755)

    git_dir = repo.root / ".git"
    index_before = (git_dir / "index").read_bytes()
    objects_before = tuple(sorted(str(p) for p in (git_dir / "objects").rglob("*") if p.is_file()))
    data = snapshot(repo.root, base)
    assert (git_dir / "index").read_bytes() == index_before
    assert tuple(sorted(str(p) for p in (git_dir / "objects").rglob("*") if p.is_file())) == objects_before
    assert repo.git("rev-parse", "HEAD").decode().strip() == base

    files = file_map(data)
    assert files["move new.py"]["status"] == "renamed"
    assert files["move new.py"]["old_path"] == "move old.py"
    assert 50 < files["move new.py"]["similarity"] < 100
    assert [part["kind"] for part in files["move new.py"]["hunks"]] == ["file", "text"]
    assert files["gone.py"]["status"] == "deleted"
    assert files["empty-new"]["status"] == "renamed"
    assert files["empty-new"]["old_path"] == "empty-old"
    assert files["empty-new"]["hunks"][0]["kind"] == "file"
    assert files["new file.py"]["status"] == "added"
    assert files["binary.dat"]["binary"]
    assert files["binary.dat"]["hunks"][0]["kind"] == "binary"
    assert files["crlf.txt"]["hunks"][0]["lines"][-1]["text"].endswith("\r")
    assert files["unterminated.txt"]["hunks"][0]["lines"][-1]["no_newline"] is True
    assert files["legacy.txt"]["hunks"][0]["lines"][-1]["text"].endswith("\udc80")
    assert "cache.ignore" not in files
    assert not any(path.startswith(".change-review/") for path in files)
    assert files["change-review-workbench/local.py"]["status"] == "added"
    if os.name != "nt":
        assert files["script.py"]["mode_change"] == {"old": "100644", "new": "100755"}

    # Apply the recorded bytes to a clean BASE index, then compare every blob.
    patch = b"".join(base64.b64decode(file["patch_base64"]) for file in data["files"])
    repo.git("read-tree", base)
    repo.git("apply", "--cached", "--binary", "--whitespace=nowarn", data=patch)
    tree = repo.git("write-tree").decode().strip()
    paths = repo.git("ls-tree", "-rz", "--name-only", tree).rstrip(b"\0").split(b"\0")
    assert set(map(os.fsdecode, paths)) == (set(files) - {"gone.py", "empty-old"}) | {".gitignore", "script.py"}
    for name in map(os.fsdecode, paths):
        assert repo.git("show", tree + ":" + name) == (repo.root / name).read_bytes()
    if os.name != "nt":
        assert repo.git("ls-tree", tree, "script.py").startswith(b"100755 ")


def test_file_scope_preserves_rename_and_hunk_keys(repo):
    repo.put("old.py", b"# context\n" * 18 + b"value = 1\n")
    repo.put("another.py", b"old\n")
    base = repo.commit()
    (repo.root / "old.py").rename(repo.root / "new.py")
    repo.put("new.py", b"# context\n" * 18 + b"value = 2\n")
    repo.put("another.py", b"new\n")
    expected = file_map(snapshot(repo.root, base))
    for path, target in [("old.py", "new.py"), ("new.py", "new.py"), ("another.py", "another.py")]:
        selected = snapshot(repo.root, base, path)["files"]
        assert len(selected) == 1 and selected[0]["path"] == target
        assert selected[0]["patch_base64"] == expected[target]["patch_base64"]
        assert [(h["id"], h["content_sha256"]) for h in selected[0]["hunks"]] == [
            (h["id"], h["content_sha256"]) for h in expected[target]["hunks"]
        ]


def test_duplicate_bodies_get_distinct_ids_and_adjacent_edits_share_hunk(repo):
    repeated = b"a\nb\nc\nold\nd\ne\nf\n"
    gap = b"changing gap\n" * 14
    name = "repeated.py"
    repo.put(name, b"start\n" + repeated + gap + repeated + b"end\n")
    base = repo.commit()
    repo.put(name, b"start\n" + repeated.replace(b"old", b"new") + gap
             + repeated.replace(b"old", b"new") + b"end\n")
    file = snapshot(repo.root, base)["files"][0]
    one, two = file["hunks"]
    expected_body = b" a\n b\n c\n-old\n+new\n d\n e\n f\n"
    assert one["id"] != two["id"]
    assert one["content_sha256"] == two["content_sha256"] == hashlib.sha256(expected_body).hexdigest()
    scoped = snapshot(repo.root, base, name)["files"][0]
    assert [hunk["id"] for hunk in scoped["hunks"]] == [one["id"], two["id"]]
    repo.put(name, b"start\n" + repeated + gap + repeated.replace(b"old", b"new") + b"end\n")
    remaining, = snapshot(repo.root, base)["files"][0]["hunks"]
    assert remaining["id"] == two["id"]
    repo.put(name, b"start\n" + repeated.replace(b"old", b"new") + gap + repeated + b"end\n")
    moved, = snapshot(repo.root, base)["files"][0]["hunks"]
    assert moved["id"] == one["id"]
    repo.put(name, b"start\n" + repeated.replace(b"old\nd", b"new\nD") + gap + repeated + b"end\n")
    only = snapshot(repo.root, base)["files"][0]["hunks"]
    assert len(only) == 1 and sum(row["t"] == "+" for row in only[0]["lines"]) == 2


def test_blanks_remain_patch_context_under_git_configuration(repo):
    repo.git("config", "diff.suppressBlankEmpty", "true")
    repo.put("file.txt", b"old\n\ncontext\n")
    base = repo.commit()
    repo.put("file.txt", b"new\n\ncontext\n")
    hunk, = snapshot(repo.root, base)["files"][0]["hunks"]
    assert hunk["lines"][2] == {"t": " ", "text": "", "old_no": 2, "new_no": 2}


@pytest.mark.skipif(os.name == "nt", reason="Uses POSIX symlinks and filenames with control characters")
def test_unusual_paths_and_symlink_type_change(repo):
    repo.put("swap", b"old\n")
    original = "café with\ttab\nand newline"
    repo.put(original, b"old\n")
    base = repo.commit()
    (repo.root / "swap").unlink()
    (repo.root / "swap").symlink_to(original)
    repo.put(original, b"new\n")
    files = file_map(snapshot(repo.root, base))
    assert files["swap"]["type_change"]
    assert len(files["swap"]["hunks"]) == 3
    assert files[original]["path"] == original
    patch = b"".join(base64.b64decode(file["patch_base64"]) for file in files.values())
    repo.git("apply", "--cached", "--binary", "--whitespace=nowarn", data=patch)
    assert repo.git("show", ":swap") == os.fsencode(original)
    assert repo.git("show", ":" + original) == b"new\n"


def test_empty_file_addition_and_deletion(repo):
    repo.put("workspace.txt", b"tracked\n")
    base = repo.commit()
    repo.put("empty", b"")
    added = snapshot(repo.root, base)["files"][0]
    assert added["status"] == "added" and added["hunks"][0]["kind"] == "file"
    base = repo.commit()
    (repo.root / "empty").unlink()
    deleted = snapshot(repo.root, base)["files"][0]
    assert deleted["status"] == "deleted" and deleted["hunks"][0]["kind"] == "file"


@pytest.mark.skipif(os.name == "nt", reason="Creating Windows directory symlinks can require special privileges")
def test_checkout_reached_through_symlink(repo):
    name = "package/module.py"
    repo.put(name, b"old\n")
    base = repo.commit()
    repo.put(name, b"new\n")
    link = repo.root.parent / "alias"
    link.symlink_to(repo.root, target_is_directory=True)
    selected = snapshot(link, base, name)["files"]
    assert selected[0]["status"] == "modified"
    assert selected[0]["hunks"][0]["lines"][-1]["text"] == "new"


@pytest.mark.skipif(os.name == "nt", reason="Windows filenames cannot contain newlines")
def test_checkout_name_ending_in_newline(repo):
    root = repo.root.parent / (repo.root.name + "\n")
    repo.root.rename(root)
    repo.root = root
    repo.put("file.txt", b"old\n")
    repo.commit()
    repo.put("file.txt", b"new\n")
    result = repo.cli("prepare", "--base", "HEAD", "--json")
    assert result.returncode == 0, result.stdout or result.stderr
    assert json.loads(result.stdout)["count"] == 1


def test_init_hunks_json_and_saved_snapshot(repo):
    repo.put("a.py", b"old\n")
    base = repo.commit()
    assert json.loads(repo.cli("init", "--base", "HEAD", "--json").stdout)["base_commit"] == base
    assert json.loads(repo.cli("init", "--base", base, "--json").stdout)["created"] is False
    repo.put("a.py", b"new\n")
    command = repo.cli("hunks", "--json")
    assert command.returncode == 0, command.stderr or command.stdout
    old_snapshot = (repo.review / "hunks.json").read_bytes()
    repo.put("a.py", b"updated after saving manifest\n")
    scoped = repo.cli("hunks", "--file", "a.py", "--json")
    assert scoped.returncode == 0, scoped.stdout or scoped.stderr
    assert json.loads(scoped.stdout)["files"][0]["hunks"][0]["lines"][-1]["text"] == "updated after saving manifest"
    assert (repo.review / "hunks.json").read_bytes() == old_snapshot
    assert not (repo.review / "decisions.json").exists()
    assert repo.cli("hunks", "--file", str(Path(repo.root).parent)).returncode != 0
