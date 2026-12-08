"""Conservative static hints about Python names provided by omitted edits."""

import ast
import hashlib
from collections import defaultdict

from .git import read_blobs
from .storage import ReviewError


def definitions(tree, prefix=""):
    names = {}
    for item in tree.body:
        if isinstance(item, (ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)):
            names[prefix + item.name] = item.lineno
            if isinstance(item, ast.ClassDef):
                names.update(definitions(item, prefix + item.name + "."))
        elif isinstance(item, (ast.Assign, ast.AnnAssign)):
            for target in item.targets if isinstance(item, ast.Assign) else [item.target]:
                for part in ast.walk(target):
                    if isinstance(part, ast.Name) and isinstance(part.ctx, ast.Store):
                        names[prefix + part.id] = part.lineno
        elif isinstance(item, (ast.Import, ast.ImportFrom)):
            for n in item.names:
                names[prefix + (n.asname or n.name.split(".")[0])] = item.lineno
    return names


def omitted_names(root, files, entries, owner, selected):
    candidates = [f for f in files if f["path"].endswith(".py") and f["path"] in entries
                  and entries[f["path"]].mode.startswith(b"100") and f["new_mode"].startswith("100")
                  and any(owner[h["id"]] - selected for h in f["hunks"])]
    previous = read_blobs(root, {entries[f["path"]].oid.decode() for f in candidates})
    result = {}
    for f in candidates:
        path = f["path"]
        source = root / path
        if source.is_symlink() or source.parent.resolve() != source.parent:
            raise ReviewError(f"Source path changed during dependency analysis: {path}")
        raw = source.read_bytes()
        oid = hashlib.new("sha1" if len(f["new_oid"]) == 40 else "sha256",
                          f"blob {len(raw)}\0".encode() + raw).hexdigest()
        if oid != f["new_oid"]:
            raise ReviewError(f"Source changed during dependency analysis: {path}")
        try:
            available = definitions(ast.parse(previous[entries[path].oid.decode()]))
            complete = definitions(ast.parse(raw))
        except (SyntaxError, ValueError, RecursionError, OverflowError):
            continue
        added = {row["new_no"]: owner[h["id"]] - selected
                 for h in f["hunks"] for row in h["lines"] if row["t"] == "+"}
        for symbol, line in complete.items():
            if symbol not in available and added.get(line):
                result[path, symbol] = added[line]
    return result


def module_paths(path, level, parts):
    parents = path.split("/")[:-1]
    if level > len(parents):
        return
    roots = (["/".join(parents[:len(parents) - level + 1])] if level
             else ["", "src", "/".join(parents)])
    for folder in dict.fromkeys(roots):
        stem = "/".join(filter(None, [folder, *parts]))
        yield stem + ".py"
        yield (stem + "/" if stem else "") + "__init__.py"


def symbol_warnings(path, source, missing, rows):
    if not missing:
        return []
    tree = ast.parse(source)
    aliases = defaultdict(list)
    seen, result = set(), []

    def emit(candidate, symbol, line):
        for target in sorted(missing.get((candidate, symbol), ())):
            key = candidate, symbol, target
            if key in seen:
                continue
            seen.add(key)
            row = rows[target]
            result.append({"kind": "symbol", "source": f"{path} L{line}", "target": target,
                           "reason": f"{candidate} · {symbol}", "title": row["title"],
                           "state": "stale" if row["stale"] else row["decision"]})

    def resolve(level, parts, line):
        for split in range(int(not level), len(parts)):
            for candidate in module_paths(path, level, parts[:split]):
                emit(candidate, ".".join(parts[split:]), line)

    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom):
            module = node.module.split(".") if node.module else []
            for alias in node.names:
                parts = module + [alias.name]
                aliases[alias.asname or alias.name].append((node.level, parts))
                resolve(node.level, parts, node.lineno)
        elif isinstance(node, ast.Import):
            for alias in node.names:
                parts = alias.name.split(".")
                aliases[alias.asname or parts[0]].append((0, parts if alias.asname else parts[:1]))
    instances = defaultdict(list)
    for item in ast.walk(tree):
        if isinstance(item, (ast.Assign, ast.AnnAssign)) and isinstance(item.value, ast.Call):
            factory = item.value.func
            if not isinstance(factory, ast.Name):
                continue
            for var in item.targets if isinstance(item, ast.Assign) else [item.target]:
                if isinstance(var, ast.Name):
                    instances[var.id].append(factory.id)
    for node in ast.walk(tree):
        if not isinstance(node, (ast.Name, ast.Attribute)) or not isinstance(node.ctx, ast.Load):
            continue
        tail, head = [], node
        while isinstance(head, ast.Attribute):
            tail.insert(0, head.attr)
            head = head.value
        if isinstance(head, ast.Call):
            head = head.func
        if not isinstance(head, ast.Name):
            continue
        emit(path, ".".join([head.id, *tail]), node.lineno)
        if tail:
            for name in [head.id, *instances.get(head.id, [])]:
                emit(path, ".".join([name, *tail]), node.lineno)
                for level, parts in aliases.get(name, []):
                    resolve(level, parts + tail, node.lineno)
    return result
