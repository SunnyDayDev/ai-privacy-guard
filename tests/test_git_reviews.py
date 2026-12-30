"""Cross-client Git review using only synthetic inputs and disposable clones."""
import json
import os
import shutil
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

    def test_vault_observes_push_without_changing_review(self):
        def vault(*args):
            return json.loads(self.invoke(CLI, "vault", *args))
        public = self.repo.parent / "reader.pub"
        info = vault("keygen", "--public-key", public, "--private-key", self.repo.parent / "reader.key")
        vault("init", "--public-key", public, "--confirm", info["fingerprint"])
        (self.repo / ".env").write_text("restricted")
        self.invoke("git", "add", ".env")
        self.invoke("git", "commit", "-qm", "reject", fail=True)
        self.assertEqual(vault("list")["records"], [])
        self.invoke("git", "rm", "-qf", ".env")
        key = self.pending()
        self.cli("approve", key, "--push-to", "origin/main")
        self.invoke("git", "commit", "-qm", "test")
        self.invoke("git", "push", "-q", "origin", "main")
        self.assertEqual(self.cli("reviews"), [])
        stages = sorted(r["event"].split(":")[0] for r in vault("list")["records"])
        self.assertEqual(stages, ["push", "staged", "staged"])

    def test_reveal_uses_reviewed_hunks_and_utf8_without_mutating_review(self):
        notes = self.repo / "notes"
        notes.write_text("outside\nold\nabove\nnear\nold\nbelow\nlast\noutside")
        self.invoke("git", "add", "notes")
        self.invoke("git", "commit", "-qm", "base")
        prefix = "пример password="
        value = "пример" + "1234"
        notes.write_text("outside\npassword=demoOne\nabove\nnear\n" + prefix +
                         value + " # sample\nbelow\nlast\noutside")
        self.invoke("git", "commit", "-qm", "partial", "--only", "notes", fail=True)
        request, = self.cli("reviews")
        key = request["id"]
        notes.write_text("unrelated")
        self.invoke("git", "add", "notes")
        store = self.repo / ".git/ai-privacy-guard/reviews.json"
        before = store.read_bytes()
        self.assertNotIn(value.encode(), before)
        snippet = self.cli("reveal", key, "2")
        self.assertEqual(snippet, dict(path="notes", line=5, before="above\nnear\n" + prefix,
                                       value=value, after=" # sample\nbelow\nlast"))
        self.assertEqual(before, store.read_bytes())
        self.invoke(CLI, "git", "reveal", key, "0", fail=True)
        self.invoke(CLI, "git", "reveal", key, "3", fail=True)
        self.invoke("git", "symbolic-ref", "HEAD", "refs/heads/another")
        self.invoke(CLI, "git", "reveal", key, "2", fail=True)

    def test_reveal_fails_closed_for_changed_locations_and_closed_requests(self):
        key = self.pending()
        store = self.repo / ".git/ai-privacy-guard/reviews.json"
        original = store.read_bytes()
        state = json.loads(original)
        state["reviews"][0]["findings"][0]["start"] += 1
        store.write_text(json.dumps(state))
        self.invoke(CLI, "git", "reveal", key, "1", fail=True)
        store.write_bytes(original)
        self.cli("approve", key)
        approved = json.loads(store.read_bytes())
        approved["reviews"][0]["findings"][0]["end"] -= 1
        store.write_text(json.dumps(approved))
        self.invoke(CLI, "git", "reveal", key, "1", fail=True)
        self.cli("reject", key)
        self.invoke(CLI, "git", "reveal", key, "1", fail=True)

    def test_inspect_approved_commit_and_revoke(self):
        value = "Demo" + "Only1234"
        (self.repo / "notes").write_text("token=" + value)
        self.invoke("git", "add", "notes")
        self.invoke("git", "commit", "-qm", "test", fail=True)
        key = self.cli("reviews")[0]["id"]
        approved = self.cli("approve", key)
        self.assertEqual(self.cli("reveal", key, "1")["value"], value)
        self.assertEqual(self.cli("reviews"), approved)
        self.cli("reject", key)
        self.invoke(CLI, "git", "reveal", key, "1", fail=True)
        self.invoke("git", "commit", "-qm", "test", fail=True)
        self.assertFalse(self.cli("reviews")[0]["approved"])

    def test_inspect_combined_grant_before_and_after_commit(self):
        value = "Demo" + "Only1234"
        (self.repo / "notes").write_text("token=" + value)
        self.invoke("git", "add", "notes")
        self.invoke("git", "commit", "-qm", "test", fail=True)
        key = self.cli("reviews")[0]["id"]
        self.cli("approve", key, "--push-to", "origin/main")
        self.assertEqual(self.cli("reveal", key, "1")["value"], value)
        self.invoke("git", "commit", "-qm", "test")
        self.invoke(CLI, "git", "reveal", key, "1", fail=True)
        grant, = self.cli("reviews")
        self.assertEqual(self.cli("reveal", grant["id"], "1")["value"], value)
        self.invoke("git", "push", "-q", "origin", "main")
        self.invoke(CLI, "git", "reveal", grant["id"], "1", fail=True)

    def test_reveal_outgoing_commit_ignores_replacement_and_worktree(self):
        notes = self.repo / "notes"
        value = "Demo" + "Only1234"
        notes.write_text("token=" + value)
        self.invoke("git", "add", "notes")
        self.invoke("git", "commit", "-qm", "test", fail=True)
        self.cli("approve", self.cli("reviews")[0]["id"])
        self.invoke("git", "commit", "-qm", "test")
        self.invoke("git", "push", "-q", "origin", "main", fail=True)
        request, = self.cli("reviews")
        notes.write_text("token=Different456")
        replacement = self.invoke("git", "hash-object", "-w", "notes").decode()
        self.invoke("git", "replace", request["findings"][0]["blob"], replacement)
        self.assertEqual(self.cli("reveal", request["id"], "1")["value"], value)

    def test_reveal_rejects_ambiguous_blob(self):
        for name in ("notes", "copy"):
            (self.repo / name).write_text("password=" + "SyntheticCanary\n")
        self.invoke("git", "add", "notes", "copy")
        self.invoke("git", "commit", "-qm", "test", fail=True)
        request, = self.cli("reviews")
        self.invoke(CLI, "git", "reveal", request["id"], "1", fail=True)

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

    def test_invalid_gitleaks_policy_is_incomplete(self):
        for bad in ["enable=[]", "enable=['--config']", "enable=['a,b']",
                    "allowlists=[{regexes=['.*']}]", "extend={path='anything'}",
                    "rules=[{id='example',regex='SyntheticCanary('}]",
                    "rules=[{id='a',regex='b'},{id='a',regex='c'}]"]:
            self.config.write_text("[gitleaks_rules]\n" + bad)
            self.invoke(CLI, "git", "policy", fail=True)

    @unittest.skipUnless(shutil.which("gitleaks"), "requires Gitleaks")
    def test_native_gitleaks_policy(self):
        self.config.write_text(f"""gitleaks='{shutil.which("gitleaks")}'
[gitleaks_rules]
enable=['custom-first']
[[gitleaks_rules.rules]]
id='custom-first'
regex='DEMO_[0-9]{{4,5}}'
""")
        self.policy.write_text("""[gitleaks_rules]
enable=['custom-first','custom-second']
[[gitleaks_rules.rules]]
id='custom-second'
regex='DEMO_[1-9]{4}'
[[gitleaks_rules.allowlists]]
target_rules=['custom-first']
regexes=['DEMO_[0-9]{4}']
""")
        def inspect(s, code):
            (self.repo / "notes").write_text(s)
            self.invoke("git", "add", "notes", self.policy)
            out = subprocess.run([CLI, "git", "staged"], cwd=self.repo, env=self.env,
                                 capture_output=True, start_new_session=True, timeout=15)
            self.assertEqual(out.returncode, code)
            self.assertNotIn(s.encode(), out.stderr + out.stdout)

        inspect("DEMO_0000", 1)
        info = self.cli("policy")
        self.assertTrue(info["pending_tuning"])
        self.assertNotIn("DEMO_", json.dumps(info))
        self.cli("policy", "--trust", info["blob"])
        inspect("DEMO_0000", 0)
        inspect("DEMO_00000", 1)
        inspect("DEMO_1234", 1)
        self.policy.write_text(self.policy.read_text().replace(",'custom-second'", ""))
        inspect("DEMO_0000", 1)
        self.cli("policy", "--trust", self.cli("policy")["blob"])
        inspect("DEMO_1234", 0)
        self.config.write_text(self.config.read_text().replace("enable=['custom-first']", "enable=['missing-rule']"))
        self.cli("policy", "--revoke")
        inspect("ordinary", 2)

    def test_conflicting_gitleaks_rule_does_not_replace_trust(self):
        self.config.write_text("[[gitleaks_rules.rules]]\nid='local-demo'\nregex='DEMO[0-9]+'\n")
        original = "[[gitleaks_rules.rules]]\nid='shared-demo'\nregex='SHARED[0-9]+'\n"
        self.policy.write_text(original)
        self.invoke("git", "add", self.policy)
        info = self.cli("policy", "--trust", self.cli("policy")["blob"])
        self.assertEqual(info["gitleaks_rules"]["custom_rules"], 2)
        self.policy.write_text(original.replace("shared-demo", "local-demo"))
        self.invoke("git", "add", self.policy)
        self.invoke(CLI, "git", "policy", "--trust", self.cli("policy")["blob"], fail=True)
        self.policy.write_text(original)
        self.invoke("git", "add", self.policy)
        self.assertTrue(self.cli("policy")["trusted"])

    def test_allowlists_require_supported_gitleaks(self):
        tool = self.repo.parent / "scanner"
        tool.write_text("#!/bin/sh\nif [ \"$1\" = version ]; then echo 8.24.0; else cat >/dev/null; fi\n")
        tool.chmod(0o700)
        self.config.write_text(f"""gitleaks='{tool}'
[[gitleaks_rules.allowlists]]
target_rules=['generic-api-key']
regexes=['test-[0-9]+']
""")
        (self.repo / "notes").write_text("ordinary")
        self.invoke("git", "add", "notes")
        self.invoke(CLI, "git", "staged", fail=True)
