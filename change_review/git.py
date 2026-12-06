"""Build a byte-preserving worktree snapshot using a temporary Git index."""

import hashlib
import json
import os
import stat
import subprocess
import tempfile
import zlib
from dataclasses import dataclass
from pathlib import Path

from .storage import ReviewError


RESERVED = (".change-review",)


def reserved(path):
    return path.split("/", 1)[0] in RESERVED


def git(root, *args, data=None, env=None, allowed=(0,), timeout=None):
    command = [os.environ.get("CHANGE_REVIEW_GIT", "git"), "--no-optional-locks", "-c", "core.fsmonitor=false", *args]
    result = subprocess.run(
        command, cwd=root, input=data, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        env=env, timeout=timeout, check=False,
    )
    if result.returncode not in allowed:
        reason = os.fsdecode(result.stderr).strip() or f"exit {result.returncode}"
        raise ReviewError(f"git {args[0]}: {reason}")
    return result.stdout


def top_level(cwd):
    return Path(os.fsdecode(git(cwd, "rev-parse", "--show-toplevel").removesuffix(b"\n"))).resolve()


def commit(root, name):
    return git(root, "rev-parse", "--verify", "--end-of-options", f"{name}^{{commit}}").strip().decode("ascii")


def relative_file(root, name):
    candidate = Path(os.path.abspath(root / name))
    try:
        path = candidate.relative_to(root).as_posix()
    except ValueError:
        raise ReviewError("--file must point inside the review checkout") from None
    if path == "." or reserved(path):
        raise ReviewError("--file must be a source file inside the review checkout")
    return path


@dataclass(frozen=True)
class Entry:
    mode: bytes
    oid: bytes
    skip_worktree: bool = False


def baseline(root, base):
    entries = {}
    for record in git(root, "ls-tree", "-rz", "--full-tree", base).split(b"\0"):
        if record:
            meta, name = record.split(b"\t", 1)
            mode, _, oid = meta.split()
            path = os.fsdecode(name)
            if not reserved(path):
                entries[path] = Entry(mode, oid)
    return entries


def read_blobs(root, identifiers):
    if not identifiers:
        return {}
    ordered = sorted(identifiers)
    response = git(root, "cat-file", "--batch", data="".join(oid + "\n" for oid in ordered).encode("ascii"))
    result = {}
    start = 0
    for oid in ordered:
        header_end = response.find(b"\n", start)
        fields = response[start:header_end].split() if header_end != -1 else []
        if len(fields) != 3 or fields[:2] != [oid.encode("ascii"), b"blob"] or not fields[2].isdigit():
            raise ReviewError(f"Could not read BASE blob {oid}")
        start = header_end + 1
        end = start + int(fields[2])
        if response[end:end + 1] != b"\n":
            raise ReviewError(f"Incomplete BASE blob {oid}")
        result[oid] = response[start:end]
        start = end + 1
    return result


def worktree_files(root):
    entries = {}
    unmerged = {}
    for record in git(root, "ls-files", "--stage", "-t", "-z").split(b"\0"):
        if not record:
            continue
        meta, name = record.split(b"\t", 1)
        flag, mode, oid, stage = meta.split()
        path = os.fsdecode(name)
        if reserved(path):
            continue
        entry = Entry(mode, oid, flag == b"S")
        if stage == b"0":
            entries[path] = entry
        else:
            if stage == b"2" or path not in unmerged:
                unmerged[path] = entry
    entries.update(unmerged)
    for name in git(root, "ls-files", "--others", "--exclude-standard", "-z").split(b"\0"):
        path = os.fsdecode(name).rstrip("/")
        if path and not reserved(path):
            entries.setdefault(path, None)
    return entries


def config_is_false(root, name):
    return git(root, "config", "--type=bool", "--get", name, allowed=(0, 1)).strip() == b"false"


def entry_type(root, path, entry, parents):
    """Read metadata without following directory symlinks out of the checkout."""
    absolute = root / path
    parent = absolute.parent
    if parent not in parents:
        parents[parent] = parent.resolve() == parent
    if not parents[parent]:
        return None
    try:
        mode = absolute.lstat().st_mode
    except (FileNotFoundError, NotADirectoryError):
        return b"index" if entry and entry.skip_worktree else None
    if stat.S_ISLNK(mode):
        return b"120000"
    if stat.S_ISREG(mode):
        return b"100755" if mode & stat.S_IXUSR else b"100644"
    if stat.S_ISDIR(mode):
        if (entry and entry.mode == b"160000") or (absolute / ".git").exists():
            return b"160000"
        return None
    raise ReviewError(f"Unsupported filesystem entry at {path!r}")


def write_blob(objects, algorithm, data, known):
    # Git's loose blob format preserves the working bytes without clean filters.
    header = f"blob {len(data)}\0".encode("ascii")
    digest = hashlib.new(algorithm, header)
    digest.update(data)
    oid = digest.hexdigest()
    encoded = oid.encode("ascii")
    if encoded not in known:
        directory = objects / oid[:2]
        directory.mkdir(exist_ok=True)
        compressor = zlib.compressobj()
        with (directory / oid[2:]).open("wb") as f:
            f.write(compressor.compress(header))
            f.write(compressor.compress(data))
            f.write(compressor.flush())
        known.add(encoded)
    return encoded


def worktree_entry(root, path, indexed, mode, options):
    if mode == b"index":
        return indexed
    absolute = root / path
    if mode == b"160000":
        if not (absolute / ".git").exists() and indexed:
            return indexed
        return Entry(mode, commit(absolute, "HEAD").encode("ascii"))
    if mode == b"120000":
        data = os.fsencode(os.readlink(absolute))
    else:
        if options["virtual_symlinks"] and indexed and indexed.mode == b"120000":
            mode = b"120000"
        if options["ignore_executable"] and mode != b"120000":
            mode = indexed.mode if indexed and indexed.mode in (b"100644", b"100755") else b"100644"
        data = absolute.read_bytes()
    return Entry(mode, write_blob(options["objects"], options["algorithm"], data, options["known"]))


def compare_worktree(root, base, filename=None):
    """Return one Git stream containing NUL-delimited metadata and raw patches."""
    root = root.resolve()
    old = baseline(root, base)
    indexed = worktree_files(root)
    modes = {}
    parents = {root: True}
    if filename is not None and filename in indexed:
        modes[filename] = entry_type(root, filename, indexed[filename], parents)
    single = filename in old and modes.get(filename) is not None
    if single:
        scope = {filename}
    else:
        # A new or missing path can be a rename. The paths present on both
        # sides cannot be rename candidates, so their content need not be read.
        for path, entry in indexed.items():
            if path not in modes:
                modes[path] = entry_type(root, path, entry, parents)
        live = {path for path, mode in modes.items() if mode is not None}
        scope = (old.keys() ^ live) if filename is not None else (old.keys() | live)

    common_objects = git(root, "rev-parse", "--git-path", "objects").rstrip(b"\n")
    objects_path = (root / os.fsdecode(common_objects)).resolve()
    with tempfile.TemporaryDirectory(prefix="changeinbox-git-") as tmp:
        temporary = Path(tmp)
        objects = temporary / "objects"
        objects.mkdir()
        env = dict(os.environ)
        env.update({
            "GIT_INDEX_FILE": str(temporary / "index"),
            "GIT_OBJECT_DIRECTORY": str(objects),
            "GIT_ALTERNATE_OBJECT_DIRECTORIES": json.dumps(str(objects_path), ensure_ascii=False),
        })
        options = {
            "objects": objects,
            "known": {entry.oid for entry in old.values()} | {entry.oid for entry in indexed.values() if entry},
            "algorithm": "sha256" if len(base) == 64 else "sha1",
            "virtual_symlinks": config_is_false(root, "core.symlinks"),
            "ignore_executable": config_is_false(root, "core.filemode"),
        }
        git(root, "read-tree", base, env=env)
        removed = []
        added = []
        for path in sorted(scope, key=os.fsencode):
            name = os.fsencode(path)
            mode = modes.get(path)
            if mode is None:
                removed.append(b"0 " + b"0" * len(base) + b"\t" + name + b"\0")
                continue
            entry = worktree_entry(root, path, indexed[path], mode, options)
            if entry != old.get(path):
                added.append(entry.mode + b" " + entry.oid + b"\t" + name + b"\0")
        if removed or added:
            git(root, "update-index", "-z", "--index-info", data=b"".join(removed + added), env=env)
        tree = git(root, "write-tree", env=env).strip().decode("ascii")
        return git(
            root, "-c", "diff.suppressBlankEmpty=false", "diff", "--raw", "-z", "--no-abbrev", "--binary", "--full-index",
            "--find-renames=50%", "-l0", "--no-ext-diff", "--no-textconv", "--no-color",
            "--no-color-moved", "--no-relative", "--no-indent-heuristic", "--diff-algorithm=myers",
            "--unified=3", "--inter-hunk-context=0", "--src-prefix=a/", "--dst-prefix=b/",
            "--output-indicator-new=+", "--output-indicator-old=-", "--output-indicator-context= ",
            "--ignore-submodules=none", "--submodule=short", base, tree, "--", env=env,
        )
