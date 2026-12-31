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
test("context stops at field boundaries even for consecutive outputs", async () => {
  const { eventView, locate, matchInEvent } = await import("../exposure.ts");
  const row = {
    id: "fields",
    type: "item/completed",
    data: { result: ["unrelated", "prefix\nexample\nsuffix", "unrelated"] },
  };
  const view = eventView(row);
  const start = view.text.indexOf("example");
  const location = locate(view, { start, end: start + "example".length });
  const match = matchInEvent(row, location);
  assert.equal(match.before, "prefix\n");
  assert.equal(match.after, "\nsuffix");
});

test("matches in one event follow their byte positions across detectors", async () => {
  const { groupIssues } = await import("../exposure.ts");
  const issues = [10, 4, 17].map((start) => ({
    seq: 1,
    kind: "token",
    group: 0,
    location: { start },
  }));
  assert.deepEqual(
    groupIssues(issues).groups[0].map((i) => i.location.start),
    [4, 10, 17],
  );
});

async function setup(t) {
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
  const { fireEvent } = await import("@testing-library/react");
  t.after(() => dom.window.close());
  return { app, dom, renderSlot, fireEvent };
}
test("Explain and Explain all start once in Side Chat with only the clickable mention", async (t) => {
  const { app, renderSlot, fireEvent } = await setup(t);
  const { waitFor } = await import("@testing-library/react");
  const { eventView, locate, issueKey, findingMention } =
    await import("../exposure.ts");
  const sample = "first" + "Example";
  const issue = {
    seq: 2,
    kind: "token",
    group: 1,
    location: locate(
      eventView({ id: "e2", type: "item/completed", data: { result: sample } }),
      { start: 0, end: sample.length },
    ),
  };
  const source = "source",
    pluginId = "ai-privacy-guard";
  const original = { id: "info", kind: "thread-info" };
  const requests = [],
    sent = [],
    opened = [],
    selected = [];
  const ready = new Set(),
    polled = new Set();
  const services = {
    pluginId,
    rpc: {
      report: () => ({
        issues: [issue, { ...issue, seq: 4, suppressed: true }],
        cursor: 4,
        incomplete: false,
      }),
      startReview: (args) => {
        requests.push(args);
        return { threadId: "side" + requests.length, token: "a".repeat(32) };
      },
    },
    sdk: {
      threads: {
        get: async ({ threadId }) => {
          assert.equal(selected.at(-1), opened.at(-1).id);
          if (threadId === "side6") return { id: threadId, status: "active" };
          const starting = !polled.has(threadId);
          polled.add(threadId);
          if (!starting) ready.add(threadId);
          return { id: threadId, status: starting ? "starting" : "idle" };
        },
        send: async (args) => {
          assert.ok(ready.has(args.threadId));
          assert.equal(selected.at(-1), opened.at(-1).id);
          assert.equal(
            JSON.parse(opened.at(-1).paramsJson).threadId,
            args.threadId,
          );
          sent.push(args);
          if (args.threadId === "side4") throw new Error("offline");
          return { ok: true, delivery: "sent", messageSequence: 1 };
        },
        tabs: {
          get: async () => ({ revision: 7, tabs: [original] }),
          update: async ({ threadId, expectedRevision, tabs }) => {
            assert.equal(threadId, source);
            assert.equal(expectedRevision, 7);
            assert.deepEqual(tabs[0], original);
            assert.equal(tabs.length, 2);
            if (requests.length === 5) throw new Error("stale revision");
            opened.push(tabs[1]);
            return { revision: 8, tabs };
          },
        },
      },
    },
    experimental_panel: {
      getTabs: () => ({
        open: true,
        selectedKey: null,
        tabs: opened.map((row) => ({
          key: row.id,
          detail: {
            kind: "plugin",
            pluginId: row.pluginId,
            tab: { id: row.actionId },
            params: JSON.parse(row.paramsJson),
          },
        })),
      }),
      selectTab: (k) => {
        selected.push(k);
        return requests.length !== 7;
      },
    },
  };
  const panel = renderSlot(
    app.tabs[0],
    { threadId: source, environment: null },
    services,
  );
  t.after(() => panel.unmount());
  const draft = (threadId, text = "") =>
    renderSlot(
      app.composerCustomizations[0].banners[0],
      {},
      { pluginId, context: { threadId }, composer: { text } },
    );
  for (const [index, name] of [
    "Explain",
    "Explain all",
    "Explain all",
  ].entries()) {
    if (index === 2) fireEvent.click(panel.getByText("Suppressed (1)"));
    fireEvent.click(await panel.findByText(name));
    await waitFor(() => assert.equal(selected.length, index + 1));
    await waitFor(() => assert.equal(sent.length, index + 1));
    assert.ok(panel.getByText("Context"));
    assert.equal(panel.queryByTestId("bb-new-thread-composer-input"), null);
    const id = "side" + (index + 1);
    assert.deepEqual(requests[index], {
      id: source,
      suppressed: index === 2,
      key: index === 0 ? issueKey(issue) : null,
    });
    assert.equal(opened[index].pluginId, "side-chat");
    assert.equal(opened[index].actionId, "side-chat");
    assert.equal(selected[index], opened[index].id);
    assert.equal(JSON.parse(opened[index].paramsJson).threadId, id);
    assert.ok(!JSON.stringify(opened).includes(sample));
    assert.equal(sent.length, index + 1);
    const ref =
      index === 0
        ? findingMention(source, issue)
        : {
            label: "All secrets",
            id: "all:source:" + (index === 2 ? "suppressed" : "active"),
          };
    const text = "@" + ref.label;
    assert.deepEqual(sent[index], {
      threadId: id,
      originPluginId: pluginId,
      mode: "start",
      input: [
        {
          type: "text",
          text,
          mentions: [
            {
              start: 0,
              end: text.length,
              resource: {
                kind: "plugin",
                pluginId,
                itemId: "finding:" + ref.id + ":review-" + "a".repeat(32),
                label: ref.label,
              },
            },
          ],
        },
      ],
    });
  }
  fireEvent.click(panel.getByText("Explain all"));
  await waitFor(() =>
    assert.equal(panel.inspection.experimental_errorToasts.length, 1),
  );
  assert.equal(selected[3], opened[3].id);
  assert.match(
    panel.inspection.experimental_errorToasts[0].fallbackMessage,
    /Could not start the explanation/,
  );
  assert.equal(sent.length, 4);
  fireEvent.click(panel.getByText("Explain all"));
  await panel.findByText(/Could not open Side chat/);
  assert.equal(sent.length, 4);
  fireEvent.click(panel.getByText("Explain"));
  await waitFor(() =>
    assert.equal(panel.inspection.experimental_errorToasts.length, 2),
  );
  assert.equal(sent.length, 4);
  assert.equal(selected[4], opened[4].id);
  fireEvent.click(panel.getByText("Explain all"));
  await panel.findByText(/Could not select Side chat/);
  assert.equal(sent.length, 4);
  // The fake app routes global toasts to the most recently rendered slot.
  for (const id of ["side1", "side2", "side3"]) {
    const main = draft(source, "Keep this");
    assert.equal(main.composer.text, "Keep this");
    main.unmount();
    const chat = draft(id);
    assert.deepEqual(chat.composer.submits, []);
    assert.equal(chat.composer.text, "");
    chat.unmount();
    const again = draft(id);
    assert.equal(again.composer.text, "");
    again.unmount();
  }
  const existing = draft("side4", "Keep this too");
  assert.equal(existing.composer.text, "Keep this too");
  existing.unmount();
  assert.ok(!app.tabs.some((t) => t.id === "explain"));
});

test("remounting the composer never reads history or clears a pasted review mention", async (t) => {
  const { app, renderSlot } = await setup(t);
  const { reviewMention } = await import("../explain.ts");
  const pluginId = "ai-privacy-guard",
    threadId = "review";
  const ref = reviewMention(
    { source: "source", suppressed: false },
    "b".repeat(32),
  );
  const text = "@" + ref.label;
  const slot = renderSlot(
    app.composerCustomizations[0].banners[0],
    {},
    {
      pluginId,
      context: { threadId },
      composer: {
        text,
        mentions: [
          { kind: "plugin", pluginId, ...ref, from: 0, to: text.length },
        ],
      },
    },
  );
  t.after(() => slot.unmount());
  assert.equal(slot.composer.text, text);
  assert.deepEqual(slot.inspection.sdkCalls, []);
});

test("All secrets opens the source list from a side chat without resolving the review", async (t) => {
  const { app, renderSlot, fireEvent } = await setup(t);
  const { reviewMention } = await import("../explain.ts");
  const source = "thr_23456789ab",
    pluginId = "ai-privacy-guard";
  const services = {
    pluginId,
    context: { threadId: source },
    experimental_panel: { openTab: () => true },
    rpc: {
      report: () => ({
        issues: [
          { seq: 1, kind: "token" },
          { seq: 2, kind: "credential", suppressed: true },
        ],
        cursor: 2,
        incomplete: false,
      }),
    },
  };
  const header = renderSlot(
    app.threadHeaderRows[0],
    { threadId: source, projectId: "demo", environment: null },
    services,
  );
  const overlay = renderSlot(
    app.appOverlays[0],
    {},
    { pluginId, context: { threadId: "side" } },
  );
  t.after(() => {
    overlay.unmount();
    header.unmount();
  });
  const pill = document.createElement("span");
  pill.dataset.promptMention = "true";
  document.body.append(pill);
  for (const suppressed of [true, false]) {
    const ref = reviewMention({ source, suppressed }, "c".repeat(32));
    pill.dataset.testPromptMention = JSON.stringify({
      mention: { kind: "plugin", pluginId, ...ref },
      text: "@All secrets",
    });
    fireEvent.click(pill);
    const { tab, target } =
      header.inspection.experimental_panelCalls.at(-1).options;
    assert.equal(tab.id, "privacy");
    assert.equal(target, suppressed ? "suppressed" : "active");
    assert.equal(tab.experimental_target.validate(target), true);
    const panel = renderSlot(
      app.tabs[0],
      { threadId: source, environment: null },
      { ...services, experimental_fixedTabTarget: { tabId: tab.id, target } },
    );
    await panel.findByText(suppressed ? "#2 ↗" : "#1 ↗");
    assert.equal(panel.queryByText(/Finding unavailable/), null);
    panel.unmount();
  }
  assert.equal(overlay.inspection.navigateCalls.length, 0);
  assert.equal(header.inspection.experimental_panelCalls.length, 2);
});

test("side chat renders a hidden finding inside a reply and reveals only the match", async (t) => {
  const { app, renderSlot, fireEvent, dom } = await setup(t);
  const { eventView, locate, findingMention } = await import("../exposure.ts");
  const sample = "only" + "Example";
  const event = {
    threadId: "source",
    id: "e1",
    seq: 42,
    type: "item/completed",
    data: { result: "nearby\n" + sample },
  };
  const location = locate(eventView(event), {
    start: 7,
    end: 7 + sample.length,
  });
  const directive = app.messageDirectives.find(
    (d) => d.id === "privacy-finding",
  );
  assert.ok(directive);
  const pluginId = "ai-privacy-guard";
  const issue = { kind: "token", seq: event.seq, location };
  const reference = findingMention(event.threadId, issue);
  const target = { kind: "plugin", pluginId, ...reference };
  const {
    experimental_describePromptMention: describe,
    experimental_readPromptMentionClipboard: readMention,
  } = await import("@get-bb/plugin-sdk/app");
  const id = "46b69738-a73d-5e1b-97fd-98737e510ae8";
  let available = true;
  let current = issue;
  let reads = 0,
    pending;
  const render = (attributes) =>
    renderSlot(
      directive,
      { attributes, message: { threadId: "side" } },
      {
        pluginId,
        rpc: {
          reviewFinding: ({ id: threadId, findingId }) => {
            assert.equal(threadId, "side");
            assert.equal(findingId, id);
            return available
              ? { source: event.threadId, issue: current }
              : null;
          },
        },
        sdk: {
          threads: {
            events: {
              list: async () => {
                reads++;
                return pending ?? [event];
              },
            },
          },
        },
      },
    );
  const invalid = render({ id, threadId: "other" });
  assert.equal(invalid.container.querySelector("button"), null);
  invalid.unmount();
  const overlay = renderSlot(
    app.appOverlays[0],
    {},
    {
      pluginId,
      context: { threadId: event.threadId },
      experimental_panel: { openTab: () => true },
    },
  );
  t.after(() => overlay.unmount());
  const slot = render({ id });
  t.after(() => slot.unmount());
  const { act } = await import("@testing-library/react");
  const label = await slot.findByText(reference.label);
  const pill = label.closest('[data-prompt-mention="true"]');
  assert.ok(pill);
  assert.ok(pill.classList.contains(describe(target).className));
  const icon = pill.querySelector('[aria-hidden="true"]');
  assert.ok(icon.classList.contains("self-center"));
  assert.equal(pill.querySelectorAll("[data-apg-eye]").length, 1);
  const button = pill
    .querySelector("[data-apg-eye]")
    .shadowRoot.querySelector("button");
  assert.ok(button.querySelector("svg"));
  const original = { mention: target, text: "@" + reference.label };
  assert.deepEqual(readMention(pill), original);
  assert.equal(reads, 0);
  await act(async () => button.click());
  assert.equal(button.textContent, sample);
  assert.equal(reads, 1);
  assert.equal(pill.textContent, reference.label);
  assert.equal(pill.querySelector('[aria-hidden="true"]'), icon);
  assert.ok(pill.classList.contains(describe(target).className));
  assert.deepEqual(readMention(pill), original);
  assert.ok(!pill.outerHTML.includes(sample));
  assert.equal(overlay.inspection.experimental_panelCalls.length, 0);
  assert.ok(!slot.container.textContent.includes("nearby"));
  fireEvent(dom.window, new dom.window.Event("blur"));
  assert.equal(button.textContent, "");
  current = { ...issue, uuid: id, vault: "sealed" };
  await act(async () => button.click());
  assert.equal(button.textContent, "Reader · match:" + id);
  assert.equal(reads, 1);
  assert.deepEqual(readMention(pill), original);
  fireEvent(dom.window, new dom.window.Event("blur"));
  assert.equal(button.textContent, "");
  current = issue;
  const delay = Promise.withResolvers();
  pending = delay.promise;
  await act(async () => button.click());
  assert.equal(reads, 2);
  fireEvent.click(button);
  await act(async () => delay.resolve([event]));
  assert.equal(button.textContent, "");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  await act(async () => button.click());
  assert.equal(button.textContent, sample);
  act(() => t.mock.timers.tick(10000));
  assert.equal(button.textContent, "");
  t.mock.timers.reset();
  assert.equal(pill.textContent, reference.label);
  fireEvent.click(label);
  assert.equal(overlay.inspection.experimental_panelCalls.length, 1);
  assert.equal(button.textContent, "");
  current = { ...issue, seq: 43 };
  await act(async () => button.click());
  assert.ok(button.querySelector('[role="alert"]'));
  assert.equal(reads, 3);
  assert.ok(!button.textContent.includes(sample));
  available = false;
  const expired = render({ id });
  await expired.findByText(/unavailable/i);
  assert.equal(expired.container.querySelector("button"), null);
  expired.unmount();
  assert.equal(slot.inspection.experimental_panelCalls.length, 0);
});

test("agent proposals require an explicit choice and show only validated metadata", async (t) => {
  const { app, renderSlot, fireEvent } = await setup(t);
  const answers = [];
  const dialog = (payload) =>
    renderSlot(app.pendingInteractions[0], {
      interaction: {
        id: "ask",
        threadId: "side",
        title: "Mark as not secret?",
        payload,
      },
      submit: async (value) => answers.push(value),
      cancel: async () => {},
    });
  const valid = dialog([{ number: 2, category: "token", event: 58, count: 3 }]);
  assert.ok(valid.getByText(/Finding 2 .*#58/));
  assert.deepEqual(answers, []);
  fireEvent.click(valid.getByText("Mark as not secret"));
  valid.unmount();
  const invalid = dialog([
    { number: 0, category: "unsafe", event: 1, count: 0 },
  ]);
  assert.equal(invalid.queryByText("Mark as not secret"), null);
  fireEvent.click(invalid.getByText("Keep active"));
  invalid.unmount();
  assert.deepEqual(answers, [true, false]);
});

test("the review lists all groups beyond the old report limit", async (t) => {
  const { app, renderSlot } = await setup(t);
  const issues = Array.from({ length: 201 }, (_, group) => ({
    seq: group + 1,
    kind: "token",
    group,
    generation: 0,
  }));
  const slot = renderSlot(
    app.tabs[0],
    { threadId: "long", environment: null },
    {
      rpc: {
        report: () => ({ issues, cursor: issues.length, incomplete: false }),
      },
    },
  );
  t.after(() => slot.unmount());
  await slot.findByText("Active (201)");
  assert.equal(slot.getAllByText(/#\d+ ↗/).length, 201);
  assert.ok(slot.getByText("#1 ↗"));
  assert.ok(slot.getByText("#201 ↗"));
  assert.equal(slot.queryByText(/recent flags/), null);
});

test("the review offers a rescan across active and suppressed generations", async (t) => {
  const { app, renderSlot } = await setup(t);
  const slot = renderSlot(
    app.tabs[0],
    { threadId: "restarted", environment: null },
    {
      rpc: {
        report: () => ({
          cursor: 2,
          incomplete: false,
          issues: [
            {
              seq: 1,
              kind: "token",
              group: 0,
              generation: 0,
              suppressed: true,
            },
            { seq: 2, kind: "token", group: 1, generation: 1 },
          ],
        }),
      },
    },
  );
  t.after(() => slot.unmount());
  await slot.findByText("Active (1)");
  assert.ok(slot.queryByText(/compare older matches/));
});

test("thread review keeps the first snippet and reveals only requested occurrences", async (t) => {
  const { app, renderSlot, fireEvent } = await setup(t);
  const { eventView, locate } = await import("../exposure.ts");
  const threadId = "examples";
  const sample = "example" + "Only🔒";
  const events = [1, 2, 3, 4].map((seq) => ({
    seq,
    threadId,
    id: "e" + seq,
    type: "item/completed",
    data: { result: "context " + seq + "\nTOKEN=" + sample },
  }));
  const issues = events.map((row) => {
    const view = eventView(row);
    const location = locate(view, {
      start: view.size - Buffer.byteLength(sample),
      end: view.size,
    });
    return { seq: row.seq, kind: "credential", group: 0, location };
  });
  const reads = [];
  let count = 2;
  let finish;
  const slot = renderSlot(
    app.tabs[0],
    { threadId, environment: null },
    {
      rpc: {
        report: () => ({
          issues: issues.slice(0, count),
          cursor: count,
          incomplete: false,
        }),
      },
      sdk: {
        threads: {
          events: {
            list: async ({ afterSeq }) => {
              reads.push(afterSeq);
              if (afterSeq === 3)
                await new Promise((resolve) => {
                  finish = resolve;
                });
              return [events[afterSeq]];
            },
          },
        },
      },
    },
  );
  t.after(() => slot.unmount());
  await slot.findByText("#1 ↗");
  assert.equal(slot.queryByText("#2 ↗"), null);
  count++;
  await slot.emitRealtime("reports", { id: threadId });
  fireEvent.click(await slot.findByText("Show all (3)"));
  assert.deepEqual(
    slot.getAllByText(/#\d+ ↗/).map((n) => n.textContent),
    ["#1 ↗", "#2 ↗", "#3 ↗"],
  );
  assert.equal(slot.container.querySelectorAll(".snippet-mask").length, 3);
  assert.equal(slot.container.querySelectorAll(".finding-actions").length, 1);
  assert.equal(slot.getAllByText("credential").length, 1);
  assert.equal(slot.getAllByText("Explain").length, 1);
  assert.deepEqual(reads, []);
  fireEvent.click(slot.getByText("Reveal all for 10s"));
  await slot.findByText("context 3");
  assert.equal(slot.container.querySelectorAll(".listing mark").length, 3);
  count++;
  await slot.emitRealtime("reports", { id: threadId });
  await slot.findByText("#4 ↗");
  assert.equal(reads.length, 3);
  fireEvent.click(slot.getByText("Hide all"));
  assert.equal(slot.container.querySelector("mark"), null);
  fireEvent.click(slot.getByLabelText("Reveal occurrence 4 for 10s"));
  fireEvent.click(slot.getByText("Collapse (4)"));
  const { act } = await import("@testing-library/react");
  await act(async () => finish());
  assert.equal(slot.queryByText("#4 ↗"), null);
  assert.equal(slot.queryByText(sample), null);
  assert.ok(slot.getByText("#1 ↗"));
});

test("side panel links to the event and drags only a location mention during reveal", async (t) => {
  const { app, dom, renderSlot, fireEvent } = await setup(t);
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
            {
              seq: 3,
              kind: "credential",
              group: 0,
              presets: ["git_hash", "checksum"],
            },
            { seq: 4, kind: "token", group: 0, suppressed: true },
            {
              seq: 5,
              kind: "token",
              group: 0,
              suppressed: true,
              presets: ["full_file_path"],
            },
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
    (await grouped.findByText("Show all (2)")).click();
    await grouped.findByText("git_hash");
    grouped.getByText("checksum");
    assert.equal(grouped.queryByText("full_file_path"), null);
    grouped.getByText("Collapse (2)").click();
    (await grouped.findByText("Mark all as not secret (2)")).click();
    grouped.getByText("Not a secret").click();
    grouped.getByText("Suppressed (2)").click();
    (await grouped.findByText("Restore all (2)")).click();
    grouped.getByText("Show all (2)").click();
    await grouped.findByText("full_file_path");
    (await grouped.findAllByText("Restore"))[1].click();
    assert.deepEqual(groupChanges, [
      [true, [1, 3]],
      [true, [2]],
      [false, [4, 5]],
      [false, [5]],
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
    (await live.findAllByText("Show all (2)"))[1].click();
    await live.findByText("#3 ↗");
    liveIssues.push({ seq: 5, kind: "token", group: 0 });
    await live.emitRealtime("reports", { id: "live" });
    assert.equal(
      (await live.findByText("Collapse (3)")).getAttribute("aria-expanded"),
      "true",
    );
    assert.equal(live.getAllByText("Not a secret").length, 3);
    // A rescan removes the oldest match and renumbers both groups.
    liveIssues.shift();
    for (const issue of liveIssues) issue.group = 1 - issue.group;
    liveIssues.push({ seq: 6, kind: "token", group: 1 });
    await live.emitRealtime("reports", { id: "live" });
    await live.findByText("#6 ↗");
    assert.equal(
      live.getByText("Collapse (3)").getAttribute("aria-expanded"),
      "true",
    );
    assert.equal(
      live.getByText("Show all (2)").getAttribute("aria-expanded"),
      "false",
    );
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
    assert.equal(
      header.inspection.experimental_panelCalls.at(-1).options.tab.id,
      "privacy",
    );
    assert.equal(
      header.inspection.experimental_panelCalls.at(-1).options.target,
      "requests",
    );
    header.getByText(/⚠ Privacy/).click();
    assert.equal(
      header.inspection.experimental_panelCalls.at(-1).options.tab.id,
      "privacy",
    );
  } finally {
    header.unmount();
  }
  const sample = "onlyFor" + "Testing🔒";
  const before = "пример\n\nDB_PASSWORD=";
  const after = " # " + sample + "\nnext\nlast";
  const prefix = "outside\n" + before;
  const text = prefix + sample + after + "\noutside";
  const row = {
    id: "event21",
    threadId: "t",
    seq: 21,
    type: "item/completed",
    data: { result: text },
  };
  const { eventView, locate, matchInEvent } = await import("../exposure.ts");
  const location = locate(eventView(row), {
    start: Buffer.byteLength(prefix),
    end: Buffer.byteLength(prefix + sample),
  });
  assert.equal(matchInEvent({ ...row, id: "wrong" }, location), undefined);
  assert.equal(matchInEvent(row, { ...location, start: 0 }), undefined);
  const props = { threadId: "t", environment: { id: "current" } };
  const services = {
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
          { seq: 21, kind: "credential", group: 0, location },
          {
            seq: 22,
            kind: "token",
            group: 0,
            location: { ...location, eventId: "event22" },
          },
          { seq: 17, kind: "password", suppressed: true },
        ],
        cursor: 22,
        incomplete: false,
      }),
    },
  };
  const git = renderSlot(app.tabs[0], props, { ...services, ...gitTarget });
  t.after(() => git.unmount());
  assert.equal(git.queryByText("Possible exposures"), null);
  await git.findByText("/active/demo");
  await git.findByText("Open Project hooks");
  (await git.findByText("Allow commit")).click();
  await git.findByText(/Could not apply/);
  (await git.findByText("Allow commit")).click();
  await git.findByText("Revoke");
  assert.deepEqual(
    decisions.splice(0),
    Array(2).fill({ kind: "approve", id: request.id }),
  );
  (await git.findByText("Project hooks")).click();
  await git.findByText("Review commit");
  fireEvent.change(await git.findByLabelText("Push destination"), {
    target: { value: "origin/main" },
  });
  (await git.findByText("Allow commit and push")).click();
  await git.findByText(/→ origin\/main/);
  assert.deepEqual(decisions, [
    { kind: "approve", id: request.id, pushTo: "origin/main" },
  ]);
  git.unmount();
  const slot = renderSlot(app.tabs[0], props, services);
  t.after(() => slot.unmount());
  assert.equal(slot.queryByText("Project hooks"), null);
  (await slot.findByText("credential")).click();
  assert.match(
    JSON.stringify(slot.inspection.navigateCalls),
    /"messageSeq":21/,
  );
  assert.equal(slot.queryByText(sample), null);
  const reveal = () => slot.getByLabelText("Reveal occurrence 1 for 10s");
  fireEvent.click(reveal());
  await slot.findByText("DB_PASSWORD");
  const mark = await slot.findByText(sample, { selector: "mark" });
  assert.equal(
    mark.parentElement.textContent,
    "DB_PASSWORD=" + sample + " # " + sample,
  );
  assert.equal(mark.parentElement.previousElementSibling.textContent, "4");
  assert.deepEqual(
    [...slot.container.querySelectorAll(".listing code")].map(
      (node) => node.textContent,
    ),
    (before + sample + after).split("\n"),
  );
  fireEvent.click(slot.getByLabelText("Hide occurrence 1"));
  assert.equal(slot.queryByText(/пример/), null);
  assert.equal(slot.queryByText(sample), null);
  fireEvent.click(reveal());
  await slot.findByText("DB_PASSWORD");
  const target = renderSlot(
    app.composerCustomizations[0].banners[0],
    {},
    {
      composer: { text: "Question", attachmentCount: 1 },
    },
  );
  try {
    target.container.setAttribute("data-promptbox-shell", "");
    const data = new Map([["text/html", sample]]);
    const dataTransfer = {
      clearData: () => data.clear(),
      setData: (key, value) => data.set(key, value),
      setDragImage: (node) => assert.ok(!node.textContent.includes(sample)),
    };
    const source = slot.getByText("credential").closest("button");
    assert.equal(source.draggable, true);
    fireEvent.dragStart(source, { dataTransfer });
    const label = "Credential #21";
    assert.deepEqual([...data], [["text/plain", label]]);
    fireEvent.dragOver(target.container, { dataTransfer });
    await target.findByText("Mention finding");
    assert.ok(target.container.classList.contains("apg-over"));
    fireEvent.dragLeave(target.container);
    assert.ok(!target.container.classList.contains("apg-over"));
    fireEvent.dragOver(target.container, { dataTransfer });
    fireEvent.dragEnd(source);
    assert.ok(!target.container.classList.contains("apg-over"));
    assert.equal(target.queryByText("Mention finding"), null);
    assert.equal(target.composer.text, "Question");
    data.set("text/html", before + sample + after);
    fireEvent.dragStart(slot.getByText(/пример/), { dataTransfer });
    assert.deepEqual([...data], [["text/plain", label]]);
    fireEvent.dragEnd(slot.getByText(/пример/));
    assert.ok(!target.queryByText("Mention finding"));
    fireEvent.dragStart(slot.getByText(sample), { dataTransfer });
    assert.deepEqual([...data], [["text/plain", label]]);
    data.set("text/plain", sample);
    fireEvent.drop(target.container, { dataTransfer });
    assert.equal(target.composer.text, "Question @" + label + " ");
    const [mention] = target.composer.draft.mentions;
    assert.equal(mention.kind, "plugin");
    assert.equal(mention.provider, "finding");
    assert.equal(mention.label, label);
    assert.ok(!JSON.stringify(mention).includes(sample));
    assert.equal(target.composer.attachmentCount, 1);
    assert.deepEqual(target.composer.submits, []);
    assert.equal(target.queryByText("Mention finding"), null);
    fireEvent.dragStart(slot.getByText(sample), { dataTransfer });
    fireEvent.dragOver(target.container, { dataTransfer });
    dom.window.dispatchEvent(new dom.window.Event("blur"));
    await slot.findByLabelText("Reveal occurrence 1 for 10s");
    assert.ok(!target.container.classList.contains("apg-over"));
    assert.equal(target.queryByText("Mention finding"), null);
  } finally {
    target.unmount();
  }
  assert.equal(slot.queryByText(/пример/), null);
  assert.equal(slot.queryByText(sample), null);
  const { act } = await import("@testing-library/react");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    await act(async () => reveal().click());
    t.mock.timers.tick(9000);
    assert.ok(slot.getByText(sample));
    act(() => t.mock.timers.tick(1000));
    assert.ok(reveal());
    assert.equal(slot.queryByText(/пример/), null);
    assert.equal(slot.queryByText(sample), null);
  } finally {
    t.mock.timers.reset();
  }
  assert.equal(slot.queryByText("password"), null);
  assert.equal(slot.queryByText("token"), null);
  (await slot.findByText("Show all (2)")).click();
  (await slot.findByText("#22 ↗")).click();
  assert.match(
    JSON.stringify(slot.inspection.navigateCalls),
    /"messageSeq":22/,
  );
  slot.getByLabelText("Actions for occurrence 2").click();
  slot.getAllByText("Not a secret")[1].click();
  assert.equal(changes[0].keys.length, 1);
  assert.match(changes[0].keys[0], /event22/);
  (await slot.findByText("Suppressed (1)")).click();
  (await slot.findByText("Restore")).click();
  assert.deepEqual(
    changes.map((r) => r.hidden),
    [true, false],
  );
});

test("draft and sent mention eyes keep revealed text out of the editor and copied reference", async (t) => {
  const { app, renderSlot, dom, fireEvent } = await setup(t);
  const { act, waitFor } = await import("@testing-library/react");
  const { eventView, findingMention, locate } = await import("../exposure.ts");
  const { experimental_readPromptMentionClipboard: readMention } =
    await import("@get-bb/plugin-sdk/app");
  const pluginId = "ai-privacy-guard",
    threadId = "source";
  const sample = "only" + "Example";
  const event = {
    threadId,
    id: "e42",
    seq: 42,
    type: "item/completed",
    data: { result: "nearby\n" + sample },
  };
  const issue = {
    kind: "token",
    seq: 42,
    location: locate(eventView(event), { start: 7, end: 7 + sample.length }),
  };
  const reference = findingMention(threadId, issue);
  const original = {
    mention: { kind: "plugin", pluginId, ...reference },
    text: "@" + reference.label,
  };
  let reads = 0,
    available = true,
    pending;
  const makePill = (editable, owner = pluginId) => {
    const parent = document.createElement("div");
    parent.contentEditable = String(editable);
    const pill = document.createElement("span");
    pill.dataset.promptMention = "true";
    pill.dataset.testPromptMention = JSON.stringify({
      ...original,
      mention: { ...original.mention, pluginId: owner },
    });
    pill.textContent = reference.label;
    parent.append(pill);
    document.body.append(parent);
    return pill;
  };
  const draft = makePill(true);
  const { reviewMention } = await import("../explain.ts");
  const token = "b".repeat(32);
  const all = makePill(true);
  all.dataset.testPromptMention = JSON.stringify({
    mention: {
      kind: "plugin",
      pluginId,
      ...reviewMention({ source: threadId, suppressed: false }, token),
    },
    text: "@All secrets",
  });
  const scoped = makePill(true);
  scoped.dataset.testPromptMention = JSON.stringify({
    ...original,
    mention: { ...original.mention, ...reviewMention(reference, token) },
  });
  const overlay = renderSlot(
    app.appOverlays[0],
    {},
    {
      pluginId,
      context: { threadId },
      experimental_panel: { openTab: () => true },
      rpc: {
        mentionFinding: ({ reference: id }) => {
          assert.equal(id, reference.id);
          return available
            ? { ...issue, uuid: "12345678-1234-5000-8000-0123456789ab" }
            : null;
        },
      },
      sdk: {
        threads: {
          events: {
            list: async () => {
              reads++;
              return pending ?? [event];
            },
          },
        },
      },
    },
  );
  t.after(() => overlay.unmount());
  const sent = makePill(false);
  const unrelated = makePill(false, "other");
  const eye = (pill) =>
    pill.querySelector("[data-apg-eye]")?.shadowRoot?.querySelector("button");
  await waitFor(() => assert.ok(eye(draft) && eye(sent) && eye(scoped)));
  assert.equal(eye(all), undefined);
  fireEvent.click(all);
  assert.equal(
    overlay.inspection.experimental_panelCalls[0].options.target,
    "active",
  );
  assert.equal(eye(unrelated), undefined);
  // BB can update an existing mention in place.
  const owner = JSON.stringify({ ...original.mention, pluginId: "other" });
  await act(async () => {
    unrelated.dataset.testPromptMention = JSON.stringify(original);
    unrelated.dataset.promptMentionResource = JSON.stringify(original.mention);
  });
  assert.ok(eye(unrelated));
  await act(async () => {
    unrelated.dataset.testPromptMention = JSON.stringify({
      ...original,
      mention: JSON.parse(owner),
    });
    unrelated.dataset.promptMentionResource = owner;
  });
  assert.equal(eye(unrelated), undefined);
  assert.equal(reads, 0);
  for (const pill of [draft, sent]) {
    const button = eye(pill);
    assert.ok(button.querySelector("svg"));
    assert.equal(button.type, "button");
    await act(async () => button.click());
    assert.equal(button.textContent, sample);
    assert.equal(pill.textContent, reference.label);
    assert.ok(!pill.outerHTML.includes(sample));
    assert.deepEqual(readMention(pill), original);
    fireEvent(dom.window, new dom.window.Event("blur"));
    assert.equal(button.textContent, "");
  }
  assert.equal(reads, 2);
  assert.equal(overlay.inspection.experimental_panelCalls.length, 1);
  available = false;
  await act(async () => eye(sent).click());
  assert.match(eye(sent).textContent, /unavailable/i);
  assert.equal(reads, 2);
  available = true;
  const delay = Promise.withResolvers();
  pending = delay.promise;
  const button = eye(draft);
  await act(async () => button.click());
  assert.equal(reads, 3);
  await act(async () => draft.remove());
  await act(async () => delay.resolve([event]));
  assert.ok(!button.textContent.includes(sample));
  assert.equal(eye(draft), undefined);
  fireEvent.click(sent);
  assert.equal(overlay.inspection.experimental_panelCalls.length, 2);
});

test("a compact finding pill highlights its suppressed group without expanding it", async (t) => {
  const { app, dom, renderSlot, fireEvent } = await setup(t);
  const threadId = "thr_23456789ab",
    pluginId = "ai-privacy-guard";
  const issue = {
    kind: "model_secret",
    seq: 342,
    group: 0,
    suppressed: true,
    location: {
      eventId: "e",
      start: 48,
      end: 52,
      size: 62,
      source: "Tool output",
      line: 2,
    },
  };
  const { findingMention } = await import("../exposure.ts");
  const mention = findingMention(threadId, issue);
  assert.equal(mention.label, "Model Secret #342");
  const pill = document.createElement("span");
  pill.setAttribute("data-prompt-mention", "true");
  const setMention = (owner) =>
    pill.setAttribute(
      "data-test-prompt-mention",
      JSON.stringify({
        mention: { kind: "plugin", pluginId: owner, ...mention },
        text: "@" + mention.label,
      }),
    );
  document.body.append(pill);
  const options = {
    pluginId,
    context: { threadId },
    experimental_panel: { openTab: () => true },
  };
  const overlay = renderSlot(app.appOverlays[0], {}, options);
  t.after(() => overlay.unmount());
  setMention("another-plugin");
  fireEvent.click(pill);
  assert.equal(overlay.inspection.experimental_panelCalls.length, 0);
  setMention(pluginId);
  fireEvent.click(pill);
  const { tab, target } = overlay.inspection.experimental_panelCalls[0].options;
  assert.equal(tab.id, "privacy");
  assert.equal(target, mention.id);
  let scrolled, flashed;
  dom.window.HTMLElement.prototype.scrollIntoView = function () {
    scrolled = this;
  };
  dom.window.HTMLElement.prototype.animate = function () {
    flashed = this;
  };
  const uuid = "12345678-1234-5000-8000-0123456789ab";
  const render = (id, changed = false) =>
    renderSlot(
      app.tabs[0],
      { threadId, environment: null },
      {
        ...options,
        experimental_fixedTabTarget: { tabId: tab.id, target: id },
        rpc: {
          mentionFinding: ({ reference }) =>
            reference === mention.id ? { ...issue, uuid } : null,
          report: () => ({
            issues: [
              {
                ...issue,
                seq: 328,
                location: { ...issue.location, start: 54, end: 57 },
              },
              changed
                ? {
                    ...issue,
                    location: { ...issue.location, end: 53 },
                    uuid: "12345678-1234-5000-8000-0123456789ac",
                  }
                : { ...issue, uuid },
            ],
            cursor: 358,
            incomplete: false,
          }),
        },
      },
    );
  const result = render(target);
  await result.findByText("Show all (2)");
  assert.equal(
    result.getByText("Show all (2)").getAttribute("aria-expanded"),
    "false",
  );
  assert.equal(result.queryByText("#342 ↗"), null);
  result.getByText("Linked event #342");
  assert.equal(scrolled, result.getByText("#328 ↗").closest("button"));
  assert.equal(flashed, scrolled);
  assert.equal(result.inspection.navigateCalls.length, 0);
  assert.equal(result.container.querySelector("mark"), null);
  result.unmount();
  const expired = render(target.replace(/:48$/, ":47"));
  await expired.findByText(/Finding unavailable/);
  expired.unmount();
  const replaced = render(target, true);
  await replaced.findByText(/Finding unavailable/);
  assert.equal(replaced.queryByText("Linked event #342"), null);
  replaced.unmount();
});

test("project submissions separate inspection failures from rejected messages", async (t) => {
  const { app, renderSlot, fireEvent } = await setup(t);
  const panel = renderSlot(
    app.tabs[0],
    { threadId: "source", environment: null },
    {
      sdk: {
        projects: { list: async () => [{ id: "proj_test", name: "Example" }] },
        plugins: {
          list: async () => ({ plugins: [{ id: "example-jobs", name: null }] }),
        },
      },
      rpc: {
        report: () => ({ issues: [], cursor: 0, incomplete: false }),
        submissions: () => ({
          project: "proj_test",
          entries: [
            {
              at: Date.now(),
              plugin: "example-jobs",
              operation: "startup",
              outcome: "blocked",
              line: 1,
              kind: "model_secret",
              presets: ["uuid"],
            },
            { at: Date.now(), plugin: "example-jobs", outcome: "incomplete" },
          ],
        }),
      },
    },
  );
  try {
    panel.getByText("Submissions").click();
    await panel.findByText(/proj_test/);
    await panel.findByText(/Model secret/i);
    await panel.findByText(/Inspection incomplete/);
    assert.equal(panel.queryByText("Possible exposures"), null);
    fireEvent.click(panel.getByText("Choose project and plugin IDs"));
    const option = await panel.findByText("example-jobs", {
      selector: "option",
    });
    option.selected = true;
    fireEvent.change(option.parentNode);
    await panel.findByText(/plugins = /);
  } finally {
    panel.unmount();
  }
});

async function reviewFixture(t, operation = "commit") {
  const { app, renderSlot, fireEvent, dom } = await setup(t);
  const id = "a".repeat(40);
  const props = { threadId: "t", environment: { id: "current" } };
  const params = { environmentId: "current", request: id };
  const detail = app.tabs.find((tab) => tab.id === "git-review");
  const calls = [],
    decisions = [],
    closed = [];
  const request = {
    id,
    revision: "b".repeat(40),
    operation,
    approved: false,
    target: operation === "push" ? "origin/main" : null,
    findings: [5, 9, 14].map((line) => ({
      category: "credential",
      blob: "c".repeat(40),
      line,
      start: 5,
      end: 13,
    })),
  };
  const hooks = { "post-commit": "installed", "pre-push": "installed" };
  const services = {
    context: { threadId: "t" },
    experimental_panel: {
      openTab: () => true,
      getTabs: () => ({
        open: true,
        selectedKey: "review",
        tabs: [
          {
            key: "other",
            detail: {
              kind: "plugin",
              pluginId: "test-plugin",
              tab: detail,
              params: { ...params, environmentId: "other" },
            },
          },
          {
            key: "review",
            detail: {
              kind: "plugin",
              pluginId: "test-plugin",
              tab: detail,
              params,
            },
          },
        ],
      }),
      closeTab: (key) => {
        closed.push(key);
        return true;
      },
    },
    rpc: {
      gitInbox: () => ({ path: "/demo", reviews: [request], hooks }),
      gitReview: (input) => {
        decisions.push(input);
        return [{ ...request, approved: true }];
      },
      gitSnippet: async ({ id: env, path, request, number, publicKey }) => {
        calls.push([env, path, request, number]);
        const { sealSnippet } = await import("../git-snippet.ts");
        return sealSnippet(
          {
            path: "src/example.ts",
            line: [5, 9, 14][number - 1],
            before: "first\nпример = ",
            value: "example" + number,
            after: ";\nlast",
          },
          publicKey,
        );
      },
    },
  };
  const git = () =>
    renderSlot(app.tabs[0], props, { ...services, ...gitTarget });
  const open = (target = params, extra = {}) =>
    renderSlot(detail, { ...props, params: target }, { ...services, ...extra });
  return {
    git,
    open,
    params,
    calls,
    decisions,
    closed,
    services,
    fireEvent,
    dom,
    request,
    hooks,
  };
}

test("Review lists all findings hidden, with independent eyes, mixed state and common wrapping", async (t) => {
  const { git, open, params, calls, fireEvent, dom } = await reviewFixture(t);
  const list = git();
  fireEvent.click(await list.findByText("Review"));
  const { options } = list.inspection.experimental_panelCalls.at(-1);
  assert.equal(options.tab.availability, "action");
  assert.deepEqual(options.params, params);
  list.unmount();
  const slot = open();
  t.after(() => slot.unmount());
  const all = await slot.findByRole("button", { name: "Show all" });
  const eye = (n) => slot.getByRole("button", { name: "Show finding " + n });
  assert.equal(all.getAttribute("aria-pressed"), "false");
  assert.equal(slot.container.querySelectorAll(".git-preview").length, 3);
  assert.deepEqual(calls, []);
  fireEvent.click(eye(2));
  const mark = await slot.findByText("example2", { selector: "mark" });
  assert.equal(mark.parentElement.textContent, "пример = example2;");
  assert.equal(mark.parentElement.previousElementSibling.textContent, "9");
  assert.deepEqual(calls, [["current", "/demo", params.request, 2]]);
  assert.equal(all.getAttribute("aria-pressed"), "mixed");
  assert.equal(all.getAttribute("aria-label"), "Hide all");
  fireEvent.click(all);
  assert.equal(all.getAttribute("aria-pressed"), "false");
  assert.equal(slot.queryByText("example2"), null);
  assert.equal(calls.length, 1);
  fireEvent.click(slot.getByRole("button", { name: "Show all" }));
  await slot.findByText("example3");
  await slot.findByText("example1");
  await slot.findByText("example2");
  assert.equal(calls.length, 4);
  assert.equal(all.getAttribute("aria-pressed"), "true");
  fireEvent.click(slot.getByLabelText("Wrap lines"));
  assert.equal(slot.container.querySelectorAll(".listing.nowrap").length, 3);
  fireEvent.click(slot.getByRole("button", { name: "Hide finding 1" }));
  assert.equal(slot.queryByText("example1"), null);
  assert.ok(slot.getByText("example2"));
  assert.equal(all.getAttribute("aria-pressed"), "mixed");
  fireEvent.click(eye(1));
  await slot.findByText("example1");
  fireEvent.click(slot.getByRole("button", { name: "Hide all" }));
  assert.equal(slot.container.querySelector("mark"), null);
  assert.equal(slot.queryByText("first"), null);
  assert.equal(slot.container.querySelectorAll(".git-preview").length, 3);
  fireEvent.click(eye(3));
  await slot.findByText("example3");
  fireEvent(dom.window, new dom.window.Event("blur"));
  assert.equal(all.getAttribute("aria-pressed"), "false");
  assert.equal(slot.queryByText("example3"), null);
  assert.ok(!JSON.stringify(slot.inspection.rpcCalls).includes("example1"));
});

test("Hidden, stale and restored reviews cannot expose snippets or revive late results", async (t) => {
  const { open, params, calls, services, fireEvent } = await reviewFixture(t);
  const { act, waitFor } = await import("@testing-library/react");
  const hidden = open(params, { tabVisible: false });
  assert.equal(hidden.inspection.rpcCalls.length, 0);
  hidden.unmount();
  for (const p of [
    { ...params, path: "/other" },
    { ...params, request: "d".repeat(40) },
  ]) {
    const stale = open(p);
    await stale.findByText(/Review unavailable/);
    assert.equal(stale.queryByText("Allow commit"), null);
    stale.unmount();
  }
  const load = services.rpc.gitSnippet;
  let resume;
  services.rpc.gitSnippet = async (input) => {
    if (input.number === 2) throw new Error("private diagnostic");
    const reply = await load(input);
    return new Promise((resolve) => {
      resume = () => resolve(reply);
    });
  };
  const slot = open();
  t.after(() => slot.unmount());
  fireEvent.click(await slot.findByRole("button", { name: "Show finding 1" }));
  await waitFor(() => assert.ok(resume));
  fireEvent.click(slot.getByRole("button", { name: "Hide finding 1" }));
  await act(async () => resume());
  assert.equal(slot.queryByText("example1"), null);
  fireEvent.click(slot.getByRole("button", { name: "Show finding 2" }));
  await slot.findByText(/Snippet unavailable/);
  assert.equal(slot.queryByText(/private diagnostic/), null);
  slot.unmount();
  const restored = open();
  await restored.findByRole("button", { name: "Show all" });
  assert.equal(calls.length, 1);
  restored.unmount();
});

for (const mode of ["commit", "push", "commit and push"])
  test(
    "Review approves " + mode + " and closes only its own tab",
    async (t) => {
      const { open, params, closed, decisions, fireEvent, hooks } =
        await reviewFixture(t, mode === "push" ? "push" : "commit");
      if (mode === "commit") delete hooks["post-commit"];
      const slot = open();
      t.after(() => slot.unmount());
      const pushTo = mode === "commit and push" ? "origin/main" : undefined;
      if (pushTo)
        fireEvent.change(await slot.findByLabelText("Push destination"), {
          target: { value: pushTo },
        });
      fireEvent.click(await slot.findByText("Allow " + mode));
      const { waitFor } = await import("@testing-library/react");
      await waitFor(() => assert.deepEqual(closed, ["review"]));
      assert.deepEqual(decisions, [
        {
          id: "current",
          path: "/demo",
          action: {
            kind: "approve",
            id: params.request,
            ...(pushTo ? { pushTo } : {}),
          },
        },
      ]);
    },
  );

test("Failed approval remains open for retry", async (t) => {
  const { open, closed, services, fireEvent } = await reviewFixture(t);
  services.rpc.gitReview = () => {
    throw new Error("private diagnostic");
  };
  const slot = open();
  t.after(() => slot.unmount());
  fireEvent.click(await slot.findByText("Allow commit"));
  await slot.findByText(/Could not apply/);
  assert.deepEqual(closed, []);
  assert.equal(slot.getByText("Allow commit").disabled, false);
});

test("Header alerts return the mounted Privacy panel to active exposures and Git requests", async (t) => {
  const { app, renderSlot, fireEvent } = await setup(t);
  const { createElement, Fragment } = await import("react");
  const props = { threadId: "t", environment: { id: "current" } };
  const slot = renderSlot(
    {
      component: () =>
        createElement(
          Fragment,
          null,
          createElement(app.threadHeaderRows[0].component, props),
          ...app.tabs
            .filter((tab) => tab.availability === "fixed")
            .map((tab) =>
              createElement(tab.component, { ...props, key: tab.id }),
            ),
        ),
    },
    {},
    {
      experimental_panel: { openTab: () => true },
      rpc: {
        report: () => ({
          issues: [{ seq: 2, kind: "token", group: 1 }],
          cursor: 2,
          incomplete: false,
        }),
        gitInbox: () => ({
          path: "/demo",
          reviews: [
            {
              id: "a".repeat(40),
              revision: "b".repeat(40),
              operation: "commit",
              approved: false,
              target: null,
              findings: [
                {
                  category: "token",
                  line: 1,
                  blob: "c".repeat(40),
                  start: 1,
                  end: 3,
                },
              ],
            },
          ],
          hooks: null,
        }),
        projects: () => [],
        submissions: () => ({ project: "demo", entries: [] }),
      },
    },
  );
  t.after(() => slot.unmount());
  fireEvent.click(await slot.findByText("Suppressed (0)"));
  fireEvent.click(slot.getByText("Submissions"));
  fireEvent.click(slot.getByText(/Git · Review commit/));
  fireEvent.click(await slot.findByText("Project hooks"));
  await slot.findByText("Refresh folders");
  fireEvent.click(slot.getByText(/Git · Review commit/));
  assert.equal(
    slot.getByText("Project hooks").getAttribute("aria-expanded"),
    "false",
  );
  fireEvent.click(slot.getByText(/⚠ Privacy/));
  assert.equal(
    (await slot.findByText("Active (1)")).getAttribute("aria-pressed"),
    "true",
  );
  assert.ok(slot.getByText("#2 ↗"));
});

test("An unused approval can be inspected and revoked from its review", async (t) => {
  const { git, open, request, params, decisions, closed, fireEvent } =
    await reviewFixture(t);
  request.approved = true;
  request.target = "origin/main";
  const list = git();
  t.after(() => list.unmount());
  await list.findByText("Approved once");
  fireEvent.click(list.getByText("Review"));
  const { options } = list.inspection.experimental_panelCalls.at(-1);
  assert.deepEqual(options.params, params);
  list.unmount();
  const slot = open(options.params);
  t.after(() => slot.unmount());
  const revoke = await slot.findByText("Revoke");
  await slot.findByText(/→ origin\/main/);
  assert.equal(slot.queryByLabelText("Push destination"), null);
  assert.equal(slot.queryByText(/Allow commit/), null);
  fireEvent.click(slot.getByRole("button", { name: "Show finding 1" }));
  await slot.findByText("example1");
  assert.deepEqual(decisions, []);
  fireEvent.click(revoke);
  const { waitFor } = await import("@testing-library/react");
  await waitFor(() => assert.deepEqual(closed, ["review"]));
  assert.deepEqual(decisions, [
    {
      id: "current",
      path: "/demo",
      action: { kind: "reject", id: params.request },
    },
  ]);
});

const gitTarget = {
  experimental_fixedTabTarget: { tabId: "privacy", target: "requests" },
};

const demoProjects = ["first", "second"].map((id) => ({
  id,
  hostId: "remote",
  name: "Demo",
  path: "/" + id,
  hooks: { codex: "installed", claude: "missing" },
}));
async function projectPanel(t, rpc, services = {}) {
  const { app, renderSlot } = await setup(t);
  const slot = renderSlot(
    app.tabs[0],
    { threadId: "thread", environment: null },
    {
      pluginId: "ai-privacy-guard",
      ...services,
      ...gitTarget,
      rpc: { projects: () => demoProjects, ...rpc },
    },
  );
  t.after(() => slot.unmount());
  const { within } = await import("@testing-library/react");
  const row = async (path = "/first") =>
    within((await slot.findByText(path)).closest("article"));
  return { slot, row };
}

test("Project hooks distinguishes registration, mixed Codex trust and unavailable snapshots", async (t) => {
  let checks = 0;
  const delayed = Promise.withResolvers();
  const { row, slot } = await projectPanel(t, {
    codexTrust: async (target) => {
      assert.deepEqual(target, {
        threadId: "thread",
        id: "first",
        hostId: "remote",
        path: "/first",
      });
      checks++;
      if (checks === 2) throw new Error("private diagnostic");
      if (checks === 4) return delayed.promise;
      return {
        UserPromptSubmit: { trust: "trusted", enabled: false },
        PreToolUse: { trust: "modified", enabled: true },
        PostToolUse: {
          trust: checks === 1 ? "untrusted" : "trusted",
          enabled: true,
        },
      };
    },
    install: () => demoProjects[0].hooks,
  });
  const first = await row(),
    second = await row("/second");
  assert.equal(checks, 0);
  first.getByText("installed");
  first.getByText("Check trust").click();
  await first.findByText(/Untrusted · Enabled · Review/);
  first.getByText(/Modified · Enabled · Review/);
  first.getByText(/Trusted · Disabled/);
  second.getByText("Not checked");
  first.getByText("Refresh trust").click();
  await first.findByText(/Trust unavailable/);
  assert.equal(slot.queryByText(/private diagnostic|Untrusted/), null);
  assert.equal(first.getByText("Install claude").disabled, false);
  assert.equal(first.getByText("Install git").disabled, false);
  first.getByText("Retry check").click();
  await first.findByText("Trusted · Enabled");
  first.getByText("Install codex").click();
  (await first.findByText("Confirm codex")).click();
  await first.findByText("Not checked");
  first.getByText("Check trust").click();
  await first.findByText("Checking trust…");
  slot.getByText("Refresh folders").click();
  await slot.findByText("Refresh folders");
  const next = await row();
  next.getByText("Check trust").click();
  await next.findByText("Trusted · Enabled");
  delayed.resolve({ PostToolUse: { trust: "unknown" } });
  await new Promise((resolve) => setImmediate(resolve));
  next.getByText("Trusted · Enabled");
  assert.equal(checks, 5);
});

test("Open Codex launches once, requests no input and cleans up only a refused new terminal", async (t) => {
  const pending = Promise.withResolvers();
  const calls = [],
    closed = [],
    opened = [];
  const { row, slot } = await projectPanel(
    t,
    {
      openCodex: async (target) => {
        calls.push(target);
        if (calls.length === 1) return pending.promise;
        if (calls.length === 2) return "term_refused";
        throw new Error("private diagnostic");
      },
    },
    {
      threads: {
        thread: {
          status: "ready",
          thread: {
            id: "thread",
            environmentId: null,
            workEnvironmentIds: ["first"],
          },
        },
      },
      openTerminal: ({ terminalId }) => {
        opened.push(terminalId);
        return terminalId === "term_demo";
      },
      sdk: {
        terminals: {
          close: async (args) => {
            closed.push(args);
            return { status: "exited" };
          },
        },
      },
    },
  );
  const first = await row(),
    other = await row("/second");
  assert.equal(other.queryByText("Open Codex"), null);
  other.getByText(/matching project/);
  assert.equal(calls.length, 0);
  const button = first.getByText("Open Codex");
  first.getByText(/Enter .*\/hooks/);
  button.click();
  button.click();
  pending.resolve("term_demo");
  const { waitFor } = await import("@testing-library/react");
  await waitFor(() => assert.deepEqual(opened, ["term_demo"]));
  assert.deepEqual(calls, [
    { id: "first", path: "/first", hostId: "remote", threadId: "thread" },
  ]);
  first.getByText("Not checked");
  button.click();
  await first.findByText(/Could not display/);
  assert.deepEqual(closed, [{ terminalId: "term_refused", mode: "if-clean" }]);
  button.click();
  await first.findByText(/Could not start/);
  assert.equal(slot.queryByText(/private diagnostic/), null);
  assert.deepEqual(opened, ["term_demo", "term_refused"]);
  assert.equal(calls.length, 3);
  assert.equal(closed.length, 1);
});

test("Submissions distinguishes loading, empty and unavailable history", async (t) => {
  const { app, renderSlot, fireEvent } = await setup(t);
  for (const unavailable of [false, true]) {
    const history = Promise.withResolvers();
    const panel = renderSlot(
      app.tabs[0],
      { threadId: "source", environment: null },
      {
        rpc: {
          report: () => ({ issues: [], cursor: 0, incomplete: false }),
          submissions: () => history.promise,
        },
      },
    );
    try {
      await panel.findByText("No events checked yet");
      fireEvent.click(panel.getByText("Submissions"));
      await panel.findByText("Loading…");
      if (unavailable) history.reject(new Error("private diagnostic"));
      else history.resolve({ project: "proj_test", entries: [] });
      await panel.findByText(
        unavailable ? "History unavailable" : "No recent decisions.",
      );
      assert.equal(panel.queryByText(/private diagnostic/), null);
      assert.equal(
        !!panel.queryByText("Choose project and plugin IDs"),
        !unavailable,
      );
    } finally {
      panel.unmount();
    }
  }
});

test("Project hooks cancellation and safe retry target only the confirmed folder", async (t) => {
  const calls = [];
  const { slot, row } = await projectPanel(t, {
    install: async (target) => {
      calls.push(target);
      if (calls.length === 1) throw new Error("private diagnostic");
      return { codex: "installed", claude: "installed" };
    },
  });
  const { waitFor } = await import("@testing-library/react");
  const first = await row();
  first.getByText("Install claude").click();
  (await first.findByText("Cancel")).click();
  await waitFor(() => assert.ok(!first.queryByText("Confirm claude")));
  assert.deepEqual(calls, []);
  for (let i = 0; i < 2; i++) {
    first.getByText("Install claude").click();
    (await first.findByText("Confirm claude")).click();
    if (!i) {
      await slot.findByText(/Could not complete the request/);
      assert.equal(slot.queryByText(/private diagnostic/), null);
    } else {
      await waitFor(() => assert.ok(!first.queryByText("missing")));
      (await row("/second")).getByText("missing");
    }
  }
  const expected = {
    id: "first",
    path: "/first",
    operation: "claude",
    hostId: "remote",
    threadId: "thread",
  };
  assert.deepEqual(calls, [expected, expected]);
});

test("One shield opens Privacy with keyboard and pointer navigation", async (t) => {
  const { app, renderSlot, fireEvent, dom } = await setup(t);
  const fixed = app.tabs.filter((tab) => tab.availability === "fixed");
  assert.deepEqual(
    fixed.map((tab) => tab.id),
    ["privacy"],
  );
  const { readFileSync } = await import("node:fs");
  const { bb } = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url)),
  );
  assert.equal(fixed[0].icon, "ai-privacy-guard/shield");
  assert.equal(bb.branding.experimental_icons.shield, bb.branding.icon);
  assert.match(
    readFileSync(new URL("../" + bb.branding.icon, import.meta.url), "utf8"),
    /<svg/,
  );
  const scope = [];
  const slot = renderSlot(
    fixed[0],
    { threadId: "current", environment: null },
    {
      rpc: {
        report: () => ({ issues: [], cursor: 0, incomplete: false }),
        submissions: () => ({ project: "demo", entries: [] }),
        projects: (args) => {
          scope.push(args);
          if (scope.length === 2) throw new Error("private diagnostic");
          return [];
        },
      },
    },
  );
  t.after(() => slot.unmount());
  const tabs = slot.getAllByRole("tab");
  assert.deepEqual(
    tabs.map((tab) => tab.textContent),
    ["Context", "Submissions", "Git"],
  );
  assert.equal(tabs[0].getAttribute("aria-selected"), "true");
  fireEvent.keyDown(tabs[0], { key: "ArrowLeft" });
  assert.ok(dom.window.document.activeElement === tabs[2]);
  await slot.findByText(/No ready folders/);
  assert.deepEqual(scope, [{ threadId: "current" }]);
  assert.ok(!slot.queryByText("Possible exposures"));
  fireEvent.click(slot.getByText("Refresh folders"));
  await slot.findByText(/Could not complete the request/);
  assert.ok(!slot.queryByText(/No ready folders|private diagnostic/));
  fireEvent.click(tabs[1]);
  await slot.findByText("No recent decisions.");
  assert.ok(!slot.queryByText("Project hooks"));
  fireEvent.keyDown(tabs[1], { key: "Home" });
  await slot.findByText("Possible exposures");
});

test("notify shows incomplete dispatch separately from a clean audit", async (t) => {
  const { app, renderSlot } = await setup(t);
  const view = renderSlot(
    app.tabs[0],
    { threadId: "sample", environment: null },
    {
      settings: { enabled: true, enforcement: "notify" },
      rpc: {
        report: () => ({
          issues: [],
          cursor: 7,
          incomplete: false,
          dispatchNotice: "incomplete",
        }),
      },
    },
  );
  t.after(() => view.unmount());
  await view.findByText(/Dispatch inspection incomplete/);
  view.getByText(/Notify only/);
  view.getByText("Checked through event 7");
});

test("vault adoption, preview cancellation and protected handoff never read the event", async (t) => {
  const { app, renderSlot, fireEvent } = await setup(t);
  const vault = crypto.randomUUID(),
    uuid = "7d87f578-a133-50bf-8056-69f43cabe741";
  const calls = [];
  let reads = 0;
  const slot = renderSlot(
    app.tabs[0],
    { threadId: "private", environment: null },
    {
      rpc: {
        report: () => ({
          cursor: 1,
          incomplete: false,
          issues: [
            {
              seq: 1,
              kind: "token",
              group: 0,
              uuid,
              vault: "sealed",
              location: {
                source: "Message",
                eventId: "e",
                line: 1,
                start: 1,
                end: 3,
                size: 5,
              },
            },
          ],
        }),
        vault: ({ action }) => {
          calls.push(action);
          return {
            id: vault,
            status: "enabled",
            adopted: calls.includes("adopt"),
            session: vault,
            ...(action === "preview"
              ? {
                  count: 1,
                  sessions: 1,
                  scope: "all",
                  includesOtherOrigins: true,
                  token: crypto.randomUUID(),
                }
              : {}),
          };
        },
      },
      sdk: {
        threads: {
          events: {
            list: async () => {
              reads++;
              return [];
            },
          },
        },
      },
    },
  );
  t.after(() => slot.unmount());
  fireEvent.click(await slot.findByText("Finding vault"));
  fireEvent.click(await slot.findByText("Adopt this thread"));
  fireEvent.click(await slot.findByText("Confirm adoption"));
  fireEvent.click(await slot.findByText("Preview cleanup"));
  await slot.findByText(/includes non-BB/i);
  fireEvent.click(slot.getByText("Cancel"));
  assert.deepEqual(calls, ["status", "adopt", "preview"]);
  fireEvent.click(slot.getByLabelText("Reveal occurrence 1 for 10s"));
  await slot.findByText(uuid);
  assert.equal(reads, 0);
});

test("vault setup and maintenance discard stale targets and disable paused capture", async (t) => {
  const { app, renderSlot, fireEvent } = await setup(t);
  let configured = false,
    preview;
  const id = crypto.randomUUID(),
    session = crypto.randomUUID();
  const slot = renderSlot(
    app.tabs[0],
    { threadId: "private", environment: null },
    {
      rpc: {
        report: () => ({ issues: [], cursor: 0, incomplete: false }),
        vault: (input) => {
          if (configured === "plaintext")
            return { status: "plaintext", adopted: false };
          if (!configured) return { status: "unconfigured", adopted: false };
          if (input.action === "preview") {
            preview = input;
            return {
              status: "paused",
              adopted: true,
              id: crypto.randomUUID(),
              token: crypto.randomUUID(),
            };
          }
          return {
            status: "paused",
            adopted: true,
            id,
            session,
            recipients: [{ verified: true, fingerprint: "a".repeat(64) }],
          };
        },
      },
    },
  );
  t.after(() => slot.unmount());
  fireEvent.click(await slot.findByText("Finding vault"));
  await slot.findByText(/Not configured/);
  assert.equal(slot.queryByText("Adopt this thread"), null);
  configured = "plaintext";
  fireEvent.click(slot.getByText("Refresh vault"));
  await slot.findByText(/BB requires an encrypted store/);
  assert.equal(slot.queryByText("Adopt this thread"), null);
  assert.equal(slot.queryByText("Preview cleanup"), null);
  configured = true;
  fireEvent.click(slot.getByText("Refresh vault"));
  assert.equal((await slot.findByText("Capture history")).disabled, true);
  await slot.findByText("a".repeat(64));
  fireEvent.change(slot.getByLabelText("Cleanup scope"), {
    target: { value: "age" },
  });
  fireEvent.change(slot.getByLabelText("Days"), { target: { value: "0" } });
  assert.equal(slot.getByText("Preview cleanup").disabled, true);
  fireEvent.change(slot.getByLabelText("Cleanup scope"), {
    target: { value: "session" },
  });
  fireEvent.click(slot.getByText("Preview cleanup"));
  await slot.findByText(/Vault unavailable or changed/);
  assert.equal(slot.queryByText("Confirm cleanup"), null);
  assert.deepEqual(preview.scope, { session });
  assert.equal(preview.vault, id);
});
