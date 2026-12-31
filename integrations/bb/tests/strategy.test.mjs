import assert from "node:assert/strict";
import { unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  createFakePluginHost,
  makeMessageDispatchHookContext,
} from "@get-bb/plugin-sdk/testing";
import { home } from "./plugin-home.mjs";

const { inspectText } = await import("../guard.ts");
const { default: plugin } = await import("../server.ts");
// Only replace the temporary home's symlink. Consume input without storing it.
const cli = join(home, ".local/bin/privacy-guard");
unlinkSync(cli);
writeFileSync(cli, '#!/bin/sh\ncat >/dev/null\ncat "$HOME/reply"\n', {
  flag: "wx",
  mode: 0o700,
});
const scope = {
  version: 1,
  project: "project",
  plugin: "plugin",
  boundary: "dispatch",
  operation: "startup",
};
const metadata = { version: 1, invalid: false, matched: [] };
const review = { category: "credential", decision: "review", start: 0, end: 4 };
const block = { ...review, category: "authorization", decision: "block" };
const model = { ...review, category: "model_secret" };

function reply(mode, coverage, findings = [], extra = {}) {
  return {
    version: 1,
    status: "complete",
    mode,
    coverage,
    findings,
    decision: findings.some((h) => h.decision === "block")
      ? "block"
      : findings.length
        ? "review"
        : "allow",
    ...extra,
  };
}
function respond(body) {
  writeFileSync(
    join(home, "reply"),
    typeof body === "string" ? body : JSON.stringify(body),
  );
}
function inspect(body, keepStrong = true, context, fallback = "rules") {
  respond(body);
  return inspectText(
    "demo",
    body.mode,
    fallback,
    keepStrong,
    true,
    home,
    undefined,
    undefined,
    context,
  );
}

test("reverse with strong rules cannot dispatch on a model-only success", async (t) => {
  const { bb, harness } = createFakePluginHost({
    pluginId: "ai-privacy-guard",
    settings: { enabled: true, dispatchMode: "reverse", keepStrong: true },
  });
  t.after(() => harness.lifecycle.dispose());
  plugin(bb);
  const send = async (override) =>
    harness.registrations.hooks["message.dispatch"](
      makeMessageDispatchHookContext({
        initiator: "user",
        input: { text: "demo", blocks: [{ type: "text", text: "demo" }] },
        experimental_submission: override
          ? { pluginId: "ai-privacy-guard", data: "not-secret-once" }
          : null,
      }),
    );
  respond(reply("reverse", "model"));
  for (const override of [false, true]) {
    const result = await send(override);
    assert.equal(result.action, "reject");
    assert.match(result.message, /could not complete inspection/);
  }
  respond(reply("reverse", "model_rules"));
  assert.equal((await send(false)).action, "proceed");
});

test("confirmation short circuits must agree with Findings before exceptions", async () => {
  await inspect(reply("reverse", "model"), false);
  await assert.rejects(
    inspect(
      reply("reverse", "model", [model], {
        bb: { ...metadata, matched: [0] },
      }),
      false,
      scope,
    ),
  );
  await inspect(reply("confirm", "rules"), false);
  await inspect(reply("confirm", "rules", [block]));
  for (const [mode, coverage] of [
    ["reverse", "model"],
    ["confirm", "rules"],
    ["screen", "rules_fallback"],
  ])
    await assert.rejects(
      inspect(reply(mode, coverage, [], { withholdContext: true }), false),
    );
  await assert.rejects(inspect(reply("confirm", "rules", [review])));
  await assert.rejects(inspect(reply("confirm", "rules", [block]), false));
  await assert.rejects(inspect(reply("confirm", "rules_fallback")));
  await assert.rejects(inspect(reply("confirm", "rules_fallback", [block])));
  await inspect(reply("confirm", "rules_fallback", [block]), false);
  await inspect(reply("confirm", "rules_fallback", [review, block]));
  await inspect(reply("confirm", "rules_model", [], { withholdContext: true }));
});

test("scoped fallback requires metadata and cannot exempt any Finding", async () => {
  const fallback = reply("screen", "rules_fallback");
  await assert.rejects(inspect(fallback, true, scope));
  const scoped = { ...fallback, bb: metadata };
  await assert.rejects(inspect(scoped));
  await assert.rejects(inspect(scoped, true, scope, "stop"));
  await assert.rejects(
    inspect(
      reply("screen", "rules_fallback", [model], { bb: metadata }),
      true,
      scope,
    ),
  );
  await assert.rejects(
    inspect(
      reply("screen", "rules_fallback", [model], {
        bb: { ...metadata, matched: [0] },
      }),
      true,
      scope,
    ),
  );
  assert.equal((await inspect(scoped, true, scope)).fallback, true);
  const invalid = await inspect(
    { ...scoped, bb: { ...metadata, invalid: true } },
    true,
    scope,
  );
  assert.equal(invalid.invalid, true);
  assert.equal(invalid.excepted, false);
});

test("strategy replies reject duplicate fields and impossible exception lists", async () => {
  respond(
    JSON.stringify(reply("reverse", "model_rules")).replace(
      '"coverage":',
      '"coverage":"model","coverage":',
    ),
  );
  await assert.rejects(inspectText("demo", "reverse", "stop", true));
  const narrowed = { withholdContext: true, bb: { ...metadata, matched: [0] } };
  await assert.rejects(
    inspect(
      reply("model", "model", Array(32).fill(model), narrowed),
      true,
      scope,
    ),
  );
  await assert.rejects(
    inspect(reply("confirm", "rules_model", [model], narrowed), true, scope),
  );
  await inspect(
    reply("model", "model", Array(31).fill(model), narrowed),
    true,
    scope,
  );
  for (const [count, matched] of [
    [2, [1, 0]],
    [33, [0]],
  ]) {
    await assert.rejects(
      inspect(
        reply("model", "model", Array(count).fill(model), {
          bb: { ...metadata, matched },
        }),
        true,
        scope,
      ),
    );
  }
});

test("withholdContext is a strict flag and follows exception removals", async () => {
  const clean = reply("both", "rules_model");
  assert.equal(
    (await inspect({ ...clean, withholdContext: true })).withholdContext,
    true,
  );
  assert.equal((await inspect(clean)).withholdContext, false);
  assert.equal(
    (await inspectText("demo", "off", "stop", true)).withholdContext,
    false,
  );
  for (const withholdContext of [false, 1, "true", null])
    await assert.rejects(inspect({ ...clean, withholdContext }));
  const remaining = await inspect(
    reply("model", "model", [model, model], {
      bb: { ...metadata, matched: [0] },
    }),
    true,
    scope,
  );
  assert.deepEqual(remaining.hits, [model]);
  assert.equal(remaining.withholdContext, true);
});
