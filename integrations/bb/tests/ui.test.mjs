import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { registerHooks } from "node:module";
import { register } from "tsx/esm/api";
register();
registerHooks({
  load(url, ctx, next) {
    return url.endsWith(".css")
      ? { format: "module", source: "", shortCircuit: true }
      : next(url, ctx);
  },
});
test("side panel links directly to the flagged message", async (t) => {
  const dom = new JSDOM("<!doctype html><body></body>", {
    url: "http://localhost",
  });
  for (const k of [
    "window",
    "document",
    "HTMLElement",
    "Element",
    "Node",
    "MutationObserver",
    "getComputedStyle",
  ])
    globalThis[k] = dom.window[k];
  const { loadPluginApp, renderSlot } =
    await import("@get-bb/plugin-sdk/testing/app");
  const app = await loadPluginApp(() => import("../app.tsx"));
  assert.equal(app.threadHeaderRows.length, 1);
  assert.equal(app.threadRowMetadata.length, 1);
  const [send] = app.composerCustomizations[0].sendMenu;
  let submission;
  await send.run({
    composer: { submit: async (options) => (submission = options) },
  });
  assert.deepEqual(submission, { experimental_data: "not-secret-once" });
  const changes = [];
  const sample = "onlyFor" + "Testing";
  const text = "пример\nDB_PASSWORD=" + sample;
  const row = {
    id: "event21",
    threadId: "t",
    seq: 21,
    type: "item/completed",
    data: { result: text },
  };
  const { eventView, locate, matchInEvent } = await import("../exposure.ts");
  const location = locate(eventView(row), {
    start: Buffer.byteLength(text) - sample.length,
    end: Buffer.byteLength(text),
  });
  assert.equal(matchInEvent({ ...row, id: "wrong" }, location), undefined);
  assert.equal(matchInEvent(row, { ...location, start: 0 }), undefined);
  const slot = renderSlot(
    app.tabs[0],
    { threadId: "t", environment: null },
    {
      settings: { enabled: true },
      sdk: {
        threads: {
          events: {
            list: async ({ threadId, afterSeq, limit }) => {
              assert.deepEqual([threadId, afterSeq, limit], ["t", 20, 1]);
              return [row];
            },
          },
        },
      },
      rpc: {
        suppress: (args) => {
          changes.push(args);
          return true;
        },
        report: () => ({
          issues: [
            { seq: 21, kind: "credential", location },
            { seq: 17, kind: "password", suppressed: true },
          ],
          cursor: 21,
          incomplete: false,
        }),
      },
    },
  );
  t.after(() => {
    slot.unmount();
    dom.window.close();
  });
  (await slot.findByText("credential")).click();
  assert.match(
    JSON.stringify(slot.inspection.navigateCalls),
    /"messageSeq":21/,
  );
  assert.equal(slot.queryByText(sample), null);
  (await slot.findByText("Details")).click();
  await slot.findByText("DB_PASSWORD");
  assert.equal(slot.queryByText(sample), null);
  (await slot.findByText("Reveal for 10s")).click();
  await slot.findByText(sample);
  dom.window.dispatchEvent(new dom.window.Event("blur"));
  await slot.findByText("Reveal for 10s");
  assert.equal(slot.queryByText(sample), null);
  assert.equal(slot.queryByText("password"), null);
  (await slot.findByText("Not a secret")).click();
  (await slot.findByText("Suppressed (1)")).click();
  (await slot.findByText("Restore")).click();
  assert.deepEqual(
    changes.map((r) => r.hidden),
    [true, false],
  );
});
