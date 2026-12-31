import test, { after } from "node:test";
import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  writeFileSync,
  symlinkSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import {
  createFakePluginHost,
  makeMessageDispatchHookContext,
} from "@get-bb/plugin-sdk/testing";
import { register } from "tsx/esm/api";
register();
const home = mkdtempSync(join(tmpdir(), "apg-plugin-"));
process.env.HOME = home;
after(() => rmSync(home, { recursive: true }));
const dir = join(home, ".config/ai-privacy-guard"),
  bin = join(home, ".local/bin");
mkdirSync(dir, { recursive: true });
mkdirSync(bin, { recursive: true });
const cli = join(bin, "privacy-guard");
symlinkSync(resolve("../../target/debug/privacy-guard"), cli);
const worker = join(bin, "privacy-filter");
writeFileSync(
  worker,
  `#!/usr/bin/env python3
import json,os,re,sys
assert "APG_BB_CONTEXT" not in os.environ
data=json.load(sys.stdin)['items'][0]['text'].encode()
hits=[dict(category='SECRET',source='rule' if b'rule-only' in data else 'model',rule_id='test',start=m.start(),end=m.end()) for m in re.finditer(rb'REF-[0-9]+|[0-9a-f-]{36}',data)]
print(json.dumps(dict(version=1,status='complete',engine_version='1.0.0',policy_version='0'*16,items=[dict(id='1',status='complete',findings=hits)])))
`,
  { mode: 0o700 },
);
const project = "proj_test",
  pluginId = "sample-jobs";
const prefix = "Job [v2] · ",
  value = "REF-123456",
  text = prefix + value;
const policy = String.raw`version=1
[[bb.exceptions]]
projects=['proj_other','proj_test']
plugins=['sample-jobs']
boundaries=['dispatch','audit']
operations=['startup']
categories=['model_secret']
prefix='(?:Job|Run) \[v[0-9]+\] · '
suffix=''
presets=['uuid']
regex=['REF-[0-9]{6}']
`;
const rules = (s) => writeFileSync(join(dir, "bb.toml"), s);
const thread = {
  id: "thr_test",
  projectId: project,
  status: "pending",
  environmentId: null,
};
const block = (text) => ({ type: "text", text });
async function setup(t, settings = {}) {
  const { default: plugin } = await import("../server.ts");
  const rows = [];
  const { bb, harness } = createFakePluginHost({
    pluginId: "ai-privacy-guard",
    settings: {
      enabled: true,
      dispatchMode: "screen",
      auditMode: "screen",
      ...settings,
    },
    sdk: {
      projects: { list: async () => [{ id: project }, { id: "proj_wrong" }] },
      threads: {
        get: async ({ threadId }) => ({
          ...thread,
          id: threadId,
          projectId: threadId === "other" ? "proj_wrong" : project,
        }),
        events: {
          list: async ({ afterSeq = 0 }) =>
            rows.filter((r) => r.seq > afterSeq),
        },
      },
    },
  });
  plugin(bb);
  t.after(() => harness.lifecycle.dispose());
  const send = async (message = text, opts = {}) =>
    (
      await harness.registrations.hooks["message.dispatch"](
        makeMessageDispatchHookContext({
          thread,
          project: { id: project },
          origin: "plugin",
          originPluginId: pluginId,
          input: { text: message, blocks: [block(message)] },
          ...opts,
        }),
      )
    ).action;
  return { harness, send, rows };
}
test("only an exact attributed startup passes, including a rechecked row", async (t) => {
  const { send } = await setup(t);
  assert.equal(await send(), "reject");
  rules(policy);
  assert.equal(await send(), "proceed");
  assert.equal(await send("Run [v42] · " + crypto.randomUUID()), "proceed");
  const row = {
    threadId: thread.id,
    origin: "plugin",
    originPluginId: pluginId,
    initiator: "user",
    senderThreadId: null,
    content: [block(text)],
    payload: { kind: "inline" },
  };
  assert.equal(await send(text, { queuedMessages: [row] }), "proceed");
  for (const opts of [
    { origin: null, originPluginId: null },
    { originPluginId: "other" },
    { initiator: "system" },
    { initiator: "agent" },
    { originPluginId: "mixed" },
    { thread: { ...thread, status: "unknown" } },
    {
      input: {
        text,
        blocks: [
          block(text),
          { type: "localFile", path: "/unavailable/attachment.png" },
        ],
      },
    },
    { queuedMessages: [{ ...row, content: [block("edited")] }] },
    { attempt: "join-turn" },
    { thread: { ...thread, status: "idle" } },
    { project: { id: "proj_wrong" } },
    { queuedMessages: [row, row] },
    { queuedMessages: [{ ...row, originPluginId: "other" }] },
    {
      input: {
        text,
        blocks: [block(text), { ...block("extra"), visibility: "agent-only" }],
      },
    },
    { input: { text, blocks: [{ ...block(text), mentions: [{}] }] } },
  ])
    assert.equal(await send(text, opts), "reject");
  for (const message of [
    text + "\n",
    text + " ",
    text + value,
    "extra " + text,
    "Job v2 · " + value,
    "Job [v2] · REF-12",
  ])
    assert.equal(await send(message), "reject");
  rules(policy.replace("suffix=''", "suffix=' rev [0-9]+'"));
  assert.equal(await send(text + " rev 12"), "proceed");
  assert.equal(await send(), "reject");
  rules("version=1\n[bb]\nexceptions=[]");
  assert.equal(await send(text, { queuedMessages: [row] }), "reject");
});
test("diagnostics expire, stay project scoped and do not become exposures", async (t) => {
  const { harness, send } = await setup(t);
  rules(policy.replace("(?:Job|Run)", "("));
  assert.equal(await send(), "reject");
  assert.equal(await send("x".repeat(524289)), "reject");
  const list = (id) => harness.callRpc("submissions", { id });
  const info = await list("another");
  assert.deepEqual(
    info.entries.map((e) => e.outcome),
    ["incomplete", "blocked", "invalid"],
  );
  assert.equal(info.entries[1].kind, "model_secret");
  assert.equal(info.entries[1].plugin, pluginId);
  assert.equal(info.entries[1].line, 1);
  assert.deepEqual((await list("other")).entries, []);
  assert.deepEqual(
    (await harness.callRpc("report", { id: thread.id })).issues,
    [],
  );
  const safe = JSON.stringify([
    info,
    harness.logEntries,
    harness.realtimeSignals,
  ]);
  assert.ok(
    !safe.includes(value) && !safe.includes(prefix) && !safe.includes("REF-"),
  );
  const now = Date.now();
  t.mock.method(Date, "now", () => now + 900001);
  assert.deepEqual((await list("another")).entries, []);
});

test("preview never changes scans, rules veto matches, strict and rule provenance survive", async (t) => {
  const { send } = await setup(t, { dispatchMode: "model" });
  rules(policy);
  const context = {
    version: 1,
    project,
    plugin: pluginId,
    operation: "startup",
    delivery: "direct",
    boundary: "dispatch",
  };
  const preview = (options = {}) =>
    JSON.parse(
      execFileSync(cli, ["bb-preview"], {
        cwd: home,
        input: JSON.stringify({
          context,
          prefix,
          value,
          suffix: "",
          ...options,
        }),
      }),
    );
  assert.deepEqual(preview(), { version: 1, invalid: false, matched: [0] });
  rules(policy + "enabled=false\n");
  assert.deepEqual(preview().matched, []);
  assert.deepEqual(preview({ include_disabled: true }).matched, [0]);
  assert.equal(await send(), "reject");
  rules(policy);
  assert.throws(
    () =>
      execFileSync(cli, ["scan", "--detector", "model"], {
        cwd: home,
        input: text,
      }),
    (err) => err.status === 1 && !err.stdout.toString().includes('"bb"'),
  );
  rules(
    policy
      .replace(/prefix=.*/, "prefix='.*'")
      .replace("suffix=''", "suffix='.*'"),
  );
  for (const msg of [
    "token=" + value,
    "Authorization: Bearer " + value,
    "?sig=" + value,
    text + " REF-1",
  ])
    assert.equal(await send(msg), "reject");
  const config = join(dir, "config.toml");
  writeFileSync(config, "[profiles]\nmodel='strict'\n");
  t.after(() => rmSync(config, { force: true }));
  assert.equal(await send(), "reject");
  writeFileSync(config, "worker='" + worker + "'\n");
  const { send: configured } = await setup(t, { dispatchMode: "configured" });
  assert.equal(await configured(), "proceed");
  assert.equal(await configured("rule-only " + value), "reject");
  rules(policy.replace(/prefix=.*/, "prefix='" + "a".repeat(257) + "'"));
  assert.equal(preview().invalid, true);
  rules(policy.replace("version=1", "version=2"));
  assert.equal(preview().invalid, true);
  rmSync(join(dir, "bb.toml"));
  const copy = join(dir, "copy");
  writeFileSync(copy, policy);
  symlinkSync(copy, join(dir, "bb.toml"));
  assert.equal(preview().invalid, true);
  rmSync(join(dir, "bb.toml"));
});
test("only an attributed request gets its own audit exception", async (t) => {
  const { harness, rows } = await setup(t);
  const request = {
    originPluginId: pluginId,
    source: "spawn",
    target: { kind: "thread-start" },
    senderThreadId: null,
    initiator: "user",
    direction: "outbound",
    input: [block(text)],
  };
  async function audit(data = request, type = "client/turn/requested") {
    const seq = rows.length + 1;
    rows.push({ id: "ev" + seq, type, threadId: thread.id, seq, data });
    const result = await harness.emitThreadEvent("experimental_thread.events", {
      thread,
      sequence: seq,
    });
    assert.deepEqual(result.errors, []);
    const report = await harness.callRpc("report", { id: thread.id });
    assert.equal(report.cursor, seq);
    return report.issues.filter((i) => i.seq === seq).map((i) => i.kind);
  }
  rules(policy);
  assert.deepEqual(await audit(), []);
  assert.deepEqual(await audit({ ...request, originPluginId: "other" }), [
    "model_secret",
  ]);
  assert.deepEqual(
    await audit({ item: { type: "tool", output: text } }, "item/completed"),
    ["model_secret"],
  );
  rules(policy.replace("['dispatch','audit']", "['dispatch']"));
  assert.deepEqual(await audit(), ["model_secret"]);
  rules(policy + "delivery=['direct']\n");
  assert.deepEqual(await audit(), ["model_secret"]);
  rules(policy + "unknown=true\n");
  assert.deepEqual(await audit(), ["model_secret"]);
  assert.equal(
    (await harness.callRpc("report", { id: thread.id })).invalidExceptions,
    true,
  );
  rules(policy);
  assert.deepEqual(await audit(), []);
  assert.ok(
    !(await harness.callRpc("report", { id: thread.id })).invalidExceptions,
  );
});

test("scopes do not cross concurrent requests, operations or rules", async (t) => {
  const { send, harness } = await setup(t, { dispatchMode: "both" });
  const other = policy
    .slice(policy.indexOf("[[bb.exceptions]]"))
    .replace("sample-jobs", "other")
    .replace("startup", "followup");
  rules(policy + "delivery=['direct']\n" + other);
  const idle = { ...thread, status: "idle" };
  assert.deepEqual(
    await Promise.all([
      send(),
      send(text, { originPluginId: "other" }),
      send(text, { thread: idle }),
      send(text, { originPluginId: "other", thread: idle }),
    ]),
    ["proceed", "reject", "reject", "proceed"],
  );
  const row = {
    threadId: thread.id,
    origin: "plugin",
    originPluginId: pluginId,
    initiator: "user",
    senderThreadId: null,
    content: [block(text)],
    payload: { kind: "inline" },
  };
  assert.equal(await send(text, { queuedMessages: [row] }), "reject");
  rules(policy.replace("startup", "steer"));
  assert.equal(
    await send(text, {
      attempt: "join-turn",
      thread: { ...thread, status: "active" },
    }),
    "proceed",
  );
  const result = await harness.callRpc("submissions", { id: thread.id });
  assert.equal(result.entries[0].outcome, "excepted");
  assert.equal(result.entries[0].operation, "steer");
  rules(
    policy
      .replace(/prefix=.*/, "prefix='.*'")
      .replace("suffix=''", "suffix='.*'"),
  );
  assert.equal(await send(text + " " + value), "proceed");
  assert.equal(await send(text + " REF-1"), "reject");
});

test("older or malformed scanner responses cannot grant a plugin exception", async (t) => {
  const { send } = await setup(t, { dispatchMode: "configured" });
  const start = Buffer.byteLength(prefix);
  const mock = (bb, category = "model_secret", changes = {}) => {
    const response = {
      version: 1,
      mode: "configured",
      coverage: "configured",
      status: "complete",
      decision: "review",
      findings: [
        { category, decision: "review", start, end: start + value.length },
      ],
      bb,
      ...changes,
    };
    writeFileSync(
      cli,
      "#!/bin/sh\ncat >/dev/null\nprintf '%s' '" +
        JSON.stringify(response) +
        "'\n",
      { mode: 0o700 },
    );
  };
  rmSync(cli);
  t.after(() => {
    rmSync(cli);
    symlinkSync(resolve("../../target/debug/privacy-guard"), cli);
  });
  const result = { version: 1, invalid: false, matched: [0] };
  for (const bb of [
    undefined,
    { ...result, version: 2 },
    { ...result, matched: [1] },
    { ...result, matched: [0, 0] },
    { ...result, invalid: true },
  ]) {
    mock(bb);
    assert.equal(await send(), "reject");
  }
  for (const changes of [
    { version: undefined, coverage: undefined, mode: undefined },
    { version: 2 },
    { mode: "model" },
    { coverage: "rules_fallback" },
    { decision: "block" },
    {
      findings: [
        {
          category: "model_secret",
          decision: "review",
          start: start - 2,
          end: start,
        },
      ],
    },
  ]) {
    mock(result, "model_secret", changes);
    assert.equal(await send(), "reject");
  }
  mock(result, "credential");
  assert.equal(await send(), "reject");
  mock(result);
  assert.equal(await send(), "proceed");
  assert.equal(
    await send(text, { origin: null, originPluginId: null }),
    "reject",
  );
});
