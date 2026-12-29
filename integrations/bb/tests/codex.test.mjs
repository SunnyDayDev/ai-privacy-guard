import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import {
  realpathSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  symlinkSync,
} from "node:fs";
import { home } from "./plugin-home.mjs";

const path = join(realpathSync(home), "demo");
const binary = join(home, ".local/bin/privacy-guard");
const events = ["UserPromptSubmit", "PreToolUse", "PostToolUse"];
function handler(event, trustStatus = "trusted") {
  return {
    source: "project",
    sourcePath: join(path, ".codex/hooks.json"),
    eventName: event[0].toLowerCase() + event.slice(1),
    handlerType: "command",
    command: '"$HOME/.local/bin/privacy-guard" hook codex ' + event,
    matcher: null,
    async: false,
    trustStatus,
    enabled: true,
  };
}
const listing = (hooks) => ({
  data: [{ cwd: path, hooks, errors: [], warnings: [] }],
});

test("installed registration cannot tell whether Codex trusts the handlers", async () => {
  const { hookStatus } = await import("../guard.ts");
  const { mapTrust } = await import("../codex-trust.ts");
  const check = (status) => {
    const reply = listing(events.map((e) => handler(e, status)));
    const disk = hookStatus.parse({
      codex: "installed",
      claude: "missing",
      "pre-commit": "missing",
      "pre-push": "missing",
      reply,
    });
    return { disk, trust: mapTrust(reply, path, binary) };
  };
  const yes = check("trusted"),
    no = check("untrusted");
  assert.deepEqual(yes.disk, no.disk);
  assert.notDeepEqual(
    yes.trust,
    no.trust,
    "identical registration requires independent trust data",
  );
  for (const e of events) {
    assert.equal(no.trust[e].trust, "untrusted");
    assert.equal(yes.trust[e].trust, "trusted");
  }
});

test("map only the exact project command and preserve disabled and managed states", async () => {
  const { mapTrust } = await import("../codex-trust.ts");
  const exe = "/opt/User's Tools/guard";
  const a = handler(events[0], "managed"),
    b = handler(events[1], "modified"),
    c = handler(events[2]);
  c.command = "'/opt/User'\\''s Tools/guard' hook codex PostToolUse";
  c.enabled = false;
  const map = (...hooks) => mapTrust(listing(hooks), path, exe);
  assert.deepEqual(map(a, b, c), {
    UserPromptSubmit: { trust: "managed", enabled: true },
    PreToolUse: { trust: "modified", enabled: true },
    PostToolUse: { trust: "trusted", enabled: false },
  });
  for (const wrong of [
    { command: "echo unrelated" },
    { command: a.command + " extra" },
    { command: b.command },
    { source: "user" },
    { sourcePath: "/other/.codex/hooks.json" },
    { async: true },
    { matcher: "Bash" },
    { handlerType: "prompt" },
  ]) {
    const fake = { ...a, ...wrong, trustStatus: "trusted" };
    assert.equal(map(fake).UserPromptSubmit.trust, "not-listed");
    assert.equal(map(fake, a).UserPromptSubmit.trust, "managed");
  }
  assert.equal(map(a, a).UserPromptSubmit.trust, "unknown");
  for (const bad of [
    { trustStatus: "other" },
    { enabled: "true" },
    { matcher: undefined },
    { async: undefined },
  ])
    assert.throws(() => map({ ...a, ...bad }), /^Error: Trust unavailable$/);
  const row = listing([a]).data[0];
  for (const data of [
    [],
    [row, row],
    [{ ...row, cwd: "/other" }],
    [{ ...row, warnings: ["private"] }],
    [{ ...row, errors: [{}] }],
    [{ ...row, hooks: Array(513).fill(a) }],
  ])
    assert.throws(
      () => mapTrust({ data }, path, exe),
      /^Error: Trust unavailable$/,
    );
});

test("host queries a single folder over bounded stdio and reaps Codex", async () => {
  const { checkTrust } = await import("../codex-host.ts");
  mkdirSync(path);
  const program = join(home, ".local/bin/codex"),
    trace = join(home, "trace");
  const fake = (code) =>
    writeFileSync(
      program,
      `#!/usr/bin/env node
 const fs=require("node:fs");
 const record=s=>fs.appendFileSync(${JSON.stringify(trace)},s+"\\n");
 record(process.pid);
 if(process.cwd()!=="/"||process.argv.slice(2).join(" ")!=="app-server --stdio") process.exit(1);
 const reply=obj=>console.log(JSON.stringify(obj));
 require("node:readline").createInterface({input:process.stdin}).on("line",l=>{
  const q=JSON.parse(l);record(q.method);
  if(q.method==="initialize") reply({id:1,result:{userAgent:"fake"}});
  else if(q.method==="hooks/list" && JSON.stringify(q.params)===JSON.stringify({cwds:[${JSON.stringify(path)}]})){
    ${code}
  }
 }).on("close",()=>record("closed"));`,
      { mode: 0o700 },
    );
  const check = (signal = new AbortController().signal) =>
    checkTrust(path, signal);
  const ok = listing([handler("PreToolUse", "modified")]);
  fake(`reply({method:"event"});reply({id:2,result:${JSON.stringify(ok)}})`);
  assert.equal((await check()).PreToolUse.trust, "modified");
  assert.deepEqual(readFileSync(trace, "utf8").trim().split("\n").slice(1), [
    "initialize",
    "initialized",
    "hooks/list",
    "closed",
  ]);
  const bad = [
    "reply({id:3,result:{}})",
    'reply({id:2,error:{message:"private"}})',
    'console.log("broken")',
    "process.stdout.write(Buffer.from([255,10]))",
    'console.log("x".repeat(530000))',
    "reply({id:2,result:{data:[]}})",
    "process.exit(1)",
  ];
  for (const code of bad) {
    fake(code + ";process.stdin.destroy()");
    await assert.rejects(check(), /^Error: Trust unavailable$/);
  }
  fake("setInterval(()=>{},1000)");
  for (const signal of [AbortSignal.timeout(300), AbortSignal.abort()]) {
    await assert.rejects(check(signal), /^Error: Trust unavailable$/);
    const pid = readFileSync(trace, "utf8")
      .trim()
      .split("\n")
      .filter((s) => /^\d+$/.test(s))
      .at(-1);
    assert.throws(() => process.kill(Number(pid), 0), { code: "ESRCH" });
  }
  const link = join(home, "linked");
  symlinkSync(path, link);
  await assert.rejects(
    checkTrust(link, new AbortController().signal),
    /^Error: Trust unavailable$/,
  );
});
