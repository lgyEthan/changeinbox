"""Validate author records and project change-level review state."""

import ast
import json
import math
import re
from collections import Counter
from difflib import SequenceMatcher
from importlib.resources import files

from .hunks import HUNK_ID, SHA256, hunk_index
from .storage import ReviewError


DECISIONS = ("pending", "approved", "revise", "rejected", "hold")
ASSESSMENT = re.compile(r"개선|최적화|강화|명확해(?:진다|진|졌)|일관성|유연|\b(?:improv\w*|optimi[sz]\w*|enhanc\w*)\b", re.IGNORECASE)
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


def measured(change):
    return any(
        evidence["kind"] == "measurement" and filled(evidence.get("before")) and filled(evidence.get("after"))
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


def validate_changes(data, current):
    errors = []
    warnings = []

    def error(code, message):
        errors.append({"code": code, "message": message})

    for message in schema_errors(data):
        error("schema", message)
    if errors:
        return {"errors": errors, "warnings": warnings}

    current_ids = hunk_index(current).keys()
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
        if any(len(step["role"] + " " + step["before"]) > 70 for step in steps):
            error("walkthrough-length", f"{identifier}: role and before together exceed 70 characters")
        problem = change["problem"]
        parts = [problem["as_is"], problem["solution"]]
        parts += list(problem["trigger_example"].values()) if problem["trigger_example"] else [problem["no_example_reason"]]
        if sum(map(len, parts)) > 400:
            error("problem-length", f"{identifier}: problem text exceeds 400 characters")
        if problem.get("basis") == "measured" and not problem["trigger_example"]:
            error("problem-basis", f"{identifier}: a measured problem needs a reproduction input and results")
        if (change["tier"] == "A" or (change["tier"] == "B" and change["compare"])) and not any(
            row["changes"] == "no" for row in change["compare"]
        ):
            error("comparison-invariant", f"{identifier}: include a comparison row for what stays the same")
        for hunk_id in change["hunks"]:
            if hunk_id not in current_ids:
                error("unknown-hunk", f"{identifier}: unknown hunk {hunk_id}")
            if hunk_id in owners:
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
        for line in editorial:
            for sentence in re.split(r"(?<=[.!?])\s+|\n", line):
                if ASSESSMENT.search(sentence):
                    has_number = re.search(r"\d", re.sub(r"\bC-\d+\b", "", sentence))
                    if not has_number or not measured(change):
                        warnings.append({"code": "evaluative-wording", "message": f"{identifier}: evaluation needs a number and a measurement: {sentence}"})
        for item in change["unverified"]:
            if not filled(item.get("cmd")):
                warnings.append({"code": "unverified-command", "message": f"{identifier}: missing verification command for {item['claim']}"})
    for hunk_id in sorted(current_ids - owners.keys()):
        error("unclassified-hunk", f"{hunk_id} has no change")
    for identifier, change in changes.items():
        for key in ("requires", "conflicts"):
            for target in change[key]:
                if target not in changes:
                    error("unknown-dependency", f"{identifier}.{key}: unknown change {target}")
    for cycle in cycles(changes):
        error("dependency-cycle", f"requires cycle: {cycle}")
    return {"errors": errors, "warnings": warnings}


def parse_decisions(data, base):
    if data is None:
        return {}
    if not isinstance(data, dict) or data.get("base_commit") != base or not isinstance(data.get("decisions"), dict):
        raise ReviewError("decisions.json must contain decisions for the configured base_commit")
    records = data["decisions"]
    for identifier, record in records.items():
        if not isinstance(record, dict) or record.get("decision") not in DECISIONS:
            raise ReviewError(f"decisions.json: invalid decision for {identifier}")
        bindings = record.get("bound_hunks", [])
        if not isinstance(bindings, list):
            raise ReviewError(f"decisions.json: invalid bound_hunks for {identifier}")
        seen = set()
        for entry in bindings:
            if (not isinstance(entry, dict)
                    or not re.fullmatch(HUNK_ID, str(entry.get("id", "")))
                    or not re.fullmatch(SHA256, str(entry.get("content_sha256", "")))
                    or entry["id"] in seen):
                raise ReviewError(f"decisions.json: invalid hunk binding for {identifier}")
            seen.add(entry["id"])
        note = record.get("note")
        if record["decision"] == "revise" and (not isinstance(note, str) or not note.strip()):
            raise ReviewError(f"decisions.json: {identifier} requires a revision note")
    return records


def change_status(data, decisions, current):
    indexed = hunk_index(current)
    classified = set()
    rows = []
    for change in data["changes"]:
        identifier = change["id"]
        record = decisions.get(identifier, {})
        decision = record.get("decision", "pending")
        bindings = {item["id"]: item["content_sha256"] for item in record.get("bound_hunks", [])}
        wanted = set(change["hunks"])
        hashes = {key: indexed[key]["content_sha256"] for key in wanted & indexed.keys()}
        classified.update(hashes)
        stale = hashes.keys() != wanted or (decision != "pending" and hashes != bindings)
        overrides = record.get("overrides")
        numeric_override = isinstance(overrides, dict) and overrides.get("numeric_impact_unverified") is True
        rows.append({
            "id": identifier, "title": change["title"], "type": change["type"],
            "decision": decision, "stale": stale,
            "numeric_impact_unverified": numeric_gate(change), "numeric_override": numeric_override,
            "requires": change["requires"], "conflicts": change["conflicts"],
        })
    approved = {row["id"] for row in rows if row["decision"] == "approved" and not row["stale"]}
    violations = set()
    for row in rows:
        if row["id"] in approved:
            for required in set(row["requires"]) - approved:
                violations.add(("requires", row["id"], required))
            for conflict in set(row["conflicts"]) & approved:
                left, right = sorted((row["id"], conflict))
                violations.add(("conflicts", left, right))
    totals = Counter("stale" if row["stale"] else row["decision"] for row in rows)
    return {
        "changes": rows,
        "counts": {**{key: totals[key] for key in (*DECISIONS, "stale")}, "total": len(rows)},
        "unclassified": sorted(indexed.keys() - classified),
        "violations": [{"kind": kind, "change": source, "target": target} for kind, source, target in sorted(violations)],
    }
