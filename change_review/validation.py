"""Validate author records and project change-level review state."""

import ast
import json
import math
import re
from collections import Counter
from difflib import SequenceMatcher
from importlib.resources import files

from .hunks import CHANGE_ID, HUNK_ID, SHA256, hunk_index
from .storage import ReviewError


DECISIONS = ("pending", "approved", "revise", "rejected", "hold")
ASSESSMENT = re.compile(
    r"개선|최적화(?!기|에는|에서는|에서|용|\s+(?:알고리즘|루프|도구|문제|단계|함수))"
    r"|강화|명확해(?:진다|진|졌)|일관성|유연|\b(?:improv\w*|enhanc\w*)\b"
    r"|(?a:\boptimi[sz](?:e[ds]?|ing|ations?)\b)",
    re.IGNORECASE,
)
SCHEMA = json.loads(files("change_review").joinpath("changes.schema.json").read_text(encoding="utf-8"))
FUNCTIONS = {"sqrt", "exp", "log", "sin", "cos", "abs", "min", "max"}
EXPRESSION_TOKEN = re.compile(r"\s*(?:(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|[a-z]+|[+\-*/^(),])", re.ASCII)


def has_type(value, kind):
    if kind == "number":
        return type(value) is int or (type(value) is float and math.isfinite(value))
    return type(value) is {
        "object": dict, "array": list, "string": str, "integer": int,
        "null": type(None), "boolean": bool,
    }[kind]


def schema_errors(value, schema=SCHEMA, location="$"):
    """Evaluate the JSON Schema keywords used by the bundled contract."""
    if "$ref" in schema:
        return schema_errors(value, SCHEMA["$defs"][schema["$ref"].rsplit("/", 1)[1]], location)
    errors = []
    for rule in schema.get("allOf", []):
        if "if" in rule and not schema_errors(value, rule["if"], location):
            errors.extend(schema_errors(value, rule["then"], location))
    if "oneOf" in schema:
        branches = [schema_errors(value, branch, location) for branch in schema["oneOf"]]
        if sum(not branch for branch in branches) != 1:
            errors.append(f"{location}: must match exactly one permitted form")
            if isinstance(value, dict):
                expected_type = value.get("type")
                for branch, problems in zip(schema["oneOf"], branches):
                    if "$ref" in branch:
                        definition = SCHEMA["$defs"][branch["$ref"].rsplit("/", 1)[1]]
                        if expected_type and definition.get("properties", {}).get("type", {}).get("const") == expected_type:
                            errors.extend(problems)
    if "type" in schema:
        kinds = schema["type"] if isinstance(schema["type"], list) else [schema["type"]]
        if not any(has_type(value, kind) for kind in kinds):
            return errors + [f"{location}: expected {' or '.join(kinds)}"]
    if "const" in schema and value != schema["const"]:
        errors.append(f"{location}: expected {schema['const']!r}")
    if "enum" in schema and value not in schema["enum"]:
        errors.append(f"{location}: expected one of {', '.join(schema['enum'])}")
    if isinstance(value, dict):
        properties = schema.get("properties", {})
        for key in schema.get("required", []):
            if key not in value:
                errors.append(f"{location}.{key}: required")
        for key, item in value.items():
            if key in properties:
                errors.extend(schema_errors(item, properties[key], f"{location}.{key}"))
            elif schema.get("additionalProperties") is False:
                errors.append(f"{location}.{key}: unexpected property")
    if isinstance(value, list):
        if len(value) < schema.get("minItems", 0):
            errors.append(f"{location}: expected at least {schema['minItems']} item(s)")
        if schema.get("uniqueItems") and len({json.dumps(item, sort_keys=True) for item in value}) != len(value):
            errors.append(f"{location}: duplicate items")
        if "items" in schema:
            for i, item in enumerate(value):
                errors.extend(schema_errors(item, schema["items"], f"{location}[{i}]"))
    if isinstance(value, str):
        if "maxLength" in schema and len(value) > schema["maxLength"]:
            errors.append(f"{location}: exceeds {schema['maxLength']} characters")
        if "pattern" in schema and not re.search(schema["pattern"], value):
            errors.append(f"{location}: empty or invalid format")
    if has_type(value, "number"):
        if "minimum" in schema and value < schema["minimum"]:
            errors.append(f"{location}: below {schema['minimum']}")
        if "exclusiveMinimum" in schema and value <= schema["exclusiveMinimum"]:
            errors.append(f"{location}: must be greater than {schema['exclusiveMinimum']}")
    return errors


def filled(value):
    if isinstance(value, str):
        return bool(value.strip())
    if isinstance(value, (list, dict)):
        return bool(value)
    return value is not None


QUANTITY = re.compile(r"^\s*([+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?)\s*([A-Za-z%µμÅ°][A-Za-z0-9%µμÅ°/^_-]*)?\s*$")


def comparable_quantities(before, after):
    if has_type(before, "number") and has_type(after, "number"):
        return True
    if isinstance(before, str) and isinstance(after, str):
        left, right = QUANTITY.fullmatch(before), QUANTITY.fullmatch(after)
        return bool(left and right and left[2] == right[2]
                    and math.isfinite(float(left[1])) and math.isfinite(float(right[1])))
    if isinstance(before, dict) and isinstance(after, dict):
        return any(comparable_quantities(before[key], after[key]) for key in before.keys() & after.keys())
    if isinstance(before, list) and isinstance(after, list) and len(before) == len(after):
        return any(comparable_quantities(a, b) for a, b in zip(before, after))
    return False


def measured(change):
    return any(
        evidence["kind"] == "measurement" and comparable_quantities(evidence.get("before"), evidence.get("after"))
        for evidence in (item["evidence"] for item in change["verified"])
    )


def numeric_gate(change):
    return change["numeric_impact"] != "none" and not measured(change)


def normalized_prose(text):
    return " ".join(text.casefold().split())


def cycles(changes):
    # An explicit stack keeps deep dependency chains valid.
    active = {}
    finished = set()
    for start in changes:
        if start in finished:
            continue
        path = [start]
        active[start] = 0
        stack = [iter(changes[start]["requires"])]
        while stack:
            neighbor = next(stack[-1], None)
            if neighbor is None:
                finished.add(path[-1])
                del active[path.pop()]
                stack.pop()
            elif neighbor in active:
                yield " → ".join(path[active[neighbor]:] + [neighbor])
            elif neighbor in changes and neighbor not in finished:
                active[neighbor] = len(path)
                path.append(neighbor)
                stack.append(iter(changes[neighbor]["requires"]))


def widget_errors(widget):
    if not widget:
        return
    kind = widget["type"]
    if kind == "param-plot":
        items = widget["series"] + widget["points"]
        param = widget["parameter"]
        if not param["min"] < param["max"] or not param["min"] <= param["initial"] <= param["max"]:
            yield "plot requires min < max and an initial value within the range"
        if any(not param["min"] <= point["x"] <= param["max"] for point in widget["points"]):
            yield "plot point is outside the parameter range"
        for series in widget["series"]:
            if not valid_expression(series["expression"]):
                yield f"{series['label']}: invalid plot expression"
    elif kind == "metrics-table":
        items = widget["rows"]
    else:
        items = [widget]
    for item in items:
        if item["data_kind"] == "measured" and not item.get("source"):
            yield f"{item.get('label', kind)}: measured widgets require a source"


def valid_expression(source):
    # Validate syntax only. The browser's restricted parser evaluates the plot.
    source = source.strip()
    tokens = list(EXPRESSION_TOKEN.finditer(source))
    if (not tokens or len(tokens) > 240 or sum(len(token[0]) for token in tokens) != len(source)
            or "**" in source or "//" in source or re.search(r"\(\s*\)|,\s*\)", source)):
        return False
    try:
        tree = ast.parse(source.replace("^", "**"), mode="eval")
    except (SyntaxError, ValueError):
        return False
    invoked = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Call):
            if (not isinstance(node.func, ast.Name) or node.func.id not in FUNCTIONS
                    or node.keywords or not node.args
                    or (node.func.id not in {"min", "max"} and len(node.args) != 1)):
                return False
            invoked.add(node.func)
        elif isinstance(node, ast.Name):
            if node not in invoked and node.id not in {"x", "pi"}:
                return False
        elif isinstance(node, ast.Constant):
            if not has_type(node.value, "number"):
                return False
        elif not isinstance(node, (
            ast.Expression, ast.BinOp, ast.UnaryOp, ast.Load,
            ast.Add, ast.Sub, ast.Mult, ast.Div, ast.Pow, ast.UAdd, ast.USub,
        )):
            return False
    return True


def impossible_selections(changes):
    conflicts = {tuple(sorted((key, other))) for key, card in changes.items()
                 for other in card["conflicts"] if other in changes}
    if not conflicts:
        return
    units = {}
    for key, card in changes.items():
        if card.get("release_unit"):
            units.setdefault(card["release_unit"], set()).add(key)
    for selected in changes:
        required = set()
        pending = [selected]
        while pending:
            key = pending.pop()
            if key in required or key not in changes:
                continue
            required.add(key)
            card = changes[key]
            pending.extend(card["requires"])
            pending.extend(units.get(card.get("release_unit"), set()) - required)
        for left, right in sorted(conflicts):
            if left in required and right in required:
                yield f"Selecting {selected} would include conflicting cards {left} and {right}"


def validate_changes(data, current, *, collection=False):
    errors = []
    warnings = []

    def error(code, message):
        errors.append({"code": code, "message": message})

    for message in schema_errors(data):
        error("schema", message)
    if errors:
        return {"errors": errors, "warnings": warnings}

    current_hunks = hunk_index(current)
    deleted_hunks = {hunk["id"] for file in current["files"] if file.get("new_mode") == "000000" for hunk in file["hunks"]}
    current_ids = current_hunks.keys()
    story_names = [item["name"] for item in data.get("stories", [])]
    if len(story_names) != len(set(story_names)):
        error("duplicate-story", "story names must be unique")
    changes = {}
    owners = {}
    for change in data["changes"]:
        identifier = change["id"]
        if identifier in changes:
            error("duplicate-change", f"{identifier} appears more than once")
        changes[identifier] = change
        if "stories" in data and change["story"] not in story_names:
            error("unknown-story", f"{identifier}: no description for story {change['story']}")
        steps = change["walkthrough"]
        if Counter(step["hunk"] for step in steps) != Counter(change["hunks"]):
            error("walkthrough-membership", f"{identifier}: walkthrough must contain each owned hunk exactly once")
        for step in steps:
            anchors = [step["line"]] if "line" in step else []
            anchors.extend(item["line"] for item in step.get("landmarks", []))
            if len(anchors) != len(set(anchors)):
                error("walkthrough-landmarks", f"{identifier}: repeated guide line in {step['hunk']}")
            if anchors and step["hunk"] in current_hunks:
                hunk = current_hunks[step["hunk"]]
                side = "old_no" if step["hunk"] in deleted_hunks else "new_no"
                available = {line[side] for line in hunk["lines"]}
                for anchor in anchors:
                    if anchor not in available:
                        error("walkthrough-line", f"{identifier}: guide line {anchor} is outside {step['hunk']}")
        problem = change["problem"]
        parts = [problem["as_is"], problem["solution"]]
        parts += list(problem["trigger_example"].values()) if problem["trigger_example"] else [problem["no_example_reason"]]
        if sum(map(len, parts)) > 400:
            error("problem-length", f"{identifier}: problem text exceeds 400 characters")
        if problem.get("basis") == "measured" and not problem["trigger_example"]:
            error("problem-basis", f"{identifier}: a measured problem needs a reproduction input and results")
        if not collection and (change["tier"] == "A" or (change["tier"] == "B" and change["compare"])) and not any(
            row["changes"] == "no" for row in change["compare"]
        ):
            error("comparison-invariant", f"{identifier}: include a comparison row for what stays the same")
        for hunk_id in change["hunks"]:
            if hunk_id not in current_ids:
                error("unknown-hunk", f"{identifier}: unknown hunk {hunk_id}")
            if hunk_id in owners and not collection:
                error("duplicate-hunk", f"{hunk_id} belongs to both {owners[hunk_id]} and {identifier}")
            owners[hunk_id] = identifier
        if not change["alternatives"] and not change["no_alternatives_record"]:
            error("alternatives-record", f"{identifier}: supply alternatives or set no_alternatives_record to true")
        for issue in widget_errors(change["widget"]):
            error("widget-data", f"{identifier}: {issue}")
        if numeric_gate(change):
            warnings.append({"code": "numeric-impact-unverified", "message": f"{identifier}: no Before/After measurement"})
        similarity = SequenceMatcher(None, normalized_prose(change["title"]),
                                     normalized_prose(change["headline"]["changed"]), autojunk=False).ratio()
        if similarity >= 0.8:
            warnings.append({"code": "repeated-headline", "message": f"{identifier}: title and headline.changed similarity >= 0.8"})
        editorial = [change["title"], *change["headline"].values(), change["tier_reason"], change["compat_path"] or "", *parts,
                     *(item["claim"] for item in change["verified"] + change["unverified"]),
                     *(item["how_to_verify"] for item in change["unverified"]),
                     *(step[key] for step in steps for key in ("role", "before")),
                     *(entry[key] for entry in change["compare"] for key in ("item", "before", "after")),
                     *(entry[key] for entry in change["alternatives"] for key in ("option", "rejected_because")),
                     *(entry[key] for entry in change["glossary"] for key in ("plain", "example")),
                     *(entry["fix"] for entry in change["corrections"]),
                     *(change["risk"][key] for key in ("symptom", "how_to_notice", "rollback_note"))]
        sentences = dict.fromkeys(
            sentence for line in editorial for sentence in re.split(r"(?<=[.!?])\s+|\n", line)
        )
        for sentence in sentences:
            if ASSESSMENT.search(sentence):
                has_number = re.search(r"\d", re.sub(r"\bC-\d+\b", "", sentence))
                if not has_number or not measured(change):
                    warnings.append({"code": "evaluative-wording", "message": f"{identifier}: evaluation needs a number and a measurement: {sentence}"})
        for item in change["unverified"]:
            if not filled(item.get("cmd")):
                warnings.append({"code": "unverified-command", "message": f"{identifier}: missing verification command for {item['claim']}"})
    if not collection:
        for hunk_id in sorted(current_ids - owners.keys()):
            error("unclassified-hunk", f"{hunk_id} has no change")
    for identifier, change in changes.items():
        for key in ("requires", "conflicts"):
            for target in change[key]:
                if target not in changes:
                    error("unknown-dependency", f"{identifier}.{key}: unknown change {target}")
        reasons = [item["id"] for item in change.get("require_reasons", [])]
        if len(reasons) != len(set(reasons)) or not set(reasons) <= set(change["requires"]):
            error("dependency-reason", f"{identifier}.require_reasons: supply at most one reason per prerequisite")
        if change.get("release_reason") and not change.get("release_unit"):
            error("release-reason", f"{identifier}: release_reason needs a release_unit")
        peers = [item["id"] for item in change.get("related", [])]
        if len(peers) != len(set(peers)) or identifier in peers or set(peers) - changes.keys():
            error("reading-link", f"{identifier}: each related link must name a distinct existing peer")
        answers = [item["note_id"] for item in change.get("feedback_answers", [])]
        if len(answers) != len(set(answers)):
            error("duplicate-feedback-answer", f"{identifier}: supply at most one answer per note")
    for cycle in cycles(changes):
        error("dependency-cycle", f"requires cycle: {cycle}")
    for issue in impossible_selections(changes):
        error("incompatible-selection", issue)
    return {"errors": errors, "warnings": warnings}


def _validate_binding_list(bindings, identifier, label):
    if not isinstance(bindings, list):
        raise ReviewError(f"decisions.json: invalid {label} for {identifier}")
    seen = set()
    for entry in bindings:
        if (not isinstance(entry, dict)
                or not re.fullmatch(HUNK_ID, str(entry.get("id", "")))
                or not re.fullmatch(SHA256, str(entry.get("content_sha256", "")))
                or entry["id"] in seen):
            raise ReviewError(f"decisions.json: invalid hunk binding in {label} for {identifier}")
        seen.add(entry["id"])


def parse_decisions(data, base):
    if data is None:
        return {}
    if not isinstance(data, dict) or data.get("base_commit") != base or not isinstance(data.get("decisions"), dict):
        raise ReviewError("decisions.json must contain decisions for the configured base_commit")
    records = data["decisions"]
    for identifier, record in records.items():
        if not isinstance(record, dict) or not isinstance(record.get("decision"), str) or record["decision"] not in DECISIONS:
            raise ReviewError(f"decisions.json: invalid decision for {identifier}")
        if "review_required" in record and not isinstance(record["review_required"], bool):
            raise ReviewError(f"decisions.json: invalid review_required for {identifier}")
        if "approval_contract" in record:
            contract = record["approval_contract"]
            if (not isinstance(contract, dict) or set(contract) != {"requires", "peers", "conflicts"}
                    or any(not isinstance(ids, list) or any(not isinstance(k, str)
                           or not re.fullmatch(CHANGE_ID, k) for k in ids) for ids in contract.values())):
                raise ReviewError(f"decisions.json: invalid approval_contract for {identifier}")
        _validate_binding_list(record.get("bound_hunks", []), identifier, "bound_hunks")
        note = record.get("note")
        if record["decision"] == "revise" and (not isinstance(note, str) or not note.strip()):
            raise ReviewError(f"decisions.json: {identifier} requires a revision note")
        hunk_decisions = record.get("hunk_decisions")
        if hunk_decisions is not None:
            if not isinstance(hunk_decisions, dict):
                raise ReviewError(f"decisions.json: invalid hunk_decisions for {identifier}")
            for hunk_id, entry in hunk_decisions.items():
                if (not isinstance(hunk_id, str) or not re.fullmatch(HUNK_ID, hunk_id)
                        or not isinstance(entry, dict) or not isinstance(entry.get("decision"), str)
                        or entry["decision"] not in DECISIONS
                        or not re.fullmatch(SHA256, str(entry.get("content_sha256", "")))):
                    raise ReviewError(f"decisions.json: invalid hunk_decisions entry for {identifier}/{hunk_id}")
                h_note = entry.get("note")
                if entry["decision"] == "revise" and (not isinstance(h_note, str) or not h_note.strip()):
                    raise ReviewError(f"decisions.json: {identifier}/{hunk_id} requires a revision note")
                if h_note is not None and not isinstance(h_note, str):
                    raise ReviewError(f"decisions.json: invalid hunk note for {identifier}/{hunk_id}")
        dep_hunks = record.get("dependency_hunks")
        if dep_hunks is not None:
            if not isinstance(dep_hunks, dict):
                raise ReviewError(f"decisions.json: invalid dependency_hunks for {identifier}")
            for dep_id, bindings in dep_hunks.items():
                if not isinstance(dep_id, str) or not re.fullmatch(CHANGE_ID, dep_id):
                    raise ReviewError(f"decisions.json: invalid dependency_hunks key for {identifier}")
                _validate_binding_list(bindings, identifier, f"dependency_hunks.{dep_id}")
    return records


def _hunk_locations(snapshot):
    result = {}
    for file in snapshot.get("files", []):
        path = file.get("path")
        old_path = file.get("old_path")
        for hunk in file.get("hunks", []):
            result[hunk["id"]] = {**hunk, "path": path, "old_path": old_path}
    return result


def hunks_overlap(before, after):
    if not isinstance(before, dict) or not isinstance(after, dict):
        return False
    if (before.get("path") != after.get("path")
            or before.get("old_path") != after.get("old_path")
            or before.get("kind") != after.get("kind")):
        return False
    if before.get("kind") != "text":
        return True
    b_start, b_lines = before.get("old_start"), before.get("old_lines")
    a_start, a_lines = after.get("old_start"), after.get("old_lines")
    if not all(type(v) is int for v in (b_start, b_lines, a_start, a_lines)):
        return False
    return b_start < a_start + max(1, a_lines) and a_start < b_start + max(1, b_lines)


def hunk_states_for_change(change, record, locations):
    """Compute per-hunk review states for a single change."""
    decision = record.get("decision", "pending")
    bindings = {item["id"]: item["content_sha256"] for item in record.get("bound_hunks", [])}
    hunk_decisions = record.get("hunk_decisions") or {}
    wanted = set(change["hunks"])
    orphaned_decisions = [
        (hid, entry) for hid, entry in hunk_decisions.items()
        if hid not in wanted and entry.get("decision") != "pending"
    ]
    orphaned_approved = [
        part for part in (record.get("approved_hunks") or [])
        if isinstance(part, dict) and part.get("id") not in wanted
    ]
    states = {}
    for hid in change["hunks"]:
        part = locations.get(hid)
        hrec = hunk_decisions.get(hid)
        bound = bindings.get(hid)
        if part is None:
            states[hid] = "stale" if (hrec and hrec.get("decision") != "pending") or decision != "pending" else "pending"
            continue
        sha = part["content_sha256"]
        if hrec and hrec.get("decision") != "pending":
            states[hid] = hrec["decision"] if hrec.get("content_sha256") == sha else "stale"
        elif decision != "pending":
            states[hid] = decision if bound == sha else "stale"
        else:
            replaced = any(
                hunks_overlap(entry.get("approved_hunk") or entry, part)
                for _, entry in orphaned_decisions
            ) or any(hunks_overlap(old_part, part) for old_part in orphaned_approved)
            states[hid] = "stale" if replaced else "pending"
    has_orphaned_approval = any(
        entry.get("decision") == "approved" for _, entry in orphaned_decisions
    )
    return states, has_orphaned_approval


def approval_contracts(cards):
    """Only release constraints affect an approval. Reading links and wording are independent."""
    conflicts = {c["id"]: set(c["conflicts"]) for c in cards}
    units = {}
    for card in cards:
        if card.get("release_unit"):
            units.setdefault(card["release_unit"], set()).add(card["id"])
        for other in card["conflicts"]:
            if other in conflicts:
                conflicts[other].add(card["id"])
    return {c["id"]: {
        "requires": sorted(c["requires"]),
        "peers": sorted(units.get(c.get("release_unit"), set()) - {c["id"]}),
        "conflicts": sorted(conflicts[c["id"]]),
    } for c in cards}


def dependency_ids(key, contracts):
    visited = set()
    pending = [key]
    while pending:
        current = pending.pop()
        if current in visited:
            continue
        visited.add(current)
        if current in contracts:
            pending.extend(contracts[current]["requires"])
            pending.extend(contracts[current]["peers"])
    return visited - {key}


def change_status(data, decisions, current):
    indexed = hunk_index(current)
    locations = _hunk_locations(current)
    classified = set()
    rows = []
    by_id = {}
    units = {}
    current_hashes_by_card = {}
    contracts = approval_contracts(data["changes"])
    for change in data["changes"]:
        identifier = change["id"]
        record = decisions.get(identifier, {})
        decision = record.get("decision", "pending")
        bindings = {item["id"]: item["content_sha256"] for item in record.get("bound_hunks", [])}
        wanted = set(change["hunks"])
        hashes = {key: indexed[key]["content_sha256"] for key in wanted & indexed.keys()}
        current_hashes_by_card[identifier] = hashes
        classified.update(hashes)
        h_states, has_orphaned_approval = hunk_states_for_change(change, record, locations)
        h_counts = Counter(h_states.values())
        contract_changed = ("approval_contract" in record and record["approval_contract"] != contracts[identifier])
        if decision == "rejected" and hashes == bindings:
            # Old releases could leave historical step approvals on a fresh rejection.
            h_states = {hid: "rejected" for hid in wanted}
            h_counts = Counter(h_states.values())
            has_orphaned_approval = False
            contract_changed = False
        direct_stale = (
            contract_changed or (decision != "rejected" and record.get("review_required") is True)
            or hashes.keys() != wanted
            or (decision != "pending" and hashes != bindings)
            or any(state == "stale" for state in h_states.values())
            or has_orphaned_approval
        )
        overrides = record.get("overrides")
        numeric_override = isinstance(overrides, dict) and overrides.get("numeric_impact_unverified") is True
        row = {
            "id": identifier, "title": change["title"], "type": change["type"],
            "decision": decision, "stale": direct_stale, "direct_stale": direct_stale,
            "stale_causes": [],
            "hunk_states": h_states,
            "hunk_counts": {**{key: h_counts[key] for key in (*DECISIONS, "stale")}, "total": len(change["hunks"])},
            "numeric_impact_unverified": numeric_gate(change), "numeric_override": numeric_override,
            "requires": change["requires"], "conflicts": change["conflicts"],
        }
        if "release_unit" in change:
            unit = change["release_unit"]
            row["release_unit"] = unit
            units.setdefault(unit, []).append(identifier)
        rows.append(row)
        by_id[identifier] = row

    # Check stored dependency_hunks snapshots on approved / partially-approved cards
    # so a dependent stays stale even if the edited prerequisite is re-approved first.
    def has_approval(row):
        return row["decision"] == "approved" or row["hunk_counts"]["approved"] > 0

    causes = {row["id"]: set() for row in rows}
    for row in rows:
        identifier = row["id"]
        if not has_approval(row):
            continue
        dep_snapshots = decisions.get(identifier, {}).get("dependency_hunks") or {}
        if "dependency_hunks" in decisions.get(identifier, {}):
            causes[identifier].update(set(dep_snapshots) ^ dependency_ids(identifier, contracts))
        for dep_id, saved_bindings in dep_snapshots.items():
            if dep_id not in current_hashes_by_card:
                causes[identifier].add(dep_id)
                continue
            saved_map = {item["id"]: item["content_sha256"] for item in saved_bindings}
            if saved_map != current_hashes_by_card[dep_id]:
                causes[identifier].add(dep_id)

    # Propagate stale transitively across requires and release_unit dependencies.
    dep_targets = {}
    for row in rows:
        targets = set(row["requires"])
        unit = row.get("release_unit")
        if unit:
            targets.update(member for member in units.get(unit, []) if member != row["id"])
        dep_targets[row["id"]] = targets

    for row in rows:
        if causes[row["id"]]:
            row["stale"] = True

    changed = True
    while changed:
        changed = False
        for row in rows:
            identifier = row["id"]
            if not has_approval(row):
                continue
            for dep_id in dep_targets[identifier]:
                target_row = by_id.get(dep_id)
                if target_row and target_row["stale"]:
                    if dep_id not in causes[identifier]:
                        causes[identifier].add(dep_id)
                        changed = True
                    if not row["stale"]:
                        row["stale"] = True
                        changed = True

    for row in rows:
        row["stale_causes"] = sorted(causes[row["id"]])

    approved = {row["id"] for row in rows if row["decision"] == "approved" and not row["stale"]}
    violations = set()
    for row in rows:
        if row["id"] in approved:
            for required in set(row["requires"]) - approved:
                violations.add(("requires", row["id"], required))
            for conflict in set(row["conflicts"]) & approved:
                left, right = sorted((row["id"], conflict))
                violations.add(("conflicts", left, right))
    issues = [{"kind": kind, "change": source, "target": target} for kind, source, target in sorted(violations)]
    for unit, members in units.items():
        accepted = next((member for member in members if member in approved), None)
        if accepted is not None:
            issues.extend({"kind": "release_unit", "change": accepted, "target": member, "release_unit": unit}
                          for member in members if member not in approved)
    totals = Counter("stale" if row["stale"] else row["decision"] for row in rows)
    return {
        "changes": rows,
        "counts": {**{key: totals[key] for key in (*DECISIONS, "stale")}, "total": len(rows)},
        "unclassified": sorted(indexed.keys() - classified),
        "violations": issues,
    }


def describe_violation(issue):
    if issue["kind"] == "release_unit":
        return (f"{issue['change']} and {issue['target']} belong to release unit {issue['release_unit']!r}. To release, "
                "approve or reject all members")
    return f"{issue['change']}: {issue['kind']} {issue['target']}"
