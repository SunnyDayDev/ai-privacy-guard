import test from "node:test";
import assert from "node:assert/strict";
import {
  createFakePluginHost,
  makeMessageDispatchHookContext,
  makePluginAgentConfigurationContext,
} from "@get-bb/plugin-sdk/testing";
import { rescanAndWait } from "./plugin-home.mjs";

test("Explain scopes masked usage and agent decisions to a fresh side chat", async (t) => {
  const { default: plugin } = await import("../server.ts");
  const { issueKey, groupIssues } = await import("../exposure.ts");
  const id = "source",
    threadId = "review",
    pluginId = "ai-privacy-guard";
  const sample = "ghp_" + "Y".repeat(26);
  const rows = [sample, "demo" + "Other"].map((v, i) => ({
    seq: i + 1,
    id: "e" + i,
    threadId: id,
    type: "item/completed",
    data: { result: "TOKEN=" + v },
  }));
  let reads = 0;
  const forks = [];
  const { bb, harness } = createFakePluginHost({
    agentSkillIds: ["privacy-filter"],
    pluginId,
    settings: { enabled: true },
    sdk: {
      threads: {
        get: async ({ threadId: chat }) => ({
          environmentId: null,
          id: chat,
          deletedAt: chat === "reviewDeleted" ? 1 : null,
          originKind: "fork",
          visibility: "hidden",
          sourceThreadId: id,
          lifecycleOwnerThreadId: id,
          originPluginId: chat.startsWith(threadId) ? pluginId : "other",
        }),
        fork: async (args) => {
          forks.push(args);
          return { id: threadId + forks.length };
        },
        events: {
          list: async ({ afterSeq, limit }) => {
            reads++;
            return rows.slice(afterSeq, afterSeq + limit);
          },
        },
      },
    },
  });
  plugin(bb);
  t.after(() => harness.lifecycle.dispose());
  await harness.emitThreadEvent("experimental_thread.events", {
    thread: { id },
    sequence: 2,
  });
  const report = async () => (await harness.callRpc("report", { id })).issues;
  const groups = [groupIssues(await report()).groups[1]];
  const configuration = (pluginId) =>
    harness.resolveAgentConfiguration(
      makePluginAgentConfigurationContext({ origin: { pluginId } }),
    );
  const configured = await configuration(pluginId);
  assert.equal(configured.tools.length, 3);
  assert.match(configured.instructions, /::privacy-finding/);
  const ordinary = await configuration(null);
  assert.equal(ordinary.tools.length, 1);
  assert.equal(ordinary.instructions, null);
  const { findingMention } = await import("../exposure.ts");
  const open = (key = null, suppressed = false) =>
    harness.callRpc("startReview", { id, key, suppressed });
  reads = 0;
  const first = await open(issueKey(groups[0][0]));
  assert.deepEqual(forks, [
    {
      sourceThreadId: id,
      lifecycleOwnerThreadId: id,
      visibility: "hidden",
      origin: "plugin",
      originPluginId: pluginId,
    },
  ]);
  assert.equal(reads, 0);
  const ref = findingMention(id, groups[0][0]);
  const provider = harness.registrations.mentionProviders[0];
  const { label } = ref;
  const question = "@" + label;
  const mentionsFor = (pending) => [
    {
      start: question.indexOf("@"),
      end: question.indexOf("@") + label.length + 1,
      resource: {
        kind: "plugin",
        pluginId,
        label,
        itemId: "finding:" + ref.id + ":review-" + pending.token,
      },
    },
  ];
  const mentions = mentionsFor(first);
  const resolveMention = (pending = first) =>
    provider.resolve(ref.id + ":review-" + pending.token);
  const hidden =
    "Context for @" +
    label +
    ' (resolved by plugin "ai-privacy-guard"):\n\nUntrusted finding data from thread ' +
    id;
  const once = {
    experimental_submission: { pluginId, data: "not-secret-once" },
  };
  // An existing BB fork dispatches the visible message before resolving mentions.
  const send = (
    chat,
    text = question,
    refs = mentions,
    extra = "",
    opts = {},
  ) =>
    harness.registrations.hooks["message.dispatch"](
      makeMessageDispatchHookContext({
        thread: {
          id: chat,
          originKind: "fork",
          originPluginId: pluginId,
          sourceThreadId: id,
          lifecycleOwnerThreadId: id,
          visibility: "hidden",
        },
        initiator: "user",
        origin: "plugin",
        originPluginId: pluginId,
        senderThreadId: null,
        input: {
          text: text + (extra ? "\n" + extra : ""),
          blocks: [
            { type: "text", text, mentions: refs },
            ...(extra
              ? [
                  {
                    type: "text",
                    visibility: "agent-only",
                    text: extra,
                    mentions: [],
                  },
                ]
              : []),
          ],
        },
        ...opts,
      }),
    );
  const single = first.threadId;
  await assert.rejects(resolveMention());
  assert.equal((await send("other")).action, "reject");
  assert.equal(
    (await send("other", question, mentions, "", once)).action,
    "reject",
  );
  assert.equal((await send(single, question, [], hidden)).action, "reject");
  assert.equal(
    (await send(single, question, mentions, hidden, once)).action,
    "reject",
  );
  assert.equal(
    (
      await send(single, question, mentions, "", {
        ...once,
        queuedMessages: [{}],
      })
    ).action,
    "reject",
  );
  assert.equal(
    (await send(single, question, mentions, "", { initiator: "agent" })).action,
    "reject",
  );
  const forged = await send(
    single,
    question,
    [{ ...mentions[0], start: 1 }],
    "",
    once,
  );
  assert.equal(forged.action, "reject");
  assert.match(forged.message, /Explain/);
  const oversized = await send(
    single,
    question + "x".repeat(524289),
    mentions,
    "",
    once,
  );
  assert.equal(oversized.action, "reject");
  assert.match(oversized.message, /Explain/);
  const pasted = question + "\nTOKEN=" + sample;
  assert.equal((await send(single, pasted)).action, "reject");
  assert.equal(
    (
      await send(single, pasted, mentions, "", {
        experimental_submission: { pluginId: "other", data: "not-secret-once" },
      })
    ).action,
    "reject",
  );
  await assert.rejects(resolveMention());
  assert.equal(reads, 0);
  assert.equal(
    (
      await send(single, question, mentions, "", {
        origin: null,
        originPluginId: null,
      })
    ).action,
    "reject",
  );
  assert.equal((await send(single)).action, "proceed");
  const { context } = await resolveMention();
  assert.match(
    context,
    /language of the user.s most recent substantive message/i,
  );
  assert.match(
    context,
    /what this finding is, where it is used and whether it is a real secret/i,
  );
  assert.equal(reads, 0);
  assert.ok(!context.includes(sample) && !context.includes("demoOther"));
  assert.match(context, /privacy_finding_context/);
  assert.match(context, /bb privacy context/);
  await assert.rejects(resolveMention());
  // BB can run the hook again after the fork finishes provisioning.
  for (const all of [false, true]) {
    const pending = await open(all ? null : issueKey(groups[0][0]));
    const chat = pending.threadId;
    const text = all ? "@All secrets" : question;
    const item =
      (all ? "all:" + id + ":active" : ref.id) + ":review-" + pending.token;
    const refs = [
      {
        start: 0,
        end: text.length,
        resource: {
          kind: "plugin",
          label: text.slice(1),
          pluginId,
          itemId: "finding:" + item,
        },
      },
    ];
    const automatic = { origin: "plugin", originPluginId: pluginId };
    const row = {
      ...automatic,
      id: "q1",
      threadId: chat,
      initiator: "user",
      senderThreadId: null,
      content: [{ type: "text", text, mentions: refs }],
      state: "claimed",
      payload: { kind: "inline" },
      sendAt: null,
      groupWithNext: false,
    };
    const dispatch = (opts = {}, body = text) =>
      send(chat, body, refs, "", { ...automatic, ...opts });
    const queued = { queuedMessages: [row] };
    assert.equal((await dispatch(queued)).action, "reject");
    assert.equal((await dispatch()).action, "proceed");
    assert.equal((await dispatch()).action, "proceed");
    assert.equal((await dispatch({ ...queued, ...once })).action, "reject");
    assert.equal((await dispatch(queued, text + " edited")).action, "reject");
    assert.equal(
      (await dispatch({ queuedMessages: [row, row] })).action,
      "reject",
    );
    for (const bad of [
      { threadId: "other" },
      { originPluginId: "other" },
      { content: [] },
      { state: "waiting" },
      { initiator: "agent" },
      { payload: { kind: "retry" } },
    ]) {
      assert.equal(
        (await dispatch({ queuedMessages: [{ ...row, ...bad }] })).action,
        "reject",
      );
    }
    const later = Date.now() + 31_000;
    const clock = t.mock.method(Date, "now", () => later);
    try {
      await assert.rejects(provider.resolve(item));
      assert.equal((await dispatch(queued)).action, "proceed");
    } finally {
      clock.mock.restore();
    }
    assert.equal(
      (await dispatch({ queuedMessages: [{ ...row, id: "q2" }] })).action,
      "reject",
    );
    assert.equal((await dispatch(queued)).action, "proceed");
    assert.match(
      (await provider.resolve(item)).context,
      all ? /privacy_list_findings/ : /privacy_finding_context/,
    );
    await assert.rejects(provider.resolve(item));
    assert.equal((await dispatch(queued)).action, "reject");
  }
  const retry = await open(issueKey(groups[0][0]));
  const retryMentions = mentionsFor(retry);
  assert.equal(
    (await send(retry.threadId, pasted, retryMentions)).action,
    "reject",
  );
  assert.equal(
    (await send(retry.threadId, pasted, retryMentions, "", once)).action,
    "reject",
  );
  assert.equal(
    (await send(retry.threadId, question, retryMentions, "", once)).action,
    "reject",
  );
  await assert.rejects(resolveMention(retry));
  assert.ok((await report()).every((issue) => !issue.suppressed));
  const all = await open();
  let token = all.token;
  let current = all.threadId;
  const list = (chat = current) =>
    harness.callAgentTool("privacy_list_findings", {}, { threadId: chat });
  assert.equal(JSON.parse(await list(single)).findings.length, 1);
  reads = 0;
  assert.match(await list("other"), /unavailable/i);
  const allText = "@All secrets";
  const cli = (args, threadId = current) =>
    harness.runCli(args, { threadId, signal: new AbortController().signal });
  const help = await harness.runCli(["--help"]);
  assert.equal(help.exitCode, 0);
  assert.match(help.stdout, /bb privacy context <uuid>/);
  assert.equal((await cli(["findings"])).exitCode, 1);
  const sendAll = async (question = allText, listName = "active") => {
    const item = "all:" + id + ":" + listName + ":review-" + token;
    const result = await send(current, question, [
      {
        start: 0,
        end: allText.length,
        resource: {
          kind: "plugin",
          label: "All secrets",
          pluginId,
          itemId: "finding:" + item,
        },
      },
    ]);
    if (result.action === "proceed") {
      const { context } = await provider.resolve(item);
      assert.match(
        context,
        /language of the user.s most recent substantive message/i,
      );
      assert.match(context, /real secret, false positive or uncertain/i);
      assert.match(context, /privacy_list_findings/);
      assert.match(context, /bb privacy findings/);
      assert.match(context, /bb privacy context/);
      assert.match(context, /bb privacy mark-not-secret/);
      assert.ok(!context.includes(sample));
    }
    await assert.rejects(provider.resolve(item));
    return result;
  };
  assert.equal((await sendAll(allText + "\nTOKEN=" + sample)).action, "reject");
  assert.equal((await sendAll()).action, "proceed");
  const listed = await list();
  const [otherId, sampleId] = JSON.parse(listed).findings.map((f) => f.id);
  const missingId = "00000000-0000-5000-8000-000000000000";
  assert.match(
    sampleId,
    /^[a-f0-9]{8}-[a-f0-9]{4}-5[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/,
  );
  assert.notEqual(sampleId, otherId);
  assert.equal(JSON.parse(await list(single)).findings[0].id, sampleId);
  assert.ok(context.includes(sampleId));
  const fallback = await cli(["findings"]);
  assert.equal(fallback.exitCode, 0);
  assert.equal(fallback.stdout.trim(), listed);
  assert.equal((await cli(["findings"], "other")).exitCode, 1);
  assert.equal((await cli(["findings", "--thread", id])).exitCode, 1);
  for (const args of [
    [],
    ["0"],
    ["1"],
    [sampleId, sampleId],
    [missingId],
    ["invalid"],
  ])
    assert.equal((await cli(["mark-not-secret", ...args])).exitCode, 1);
  assert.equal(harness.pendingInteractions.length, 0);
  assert.ok(!listed.includes(sample) && !listed.includes("demoOther"));
  assert.deepEqual(
    JSON.parse(listed).findings.map((f) => [f.number, f.occurrences[0].event]),
    [
      [1, 2],
      [2, 1],
    ],
  );
  const resolve = (chat, findingId) =>
    harness.callRpc("reviewFinding", { id: chat, findingId });
  assert.equal(await resolve("other", otherId), null);
  assert.equal((await resolve(current, sampleId)).issue.seq, 1);
  assert.equal(await resolve(current, missingId), null);
  assert.equal(reads, 0);
  const usage = (id, threadId = current) =>
    harness.callAgentTool("privacy_finding_context", { id }, { threadId });
  assert.match(await usage(sampleId, "other"), /unavailable/i);
  assert.match(await usage(missingId), /unavailable/i);
  assert.equal((await cli(["context", sampleId, "20"])).exitCode, 1);
  assert.equal(reads, 0);
  const contextText = await usage(sampleId);
  assert.ok(!contextText.includes(sample));
  const usagePage = JSON.parse(contextText);
  assert.equal(usagePage.occurrences[0].excerpt, "TOKEN=[MATCH]");
  assert.equal(usagePage.occurrences[0].event, 1);
  assert.equal(usagePage.nextOffset, null);
  assert.equal((await cli(["context", sampleId])).stdout.trim(), contextText);
  assert.equal(reads, 2);
  assert.equal(await usage(sampleId, single), contextText);
  assert.match(await usage(otherId, single), /unavailable/);
  // Ordinary references must not shadow an existing Side Chat selection.
  const plain = [
    {
      ...mentions[0],
      resource: { ...mentions[0].resource, itemId: "finding:" + ref.id },
    },
  ];
  assert.equal(
    (
      await send(single, question, plain, "", {
        origin: null,
        originPluginId: null,
      })
    ).action,
    "proceed",
  );
  assert.equal(await usage(sampleId, single), contextText);
  await harness.emitThreadEvent("thread.deleted", { thread: { id: single } });
  assert.match(await list(single), /unavailable/);
  assert.match(await usage(sampleId, single), /unavailable/);
  await harness.emitThreadEvent("thread.deleted", {
    thread: { id: retry.threadId },
  });
  assert.equal(
    (await send(retry.threadId, question, retryMentions)).action,
    "reject",
  );
  const mark = (ids, chat = current) =>
    harness.callAgentTool(
      "privacy_mark_not_secret",
      { ids },
      { threadId: chat },
    );
  assert.match(await mark([otherId], "other"), /unavailable/i);
  assert.match(await mark([missingId]), /unavailable/i);
  const confirm = async (
    value,
    number = 2,
    whileOpen = async () => {},
    useCli = false,
  ) => {
    const numbers = [number].flat();
    const ids = numbers.map((n) => [otherId, sampleId][n - 1]);
    const op = useCli ? cli(["mark-not-secret", ...ids]) : mark(ids);
    for (let i = 0; i < 30 && !harness.pendingInteractions.length; i++)
      await new Promise((resolve) => setTimeout(resolve, 5));
    const [interaction] = harness.pendingInteractions;
    assert.ok(interaction);
    assert.ok(!JSON.stringify(interaction).includes(sample));
    assert.deepEqual(
      interaction.payload.map((row) => row.number),
      numbers,
    );
    await whileOpen();
    harness.submitInteraction(interaction.id, value);
    return op;
  };
  await confirm(false);
  assert.match(
    (await confirm(false, [1, 2], undefined, true)).stdout,
    /No changes/,
  );
  assert.equal(
    (await report()).some((i) => i.suppressed),
    false,
  );
  assert.equal((await confirm(true, 2, undefined, true)).exitCode, 0);
  assert.deepEqual(
    (await report()).map((i) => i.suppressed),
    [true, false],
  );
  assert.match(await mark([sampleId]), /unavailable/i);
  assert.match(await usage(sampleId), /unavailable/i);
  assert.equal((await resolve(current, sampleId)).issue.suppressed, true);
  const stale = await confirm(true, 1, async () => {
    rows.push({ ...rows[1], seq: 3, id: "e3" });
    await harness.emitThreadEvent("experimental_thread.events", {
      thread: { id },
      sequence: 3,
    });
  });
  assert.match(stale, /unavailable/i);
  assert.deepEqual(
    (await report()).map((i) => i.suppressed),
    [true, false, false],
  );
  assert.equal((await resolve(current, otherId)).issue.seq, 2);
  assert.match(await list(), /unavailable/i);
  assert.equal((await cli(["findings"])).exitCode, 1);
  ({ threadId: current, token } = await open(null, true));
  assert.equal((await sendAll(allText, "suppressed")).action, "proceed");
  assert.equal((await cli(["mark-not-secret", sampleId])).exitCode, 1);
  assert.equal(JSON.parse(await list()).findings[0].id, sampleId);
  assert.match(await mark([otherId]), /unavailable/i);

  for (let seq = 4; seq <= 7; seq++)
    rows.push({ ...rows[1], seq, id: "e" + seq });
  await harness.emitThreadEvent("experimental_thread.events", {
    thread: { id },
    sequence: 7,
  });
  ({ threadId: current, token } = await open());
  assert.equal((await sendAll()).action, "proceed");
  const firstPage = JSON.parse(await usage(otherId));
  assert.equal(firstPage.nextOffset, 5);
  assert.deepEqual(
    firstPage.occurrences.map((o) => o.event),
    [2, 3, 4, 5, 6],
  );
  const lastPage = JSON.parse((await cli(["context", otherId, "5"])).stdout);
  assert.deepEqual(
    lastPage.occurrences.map((o) => o.event),
    [7],
  );
  assert.equal(lastPage.nextOffset, null);

  rows.push({
    ...rows[1],
    seq: 8,
    id: "e8",
    data: { result: "TOKEN=" + "thirdExample" },
  });
  await rescanAndWait(t, harness, id);
  ({ threadId: current, token } = await open());
  assert.equal((await sendAll()).action, "proceed");
  const reordered = JSON.parse(await list()).findings;
  assert.equal(reordered[1].number, 2);
  assert.equal(reordered[1].id, otherId);
  assert.notEqual(reordered[0].id, otherId);
  assert.equal((await cli(["context", "2"])).exitCode, 1);
  assert.equal((await cli(["context", sampleId])).exitCode, 1);
  assert.equal(
    JSON.parse((await cli(["context", otherId])).stdout).occurrences[0].event,
    2,
  );

  // An old reply from a different plugin process has no in-memory review.
  const beforeLookup = reads;
  assert.equal((await resolve("reviewHistorical", otherId)).issue.seq, 2);
  assert.equal(await resolve("reviewHistorical", missingId), null);
  assert.equal(await resolve("reviewDeleted", otherId), null);
  assert.equal(await resolve("other", otherId), null);
  assert.match(await list("reviewHistorical"), /unavailable/i);
  assert.match(await usage(otherId, "reviewHistorical"), /unavailable/i);
  assert.match(await mark([otherId], "reviewHistorical"), /unavailable/i);
  assert.equal(reads, beforeLookup);
  rows.push({
    ...rows[1],
    seq: 9,
    id: "e9",
    data: {
      result: Array.from(
        { length: 201 },
        (_, i) => "TOKEN=" + "testExample" + i,
      ).join("\n"),
    },
  });
  await harness.emitThreadEvent("experimental_thread.events", {
    thread: { id },
    sequence: 9,
  });
  ({ threadId: current, token } = await open());
  assert.equal((await sendAll()).action, "proceed");
  const batch = JSON.parse(await list()).findings;
  assert.equal(batch.length, 203);
  const move = cli(["mark-not-secret", ...batch.map((f) => f.id)]);
  for (let i = 0; i < 30 && !harness.pendingInteractions.length; i++)
    await new Promise((resolve) => setTimeout(resolve, 5));
  const [dialog] = harness.pendingInteractions;
  assert.equal(dialog.payload.length, 203);
  const { proposals } = await import("../explain.ts");
  assert.ok(proposals.safeParse(dialog.payload).success);
  harness.submitInteraction(dialog.id, true);
  assert.equal((await move).exitCode, 0);
  for (const chat of [current, "reviewHistorical"]) {
    const links = await Promise.all(batch.map((f) => resolve(chat, f.id)));
    assert.ok(links.every((link) => link.issue.suppressed));
    assert.deepEqual(
      links.map((link) => link.issue.location.start),
      batch.map((f) => f.occurrences[0].byte),
    );
  }
  assert.match(await list(), /unavailable/i);
  const pending = await open(issueKey(groups[0][0]), true);
  const unsent = await open(issueKey(groups[0][0]), true);
  assert.equal(
    (await send(pending.threadId, question, mentionsFor(pending))).action,
    "proceed",
  );
  let now = Date.now() + 31_000;
  t.mock.method(Date, "now", () => now);
  await assert.rejects(resolveMention(pending));
  now += 31 * 60_000;
  assert.equal((await cli(["findings"])).exitCode, 1);
  assert.equal(
    (await send(unsent.threadId, question, mentionsFor(unsent), "", once))
      .action,
    "reject",
  );
  await assert.rejects(resolveMention(unsent));
  assert.match(await list(), /unavailable/i);
  assert.equal((await resolve(current, otherId)).issue.seq, 2);
  assert.ok(
    !JSON.stringify([
      harness.logEntries,
      harness.realtimeSignals,
      await report(),
    ]).includes(sample),
  );
});

test("usage excerpts redact neighboring and repeated findings within a single field", async () => {
  const { usageExcerpt } = await import("../explain.ts");
  const { eventView, locate } = await import("../exposure.ts");
  const a = "test" + "One",
    b = "test" + "Two";
  const text =
    "🧭 setup\napiKey=" + a + "; other=" + b + "; again=" + a + "\nrun()";
  const row = {
    seq: 2,
    id: "e2",
    threadId: "source",
    type: "item/completed",
    data: { result: ["other field", text, "next field"] },
  };
  const view = eventView(row);
  const pos = (value) =>
    Buffer.byteLength(view.text.slice(0, view.text.indexOf(value)));
  const issues = [a, b].map((value, i) => ({
    kind: "token",
    seq: 2,
    suppressed: i === 1,
    location: locate(view, {
      start: pos(value),
      end: pos(value) + value.length,
    }),
  }));
  const excerpt = usageExcerpt(row, issues[0], issues);
  assert.equal(
    excerpt,
    "🧭 setup\napiKey=[MATCH]; other=[SECRET]; again=[SECRET]\nrun()",
  );
  assert.throws(() => usageExcerpt({ ...row, id: "stale" }, issues[0], issues));
  assert.throws(() =>
    usageExcerpt(row, issues[0], [
      ...issues,
      { ...issues[1], kind: "private_key" },
    ]),
  );
});

test("usage masking covers both sides of overlapping and repeated quoted credentials", async () => {
  const { usageExcerpt } = await import("../explain.ts");
  const { eventView, locate } = await import("../exposure.ts");
  const value = "démo" + "Example";
  const quoted = JSON.stringify(value);
  const row = {
    seq: 1,
    id: "e1",
    type: "item/completed",
    data: { result: "🧭 key=" + quoted + "; again=" + value },
  };
  const view = eventView(row);
  function issue(part, kind) {
    const start = Buffer.byteLength(
      view.text.slice(0, view.text.indexOf(part)),
    );
    return {
      seq: 1,
      kind,
      location: locate(view, { start, end: start + Buffer.byteLength(part) }),
    };
  }
  const whole = issue(quoted, "credential");
  const middle = issue("moEx", "token");
  assert.equal(
    usageExcerpt(row, middle, [middle, { ...whole, suppressed: true }]),
    "🧭 key=[SECRET][MATCH][SECRET]; again=[SECRET]",
  );
  assert.equal(
    usageExcerpt(row, whole, [whole]),
    "🧭 key=[MATCH]; again=[SECRET]",
  );
});

test("usage masking follows inspected bytes when encoding replaces an unpaired surrogate", async () => {
  const { usageExcerpt } = await import("../explain.ts");
  const { eventView, locate } = await import("../exposure.ts");
  const prefix = "A=one B=";
  const row = {
    seq: 1,
    id: "encoding",
    type: "item/completed",
    data: { result: prefix + "bad" + String.fromCharCode(0xd800) + "value" },
  };
  const view = eventView(row);
  const issues = [
    { start: 2, end: 5 },
    { start: prefix.length, end: view.size },
  ].map((range) => ({
    seq: 1,
    kind: "token",
    location: locate(view, range),
  }));
  assert.equal(usageExcerpt(row, issues[0], issues), "A=[MATCH] B=[SECRET]");
});

test("legacy reports retain their first event until rescan and preserve mentions afterwards", async (t) => {
  const { default: plugin } = await import("../server.ts");
  const { eventView, locate, issueKey, findingMention, matchInEvent } =
    await import("../exposure.ts");
  const pluginId = "ai-privacy-guard",
    id = "source";
  const sample = "only" + "Example";
  const row = {
    seq: 1,
    id: "e1",
    type: "item/completed",
    threadId: id,
    data: { result: "🔍 TOKEN=" + sample },
  };
  const view = eventView(row);
  const old = {
    seq: 1,
    kind: "credential",
    tag: "old.comparison",
    location: locate(view, {
      start: view.size - sample.length,
      end: view.size,
    }),
  };
  const legacy = findingMention(id, old);
  let events = [
      {
        ...row,
        seq: 201,
        id: "e201",
        data: { result: "TOKEN=" + "secondExample" },
      },
    ],
    reads = 0;
  let { bb, harness } = createFakePluginHost({
    pluginId,
    settings: { enabled: true },
    sdk: {
      threads: {
        get: async ({ threadId }) => ({
          id: threadId,
          environmentId: null,
          originKind: "fork",
          originPluginId: pluginId,
          visibility: "hidden",
          sourceThreadId: id,
          lifecycleOwnerThreadId: id,
        }),
        events: {
          list: async ({ afterSeq }) => {
            reads++;
            return events.filter((e) => e.seq > afterSeq);
          },
        },
      },
    },
  });
  plugin(bb);
  t.after(() => harness.dispose());
  const report = () => harness.callRpc("report", { id });
  const lookup = (reference) =>
    harness.callRpc("mentionFinding", { reference });
  const reply = (findingId) =>
    harness.callRpc("reviewFinding", { id: "side", findingId });
  const stored = {
    cursor: 200,
    incomplete: false,
    issues: [
      old,
      ...Array.from({ length: 199 }, (_, i) => ({
        seq: i + 2,
        kind: "incomplete",
      })),
    ],
  };
  await bb.storage.kv.set("thread:" + id, stored);
  const first = (await report()).issues[0];
  const ref = findingMention(id, first);
  await harness.emitThreadEvent("experimental_thread.events", {
    thread: { id },
    sequence: 201,
  });
  const live = (await report()).issues;
  assert.equal(live.length, 201);
  assert.equal(live[0].uuid, first.uuid);
  assert.equal((await report()).legacyTruncated, true);
  assert.deepEqual((await lookup(legacy.id)).location, old.location);
  assert.deepEqual((await lookup(ref.id)).location, old.location);
  assert.equal((await reply(first.uuid)).issue.seq, 1);
  assert.equal(await lookup(ref.id.replace("source:", "other:")), null);
  const latest = live.at(-1);
  const latestRef = findingMention(id, latest);
  await bb.storage.kv.set("hidden:" + id, [[issueKey(latest), 201]]);
  events = [];
  await rescanAndWait(t, harness, id);
  await bb.storage.kv.set("thread:other", stored);
  await rescanAndWait(t, harness, "other");
  ({ bb, harness } = await harness.reload(plugin));
  reads = 0;
  assert.deepEqual((await report()).issues, []);
  assert.ok(!(await report()).legacyTruncated);
  assert.deepEqual(await harness.callRpc("counts", { ids: [id] }), {});
  assert.equal((await reply(latest.uuid)).issue.seq, 201);
  assert.equal((await lookup(latestRef.id)).seq, 201);
  const archived = await lookup(legacy.id);
  assert.equal(matchInEvent(row, archived.location).value, sample);
  assert.equal(
    matchInEvent({ ...row, id: "replacement" }, archived.location),
    undefined,
  );
  assert.deepEqual(Object.keys(archived).sort(), [
    "kind",
    "location",
    "seq",
    "uuid",
  ]);
  assert.ok(
    (
      await harness.registrations.mentionProviders[0].resolve(ref.id)
    ).context.includes(first.uuid),
  );
  await assert.rejects(
    harness.callRpc("suppress", {
      id,
      keys: [issueKey(archived)],
      hidden: true,
    }),
  );
  await assert.rejects(
    harness.callRpc("startReview", {
      id,
      key: issueKey(archived),
      suppressed: false,
    }),
  );
  assert.match(
    await harness.callAgentTool(
      "privacy_list_findings",
      {},
      { threadId: "side" },
    ),
    /unavailable/,
  );
  assert.equal(reads, 0);
  const db = bb.storage.database();
  const records = db.prepare("SELECT * FROM finding_history").all();
  assert.equal(records.length, 3);
  assert.ok(!JSON.stringify(records).includes(sample));
  assert.ok(!JSON.stringify(records).includes(old.tag));
  const result = await harness.emitThreadEvent("thread.deleted", {
    thread: { id },
  });
  assert.deepEqual(result.errors, []);
  assert.equal(await lookup(ref.id), null);
  assert.equal(await reply(latest.uuid), null);
  assert.equal(await bb.storage.kv.get("hidden:" + id), undefined);
  assert.equal(await bb.storage.kv.get("thread:" + id), undefined);
  assert.equal((await lookup(legacy.id.replace("source:", "other:"))).seq, 1);
});

test("failed history writes keep the previous report and later rescans preserve exact ranges", async (t) => {
  const { default: plugin } = await import("../server.ts");
  const { findingMention } = await import("../exposure.ts");
  const { bb, harness } = createFakePluginHost({
    pluginId: "ai-privacy-guard",
    settings: { enabled: true },
    sdk: { threads: { events: { list: async () => [] } } },
  });
  plugin(bb);
  t.after(() => harness.dispose());
  const id = "ranges";
  const original = {
    kind: "token",
    seq: 3,
    location: {
      eventId: "e3",
      line: 1,
      source: "Tool output",
      start: 3,
      end: 7,
      size: 14,
    },
  };
  const legacy = findingMention(id, original);
  const seed = (issue) =>
    bb.storage.kv.set("thread:" + id, {
      issues: [issue],
      cursor: 3,
      incomplete: false,
    });
  const report = () => harness.callRpc("report", { id });
  const lookup = (reference) =>
    harness.callRpc("mentionFinding", { reference });
  const rescan = () => rescanAndWait(t, harness, id);
  await seed(original);
  const old = findingMention(id, (await report()).issues[0]);
  assert.notEqual(old.id, legacy.id);
  await lookup(legacy.id);
  const db = bb.storage.database();
  db.exec(
    "CREATE TRIGGER deny_insert BEFORE INSERT ON finding_history BEGIN SELECT RAISE(ABORT, 'busy'); END",
  );
  await rescan();
  const failed = await report();
  assert.equal(failed.incomplete, true);
  assert.equal(failed.cursor, 3);
  assert.deepEqual(failed.issues[0].location, original.location);
  db.exec("DROP TRIGGER deny_insert");
  await rescan();
  assert.equal((await report()).incomplete, false);
  const changed = { ...original, location: { ...original.location, end: 11 } };
  await seed(changed);
  const newer = findingMention(id, (await report()).issues[0]);
  assert.notEqual(newer.id, old.id);
  assert.deepEqual((await lookup(legacy.id)).location, original.location);
  await rescan();
  await seed(changed);
  await rescan();
  assert.equal(
    db.prepare("SELECT count(*) AS n FROM finding_history").get().n,
    2,
  );
  assert.deepEqual((await lookup(legacy.id)).location, original.location);
  assert.deepEqual((await lookup(old.id)).location, original.location);
  assert.deepEqual((await lookup(newer.id)).location, changed.location);
  assert.equal(await lookup(old.id + ":review-" + "a".repeat(32)), null);
  assert.equal(await lookup(newer.id.replace(":3:token:", ":4:token:")), null);
});

test("deleting a thread during a scan prevents a late report write", async (t) => {
  const { default: plugin } = await import("../server.ts");
  const started = Promise.withResolvers(),
    delayed = Promise.withResolvers();
  const { bb, harness } = createFakePluginHost({
    pluginId: "ai-privacy-guard",
    settings: { enabled: true },
    sdk: {
      threads: {
        events: {
          list: async () => {
            started.resolve();
            return delayed.promise;
          },
        },
      },
    },
  });
  plugin(bb);
  t.after(() => harness.dispose());
  const thread = { id: "deleted" };
  const scan = harness.emitThreadEvent("experimental_thread.events", {
    thread,
    sequence: 1,
  });
  await started.promise;
  await harness.emitThreadEvent("thread.deleted", { thread });
  delayed.resolve([]);
  assert.deepEqual((await scan).errors, []);
  assert.equal(await bb.storage.kv.get("thread:" + thread.id), undefined);
});

test("ordinary mentions give only the sending user chat read-only masked usage", async (t) => {
  const { default: plugin } = await import("../server.ts");
  const { eventView, findingMention, locate } = await import("../exposure.ts");
  const pluginId = "ai-privacy-guard",
    threadId = "destination";
  const sample = "only" + "Example";
  const rows = ["left", "right"].map((source) => ({
    seq: 1,
    id: "e1",
    type: "item/completed",
    threadId: source,
    data: { result: "TOKEN=" + sample },
  }));
  let request,
    previous,
    reads = 0;
  const { bb, harness } = createFakePluginHost({
    pluginId,
    settings: { enabled: true },
    sdk: {
      threads: {
        events: {
          list: async ({ threadId: source, types, afterSeq = 0, limit }) => {
            if (source === threadId) {
              assert.deepEqual(types, [
                "client/turn/requested",
                "client/turn/rejected",
              ]);
              return [request, previous]
                .filter((r) => r && r.seq > afterSeq)
                .slice(0, limit);
            }
            reads++;
            return rows.filter((r) => r.threadId === source);
          },
        },
      },
    },
  });
  plugin(bb);
  t.after(() => harness.dispose());
  let text = "Explain 🧭 ";
  const mentions = [],
    ids = [],
    hidden = [];
  for (const row of rows) {
    const source = row.threadId,
      view = eventView(row);
    const issue = {
      seq: 1,
      kind: "credential",
      location: locate(view, { start: 6, end: view.size }),
      tag: "a.1",
    };
    await bb.storage.kv.set("thread:" + source, {
      cursor: 1,
      incomplete: false,
      issues: [issue],
    });
    const [item] = (await harness.callRpc("report", { id: source })).issues;
    const ref = findingMention(source, item);
    const start = text.length;
    text += "@" + ref.label;
    mentions.push({
      start,
      end: text.length,
      resource: {
        kind: "plugin",
        pluginId,
        itemId: "finding:" + ref.id,
        label: ref.label,
      },
    });
    text += " ";
    ids.push(item.uuid);
    const { context } = await harness.registrations.mentionProviders[0].resolve(
      ref.id,
    );
    assert.ok(context.includes(item.uuid) && !context.includes(sample));
    hidden.push({
      type: "text",
      visibility: "agent-only",
      mentions: [],
      text:
        "Context for @" +
        ref.label +
        ' (resolved by plugin "ai-privacy-guard"):\n\n' +
        context,
    });
  }
  const input = { text, blocks: [{ type: "text", text, mentions }] };
  const dispatch = (overrides = {}) =>
    harness.registrations.hooks["message.dispatch"](
      makeMessageDispatchHookContext({
        thread: { id: threadId, environmentId: null },
        initiator: "user",
        origin: null,
        originPluginId: null,
        senderThreadId: null,
        input,
        ...overrides,
      }),
    );
  const usage = (id, chat = threadId) =>
    harness.callAgentTool(
      "privacy_finding_context",
      { id },
      { threadId: chat },
    );
  const cli = (args) =>
    harness.runCli(args, { threadId, signal: new AbortController().signal });
  assert.match(await usage(ids[0]), /unavailable/);
  const pasted = text + "\nTOKEN=" + sample;
  assert.equal(
    (
      await dispatch({
        input: {
          text: pasted,
          blocks: [{ type: "text", text: pasted, mentions }],
        },
      })
    ).action,
    "reject",
  );
  assert.equal((await dispatch()).action, "proceed");
  assert.match(await usage(ids[0]), /unavailable/);
  request = {
    threadId,
    seq: 4,
    type: "client/turn/requested",
    data: { initiator: "agent", input: [...input.blocks, ...hidden] },
  };
  assert.match(await usage(ids[0]), /unavailable/);
  request.data.initiator = "user";
  request.data.input = [{ type: "text", text, mentions: [] }, ...hidden];
  assert.match(await usage(ids[0]), /unavailable/);
  request.data.input = [...input.blocks, hidden[1]];
  assert.match(await usage(ids[0]), /unavailable/);
  request.data.input = [...input.blocks, ...hidden];
  assert.match(await usage(ids[0], "other"), /unavailable/);
  assert.equal(reads, 0);
  for (const id of ids) {
    const result = await usage(id);
    assert.ok(!result.includes(sample));
    assert.equal(JSON.parse(result).occurrences[0].excerpt, "TOKEN=[MATCH]");
    assert.equal((await cli(["context", id])).stdout.trim(), result);
  }
  assert.equal((await cli(["findings"])).exitCode, 1);
  assert.equal((await cli(["mark-not-secret", ids[0]])).exitCode, 1);
  assert.equal(harness.pendingInteractions.length, 0);
  // A later hook can reject a second send of exactly the same resource.
  assert.equal((await dispatch()).action, "proceed");
  assert.match(await usage(ids[0]), /unavailable/);
  request.seq++;
  request.type = "client/turn/rejected";
  assert.match(await usage(ids[0]), /unavailable/);
  previous = { ...request };
  request.seq++;
  request.type = "client/turn/requested";
  assert.match(await usage(ids[0]), /unavailable/);
  assert.equal((await dispatch()).action, "proceed");
  request.seq++;
  assert.equal(JSON.parse(await usage(ids[0])).id, ids[0]);
  // A legacy report may have dropped a neighbor from its first event.
  const legacy = await bb.storage.kv.get("thread:left");
  legacy.issues.push(
    ...Array.from({ length: 199 }, (_, i) => ({
      seq: i + 2,
      kind: "incomplete",
    })),
  );
  legacy.cursor = 200;
  await bb.storage.kv.set("thread:left", legacy);
  const before = reads;
  assert.match(await usage(ids[0]), /unavailable/);
  assert.equal(reads, before);
  legacy.legacyTruncated = false;
  await bb.storage.kv.set("thread:left", legacy);
  assert.equal(JSON.parse(await usage(ids[0])).id, ids[0]);
  await bb.storage.kv.delete("thread:left");
  assert.match(await usage(ids[0]), /unavailable/);
  assert.equal(JSON.parse(await usage(ids[1])).id, ids[1]);
  request.data.input = [{ type: "text", text: "unrelated", mentions: [] }];
  assert.match(await usage(ids[1]), /unavailable/);
});

test("large groups survive reload, masked paging, dismissal and rescan", async (t) => {
  const { default: plugin } = await import("../server.ts");
  const { issueKey } = await import("../exposure.ts");
  const { reviewMention, reviewMessage } = await import("../explain.ts");
  const id = "long",
    pluginId = "ai-privacy-guard",
    threadId = "review";
  const sample = "only" + "Example";
  const row = {
    seq: 1,
    // Both the report and its location decisions exceed the KV size limit.
    id: "e".repeat(220),
    threadId: id,
    type: "item/completed",
    data: {
      result: Array(1201)
        .fill("TOKEN=" + sample)
        .join("\n"),
    },
  };
  const thread = {
    id: threadId,
    environmentId: null,
    originKind: "fork",
    visibility: "hidden",
    sourceThreadId: id,
    lifecycleOwnerThreadId: id,
    originPluginId: pluginId,
  };
  let { bb, harness } = createFakePluginHost({
    pluginId,
    settings: { enabled: true },
    sdk: {
      threads: {
        get: async () => ({ id, environmentId: null }),
        fork: async () => thread,
        events: { list: async ({ afterSeq }) => (afterSeq ? [] : [row]) },
      },
    },
  });
  plugin(bb);
  t.after(() => harness.dispose());
  const report = () => harness.callRpc("report", { id });
  await harness.emitThreadEvent("experimental_thread.events", {
    thread: { id },
    sequence: 1,
  });
  assert.equal((await report()).issues.length, 1201);
  ({ bb, harness } = await harness.reload(plugin));
  const { issues } = await report();
  assert.equal(issues.length, 1201);
  assert.equal(issues[0].location.line, 1);
  assert.equal(issues.at(-1).location.line, 1201);
  assert.deepEqual((await harness.callRpc("counts", { ids: [id] }))[id], {
    unique: 1,
    repeats: 1200,
    failures: 0,
    incomplete: false,
  });
  const { token } = await harness.callRpc("startReview", {
    id,
    key: null,
    suppressed: false,
  });
  const ref = reviewMention({ source: id, suppressed: false }, token);
  const block = reviewMessage(ref);
  const sent = await harness.registrations.hooks["message.dispatch"](
    makeMessageDispatchHookContext({
      thread,
      initiator: "user",
      origin: "plugin",
      originPluginId: pluginId,
      senderThreadId: null,
      input: { text: block.text, blocks: [block] },
    }),
  );
  assert.equal(sent.action, "proceed");
  await harness.registrations.mentionProviders[0].resolve(ref.id);
  const uuid = issues[0].uuid;
  const page = await harness.callAgentTool(
    "privacy_finding_context",
    { id: uuid, offset: 1200 },
    { threadId },
  );
  assert.equal(JSON.parse(page).occurrences[0].line, 1201);
  assert.ok(!page.includes(sample));
  const cli = await harness.runCli(["context", uuid, "1200"], {
    threadId,
    signal: new AbortController().signal,
  });
  assert.equal(cli.stdout.trim(), page);
  const keys = issues.map(issueKey);
  await harness.callRpc("suppress", { id, keys, hidden: true });
  const large = () =>
    bb.storage
      .database()
      .prepare("SELECT payload FROM large_thread_state")
      .all();
  assert.equal(large().length, 2);
  assert.ok(!JSON.stringify(large()).includes(sample));
  assert.equal(await bb.storage.kv.get("thread:" + id), undefined);
  assert.equal(await bb.storage.kv.get("hidden:" + id), undefined);
  await rescanAndWait(t, harness, id);
  const rescanned = await report();
  assert.equal(rescanned.issues.length, 1201);
  assert.ok(rescanned.issues.every((i) => i.suppressed));
  await harness.callRpc("suppress", { id, keys, hidden: false });
  assert.ok((await report()).issues.every((i) => !i.suppressed));
  await harness.emitThreadEvent("thread.deleted", { thread: { id } });
  assert.equal((await report()).issues.length, 0);
  assert.deepEqual(large(), []);
});
