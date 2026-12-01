import os
import subprocess
import sys
from pathlib import Path

import pytest


PROJECT = Path(__file__).resolve().parents[1]


@pytest.fixture
def git_environment(monkeypatch):
    monkeypatch.setenv("GIT_CONFIG_NOSYSTEM", "1")
    monkeypatch.setenv("GIT_CONFIG_GLOBAL", os.devnull)
    monkeypatch.setenv("PYTHONDONTWRITEBYTECODE", "1")
    monkeypatch.setenv("PYTHONPATH", str(PROJECT))


class Repo:
    def __init__(self, root):
        self.root = root
        root.mkdir()
        self.git("init", "-q")
        self.git("config", "user.name", "Demo")
        self.git("config", "user.email", "demo@example.invalid")
        self.git("config", "core.autocrlf", "false")
        self.git("config", "core.safecrlf", "false")

    def git(self, *args, data=None):
        proc = subprocess.run(["git", *args], cwd=self.root, input=data, capture_output=True, check=False)
        assert proc.returncode == 0, proc.stderr
        return proc.stdout

    def commit(self, message="snapshot"):
        self.git("add", "-A")
        self.git("commit", "-qm", message)
        return self.git("rev-parse", "HEAD").decode().strip()

    def cli(self, *args, user_input=None):
        return subprocess.run(
            [sys.executable, "-m", "change_review", *args], cwd=self.root, input=user_input,
            text=True, capture_output=True, encoding="utf-8", check=False,
        )

    def put(self, path, data):
        destination = self.root / path
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination.write_bytes(data)
        return destination

    @property
    def review(self):
        return self.root / ".change-review"


@pytest.fixture
def repo(tmp_path, git_environment):
    return Repo(tmp_path / "repository with spaces")
