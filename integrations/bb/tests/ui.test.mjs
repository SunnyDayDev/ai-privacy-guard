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
  const slot = renderSlot(
    app.tabs[0],
    { threadId: "t", environment: null },
    {
      settings: { enabled: true },
      rpc: {
        report: () => ({
          issues: [{ seq: 21, kind: "credential" }],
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
});
