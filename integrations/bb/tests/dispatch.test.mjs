import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  realpathSync,
  writeFileSync,
  mkdtempSync,
  rmSync,
  mkdirSync,
} from "node:fs";
import { join } from "node:path";
import {
  createFakePluginHost,
  makeMessageDispatchHookContext,
} from "@get-bb/plugin-sdk/testing";
import { home, rescanAndWait } from "./plugin-home.mjs";

test("plugin rejects a synthetic key, preserves metadata and links the event", async (t) => {
  const { default: plugin } = await import("../server.ts");
  const fixture = "Test" + "Only123abc";
  const path = "/private/tmp/" + fixture;
  const text = `📝 sample\nDB_PASSWORD: '${path}'\nTOKEN=anotherExample`;
  const { bb, harness } = createFakePluginHost({
    pluginId: "ai-privacy-guard",
    settings: { enabled: true },
    sdk: {
      threads: {
        get: async () => ({ environmentId: null }),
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
  assert.deepEqual(first.presets, ["simple_file_path", "full_file_path"]);
  assert.equal(second.presets, undefined);
  assert.equal(second.location.line, 3);
  const { findingMention } = await import("../exposure.ts");
  const mention = findingMention("t", first);
  const [provider] = harness.registrations.mentionProviders;
  assert.equal(mention.provider, provider.id);
  const { context } = await provider.resolve(mention.id);
  assert.ok(context.includes(first.uuid));
  assert.match(context, /privacy_finding_context/);
  assert.match(context, /bb privacy context/);
  assert.ok(!context.includes("file_path"));
  assert.ok(!context.includes("@thread:"));
  assert.ok(!context.includes("DB_PASSWORD") && !context.includes(fixture));
  await assert.rejects(provider.resolve(mention.id + "invalid"));
  const prompt = "🔍 @" + mention.label;
  const { inspectionView } = await import("../guard.ts");
  const resource = {
    kind: "plugin",
    pluginId: "ai-privacy-guard",
    itemId: "finding:" + mention.id,
    label: mention.label,
  };
  const { eventView } = await import("../exposure.ts");
  const input = eventView({
    type: "client/turn/start",
    id: "a",
    data: { text: prompt, mentions: [{ resource }] },
  });
  const masked = inspectionView(
    prompt + "\n" + text,
    undefined,
    input.references,
  );
  assert.equal(inspectionView(prompt).text, prompt);
  assert.equal(masked.text.trimEnd().split("\n")[0].trimEnd(), "🔍 [SECRET]");
  assert.equal(
    Buffer.byteLength(masked.text),
    Buffer.byteLength(prompt + "\n" + text),
  );
  assert.equal((await dispatch(prompt)).action, "proceed");
  assert.equal((await dispatch(prompt + "\n" + text)).action, "reject");
  assert.equal(findingMention("t", { ...first, kind: fixture }), undefined);
  assert.equal(
    findingMention("t", {
      ...first,
      location: { ...first.location, source: fixture },
    }),
    undefined,
  );
  assert(!JSON.stringify(report).includes("DB_PASSWORD"));
  assert(
    !JSON.stringify([
      report,
      harness.logEntries,
      harness.realtimeSignals,
    ]).includes(fixture),
  );
  assert.deepEqual(await harness.callRpc("counts", { ids: ["t"] }), {
    t: { unique: 2, repeats: 0, failures: 0, incomplete: false },
  });
});

test("strategy inspection keeps BB's UTF-8 replacement offsets", async () => {
  const { inspectText } = await import("../guard.ts");
  const prefix = String.fromCharCode(0xd800) + " token=";
  const text = prefix + "demo";
  const { hits } = await inspectText(text, "rules", "stop", true);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].start, Buffer.byteLength(prefix));
  assert.equal(hits[0].end, Buffer.byteLength(text));
});

test("preset labels accept only distinct built-in names", async () => {
  const { presetLabels } = await import("../exposure.ts");
  assert.ok(presetLabels.safeParse(["git_hash", "checksum"]).success);
  assert.ok(presetLabels.safeParse(["unix_permissions"]).success);
  assert.ok(presetLabels.safeParse(["invisible_chars"]).success);
  for (const labels of [
    [],
    ["unknown"],
    ["uuid", "uuid"],
    ["full_file_path", "/tmp/demo"],
  ]) {
    assert.equal(presetLabels.safeParse(labels).success, false);
  }
});

test("Project hooks only probes ready folders of the selected project", async (t) => {
  const { default: plugin } = await import("../server.ts");
  const thread = { id: "thread", projectId: "project" };
  const env = {
    projectId: "project",
    hostId: "host",
    id: "env",
    status: "ready",
    path: "/demo",
  };
  const other = { ...env, projectId: "other", id: "elsewhere", path: "/other" };
  const pages = [];
  const { bb, harness } = createFakePluginHost({
    pluginId: "ai-privacy-guard",
    sdk: {
      threads: { get: async () => thread },
      projects: {
        get: async ({ projectId }) => ({ id: projectId, name: "Demo" }),
      },
      environments: {
        get: async ({ environmentId }) =>
          environmentId === env.id ? env : other,
        list: async (args) => {
          pages.push(args);
          return [
            env,
            other,
            { ...env, id: "busy", status: "creating" },
            { ...env, id: "empty", path: null },
          ];
        },
      },
    },
    experimental_callHostRpc: async ({ input }) => ({
      codex: input.operation === "codex" ? "installed" : "missing",
    }),
  });
  t.after(() => harness.lifecycle.dispose());
  plugin(bb);
  const scope = { threadId: thread.id };
  const rows = await harness.callRpc("projects", scope);
  assert.deepEqual(pages, [
    { projectId: "project", status: "ready", limit: 100, offset: 0 },
  ]);
  assert.deepEqual(
    rows.map((p) => p.path),
    ["/demo"],
  );
  assert.equal(rows[0].hooks.codex, "missing");
  const target = { ...scope, id: env.id, path: env.path, hostId: env.hostId };
  const install = (change = {}) =>
    harness.callRpc("install", { ...target, operation: "codex", ...change });
  assert.deepEqual(await install(), { codex: "installed" });
  for (const change of [
    { path: "/other" },
    { hostId: "moved" },
    { id: other.id, path: other.path },
  ]) {
    await assert.rejects(install(change));
  }
  thread.projectId = "other";
  await assert.rejects(install());
  await assert.rejects(harness.callRpc("codexTrust", target));
  thread.projectId = "";
  await assert.rejects(harness.callRpc("projects", scope));
  await assert.rejects(harness.callRpc("projects", null));
  assert.equal(pages.length, 1);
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

function predict(t) {
  const path = join(home, ".local/bin/privacy-filter");
  t.after(() => rmSync(path, { force: true }));
  return (...ranges) => {
    const findings = ranges.map(([start, end]) => ({
      category: "SECRET",
      start,
      end,
      source: "model",
      rule_id: "example",
    }));
    const response = {
      version: 1,
      status: "complete",
      engine_version: "1.0.0",
      policy_version: "0".repeat(16),
      items: [{ id: "1", status: "complete", findings }],
    };
    writeFileSync(
      path,
      "#!/bin/sh\ncat >/dev/null\nprintf '%s' '" +
        JSON.stringify(response) +
        "'\n",
      { mode: 0o700 },
    );
  };
}

test("ordered confirmation uses real overlap and explicit fallback", async (t) => {
  const { inspectText } = await import("../guard.ts");
  const model = predict(t);
  const text = "token=" + "demo";
  const confirm = (mode = "confirm", fallback = "stop", keepStrong = true) =>
    inspectText(text, mode, fallback, keepStrong);
  await assert.rejects(confirm());
  const degraded = await confirm("confirm", "rules");
  assert.equal(degraded.fallback, true);
  assert.equal(degraded.hits.length, 1);
  model();
  assert.deepEqual((await confirm()).hits, []);
  assert.deepEqual((await confirm("reverse", "stop", false)).hits, []);
  model([5, 7]);
  assert.equal((await confirm()).hits[0].category, "credential");
  model([1, 6]);
  assert.equal((await confirm()).hits.length, 0);
  assert.equal((await confirm("both")).hits.length, 2);
  assert.equal((await confirm("screen")).hits[0].category, "model_secret");
  model();
  const strong = (mode, keep) =>
    inspectText("Bearer " + "ExampleOnly", mode, "stop", keep);
  assert.equal((await strong("confirm", true)).hits.length, 1);
  assert.equal((await strong("confirm", false)).hits.length, 0);
  assert.equal((await strong("screen", false)).hits.length, 1);
  assert.equal((await confirm("screen")).hits.length, 0);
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
        get: async () => ({ environmentId: null }),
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
  assert.deepEqual((await counts())[id], {
    unique: 1,
    repeats: 1,
    failures: 0,
    incomplete: false,
  });
  const keys = result.issues.slice(1).map(issueKey);
  await harness.callRpc("suppress", { id, keys, hidden: true });
  assert.deepEqual(await counts(), {});
  assert.equal((await report()).issues.filter((i) => i.suppressed).length, 3);
  await harness.callRpc("suppress", { id, keys: [keys[0]], hidden: false });
  assert.deepEqual((await counts())[id], {
    unique: 1,
    repeats: 0,
    failures: 0,
    incomplete: false,
  });
  assert.equal((await send()).action, "reject");
  assert(!JSON.stringify(await report()).includes(text));
  await assert.rejects(
    harness.callRpc("suppress", { id, keys: ["stale"], hidden: true }),
  );
  await rescanAndWait(t, harness, id);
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

test("strategy failure stops a rules fallback and audit recovers independently", async (t) => {
  const { default: plugin } = await import("../server.ts");
  const config = join(home, ".config/ai-privacy-guard");
  mkdirSync(config, { recursive: true });
  const modules = join(config, "modules.toml");
  const program = join(home, "choose");
  writeFileSync(modules, "[inspection]\nstrategy=" + JSON.stringify(program));
  t.after(() => rmSync(modules, { force: true }));
  const thread = { id: "strategy", environmentId: null };
  const rows = [];
  const { bb, harness } = createFakePluginHost({
    pluginId: "ai-privacy-guard",
    settings: {
      enabled: true,
      dispatchMode: "both",
      dispatchFallback: "rules",
      auditMode: "screen",
      auditFallback: "rules",
    },
    sdk: {
      threads: {
        get: async () => thread,
        events: {
          list: async ({ afterSeq = 0 }) =>
            rows.filter((row) => row.seq > afterSeq),
        },
      },
    },
  });
  t.after(() => harness.lifecycle.dispose());
  plugin(bb);
  const text = "ordinary";
  async function check(seq, action) {
    const result = await harness.registrations.hooks["message.dispatch"](
      makeMessageDispatchHookContext({
        thread,
        input: { text, blocks: [{ type: "text", text }] },
      }),
    );
    assert.equal(result.action, action);
    rows.push({
      id: "e" + seq,
      seq,
      type: "item/completed",
      data: { item: { result: text } },
    });
    const audit = await harness.emitThreadEvent("experimental_thread.events", {
      thread,
      sequence: seq,
    });
    assert.deepEqual(audit.errors, []);
    return harness.callRpc("report", { id: thread.id });
  }
  const failed = await check(1, "reject");
  assert.deepEqual(failed.issues, [
    { seq: 1, kind: "incomplete", suppressed: false },
  ]);
  writeFileSync(
    program,
    `#!/usr/bin/env python3
import json, sys
q = json.load(sys.stdin)
assert q["coverage"] == "rules_fallback" and q["findings"] == []
print(json.dumps(dict(version=1, indexes=[])))
`,
    { mode: 0o700 },
  );
  const recovered = await check(2, "proceed");
  assert.equal(recovered.dispatchFallback, true);
  assert.equal(recovered.fallbacks, 1);
  assert.deepEqual(recovered.issues, failed.issues);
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

test("audit groups UTF-8 values across events and keeps failures separate", async (t) => {
  const { default: plugin } = await import("../server.ts");
  const { issueKey } = await import("../exposure.ts");
  const id = "thr_23456789ab";
  const value = "пример" + "Only123";
  const other = value.toUpperCase();
  const events = [];
  const { bb, harness } = createFakePluginHost({
    pluginId: "ai-privacy-guard",
    settings: { enabled: true },
    sdk: {
      threads: {
        get: async () => ({ environmentId: null }),
        events: {
          list: async ({ afterSeq }) => events.filter((e) => e.seq > afterSeq),
        },
      },
    },
  });
  plugin(bb);
  t.after(() => harness.lifecycle.dispose());
  async function add(text, message = false) {
    const seq = events.length + 1;
    events.push({
      id: "e" + seq,
      seq,
      type: "item/completed",
      data: message ? { type: "userMessage", text } : { result: text },
    });
    const result = await harness.emitThreadEvent("experimental_thread.events", {
      thread: { id },
      sequence: seq,
    });
    assert.deepEqual(result.errors, []);
  }
  const counts = async () =>
    (await harness.callRpc("counts", { ids: [id] }))[id];
  await add('🔍 TOKEN="' + value + '"\nPASSWORD=' + other);
  await add("SECRET=" + value + "\nTOKEN=" + value);
  await add("x".repeat(524289));
  const { issues } = await harness.callRpc("report", { id });
  assert.equal(issues.length, 5);
  assert.deepEqual(await counts(), {
    unique: 2,
    repeats: 2,
    failures: 1,
    incomplete: false,
  });
  assert.equal(typeof issues[0].group, "number");
  assert.notEqual(issues[0].group, issues[1].group);
  assert.equal(issues[0].group, issues[2].group);
  assert.equal(issues[2].group, issues[3].group);
  assert.equal(issues[4].group, undefined);
  const stored = await bb.storage.kv.get("thread:" + id);
  assert(stored.issues[0].tag);
  assert(!issues.some((issue) => "tag" in issue));
  assert(!JSON.stringify(issues).includes(stored.issues[0].tag));
  const metadata = JSON.stringify([
    stored,
    issues,
    harness.logEntries,
    harness.realtimeSignals,
  ]);
  assert(!metadata.includes(value) && !metadata.includes(other));
  await harness.callRpc("suppress", {
    id,
    keys: [issueKey(issues[2])],
    hidden: true,
  });
  assert.deepEqual(await counts(), {
    unique: 2,
    repeats: 1,
    failures: 1,
    incomplete: false,
  });
  // A provider token in an assignment triggers both the specific and generic rules.
  await add('TOKEN="ghp_' + "X".repeat(24) + '"');
  assert.deepEqual(await counts(), {
    unique: 3,
    repeats: 1,
    failures: 1,
    incomplete: false,
  });
  const { findingMention } = await import("../exposure.ts");
  const mention = findingMention(id, issues[0]);
  const beforeMention = await counts();
  const { context } = await harness.registrations.mentionProviders[0].resolve(
    mention.id,
  );
  const discussion =
    "Explain @" +
    mention.label +
    "\nContext for @" +
    mention.label +
    ' (resolved by plugin "ai-privacy-guard"):\n\n' +
    context;
  const { inspectionView } = await import("../guard.ts");
  const masked = inspectionView(discussion);
  assert.ok(!masked.text.includes(id) && !masked.text.includes(mention.label));
  assert.equal(masked.text.trim(), "Explain [SECRET]");
  assert.ok(masked.excluded.some(([start, end]) => start === 8 && end >= 16));
  assert.ok(masked.excluded.every(([start]) => start > 0));
  assert.equal(inspectionView(discussion, []).text, discussion);
  const legacy = discussion.replace(
    context,
    "Privacy Guard flagged [SECRET] in @thread:" +
      id +
      "#msg=" +
      issues[0].seq +
      ". Discuss this location without retrieving or repeating the value.",
  );
  assert.equal(inspectionView(legacy).text.trim(), "Explain [SECRET]");
  const tampered = discussion.replace(
    issues[0].uuid,
    "00000000-0000-5000-8000-000000000000",
  );
  assert.equal(inspectionView(tampered).text, tampered);
  assert.ok(
    inspectionView(discussion + "\nTOKEN=" + value).text.endsWith(
      "TOKEN=" + value,
    ),
  );
  await add(discussion, true);
  assert.deepEqual(await counts(), beforeMention);
  const previous = await bb.storage.kv.get("thread:" + id);
  previous.issues[0].tag = "previous." + previous.issues[0].tag.split(".")[1];
  await bb.storage.kv.set("thread:" + id, previous);
  assert.equal((await counts()).needsRescan, true);
  await rescanAndWait(t, harness, id);
  assert.deepEqual(await counts(), {
    unique: 3,
    repeats: 1,
    failures: 1,
    incomplete: false,
  });
  const prefix = "🔍 " + discussion + "\nTOKEN=";
  await add(prefix + value, true);
  const latest = (await harness.callRpc("report", { id })).issues.at(-1);
  assert.equal(
    latest.location.start,
    Buffer.byteLength("userMessage\n" + prefix),
  );
  assert.equal(latest.suppressed, true);
  assert.equal((await counts()).repeats, 1);
  const review = () => harness.callRpc("report", { id });
  const restore = (issue) =>
    harness.callRpc("suppress", {
      id,
      keys: [issueKey(issue)],
      hidden: false,
    });
  await restore(latest);
  await add("TOKEN=" + value + "\nTOKEN=" + other);
  const next = (await review()).issues.slice(-2);
  assert.deepEqual(
    next.map((i) => i.suppressed),
    [true, false],
  );
  await rescanAndWait(t, harness, id);
  assert.deepEqual(
    (await review()).issues.filter((i) => i.suppressed).map(issueKey),
    [issueKey(issues[2]), issueKey(next[0])],
  );
  await restore(issues[2]);
  await restore(next[0]);
  await add("TOKEN=" + value);
  assert.equal((await review()).issues.at(-1).suppressed, false);
});

test("legacy dismissals distinguish tool findings from possible one-time messages", async (t) => {
  const { default: plugin } = await import("../server.ts");
  const { issueKey } = await import("../exposure.ts");
  const rows = [];
  const { bb, harness } = createFakePluginHost({
    pluginId: "ai-privacy-guard",
    settings: { enabled: true },
    sdk: {
      threads: {
        get: async () => ({ environmentId: null }),
        events: {
          list: async ({ afterSeq }) => rows.filter((r) => r.seq > afterSeq),
        },
      },
    },
  });
  plugin(bb);
  t.after(() => harness.lifecycle.dispose());
  const id = "legacy";
  const add = async (type, value) => {
    const seq = rows.length + 1;
    rows.push({
      id: "e" + seq,
      seq,
      type: "item/completed",
      data: { type, text: "TOKEN=" + value },
    });
    await harness.emitThreadEvent("experimental_thread.events", {
      thread: { id },
      sequence: seq,
    });
  };
  const report = async (thread = id) =>
    (await harness.callRpc("report", { id: thread })).issues;
  const manual = "tool" + "Example";
  const once = "message" + "Example";
  await add("tool", manual);
  await add("userMessage", once);
  await bb.storage.kv.set("hidden:" + id, (await report()).map(issueKey));
  await add("tool", manual);
  await add("tool", once);
  assert.deepEqual(
    (await report()).map((i) => i.suppressed),
    [true, true, true, false],
  );
  await harness.emitThreadEvent("experimental_thread.events", {
    thread: { id: "other" },
    sequence: 4,
  });
  assert.equal((await report("other")).filter((i) => i.suppressed).length, 0);
  const stored = JSON.stringify(await bb.storage.kv.get("hidden:" + id));
  assert.ok(!stored.includes(manual) && !stored.includes(once));
});

test("old and mixed reports ask for a rescan instead of claiming uniqueness", async () => {
  const { groupIssues, describeCounts } = await import("../exposure.ts");
  const old = { seq: 1, kind: "token" };
  const first = { seq: 2, kind: "token", group: 0, generation: 0 };
  const second = { seq: 3, kind: "token", group: 1, generation: 1 };
  for (const issues of [
    [old, first],
    [first, second],
  ]) {
    const { counts, groups } = groupIssues(issues);
    assert.equal(groups.length, 2);
    assert.match(describeCounts(counts), /rescan/i);
    assert.doesNotMatch(describeCounts(counts), /unique/);
  }
  assert.equal(
    describeCounts(groupIssues([{ seq: 4, kind: "incomplete" }]).counts),
    "1 failed",
  );
  assert.equal(describeCounts(groupIssues([], true).counts), "scan incomplete");
});

test("only top-level BB provider UUID metadata is masked in place", async () => {
  const { eventView } = await import("../exposure.ts");
  const uuid = "00000000-0000-4000-8000-000000000001";
  const view = (value) =>
    eventView({
      id: "e",
      type: "item/completed",
      data: {
        providerThreadId: value,
        item: { result: { providerThreadId: uuid, output: uuid } },
      },
    }).text;
  assert.equal(view(uuid), [" ".repeat(36), uuid, uuid].join("\n"));
  assert.equal(view("other"), ["other", uuid, uuid].join("\n"));
});

test("dispatch and audit use trusted local project policy without applying remote paths", async (t) => {
  const { default: plugin } = await import("../server.ts");
  const path = realpathSync(mkdtempSync(join(home, "repo-")));
  const run = (bin, ...args) =>
    execFileSync(bin, args, { cwd: path, encoding: "utf8" }).trim();
  run("git", "init", "-q");
  writeFileSync(
    join(path, ".ai-privacy-guard.toml"),
    "[ignore]\nregex=['demo-[0-9]+']\n",
  );
  run("git", "add", ".ai-privacy-guard.toml");
  const id = "test";
  const thread = { id, environmentId: "env" };
  const env = { id: "env", path, status: "ready", hostId: "local" };
  const text = "token=demo-42";
  const { bb, harness } = createFakePluginHost({
    pluginId: "ai-privacy-guard",
    settings: { enabled: true },
    sdk: {
      system: { config: async () => ({ primaryHostId: "local" }) },
      environments: { get: async () => env },
      threads: {
        get: async () => thread,
        events: {
          list: async () => [
            {
              id: "event",
              seq: 1,
              type: "item/completed",
              data: { result: text },
            },
          ],
        },
      },
    },
  });
  plugin(bb);
  t.after(() => harness.lifecycle.dispose());
  const dispatch = async () =>
    (
      await harness.registrations.hooks["message.dispatch"](
        makeMessageDispatchHookContext({
          thread,
          input: { text, blocks: [{ type: "text", text }] },
        }),
      )
    ).action;
  assert.equal(await dispatch(), "reject");
  run(
    join(home, ".local/bin/privacy-guard"),
    "git",
    "policy",
    "--trust",
    run("git", "rev-parse", ":.ai-privacy-guard.toml"),
  );
  assert.equal(await dispatch(), "proceed");
  await harness.emitThreadEvent("experimental_thread.events", {
    thread,
    sequence: 1,
  });
  const report = await harness.callRpc("report", { id });
  assert.equal(report.cursor, 1);
  assert.deepEqual(report.issues, []);
  env.hostId = "remote";
  assert.equal(await dispatch(), "reject");
});

test("Git snippets travel encrypted from the host and only for the selected worktree", async (t) => {
  const { default: plugin } = await import("../server.ts");
  const { default: entry } = await import("../host.ts");
  const { experimental_createHostEntryHarness } =
    await import("@get-bb/plugin-sdk/testing/host");
  const { readSnippet } = await import("../git-snippet.ts");
  const path = realpathSync(mkdtempSync(join(home, "snippet-")));
  const sample = "Example" + "Only1234";
  execFileSync("git", ["init", "-q"], { cwd: path });
  writeFileSync(join(path, "notes"), "token=" + sample + "\n");
  execFileSync("git", ["add", "notes"], { cwd: path });
  const result = spawnSync(
    join(home, ".local/bin/privacy-guard"),
    ["git", "staged"],
    { cwd: path, detached: true },
  );
  assert.equal(result.status, 1);
  const host = experimental_createHostEntryHarness(entry);
  t.after(() => host.experimental_dispose());
  const { bb, harness } = createFakePluginHost({
    pluginId: "ai-privacy-guard",
    sdk: {
      environments: {
        get: async () => ({
          id: "active",
          path,
          status: "ready",
          hostId: "local",
        }),
      },
    },
    experimental_callHostRpc: async ({ method, input }) => {
      const response = await host.experimental_call(method, input);
      assert.ok(!JSON.stringify(response).includes(sample));
      return response;
    },
  });
  t.after(() => harness.lifecycle.dispose());
  plugin(bb);
  const {
    reviews: [request],
  } = await harness.callRpc("gitInbox", { id: "active", details: false });
  const reveal = (extra) =>
    readSnippet((publicKey) =>
      harness.callRpc("gitSnippet", {
        id: "active",
        path,
        request: request.id,
        number: 1,
        publicKey,
        ...extra,
      }),
    );
  assert.equal((await reveal({})).value, sample);
  await assert.rejects(reveal({ path: "/other" }));
  await assert.rejects(reveal({ number: 0 }));
  await assert.rejects(reveal({ start: 0, end: 1 }));
  assert.equal(harness.experimental_hostRpcCalls.length, 2);
  assert.ok(
    !JSON.stringify([
      harness.experimental_hostRpcCalls,
      harness.logEntries,
      harness.realtimeSignals,
    ]).includes(sample),
  );
});

test("Codex trust uses the selected host, excludes polling and rejects stale replies", async (t) => {
  const { default: plugin } = await import("../server.ts");
  const target = {
    id: "env",
    path: "/demo",
    hostId: "remote",
    threadId: "thread",
  };
  const env = { ...target, status: "ready", projectId: "demo" };
  const sample = "private" + "Diagnostics";
  const result = {
    UserPromptSubmit: { trust: "trusted", enabled: true },
    PreToolUse: { trust: "unknown" },
    PostToolUse: { trust: "not-listed" },
  };
  let mode = "ok";
  const { bb, harness } = createFakePluginHost({
    pluginId: "ai-privacy-guard",
    sdk: {
      threads: { get: async () => ({ id: "thread", projectId: "demo" }) },
      projects: { get: async () => ({ id: "demo", name: "Demo" }) },
      environments: { get: async () => env, list: async () => [env] },
    },
    experimental_callHostRpc: async ({ method, input, hostId }) => {
      assert.equal(hostId, "remote");
      if (method === "hooks") return { codex: "installed" };
      if (method === "gitReview") return [];
      assert.equal(method, "codexTrust");
      assert.deepEqual(input, { path: target.path });
      if (mode === "fail") throw new Error(sample);
      if (mode === "move") env.path = "/new";
      return result;
    },
  });
  t.after(() => harness.lifecycle.dispose());
  plugin(bb);
  const [row] = await harness.callRpc("projects", { threadId: "thread" });
  assert.equal(row.hostId, target.hostId);
  await harness.callRpc("gitInbox", { id: target.id, details: true });
  assert.deepEqual(
    harness.experimental_hostRpcCalls.map((x) => x.method),
    ["hooks", "gitReview", "hooks"],
  );
  const read = (change = {}, options) =>
    harness.callRpc("codexTrust", { ...target, ...change }, options);
  for (const change of [{ hostId: "local" }, { path: "/new" }, { id: "other" }])
    await assert.rejects(read(change));
  await assert.rejects(
    read({}, { experimental_caller: { kind: "plugin", pluginId: "other" } }),
  );
  assert.equal(harness.experimental_hostRpcCalls.length, 3);
  assert.deepEqual(await read(), result);
  mode = "fail";
  await assert.rejects(read(), /Trust unavailable/);
  mode = "move";
  await assert.rejects(read(), /Trust unavailable/);
  assert.ok(
    !JSON.stringify([
      harness.logEntries,
      harness.realtimeSignals,
      harness.experimental_hostRpcCalls,
    ]).includes(sample),
  );
});

test("only client launches Codex in a verified thread environment with fixed argv", async (t) => {
  const { default: plugin } = await import("../server.ts");
  const target = {
    threadId: "thread",
    id: "env",
    path: "/demo",
    hostId: "remote",
  };
  const env = { ...target, status: "ready", projectId: "project" };
  const thread = {
    projectId: "project",
    id: "thread",
    environmentId: "current",
    workEnvironmentIds: ["env"],
  };
  const starts = [];
  let move = false;
  const { bb, harness } = createFakePluginHost({
    pluginId: "ai-privacy-guard",
    sdk: {
      threads: { get: async () => thread },
      environments: { get: async () => env },
      terminals: {
        create: async (args) => {
          starts.push(args);
          return {
            id: "term_demo",
            status: "running",
            threadId: "thread",
            environmentId: "env",
            initialCwd: "/demo",
            hostId: "remote",
          };
        },
      },
    },
    experimental_callHostRpc: async ({ method, input, hostId }) => {
      assert.equal(hostId, "remote");
      assert.equal(method, "codexExecutable");
      assert.deepEqual(input, { path: target.path });
      if (move) env.path = "/new";
      return "/usr/bin/codex";
    },
  });
  t.after(() => harness.lifecycle.dispose());
  plugin(bb);
  const open = (change = {}, options) =>
    harness.callRpc("openCodex", { ...target, ...change }, options);
  assert.equal(await open(), "term_demo");
  assert.deepEqual(starts[0].scope, {
    kind: "thread",
    threadId: "thread",
    environmentId: "env",
  });
  assert.deepEqual(starts[0].start, { mode: "argv", argv: ["/usr/bin/codex"] });
  await assert.rejects(
    open({}, { experimental_caller: { kind: "plugin", pluginId: "other" } }),
  );
  for (const change of [
    { hostId: "local" },
    { path: "/new" },
    { id: "other" },
    { threadId: "other" },
    { command: "other" },
  ])
    await assert.rejects(open(change));
  thread.workEnvironmentIds = [];
  await assert.rejects(open());
  thread.environmentId = "env";
  env.status = "unavailable";
  await assert.rejects(open());
  env.status = "ready";
  move = true;
  await assert.rejects(open());
  assert.equal(starts.length, 1);
});

test("MCP audit locates only the fields delivered in the recorded event", async () => {
  const { eventView, locate } = await import("../exposure.ts");
  const item = { type: "mcpToolCall", arguments: "query", status: "completed" };
  const event = { type: "item/completed", id: "call", data: { item } };
  const inputOnly = eventView(event);
  assert(inputOnly.lines.some(({ source }) => source === "Tool input"));
  assert(!inputOnly.lines.some(({ source }) => source === "Tool output"));
  const full = eventView({
    ...event,
    data: { item: { ...item, result: "done\nexample" } },
  });
  const start = full.text.indexOf("example");
  const match = locate(full, { start, end: start + 7 });
  assert.equal(match.source, "Tool output");
  assert.equal(match.line, 2);
});

test("notify releases BB dispatch before lookup and never reports raw text", async (t) => {
  const { default: plugin } = await import("../server.ts");
  const lookup = Promise.withResolvers();
  let calls = 0;
  const { bb, harness } = createFakePluginHost({
    pluginId: "ai-privacy-guard",
    settings: {
      enabled: true,
      enforcement: "notify",
      dispatchMode: "rules",
      auditMode: "off",
    },
    sdk: {
      environments: {
        get: async () => {
          calls++;
          return lookup.promise;
        },
      },
      threads: { get: async () => ({ id: "t", projectId: "demo" }) },
      projects: { list: async () => [{ id: "demo" }] },
    },
  });
  t.after(() => harness.lifecycle.dispose());
  plugin(bb);
  const canary = "Synthetic" + "Canary";
  const send = (text, env = null) =>
    harness.registrations.hooks["message.dispatch"](
      makeMessageDispatchHookContext({
        thread: { id: "t", projectId: "demo", environmentId: env },
        project: { id: "demo" },
        origin: "plugin",
        originPluginId: "example",
        input: { text, blocks: [{ type: "text", text }] },
      }),
    );
  const report = () => harness.callRpc("report", { id: "t" });
  const history = () => harness.callRpc("submissions", { id: "t" });
  const slow = send("ordinary", "slow");
  const first = await Promise.race([
    slow,
    new Promise((resolve) => setTimeout(() => resolve(null), 300)),
  ]);
  if (!first) lookup.resolve({ id: "slow", status: "missing" });
  assert.equal(first?.action, "proceed");
  assert.equal(calls, 1);
  assert.equal((await send("Bearer " + canary)).action, "proceed");
  await t.waitFor(async () =>
    assert.equal((await report()).dispatchNotice, "finding"),
  );
  lookup.reject(new Error("private diagnostic"));
  await t.waitFor(async () =>
    assert.equal((await history()).entries[0].outcome, "warned"),
  );
  assert.equal((await send("x".repeat(524289))).action, "proceed");
  await t.waitFor(async () =>
    assert.equal((await report()).dispatchNotice, "incomplete"),
  );
  assert(
    !JSON.stringify([
      await report(),
      await history(),
      harness.realtimeSignals,
    ]).includes(canary),
  );
  assert.equal((await send("clean")).action, "proceed");
  await t.waitFor(async () =>
    assert.equal((await report()).dispatchNotice, undefined),
  );
});

test("notify limits concurrent work and drops deleted or disposed replies", async () => {
  const { Notifications } = await import("../notifications.ts");
  const changed = [];
  const notices = new Notifications((id) => changed.push(id));
  const pending = Promise.withResolvers();
  let started = 0;
  const send = (id) =>
    notices.start(
      id,
      async () => {
        started++;
        return pending.promise;
      },
      (ok) => (ok ? "finding" : "incomplete"),
    );
  for (const id of ["first", "second", "third", "fourth", "last"]) send(id);
  assert.equal(started, 4);
  assert.equal(notices.get("last"), "incomplete");
  notices.forget("second");
  pending.resolve(true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(changed, ["last", "first", "third", "fourth"]);
  assert.equal(notices.get("second"), undefined);
  send("late");
  notices.clear();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(notices.get("late"), undefined);
  assert.equal(notices.get("first"), undefined);
});

test("combining detector passes leaves standalone history off", async (t) => {
  const { existsSync } = await import("node:fs");
  const { inspectText } = await import("../guard.ts");
  predict(t)([6, 10]);
  const result = await inspectText("token=" + "demo", "both", "stop", true);
  assert.equal(result.hits.length, 1);
  assert.equal(result.hits[0].category, "credential");
  assert.equal(existsSync(join(home, ".config/ai-privacy-guard/vault")), false);
});
