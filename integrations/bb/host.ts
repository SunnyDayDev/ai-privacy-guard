import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host";
import { isAbsolute, join } from "node:path";
import { realpath, lstat } from "node:fs/promises";
import { sealSnippet } from "./git-snippet.ts";
import { gitReviews, hostContract } from "./contract.ts";
import { execute, hookStatus, states } from "./guard.ts";
import { checkTrust, codexExecutable } from "./codex-host.ts";

async function metadata(path: string) {
  return lstat(path).catch((err: NodeJS.ErrnoException) => {
    if (err.code === "ENOENT") return null;
    throw new Error("Repository unavailable");
  });
}

async function repository(path: string, listing = false) {
  if (!isAbsolute(path) || (await realpath(path)) !== path)
    throw new Error("Invalid environment");
  // A thread can point at a regular folder. Never pick up a parent repo.
  const root = await metadata(join(path, ".git"));
  if (listing) {
    if (!root) return false;
    // Idle threads without review state need no subprocess. A gitfile
    // (linked worktree) always goes through the CLI to resolve its store.
    if (
      root.isDirectory() &&
      !(await metadata(join(path, ".git", "ai-privacy-guard")))
    )
      return false;
  }
  if (!root || !(root.isDirectory() || root.isFile()))
    throw new Error("Invalid repository");
  return true;
}

export default experimental_defineHostEntry({
  contract: hostContract,
  handlers: {
    codexExecutable: ({ path }) => codexExecutable(path),
    codexTrust: ({ path }, { signal }) => checkTrust(path, signal),
    async gitSnippet({ path, request, number, publicKey }) {
      await repository(path);
      const result = await execute(
        ["git", "reveal", request, String(number)],
        "",
        path,
        5000,
      );
      if (result.code !== 0) throw new Error("Snippet unavailable");
      return sealSnippet(result.body, publicKey);
    },
    async gitReview({ path, action }) {
      if (!(await repository(path, action.kind === "list"))) return [];
      const args =
        action.kind === "list" ? ["reviews"] : [action.kind, action.id];
      if (action.kind === "approve" && action.pushTo)
        args.push("--push-to", action.pushTo);
      const result = await execute(["git", ...args], "", path, 5000);
      if (result.code !== 0) throw new Error("Git review unavailable");
      return gitReviews.parse(result.body);
    },
    async hooks({ path, operation }) {
      if (!isAbsolute(path) || (await realpath(path)) !== path)
        throw new Error("Invalid environment");
      const result = await execute(
        operation === "status" ? ["status"] : ["init", operation],
        "",
        path,
        5000,
      );
      return states.parse(hookStatus.parse(result.body));
    },
  },
});
