import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, symlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  createFakePluginHost,
  makeMessageDispatchHookContext,
} from "@get-bb/plugin-sdk/testing";
import { register } from "tsx/esm/api";
register();
const home = mkdtempSync(join(tmpdir(), "apg-bb-"));
process.env.HOME = home;
after(() => rmSync(home, { recursive: true }));
mkdirSync(join(home, ".local/bin"), { recursive: true });
symlinkSync(
  resolve("../../target/debug/privacy-guard"),
  join(home, ".local/bin/privacy-guard"),
);
test("plugin rejects a synthetic key, preserves metadata and links the event", async (t) => {
  const { default: plugin } = await import("../server.ts");
  const fixture = "Test" + "Only123abc";
  const text = "📝 sample\nDB_PASSWORD: " + fixture + "\nTOKEN=anotherExample";
  const { bb, harness } = createFakePluginHost({
    pluginId: "ai-privacy-guard",
    settings: { enabled: true },
    sdk: {
      threads: {
        events: {
          list: async () => [
            {
              id: "event21",
              type: "item/completed",
              seq: 21,
              data: { item: { result: text } },
            },
          ],
        },
      },
    },
  });
  t.after(async () => {
    await harness.lifecycle.dispose();
  });
  plugin(bb);
  const dispatch = async (text, files = []) =>
    harness.registrations.hooks["message.dispatch"](
      makeMessageDispatchHookContext({
        input: {
          text,
          blocks: [...(text ? [{ type: "text", text }] : []), ...files],
        },
      }),
    );
  assert.equal((await dispatch("Saved to .env")).action, "proceed");
  const files = [{ type: "localFile", path: "/unavailable/photo.png" }];
  assert.equal((await dispatch("", files)).action, "proceed");
  assert.equal((await dispatch("caption", files)).action, "proceed");
  assert.equal((await dispatch(text, files)).action, "reject");
  assert.equal((await dispatch("x".repeat(524289), files)).action, "reject");
  const result = await dispatch(text);
  assert.equal(result.action, "reject");
  assert(!JSON.stringify(result).includes(fixture));
  const event = await harness.emitThreadEvent("experimental_thread.events", {
    thread: { id: "t" },
    sequence: 21,
  });
  assert.deepEqual(event.errors, []);
  const report = await harness.callRpc("report", { id: "t" });
  assert.equal(report.issues.length, 2);
  const [first, second] = report.issues;
  assert.equal(first.seq, 21);
  assert.equal(first.kind, "credential");
  assert.equal(first.location.source, "Tool output");
  assert.equal(first.location.line, 2);
  assert.equal(second.location.line, 3);
  assert(!JSON.stringify(report).includes("DB_PASSWORD"));
  assert(
    !JSON.stringify([
      report,
      harness.logEntries,
      harness.realtimeSignals,
    ]).includes(fixture),
  );
  assert.deepEqual(await harness.callRpc("counts", { ids: ["t"] }), { t: 2 });
});

test("project setup uses the host and rejects stale paths", async (t) => {
  const { default: plugin } = await import("../server.ts");
  const env = {
    projectId: "project",
    hostId: "host",
    id: "env",
    status: "ready",
    path: "/demo",
  };
  const { bb, harness } = createFakePluginHost({
    pluginId: "ai-privacy-guard",
    sdk: {
      projects: { list: async () => [{ id: "project", name: "Demo" }] },
      environments: { list: async () => [env] },
    },
    experimental_callHostRpc: async ({ input }) => ({
      codex: input.operation === "codex" ? "installed" : "missing",
    }),
  });
  t.after(() => harness.lifecycle.dispose());
  plugin(bb);
  const [p] = await harness.callRpc("projects", null);
  assert.equal(p.hooks.codex, "missing");
  assert.deepEqual(
    await harness.callRpc("install", {
      id: p.id,
      path: p.path,
      operation: "codex",
    }),
    { codex: "installed" },
  );
  await assert.rejects(
    harness.callRpc("install", {
      id: p.id,
      path: "/other",
      operation: "codex",
    }),
  );
  assert.equal(harness.experimental_hostRpcCalls.length, 2);
});

test("Git inbox selects the current environment and rejects stale actions", async (t) => {
  const { default: plugin } = await import("../server.ts");
  const { bb, harness } = createFakePluginHost({
    pluginId: "ai-privacy-guard",
    sdk: {
      environments: {
        get: async ({ environmentId }) => ({
          id: environmentId,
          path: "/active/demo",
          status: "ready",
          hostId: "host",
        }),
      },
    },
    experimental_callHostRpc: async ({ input }) => {
      assert.equal(input.path, "/active/demo");
      return input.action ? [] : { "pre-push": "outdated" };
    },
  });
  t.after(() => harness.lifecycle.dispose());
  plugin(bb);
  assert.deepEqual(
    await harness.callRpc("gitInbox", { id: "current", details: true }),
    {
      path: "/active/demo",
      reviews: [],
      hooks: { "pre-push": "outdated" },
    },
  );
  await assert.rejects(
    harness.callRpc("gitReview", {
      id: "current",
      path: "/other/demo",
      action: { kind: "approve", id: "a".repeat(40) },
    }),
  );
  assert.equal(harness.experimental_hostRpcCalls.length, 2);
});

test("ordered confirmation uses real overlap and explicit fallback", async () => {
  const { evaluate } = await import("../policy.ts");
  const rule = { category: "credential", start: 2, end: 6, decision: "review" };
  const model = {
    category: "model_secret",
    start: 1,
    end: 3,
    decision: "review",
  };
  const calls = [];
  let neural = [];
  const check = async (detector) => {
    calls.push(detector);
    if (detector === "rules") return [rule];
    if (!neural) throw Error();
    return neural;
  };
  const confirm = (mode = "confirm", fallback = "stop", keepStrong = true) =>
    evaluate(mode, fallback, keepStrong, check);
  assert.deepEqual((await confirm()).hits, []);
  assert.deepEqual(calls.splice(0), ["rules", "model"]);
  assert.deepEqual((await confirm("reverse", "stop", false)).hits, []);
  assert.deepEqual(calls.splice(0), ["model"]);
  neural = [model];
  assert.equal((await confirm()).hits.length, 1);
  neural = [{ ...model, start: 7, end: 10 }];
  assert.equal((await confirm()).hits.length, 0);
  assert.equal((await confirm("both")).hits.length, 2);
  neural = null;
  await assert.rejects(confirm());
  const degraded = await confirm("confirm", "rules");
  assert.equal(degraded.fallback, true);
  assert.equal(degraded.hits.length, 1);
  rule.decision = "block";
  neural = [];
  assert.equal((await confirm()).hits.length, 1);
  assert.equal((await confirm("confirm", "stop", false)).hits.length, 0);
  assert.equal((await confirm("screen")).hits.length, 1);
  rule.decision = "review";
  assert.equal((await confirm("screen")).hits.length, 0);
  neural = [model];
  assert.deepEqual(
    (
      await evaluate("screen", "stop", true, async (d) =>
        d === "rules" ? [] : neural,
      )
    ).hits,
    [model],
  );
});

test("one-shot user submission, event scope, dismissal and restore", async (t) => {
  const { default: plugin } = await import("../server.ts");
  const { issueKey } = await import("../exposure.ts");
  const text = "TOKEN=" + "forExampleOnly";
  const rows = [];
  const { bb, harness } = createFakePluginHost({
    pluginId: "ai-privacy-guard",
    settings: { enabled: true },
    sdk: {
      threads: {
        events: {
          list: async ({ afterSeq = 0 }) =>
            rows.filter((r) => r.seq > afterSeq),
        },
      },
    },
  });
  plugin(bb);
  t.after(() => harness.lifecycle.dispose());
  const id = "thr_test";
  const send = (pluginId) =>
    harness.registrations.hooks["message.dispatch"](
      makeMessageDispatchHookContext({
        thread: { id },
        initiator: "user",
        input: { text, blocks: [{ type: "text", text }] },
        experimental_submission: pluginId
          ? { pluginId, data: "not-secret-once" }
          : null,
      }),
    );
  assert.equal((await send("other")).action, "reject");
  assert.equal((await send("ai-privacy-guard")).action, "proceed");
  rows.push(
    ...["userMessage", "tool", "userMessage"].map((type, i) => ({
      seq: i + 1,
      id: "e" + i,
      type: "item/completed",
      threadId: id,
      data: { item: { type, content: [{ type: "text", text }] } },
    })),
  );
  await harness.emitThreadEvent("experimental_thread.events", {
    thread: { id },
    sequence: 3,
  });
  const report = () => harness.callRpc("report", { id });
  const counts = () => harness.callRpc("counts", { ids: [id] });
  const result = await report();
  assert.deepEqual(
    result.issues.map((i) => !!i.suppressed),
    [true, false, false],
  );
  assert.equal((await counts())[id], 2);
  const keys = result.issues.slice(1).map(issueKey);
  await harness.callRpc("suppress", { id, keys, hidden: true });
  assert.deepEqual(await counts(), {});
  assert.equal((await report()).issues.filter((i) => i.suppressed).length, 3);
  await harness.callRpc("suppress", { id, keys: [keys[0]], hidden: false });
  assert.equal((await counts())[id], 1);
  assert.equal((await send()).action, "reject");
  assert(!JSON.stringify(await report()).includes(text));
  await assert.rejects(
    harness.callRpc("suppress", { id, keys: ["stale"], hidden: true }),
  );
  const before = harness.realtimeSignals.length;
  await harness.callRpc("rescan", { id });
  for (let i = 0; i < 200 && harness.realtimeSignals.length === before; i++)
    await new Promise((resolve) => setTimeout(resolve, 10));
  assert(harness.realtimeSignals.length > before);
  assert.deepEqual(
    (await report()).issues.map((i) => !!i.suppressed),
    [true, false, true],
  );
});

test("strict failure cannot be forced and rules fallback is visible", async (t) => {
  const { default: plugin } = await import("../server.ts");
  for (const dispatchFallback of ["stop", "rules"]) {
    const { bb, harness } = createFakePluginHost({
      pluginId: "ai-privacy-guard",
      settings: { enabled: true, dispatchMode: "screen", dispatchFallback },
    });
    plugin(bb);
    t.after(() => harness.lifecycle.dispose());
    const id = "thr_test";
    const result = await harness.registrations.hooks["message.dispatch"](
      makeMessageDispatchHookContext({
        thread: { id },
        initiator: "user",
        input: { text: "test", blocks: [{ type: "text", text: "test" }] },
        experimental_submission:
          dispatchFallback === "stop"
            ? { pluginId: "ai-privacy-guard", data: "not-secret-once" }
            : null,
      }),
    );
    assert.equal(
      result.action,
      dispatchFallback === "stop" ? "reject" : "proceed",
    );
    assert.equal(
      (await harness.callRpc("report", { id })).dispatchFallback,
      dispatchFallback === "rules",
    );
  }
});

test("project hook status accepts a CLI with or without a daemon", async () => {
  const { hookStatus } = await import("../guard.ts");
  const hooks = {
    codex: "installed",
    claude: "missing",
    "pre-commit": "conflict",
    "pre-push": "installed",
  };
  assert.deepEqual(hookStatus.parse(hooks), hooks);
  assert.deepEqual(
    hookStatus.parse({ ...hooks, daemon: "running", autostart: true }),
    hooks,
  );
  assert(!hookStatus.safeParse({ ...hooks, claude: "running" }).success);
});
