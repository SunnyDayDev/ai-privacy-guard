"""Cross-client Git review using only synthetic inputs and disposable clones."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

CLI = Path(__file__).resolve().parents[1] / "target/debug/privacy-guard"


@unittest.skipUnless(CLI.exists(), "build the CLI first")
class GitReview(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(dir="/tmp")
        self.addCleanup(tmp.cleanup)
        home = Path(tmp.name).resolve()
        self.repo = home / "repo"
        self.repo.mkdir()
        self.env = dict(os.environ, HOME=str(home), GIT_CONFIG_NOSYSTEM="1",
                        GIT_AUTHOR_NAME="Test", GIT_COMMITTER_NAME="Test",
                        GIT_AUTHOR_EMAIL="test@example.org", GIT_COMMITTER_EMAIL="test@example.org")
        self.config = home / ".config/ai-privacy-guard/config.toml"
        self.config.parent.mkdir(parents=True)
        self.policy = self.repo / ".ai-privacy-guard.toml"
        self.invoke("git", "init", "-q", "-b", "main")
        self.remote = home / "destination.git"
        self.invoke("git", "init", "--bare", "-q", self.remote)
        self.invoke("git", "remote", "add", "origin", self.remote)
        self.invoke(CLI, "init", "git")

    def invoke(self, *args, fail=False):
        result = subprocess.run(args, cwd=self.repo, env=self.env, start_new_session=True,
                                capture_output=True, timeout=15)
        self.assertNotIn(b"SyntheticCanary", result.stdout + result.stderr)
        self.assertEqual(result.returncode != 0, fail, result.stderr[:300])
        return result.stdout.strip()

    def cli(self, *args):
        return json.loads(self.invoke(CLI, "git", *args))

    def pending(self):
        (self.repo / "notes").write_text("password=" + "SyntheticCanary\n")
        self.invoke("git", "add", "notes")
        self.invoke("git", "commit", "-qm", "test", fail=True)
        request, = self.cli("reviews")
        self.assertFalse(request["approved"])
        self.assertEqual(request["operation"], "commit")
        self.assertEqual(request["findings"][0]["line"], 1)
        return request["id"]

    def test_partial_commit_after_temporary_index_is_gone(self):
        notes = self.repo / "notes"
        notes.write_text("before")
        self.invoke("git", "add", "notes")
        self.invoke("git", "commit", "-qm", "base")
        notes.write_text("password=" + "SyntheticCanary\n")
        partial = ("git", "commit", "-qm", "partial", "--only", "notes")
        self.invoke(*partial, fail=True)
        request, = self.cli("reviews")
        index = self.invoke("git", "write-tree")
        self.assertNotEqual(index.decode(), request["revision"])
        self.cli("approve", request["id"])
        self.assertEqual(self.invoke("git", "write-tree"), index)
        self.invoke(*partial)
        self.assertEqual(self.cli("reviews"), [])

    def test_list_does_not_need_write_access(self):
        self.pending()
        lock = self.repo / ".git/ai-privacy-guard/reviews.lock"
        lock.unlink()
        self.assertEqual(len(self.cli("reviews")), 1)
        self.assertFalse(lock.exists())

    def test_unique_prefix_and_branch_binding(self):
        key = self.pending()
        self.invoke(CLI, "git", "approve", key[:11], fail=True)
        self.invoke("git", "symbolic-ref", "HEAD", "refs/heads/another")
        self.invoke(CLI, "git", "approve", key, fail=True)
        self.invoke("git", "symbolic-ref", "HEAD", "refs/heads/main")
        self.assertTrue(self.cli("approve", key[:12])[0]["approved"])

    def test_worktree_opt_in(self):
        self.policy.write_text("[git]\nweak='block'\n")
        self.invoke("git", "add", self.policy)
        self.policy.write_text("[git]\nweak='report'\n")
        self.assertEqual(self.cli("policy")["effective"], "block")
        self.config.write_text("[git]\npolicy_source='worktree'\n")
        self.assertEqual(self.cli("policy")["effective"], "report")
        self.config.write_text(f"[git]\npolicy_source='snapshot'\n[git.projects.'{self.repo}']\npolicy_source='worktree'\n")
        self.assertEqual(self.cli("policy")["source"], "worktree")
        self.policy.unlink()
        self.policy.symlink_to(self.config)
        self.invoke(CLI, "git", "policy", fail=True)

    def test_commit_and_push(self):
        key = self.pending()
        self.cli("approve", key, "--push-to", "origin/main")
        self.invoke("git", "commit", "-qm", "test")
        grant, = self.cli("reviews")
        self.assertEqual(grant["revision"], self.invoke("git", "rev-parse", "HEAD").decode())
        self.assertTrue(grant["approved"])
        self.assertEqual(grant["operation"], "push")
        self.invoke("git", "push", "-q", "origin", "main")
        self.assertEqual(self.cli("reviews"), [])
        state = self.repo / ".git/ai-privacy-guard/reviews.json"
        self.assertEqual(state.stat().st_mode & 0o777, 0o600)
        self.assertNotIn(b"SyntheticCanary", state.read_bytes())

    def test_changed_tree_and_rejection(self):
        key = self.pending()
        self.cli("approve", key)
        (self.repo / "more").write_text("additional text")
        self.invoke("git", "add", "more")
        self.invoke("git", "commit", "-qm", "changed", fail=True)
        request, = self.cli("reviews")
        self.assertNotEqual(request["id"], key)
        self.cli("reject", request["id"])
        self.assertEqual(self.cli("reviews"), [])

    def test_push_is_scoped(self):
        self.cli("approve", self.pending(), "--push-to", "origin/main")
        self.invoke("git", "commit", "-qm", "test")
        self.invoke("git", "push", "-q", "origin", "main:other", fail=True)
        records = self.cli("reviews")
        self.assertEqual(len(records), 2)
        other = next(r for r in records if not r["approved"])
        self.cli("approve", other["id"])
        self.invoke("git", "push", "-q", "origin", "main:other")
        self.cli("clear-reviews")
        self.assertEqual(self.cli("reviews"), [])

    def test_consumed_push_grant_cannot_be_replayed(self):
        self.cli("approve", self.pending(), "--push-to", "origin/main")
        self.invoke("git", "commit", "-qm", "test")
        self.invoke("git", "push", "-q", "origin", "main")
        # Simulate the remote removing the branch without changing the commit.
        self.invoke("git", "--git-dir", self.remote, "update-ref", "-d", "refs/heads/main")
        self.invoke("git", "update-ref", "-d", "refs/remotes/origin/main")
        self.invoke("git", "push", "-q", "origin", "main", fail=True)
        request, = self.cli("reviews")
        self.assertFalse(request["approved"])

    def test_changed_push_endpoint(self):
        self.cli("approve", self.pending(), "--push-to", "origin/main")
        self.invoke("git", "commit", "-qm", "test")
        replacement = self.remote.parent / "other.git"
        self.invoke("git", "init", "--bare", "-q", replacement)
        self.invoke("git", "remote", "set-url", "origin", replacement)
        self.invoke("git", "push", "-q", "origin", "main", fail=True)
        self.assertEqual(len(self.cli("reviews")), 2)
        stored = (self.repo / ".git/ai-privacy-guard/reviews.json").read_bytes()
        self.assertNotIn(str(replacement).encode(), stored)
        self.assertNotIn(b"SyntheticCanary", stored)

    def test_approval_is_invalid_after_policy_change(self):
        self.cli("approve", self.pending())
        self.config.write_text("[git]\nweak='block'\n")
        self.invoke("git", "commit", "-qm", "changed policy", fail=True)
        request, = self.cli("reviews")
        self.assertFalse(request["approved"])

    def test_no_approval_for_hard_block_or_scanner_failure(self):
        (self.repo / "notes").write_text("-----BEGIN " + "PRIVATE KEY-----\n")
        self.invoke("git", "add", "notes")
        self.invoke("git", "commit", "-qm", "blocked", fail=True)
        self.assertEqual(self.cli("reviews"), [])
        self.config.write_text("git_worker = '/missing/test-worker'\n")
        self.invoke("git", "commit", "-qm", "incomplete", fail=True)
        self.assertEqual(self.cli("reviews"), [])

    def test_amend_invalidates_grant(self):
        self.cli("approve", self.pending(), "--push-to", "origin/main")
        self.invoke("git", "commit", "-qm", "first")
        self.invoke("git", "commit", "--amend", "-qm", "amended")
        self.invoke("git", "push", "-q", "origin", "main", fail=True)
        records = self.cli("reviews")
        self.assertEqual(len(records), 2)
        self.assertNotEqual(records[0]["revision"], records[1]["revision"])
