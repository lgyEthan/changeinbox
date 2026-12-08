"""Prepare cumulative branches from cases the reviewer has already selected."""

import re

from .git import git
from .storage import ReviewError
from .tracking import digest, owners
from .validation import approval_contracts


def dependency_batches(cards, selected):
    """Keep shared hunks and release peers in one commit, then order prerequisites."""
    selected = set(selected)
    graph = approval_contracts(cards)
    table = owners(cards)
    together = {key: set(graph[key]["peers"]) & selected for key in selected}
    for peers in table.values():
        for key in peers & selected:
            together[key].update(peers & selected)
    groups = {}
    while remaining := selected - groups.keys():
        pending = [min(remaining)]
        component = set()
        while pending:
            key = pending.pop()
            if key not in component:
                component.add(key)
                pending.extend(together[key] - component)
        batch = tuple(sorted(component))
        groups.update({key: batch for key in component})

    dependencies = {batch: set() for batch in groups.values()}
    for key in selected:
        owner = groups[key]
        dependencies[owner].update(groups[parent] for parent in graph[key]["requires"]
                                   if parent in selected and groups[parent] != owner)
    order = []
    while dependencies:
        ready = sorted(batch for batch, parents in dependencies.items() if not parents)
        if not ready:
            raise ReviewError("These release groups depend on each other. Commit them together.")
        order.extend(ready)
        for batch in ready:
            del dependencies[batch]
        for parents in dependencies.values():
            parents.difference_update(ready)
    return order


def existing_tip(root, branch, base, stages):
    oid = git(root, "rev-parse", "--verify", "--quiet", "refs/heads/" + branch, allowed=(0, 1)).strip().decode()
    if not oid:
        return None
    parent = oid
    for step in reversed(stages):
        fields = git(root, "show", "-s", "--format=%T %P", parent).strip().decode().split()
        if len(fields) != 2 or fields[0] != step["tree"]:
            raise ReviewError("The local series branch has different history. It will not be overwritten.")
        step["message"] = git(root, "show", "-s", "--format=%B", parent).decode("utf-8", "replace").strip()
        parent = fields[1]
    if parent != base:
        raise ReviewError("The local series has a different base. It will not be overwritten.")
    return oid


def extend_plan(root, base, final, cards, plan_prefix):
    batches = dependency_batches(cards, final["changes"])
    labels = {c["id"]: re.sub(r"[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]", " ", c["title"])
              for c in cards}
    selected = []
    previous = base
    stages = []
    warnings = list(final["warnings"])
    for number, batch in enumerate(batches, 1):
        selected.extend(batch)
        try:
            partial = final if number == len(batches) else plan_prefix(selected)
        except ReviewError as error:
            raise ReviewError(f"Commit {number} ({', '.join(batch)}) cannot be isolated: {error}") from error
        tree = partial["tree"]
        patch = git(root, "diff", "--no-ext-diff", "--no-textconv", "--no-color", "--no-renames",
                    "--full-index", previous, tree, "--").decode("utf-8", "replace")
        if not patch:
            raise ReviewError(f"Step {number} has no independent code change. Commit those cases together.")
        stages.append({"changes": list(batch), "tree": tree, "patch": patch,
                       "title": " + ".join(key + " " + labels[key] for key in batch),
                       "token": partial["token"]})
        for warning in partial["warnings"]:
            if warning not in final["warnings"]:
                warnings.append({**warning, "stage": number})
        previous = tree

    key = digest([base, [(s["changes"], s["tree"]) for s in stages]])
    branch = "patchhutch/stack-" + batches[-1][-1].lower() + "-" + key[:16]
    oid = existing_tip(root, branch, base, stages)
    return {**final, "branch": branch, "stages": stages, "warnings": warnings,
            "token": digest([key, final["token"], [s["token"] for s in stages], warnings]),
            "existing": oid, "message": git(root, "show", "-s", "--format=%B", oid).decode(
                "utf-8", "replace").strip() if oid else None}
