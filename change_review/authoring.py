"""Load the same authoring skill in a checkout, a wheel, or the extension."""

from importlib.resources import files
from pathlib import Path


def skill_text():
    bundled = files("change_review").joinpath("SKILL.md")
    if bundled.is_file():
        return bundled.read_text(encoding="utf-8")
    source = Path(__file__).resolve().parents[1] / ".agents" / "skills" / "changeinbox" / "SKILL.md"
    return source.read_text(encoding="utf-8")


def copy_examples(target):
    """Ship the same five complete replies with the skill and exported requests."""
    from .storage import ReviewError, write_text
    folder = target / "references"
    if folder.is_symlink():
        raise ReviewError("Skill references must stay within the request")
    folder.mkdir(exist_ok=True)
    source = files("change_review").joinpath("references")
    if not source.is_dir():
        source = Path(__file__).resolve().parents[1] / ".agents" / "skills" / "changeinbox" / "references"
    for name in ("question", "revision", "revert", "split", "merge"):
        filename = name + ".json"
        write_text(folder / filename, source.joinpath(filename).read_text(encoding="utf-8"))
