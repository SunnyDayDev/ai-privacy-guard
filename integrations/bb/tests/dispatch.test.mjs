import test from "node:test";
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
test("plugin rejects a synthetic key, preserves metadata and links the event", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "apg-bb-"));
  process.env.HOME = home;
  mkdirSync(join(home, ".local/bin"), { recursive: true });
  symlinkSync(
    resolve("../../target/debug/privacy-guard"),
    join(home, ".local/bin/privacy-guard"),
  );
  const { default: plugin } = await import("../server.ts");
  const fixture = "Test" + "Only123abc";
  const text = "password: " + fixture;
  const { bb, harness } = createFakePluginHost({
    pluginId: "ai-privacy-guard",
    settings: { enabled: true },
    sdk: {
      threads: {
        events: {
          list: async () => [{ seq: 21, data: { item: { result: text } } }],
        },
      },
    },
  });
  t.after(async () => {
    await harness.lifecycle.dispose();
    rmSync(home, { recursive: true });
  });
  plugin(bb);
  const dispatch = async (text) =>
    harness.registrations.hooks["message.dispatch"](
      makeMessageDispatchHookContext({
        input: { text, blocks: [{ type: "text", text }] },
      }),
    );
  assert.equal((await dispatch("Saved to .env")).action, "proceed");
  const result = await dispatch(text);
  assert.equal(result.action, "reject");
  assert(!JSON.stringify(result).includes(fixture));
  const event = await harness.emitThreadEvent("experimental_thread.events", {
    thread: { id: "t" },
    sequence: 21,
  });
  assert.deepEqual(event.errors, []);
  const report = await harness.callRpc("report", { id: "t" });
  assert.deepEqual(report.issues, [{ seq: 21, kind: "credential" }]);
  assert(
    !JSON.stringify([
      report,
      harness.logEntries,
      harness.realtimeSignals,
    ]).includes(fixture),
  );
  assert.deepEqual(await harness.callRpc("counts", { ids: ["t"] }), { t: 1 });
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
