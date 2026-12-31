import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { home, rescanAndWait } from "./plugin-home.mjs";

const cli = (...args) =>
  JSON.parse(
    execFileSync(join(home, ".local/bin/privacy-guard"), ["vault", ...args], {
      cwd: home,
      encoding: "utf8",
    }),
  );

test("CLI owns adopted reports, backfill, cleanup and deletion", async (t) => {
  const { default: plugin } = await import("../server.ts");
  const { fingerprint } = cli(
    "keygen",
    "--private-key",
    "test.key",
    "--public-key",
    "test.pub",
  );
  const vault = cli(
    "init",
    "--public-key",
    "test.pub",
    "--confirm",
    fingerprint,
  ).id;
  const id = "vault_test";
  const events = [];
  const { bb, harness } = createFakePluginHost({
    pluginId: "ai-privacy-guard",
    settings: { enabled: true },
    sdk: {
      threads: {
        get: async () => ({ id, environmentId: null }),
        events: {
          list: async ({ afterSeq = 0 }) =>
            events.filter((e) => e.seq > afterSeq),
        },
      },
    },
  });
  t.after(() => harness.lifecycle.dispose());
  plugin(bb);
  const management = (action, extra = {}) =>
    harness.callRpc("vault", { id, action, vault, ...extra });
  const read = () => harness.callRpc("report", { id });
  const marker = crypto.randomUUID().replaceAll("-", "");
  async function add(suffix = "") {
    const seq = events.length + 1;
    events.push({
      seq,
      threadId: id,
      type: "item/completed",
      id: "e" + seq,
      data: { result: "token=" + marker + suffix },
    });
    const r = await harness.emitThreadEvent("experimental_thread.events", {
      thread: { id },
      sequence: seq,
    });
    assert.deepEqual(r.errors, []);
  }
  await add();
  const old = await read();
  assert.equal(old.issues.length, 1);
  assert.equal(cli("list").records.length, 0);
  assert.equal((await management("adopt")).adopted, true);
  assert.equal(await bb.storage.kv.get("thread:" + id), undefined);
  const after = await read();
  assert.equal(after.issues[0].uuid, old.issues[0].uuid);
  assert.equal(after.issues[0].vault, "metadata");
  // A real token from a second store must not authorize this thread to
  // mutate that store, even when it matches the currently selected UUID.
  const modules = join(home, ".config/ai-privacy-guard/modules.toml");
  writeFileSync(modules, '[storage]\nstore="second"\n');
  try {
    const other = cli(
      "init",
      "--public-key",
      "test.pub",
      "--confirm",
      fingerprint,
    ).id;
    const run = spawnSync(
      join(home, ".local/bin/privacy-guard"),
      ["scan", "--record"],
      {
        cwd: home,
        input: "token=" + marker,
      },
    );
    assert.equal(run.status, 1);
    const token = cli("clear", "--all").token;
    await assert.rejects(management("confirm", { vault: other, token }));
    assert.equal(cli("list").records.length, 1);
    await assert.rejects(
      management("preview", { vault: other, scope: { all: true } }),
    );
    await assert.rejects(management("adopt", { vault: other }));
    await assert.rejects(management("backfill", { vault: other }));
    await assert.rejects(read());
    writeFileSync(modules, '[storage]\nstore="open"\nprotection="plaintext"\n');
    for (const initialized of [false, true]) {
      if (initialized) cli("init", "--plaintext", "--confirm", "open");
      assert.equal(cli("status").protection, "plaintext");
      const info = await management("status");
      assert.equal(info.status, "plaintext");
      assert.equal(info.id, undefined);
      await assert.rejects(read());
    }
  } finally {
    unlinkSync(modules);
  }
  assert.equal((await management("status")).id, vault);
  assert.equal((await read()).issues[0].uuid, old.issues[0].uuid);
  await add();
  const live = await read();
  assert.equal(live.issues.length, 2);
  assert.equal(live.issues[1].vault, "sealed");
  assert(!JSON.stringify(live).includes(marker));
  assert.equal(cli("list").records.filter((x) => x.evidence).length, 1);
  await management("backfill");
  assert.equal(cli("list").records.filter((x) => x.evidence).length, 2);
  cli("disable");
  await add();
  cli("enable");
  await rescanAndWait(t, harness, id);
  assert.equal((await read()).issues[2].vault, "metadata");
  const session = (await management("status")).session;
  const repo = join(home, "repo");
  mkdirSync(repo);
  function run(program, args, input = "", status = 0) {
    const r = spawnSync(program, args, { cwd: repo, input, encoding: "utf8" });
    assert(!(r.stdout + r.stderr).includes(marker));
    assert.equal(r.status, status);
  }
  const binary = join(home, ".local/bin/privacy-guard");
  run(binary, ["scan", "--record"], "token=" + marker, 1);
  run(
    binary,
    ["hook", "codex", "PostToolUse"],
    JSON.stringify({
      session_id: id,
      hook_event_name: "PostToolUse",
      tool_response: { result: "token=" + marker },
    }),
  );
  run("git", ["init", "-q"]);
  writeFileSync(join(repo, "example"), "token=" + marker);
  run("git", ["add", "example"]);
  run(binary, ["git", "staged"], "", 1);
  const second = cli(
    "keygen",
    "--public-key",
    "second.pub",
    "--private-key",
    "second.key",
  );
  const pending = cli("enroll", "--private-key", "second.key");
  cli(
    "approve",
    pending.request,
    "--confirm",
    second.fingerprint,
    "--private-key",
    "test.key",
  );
  const before = cli("list").records;
  assert.equal(new Set(before.map((r) => r.origin)).size, 4);
  assert(
    !readFileSync(
      join(home, ".config/ai-privacy-guard/vault/vault.redb"),
    ).includes(marker),
  );
  assert(
    !JSON.stringify(await bb.storage.kv.get("vault-owner:" + id)).includes(
      marker,
    ),
  );
  cli("rotate", "--private-key", "second.key", "--confirm", vault);
  assert.deepEqual(cli("list").records, before);
  assert.equal((await read()).issues.length, 3);
  assert.equal(
    (await management("preview", { scope: { older_than: 30 } })).count,
    0,
  );
  assert.equal((await management("preview", { scope: { session } })).count, 3);
  await assert.rejects(
    management("preview", { vault: crypto.randomUUID(), scope: { all: true } }),
  );
  const preview = await management("preview", { scope: { all: true } });
  assert.equal(preview.count, 6);
  assert.equal(preview.includesOtherOrigins, true);
  await management("confirm", { token: preview.token });
  await rescanAndWait(t, harness, id);
  assert.equal((await read()).issues.length, 0);
  await add();
  assert.equal((await read()).issues.length, 1);
  run(
    binary,
    ["hook", "codex", "PostToolUse"],
    JSON.stringify({
      session_id: id,
      hook_event_name: "PostToolUse",
      tool_response: { result: "token=" + marker },
    }),
  );
  // A narrower strategy cannot also supply complete masking coordinates.
  const strategy = join(home, "selection");
  const config = join(home, ".config/ai-privacy-guard/modules.toml");
  writeFileSync(
    strategy,
    `#!/bin/sh
cat >/dev/null
echo '{"version":1,"indexes":[0]}'
`,
    { mode: 0o700 },
  );
  writeFileSync(config, `[inspection]\nstrategy=${JSON.stringify(strategy)}\n`);
  try {
    await add("\npassword=" + crypto.randomUUID().replaceAll("-", ""));
    const report = await read();
    assert.equal(report.issues.length, 2);
    assert.equal(report.issues.at(-1).vault, "sealed");
    assert.ok(report.withheld?.includes(events.length));
  } finally {
    unlinkSync(config);
  }
  await harness.emitThreadEvent("thread.deleted", { thread: { id } });
  const retained = cli("list").records;
  assert.equal(retained.length, 1);
  assert.notEqual(retained[0].session, session);
  const scoped = cli("clear", "--session", retained[0].session);
  cli("clear", "--confirm", scoped.token);
  assert.equal(cli("list").records.length, 0);
});

test("adoption resumes after retirement failure, preserves large-state overrides and cannot fall back", async (t) => {
  const { default: plugin } = await import("../server.ts");
  const { createFindingStore, findingId } = await import("../history.ts");
  const { issueKey, findingMention } = await import("../exposure.ts");
  const { renameSync } = await import("node:fs");
  const id = "large_vault";
  const { bb, harness } = createFakePluginHost({
    pluginId: "ai-privacy-guard",
    settings: { enabled: true },
    sdk: {
      threads: { get: async () => ({ id }), events: { list: async () => [] } },
    },
  });
  t.after(() => harness.lifecycle.dispose());
  const vault = cli("status").id;
  const store = createFindingStore(bb.storage);
  const issues = Array.from({ length: 1050 }, (_, i) => ({
    seq: i + 1,
    kind: "token",
    tag: (i % 2 ? "1" : "2").repeat(16) + "." + "3".repeat(64),
    location: {
      source: "Message",
      eventId: "event".repeat(12) + i,
      line: 1,
      start: 1,
      end: 3,
      size: 5,
    },
  }));
  const archive = { ...issues[0], location: { ...issues[0].location, end: 4 } };
  store.remember(id, [archive]);
  await store.set("thread:" + id, {
    issues,
    cursor: 1051,
    incomplete: false,
    legacyTruncated: true,
  });
  await bb.storage.kv.set("thread:" + id, {
    issues: [],
    cursor: 0,
    incomplete: true,
  });
  await store.set("hidden:" + id, [
    [issueKey(issues[0]), "once"],
    [issueKey(issues[1]), 1051],
  ]);
  plugin(bb);
  const rpc = (action) => harness.callRpc("vault", { action, id, vault });
  const report = () => harness.callRpc("report", { id });
  const drop = bb.storage.kv.delete.bind(bb.storage.kv);
  let interrupted = true;
  bb.storage.kv.delete = async (key) => {
    if (interrupted && key === "thread:" + id) {
      interrupted = false;
      throw new Error();
    }
    return drop(key);
  };
  await assert.rejects(rpc("adopt"));
  await assert.rejects(report());
  assert.equal((await rpc("status")).pending, true);
  const adopted = await rpc("adopt");
  assert.equal(adopted.adopted, true);
  assert.equal(await store.get("thread:" + id), undefined);
  const current = await report();
  assert.equal(current.issues.length, issues.length);
  assert.equal(current.legacyTruncated, true);
  assert.equal(current.issues[0].suppressed, true);
  assert.equal(current.issues[1].suppressed, true);
  assert.notEqual(current.issues[0].generation, current.issues[1].generation);
  await harness.callRpc("suppress", {
    id,
    keys: [issueKey(issues[0])],
    hidden: false,
  });
  assert.equal((await report()).issues[0].suppressed, false);
  const legacy = findingMention(id, archive).id;
  const seen = await harness.callRpc("mentionFinding", { reference: legacy });
  assert.equal(seen.uuid, findingId(id, issueKey(archive)));
  assert.equal(seen.vault, "metadata");
  const path = join(home, ".local/bin/privacy-guard");
  renameSync(path, path + ".offline");
  try {
    await bb.storage.kv.set("thread:" + id, {
      issues: [],
      cursor: 0,
      incomplete: false,
    });
    await assert.rejects(report());
    await harness.emitThreadEvent("thread.deleted", { thread: { id } });
    assert.equal(
      (await bb.storage.kv.get("vault-owner:" + id)).phase,
      "delete",
    );
  } finally {
    renameSync(path + ".offline", path);
  }
  await rpc("status");
  assert.equal(cli("list", "--session", adopted.session).records.length, 0);
});

test("incompatible and stale replies cannot publish a migrated report", async (t) => {
  const { default: plugin } = await import("../server.ts");
  const { renameSync, writeFileSync, unlinkSync } = await import("node:fs");
  const id = "pending_vault",
    vault = cli("status").id;
  const { bb, harness } = createFakePluginHost({
    pluginId: "ai-privacy-guard",
    sdk: {
      threads: { get: async () => ({ id }), events: { list: async () => [] } },
    },
  });
  t.after(() => harness.lifecycle.dispose());
  plugin(bb);
  const key = "thread:" + id;
  const old = {
    issues: [{ seq: 4, kind: "incomplete" }],
    cursor: 5,
    incomplete: true,
  };
  await bb.storage.kv.set(key, old);
  const path = join(home, ".local/bin/privacy-guard");
  renameSync(path, path + ".original");
  try {
    writeFileSync(
      path,
      "#!/bin/sh\necho " +
        JSON.stringify(
          JSON.stringify({ version: 2, status: "enabled", id: vault }),
        ) +
        "\n",
      { mode: 0o700 },
    );
    const rpc = (action) => harness.callRpc("vault", { id, vault, action });
    assert.equal((await rpc("status")).status, "incompatible");
    await assert.rejects(rpc("adopt"));
    assert.deepEqual(await bb.storage.kv.get(key), old);
    writeFileSync(
      path,
      '#!/bin/sh\nif [ "$2" = status ]; then exec "$0.original" "$@"; fi\ncat >/dev/null\necho ' +
        JSON.stringify(
          JSON.stringify({
            version: 1,
            id: crypto.randomUUID(),
            outcome: "ok",
            revision: 1,
            result: null,
          }),
        ) +
        "\n",
    );
    await assert.rejects(rpc("adopt"));
    assert.deepEqual(await bb.storage.kv.get(key), old);
  } finally {
    unlinkSync(path);
    renameSync(path + ".original", path);
  }
  await harness.callRpc("vault", { id, vault, action: "adopt" });
  assert.equal(
    (await harness.callRpc("report", { id })).issues[0].kind,
    "incomplete",
  );
});
