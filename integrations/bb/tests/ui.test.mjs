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
test("Explain in Side Chat prepares a location mention without forking history", async (t) => {
  const { app, renderSlot, fireEvent } = await setup(t);
  assert.equal(app.threadHeaderRows.length, 1);
  assert.equal(app.threadRowMetadata.length, 1);
  const starts = [];
  const explanation = renderSlot(
    app.tabs[0],
    { threadId: "source", environment: null },
    {
      rpc: {
        report: () => ({
          issues: [
            { seq: 1, kind: "incomplete" },
            { seq: 2, kind: "token", suppressed: true },
          ],
          cursor: 2,
          incomplete: false,
        }),
      },
      sdk: {
        threads: {
          spawn: async (args) => {
            starts.push(args);
            return { id: "thr_side" };
          },
        },
      },
      experimental_panel: { openTab: () => true },
    },
  );
  try {
    assert.equal(
      (await explanation.findByText("Inspection failed")).closest("button")
        .draggable,
      false,
    );
    assert.equal(explanation.queryByText("Explain in Side Chat"), null);
    explanation.getByText("Suppressed (1)").click();
    (await explanation.findByText("Explain in Side Chat")).click();
    const draft = await explanation.findByTestId(
      "bb-new-thread-composer-input",
    );
    assert.match(draft.value, /@Token #2/);
    assert.ok(!draft.value.includes("[SECRET]"));
    assert.equal(starts.length, 0);
    fireEvent.change(draft, { target: { value: draft.value + " More?" } });
    explanation.getByTestId("bb-new-thread-composer-submit").click();
    await explanation.findByText("Review");
    assert.equal(starts.length, 1);
    assert.equal(starts[0].visibility, "hidden");
    assert.equal(starts[0].lifecycleOwnerThreadId, "source");
    assert.equal(starts[0].sourceThreadId, undefined);
    assert.equal(starts[0].pluginSubmission, undefined);
    assert.match(starts[0].input[0].text, /More\?$/);
    const { options } = explanation.inspection.experimental_panelCalls.at(-1);
    assert.deepEqual(options.params, { threadId: "thr_side" });
    const chat = renderSlot(
      app.tabs.find((tab) => tab.id === options.tab.id),
      { threadId: "source", environment: null, params: options.params },
    );
    assert.equal(
      chat.getByTestId("bb-thread-chat").dataset.threadId,
      "thr_side",
    );
    chat.unmount();
  } finally {
    explanation.unmount();
  }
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
    await grouped.findByText("git_hash");
    grouped.getByText("checksum");
    assert.equal(grouped.queryByText("full_file_path"), null);
    grouped.getByText("Mark all as not secret (2)").click();
    grouped.getByText("Not a secret").click();
    grouped.getByText("Suppressed (2)").click();
    await grouped.findByText("full_file_path");
    grouped.getByText("Restore all (2)").click();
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
    assert.equal(
      header.inspection.experimental_panelCalls.at(-1).options.tab.id,
      "git",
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
  };
  const git = renderSlot(
    app.tabs.find((tab) => tab.id === "git"),
    props,
    services,
  );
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
  (await slot.findByText("Details")).click();
  await slot.findByText("DB_PASSWORD");
  assert.equal(slot.queryByText(sample), null);
  assert.equal(slot.queryByText("Показать окружение"), null);
  (await slot.findByText("Reveal for 10s")).click();
  await slot.findByText(sample);
  assert.equal(slot.queryByText(/пример/), null);
  slot.getByText("Показать окружение").click();
  const mark = await slot.findByText(sample, { selector: "mark" });
  assert.equal(mark.parentElement.textContent, before + sample + after);
  slot.getByText("Скрыть окружение").click();
  await slot.findByText("Показать окружение");
  assert.equal(slot.queryByText(/пример/), null);
  slot.getByText("Показать окружение").click();
  await slot.findByText("Скрыть окружение");
  slot.getByText("Hide").click();
  await slot.findByText("Reveal for 10s");
  assert.equal(slot.queryByText(/пример/), null);
  assert.equal(slot.queryByText(sample), null);
  slot.getByText("Reveal for 10s").click();
  (await slot.findByText("Показать окружение")).click();
  await slot.findByText("Скрыть окружение");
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
    fireEvent.click(slot.getByText("Скрыть окружение"));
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
    fireEvent.click(slot.getByText("Показать окружение"));
    fireEvent.dragStart(slot.getByText(sample), { dataTransfer });
    fireEvent.dragOver(target.container, { dataTransfer });
    dom.window.dispatchEvent(new dom.window.Event("blur"));
    await slot.findByText("Reveal for 10s");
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
    await act(async () => slot.getByText("Reveal for 10s").click());
    t.mock.timers.tick(9000);
    fireEvent.click(slot.getByText("Показать окружение"));
    assert.ok(slot.getByText("Скрыть окружение"));
    act(() => t.mock.timers.tick(1000));
    assert.ok(slot.getByText("Reveal for 10s"));
    assert.equal(slot.queryByText(/пример/), null);
    assert.equal(slot.queryByText(sample), null);
  } finally {
    t.mock.timers.reset();
  }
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
  const render = (id) =>
    renderSlot(
      app.tabs[0],
      { threadId, environment: null },
      {
        ...options,
        experimental_fixedTabTarget: { tabId: tab.id, target: id },
        rpc: {
          report: () => ({
            issues: [
              issue,
              {
                ...issue,
                seq: 358,
                location: { ...issue.location, start: 54, end: 57 },
              },
            ],
            cursor: 358,
            incomplete: false,
          }),
        },
      },
    );
  const result = render(target);
  await result.findByText("×2");
  assert.equal(result.getByText("×2").getAttribute("aria-expanded"), "false");
  assert.equal(result.queryByText("#342 ↗"), null);
  result.getByText("Linked event #342");
  assert.equal(scrolled, result.getByText("#358 ↗").closest("button"));
  assert.equal(flashed, scrolled);
  assert.equal(result.inspection.navigateCalls.length, 0);
  assert.equal(result.queryByText("Reveal for 10s"), null);
  result.unmount();
  const expired = render(target.replace(/:48$/, ":47"));
  await expired.findByText(/Finding unavailable/);
  expired.unmount();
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
    renderSlot(
      app.tabs.find((tab) => tab.id === "git"),
      props,
      services,
    );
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

test("Header alerts return mounted Privacy tabs to active exposures and Git requests", async (t) => {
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
  fireEvent.click(slot.getByText("Project hooks"));
  await slot.findByText("Refresh projects");
  fireEvent.click(slot.getByText(/Git · Review commit/));
  assert.equal(
    slot.getByText("Project hooks").getAttribute("aria-expanded"),
    "false",
  );
  fireEvent.click(slot.getByText(/⚠ Privacy/));
  assert.equal(
    slot.getByText("Active (1)").getAttribute("aria-pressed"),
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
