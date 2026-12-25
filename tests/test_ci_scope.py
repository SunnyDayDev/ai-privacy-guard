"""Exercise the CI decision in disposable Git history without calling GitHub."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest


SCRIPT = Path(__file__).resolve().parents[1] / ".github" / "test-scope.sh"


class TestScope(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.env = dict(os.environ, HOME=tmp.name, GIT_CONFIG_NOSYSTEM="1",
                        GIT_AUTHOR_NAME="Test", GIT_COMMITTER_NAME="Test",
                        GIT_AUTHOR_EMAIL="test@example.org", GIT_COMMITTER_EMAIL="test@example.org",
                        GITHUB_REPOSITORY="example/project", GITHUB_REF="refs/heads/topic",
                        PATH=tmp.name + os.pathsep + os.environ["PATH"])
        self.git("init", "-q")
        self.base = self.commit("app", "original")
        self.git("update-ref", "refs/remotes/origin/main", self.base)

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.root, env=self.env, text=True).strip()

    def commit(self, path, text):
        target = self.root / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text)
        self.git("add", path)
        self.git("commit", "-qm", "synthetic")
        return self.git("rev-parse", "HEAD")

    def scope(self, **env):
        return subprocess.check_output(["bash", SCRIPT], cwd=self.root, text=True,
                                       env={**self.env, "GITHUB_EVENT_NAME": "push",
                                            "BEFORE": "", "RUN": "", **env}).strip()

    def test_push_compares_the_entire_update(self):
        spec = self.commit("openspec/changes/demo/tasks.md", "plan")
        self.assertEqual(self.scope(BEFORE="0" * 40), "specs_only=true")
        self.assertEqual(self.scope(BEFORE=self.base), "specs_only=true")
        code = self.commit("app", "new")
        self.commit("openspec/specs/demo/spec.md", "behavior")
        self.assertEqual(self.scope(BEFORE=spec), "specs_only=false")
        self.assertEqual(self.scope(BEFORE=code), "specs_only=true")
        self.assertEqual(self.scope(BEFORE="f" * 40), "specs_only=false")

    def test_move_into_specs_still_changes_code(self):
        self.root.joinpath("openspec").mkdir()
        self.git("mv", "app", "openspec/app")
        self.git("commit", "-qm", "move")
        self.assertEqual(self.scope(BEFORE=self.base), "specs_only=false")

    def test_pull_request_and_archive_after_code(self):
        spec = self.commit("openspec/changes/demo/tasks.md", "done")
        pr = dict(GITHUB_EVENT_NAME="pull_request", PR_NUMBER="12", BASE=self.base, HEAD_SHA=spec)
        self.assertEqual(self.scope(**pr), "specs_only=true")
        code = self.commit("app", "new")
        self.git("mv", "openspec/changes/demo", "openspec/changes/archive")
        pr["HEAD_SHA"] = self.commit("openspec/specs/demo/spec.md", "behavior")
        self.assertEqual(self.scope(**pr), "specs_only=false")
        pr["BEFORE"] = code
        gh = self.root / "gh"
        gh.write_text('''#!/bin/sh
[ -n "$RUN" ] || exit 1
case "$2" in
    *"event=pull_request&head_sha=$BEFORE&"*) echo "$RUN" ;;
    *) exit 1 ;;
esac
''')
        gh.chmod(0o700)
        self.assertEqual(self.scope(**pr), "specs_only=false")
        for result in [f"failure PR #12 on {self.base}", f"success PR #11 on {self.base}",
                       f"success PR #12 on {spec}", "pending"]:
            self.assertEqual(self.scope(**pr, RUN=result), "specs_only=false")
        self.assertEqual(self.scope(**pr, RUN=f"success PR #12 on {self.base}"), "specs_only=true")
