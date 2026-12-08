"""Guards for paths whose raw working bytes cannot safely be published."""

import os
from pathlib import Path
from tempfile import TemporaryDirectory

from .git import git, worktree_files
from .storage import ReviewError


def check_filters(root, paths, tree=None):
    if not paths:
        return
    names = b"".join(os.fsencode(p) + b"\0" for p in sorted(paths))

    def inspect(*args, env=None):
        raw = git(root, "check-attr", *args, "-z", "--stdin", "filter", data=names, env=env)
        fields = raw.split(b"\0")
        if len(fields) != 3 * len(paths) + 1:
            raise ReviewError("Could not verify Git filter attributes")
        for path, value in zip(fields[::3], fields[2::3]):
            if value not in (b"unset", b"unspecified"):
                raise ReviewError(f"Git filter on {os.fsdecode(path)!r}. Use the repository's normal Git workflow "
                                  "for filtered files, including Git LFS. No case branch was published.")

    if tree is None:
        inspect()
        inspect("--cached")
    else:
        # A separate index also supports Git versions predating check-attr --source.
        with TemporaryDirectory(prefix="changeinbox-attrs-") as tmp:
            env = {**os.environ, "GIT_INDEX_FILE": str(Path(tmp) / "index")}
            git(root, "read-tree", tree, env=env)
            inspect("--cached", env=env)


def check_submodules(root, entries, files):
    paths = {p for p, entry in entries.items() if entry.mode == b"160000"}
    paths.update(f["path"] for f in files if f["new_mode"] == "160000")
    paths.update(p for p, entry in worktree_files(root).items() if entry and entry.mode == b"160000")
    for name in sorted(paths):
        folder = root / name
        if folder.is_symlink() or not folder.is_dir():
            continue
        if folder.resolve() != folder:
            raise ReviewError(f"Cannot verify submodule path {name!r}")
        if not (folder / ".git").exists():
            if any(folder.iterdir()):
                raise ReviewError(f"Cannot verify uninitialized submodule {name!r}")
            continue
        env = {k: v for k, v in os.environ.items() if not k.startswith(("GIT_DIR", "GIT_WORK_TREE",
               "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_COMMON_DIR", "GIT_PREFIX"))}
        dirty = git(folder, "status", "--porcelain=v1", "-z", "--untracked-files=all",
                    "--ignore-submodules=none", env=env)
        if dirty:
            raise ReviewError(f"Dirty submodule {name!r}. Resolve its staged, unstaged or untracked changes "
                              "inside that repository and review the resulting pointer before committing.")
