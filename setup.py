from pathlib import Path
from shutil import copyfile, copytree

from setuptools import setup
from setuptools.command.build_py import build_py


class BuildWithSkill(build_py):
    def run(self):
        super().run()
        skill = Path(__file__).parent / ".agents" / "skills" / "changeinbox" / "SKILL.md"
        target = Path(self.build_lib) / "change_review"
        (target / "authoring.md").unlink(missing_ok=True)
        copyfile(skill, target / "SKILL.md")
        copytree(skill.parent / "references", target / "references", dirs_exist_ok=True)


setup(cmdclass={"build_py": BuildWithSkill})
