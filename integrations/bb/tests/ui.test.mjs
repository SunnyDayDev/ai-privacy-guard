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
  const groupChanges = [];
  const grouped = renderSlot(
    app.tabs[0],
    { threadId: "grouped", environment: null },
    {
      rpc: {
        report: () => ({
          issues: [
            { seq: 1, kind: "token", group: 0 },
            { seq: 2, kind: "token", group: 1 },
            { seq: 3, kind: "credential", group: 0 },
            { seq: 4, kind: "token", group: 0, suppressed: true },
            { seq: 5, kind: "token", group: 0, suppressed: true },
          ],
          cursor: 5,
          incomplete: false,
        }),
        suppress: (args) => {
          groupChanges.push([
            args.hidden,
            args.keys.map((key) => JSON.parse(key)[0]),
          ]);
          return true;
        },
      },
    },
  );
  try {
    (await grouped.findByText("Mark all as not secret (2)")).click();
    grouped.getByText("Not a secret").click();
    grouped.getByText("Suppressed (2)").click();
    (await grouped.findByText("Restore all (2)")).click();
    grouped.getByText("×2").click();
    (await grouped.findAllByText("Restore"))[1].click();
    assert.deepEqual(groupChanges, [
      [true, [3, 1]],
      [true, [2]],
      [false, [5, 4]],
      [false, [4]],
    ]);
  } finally {
    grouped.unmount();
  }
  const liveIssues = [
    { seq: 1, kind: "token", group: 0 },
    { seq: 2, kind: "token", group: 1 },
    { seq: 3, kind: "token", group: 0 },
    { seq: 4, kind: "token", group: 1 },
  ];
  const live = renderSlot(
    app.tabs[0],
    { threadId: "live", environment: null },
    {
      rpc: {
        report: () => ({
          issues: liveIssues,
          cursor: liveIssues.at(-1).seq,
          incomplete: false,
        }),
      },
    },
  );
  try {
    (await live.findAllByText("×2"))[1].click();
    await live.findByText("#1 ↗");
    liveIssues.push({ seq: 5, kind: "token", group: 0 });
    await live.emitRealtime("reports", { id: "live" });
    assert.equal(
      (await live.findByText("×3")).getAttribute("aria-expanded"),
      "true",
    );
    assert.equal(live.getAllByText("Not a secret").length, 3);
    // The rolling report drops the oldest match and renumbers both groups.
    liveIssues.shift();
    for (const issue of liveIssues) issue.group = 1 - issue.group;
    liveIssues.push({ seq: 6, kind: "token", group: 1 });
    await live.emitRealtime("reports", { id: "live" });
    await live.findByText("#6 ↗");
    assert.equal(live.getByText("×3").getAttribute("aria-expanded"), "true");
    assert.equal(live.getByText("×2").getAttribute("aria-expanded"), "false");
    assert.equal(live.getAllByText("Not a secret").length, 3);
  } finally {
    live.unmount();
  }
  const changes = [];
  const decisions = [];
  const request = {
    id: "a".repeat(40),
    revision: "b".repeat(40),
    approved: false,
    operation: "commit",
    target: null,
    findings: [
      { category: "token", line: 12, blob: "c".repeat(40), start: 5, end: 9 },
    ],
  };
  const header = renderSlot(
    app.threadHeaderRows[0],
    { threadId: "t", projectId: "demo", environment: { id: "current" } },
    {
      rpc: {
        report: () => ({
          issues: [
            { seq: 1, kind: "token", group: 0 },
            { seq: 2, kind: "credential", group: 0 },
            { seq: 3, kind: "credential", group: 0, suppressed: true },
            { seq: 4, kind: "incomplete" },
          ],
          incomplete: true,
          cursor: 4,
        }),
        gitInbox: () => ({
          path: "/active/demo",
          reviews: [request],
          hooks: null,
        }),
      },
    },
  );
  try {
    await header.findByText(/1 unique · 1 repeat · 1 failed · scan incomplete/);
    (await header.findByText(/Git · Review commit/)).click();
  } finally {
    header.unmount();
  }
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
    { threadId: "t", environment: { id: "current" } },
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
        gitInbox: ({ id }) => {
          assert.equal(id, "current");
          return {
            path: "/active/demo",
            reviews: [request],
            hooks: { "pre-push": "outdated" },
          };
        },
        projects: () => [
          {
            id: "local",
            name: "Local",
            path: "/demo",
            hooks: {
              "pre-commit": "installed",
              "post-commit": "installed",
              "pre-push": "installed",
            },
          },
        ],
        gitReview: ({ id, path, action }) => {
          if (id === "current") {
            assert.equal(path, "/active/demo");
            if (action.kind === "approve") {
              decisions.push(action);
              if (decisions.length === 1) throw new Error("failed");
              return [{ ...request, approved: true }];
            }
          }
          if (action.kind === "list") return [request];
          decisions.push(action);
          return [{ ...request, approved: true, target: action.pushTo }];
        },
        suppress: (args) => {
          changes.push(args);
          return true;
        },
        report: () => ({
          issues: [
            {
              seq: 20,
              kind: "token",
              group: 0,
              location: { ...location, eventId: "event20" },
            },
            { seq: 21, kind: "credential", group: 0, location },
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
  await slot.findByText("/active/demo");
  await slot.findByText("Open Project hooks");
  (await slot.findByText("Allow commit")).click();
  await slot.findByText(/Could not apply/);
  (await slot.findByText("Allow commit")).click();
  await slot.findByText("Revoke");
  assert.deepEqual(
    decisions.splice(0),
    Array(2).fill({ kind: "approve", id: request.id }),
  );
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
  assert.equal(slot.queryByText("token"), null);
  (await slot.findByText("×2")).click();
  (await slot.findByText("token")).click();
  assert.match(
    JSON.stringify(slot.inspection.navigateCalls),
    /"messageSeq":20/,
  );
  slot.getAllByText("Not a secret")[1].click();
  assert.equal(changes[0].keys.length, 1);
  assert.match(changes[0].keys[0], /event20/);
  (await slot.findByText("Suppressed (1)")).click();
  (await slot.findByText("Restore")).click();
  assert.deepEqual(
    changes.map((r) => r.hidden),
    [true, false],
  );
  (await slot.findByText("Project hooks")).click();
  await slot.findByText("Review commit");
  const { fireEvent } = await import("@testing-library/react");
  fireEvent.change(await slot.findByLabelText("Push destination"), {
    target: { value: "origin/main" },
  });
  (await slot.findByText("Allow commit and push")).click();
  await slot.findByText(/→ origin\/main/);
  assert.deepEqual(decisions, [
    { kind: "approve", id: request.id, pushTo: "origin/main" },
  ]);
});
