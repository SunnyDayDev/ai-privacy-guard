import { dispatchScope, auditScope, origin } from "./exceptions.ts";
import { isAbsolute } from "node:path";
import { realpath } from "node:fs/promises";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  rpc,
  hostContract,
  type Report,
  type Issue,
  type Counts,
  type Submission,
} from "./contract.ts";
import { inspectText, rejection, type Finding } from "./guard.ts";
import {
  eventView,
  locate,
  issueKey,
  activeCounts,
  collectReference,
  findingProvider,
  findingMention,
  findingThread,
} from "./exposure.ts";

import { fallbacks, modes } from "./policy.ts";
import { createGrouper, Receipts } from "./review.ts";

type StoredReport = Omit<Report, "issues"> & {
  issues: (Omit<Issue, "group" | "generation"> & { tag?: string })[];
};

function choice(
  label: string,
  options: Record<string, string>,
  initial: string,
) {
  return {
    type: "select" as const,
    label,
    options: Object.keys(options),
    experimental_optionLabels: options,
    default: initial,
  };
}

export default function plugin(bb: BbPluginApi) {
  const settings = bb.settings.define({
    enabled: {
      type: "boolean",
      label: "Check outgoing text and audit new events on this BB server",
      default: false,
    },
    dispatchMode: choice("Before sending", modes, "configured"),
    dispatchFallback: choice(
      "Before sending · model failure",
      fallbacks,
      "stop",
    ),
    auditMode: choice("Recorded events", modes, "configured"),
    auditFallback: choice("Recorded events · model failure", fallbacks, "stop"),
    keepStrong: {
      type: "boolean",
      label: "Keep strong rule matches in confirmation modes",
      description:
        "Private key markers, provider tokens, authorization headers and URL credentials still require explicit review.",
      default: true,
    },
  });
  const host = bb.hosts.experimental_client({ contract: hostContract });
  const kv = bb.storage.kv;
  const groupMatches = createGrouper();
  const read = async (id: string): Promise<StoredReport> =>
    (await kv.get<StoredReport>("thread:" + id)) ?? {
      cursor: 0,
      issues: [],
      incomplete: false,
    };
  bb.ui.registerMentionProvider({
    id: findingProvider,
    label: "Privacy findings",
    search: () => [],
    async resolve(itemId) {
      // The client may supply any ID. Never use it to fetch event contents.
      const unavailable = new Error(
        "Finding unavailable. Refresh Privacy and attach it again.",
      );
      const threadId = findingThread(itemId);
      if (!threadId) throw unavailable;
      const { issues } = await read(threadId);
      const issue = issues.find(
        (row) => findingMention(threadId, row)?.id === itemId,
      );
      if (!issue) throw unavailable;
      const position = issue.location
        ? `, ${issue.location.source}, line ${issue.location.line}, UTF-8 byte ${issue.location.start}`
        : "";
      return {
        context: `Privacy Guard flagged [SECRET] in @thread:${threadId}#msg=${issue.seq}${position}. Discuss this location without retrieving or repeating the value.`,
      };
    },
  });
  const receipts = new Receipts();
  const fallbackThreads = new Set<string>();
  const hidden = async (id: string) =>
    new Set((await kv.get<string[]>("hidden:" + id)) ?? []);
  let writes = Promise.resolve();
  function mark(id: string, keys: string[], hide: boolean) {
    const op = writes.then(async () => {
      const set = await hidden(id);
      for (const k of keys)
        if (hide) set.add(k);
        else set.delete(k);
      await kv.set("hidden:" + id, [...set].slice(-1000));
    });
    writes = op.catch(() => {});
    return op;
  }
  async function reportFor(id: string): Promise<Report> {
    const [report, set] = await Promise.all([read(id), hidden(id)]);
    // Only report-local numbers cross RPC, never server comparison tags.
    const groups = new Map<string, number>();
    const generations = new Map<string, number>();
    function index(map: Map<string, number>, key: string) {
      if (!map.has(key)) map.set(key, map.size);
      return map.get(key)!;
    }
    return {
      ...report,
      dispatchFallback: fallbackThreads.has(id),
      issues: report.issues.map(({ tag, ...issue }) => ({
        ...issue,
        ...(tag && {
          group: index(groups, tag),
          generation: index(generations, tag.split(".")[0]),
        }),
        suppressed: set.has(issueKey(issue)),
      })),
    };
  }
  // Keep inspection on the server. Never interpret a remote path locally.
  async function localProject(environmentId: string | null) {
    if (!environmentId) return;
    const env = await bb.sdk.environments.get({ environmentId });
    if (
      env.id !== environmentId ||
      env.status !== "ready" ||
      !env.path ||
      env.hostId !== (await bb.sdk.system.config()).primaryHostId
    )
      return;
    if (!isAbsolute(env.path) || (await realpath(env.path)) !== env.path)
      throw new Error("Invalid environment");
    return env.path;
  }

  // These attempts may have no event at all. Never persist them as exposures.
  let recent: (Submission & { project: string })[] = [];
  function prune() {
    const since = Date.now() - 15 * 60_000;
    recent = recent.filter((entry) => entry.at > since);
  }
  const sweep = setInterval(prune, 60_000);
  bb.experimental_hooks.on("message.dispatch", async (ctx) => {
    const {
      input,
      thread,
      initiator,
      experimental_submission: stamp,
      queuedMessages,
    } = ctx;
    const config = await settings.get();
    const text = input.text;
    if (!config.enabled || !text.length) return { action: "proceed" };
    const source = origin(ctx);
    const scope = dispatchScope(ctx);
    function note(outcome: Submission["outcome"], hit?: Finding) {
      if (!source) return;
      prune();
      recent.unshift({
        ...source,
        at: Date.now(),
        ...(scope && { operation: scope.operation }),
        outcome,
        ...(hit && {
          kind: hit.category,
          ...(hit.presets && { presets: hit.presets }),
          line: Buffer.from(text).subarray(0, hit.start).toString().split("\n")
            .length,
        }),
      });
      recent.length = Math.min(64, recent.length);
      bb.realtime.publish("submissions", {});
    }
    try {
      const references = new Set<string>();
      for (const block of input.blocks)
        if (block.type === "text")
          for (const mention of block.mentions ?? [])
            collectReference(references, mention.resource);
      const decision = await inspectText(
        text,
        config.dispatchMode,
        config.dispatchFallback,
        config.keepStrong,
        true,
        await localProject(thread.environmentId),
        undefined,
        references,
        scope,
      );
      if (decision.invalid) note("invalid");
      if (decision.fallback !== fallbackThreads.has(thread.id)) {
        if (decision.fallback) fallbackThreads.add(thread.id);
        else fallbackThreads.delete(thread.id);
        bb.realtime.publish("reports", { id: thread.id });
      }
      const userOverride =
        initiator === "user" &&
        !queuedMessages.length &&
        stamp?.pluginId === "ai-privacy-guard" &&
        stamp.data === "not-secret-once";
      if (userOverride) {
        const [latest] = await bb.sdk.threads.events.list({
          threadId: thread.id,
          order: "desc",
          limit: 1,
        });
        receipts.remember(thread.id, latest?.seq ?? 0, text);
      } else if (decision.hits.length) {
        note("blocked", decision.hits[0]);
        return rejection(text, decision.hits[0], decision.fallback);
      } else if (decision.excepted) note("excepted");
      return { action: "proceed" };
    } catch {
      note("incomplete");
      return {
        action: "reject",
        message:
          "Privacy Guard could not complete inspection. Check the local detectors or message size.",
      };
    }
  });

  let disposed = false;
  const active = new Set<string>(),
    pending = new Set<string>(),
    rescans = new Set<string>();
  bb.onDispose(() => {
    clearInterval(sweep);
    disposed = true;
    recent = [];
    pending.clear();
    rescans.clear();
  });
  async function audit(id: string, reset = false) {
    if (active.has(id)) {
      if (reset) rescans.add(id);
      pending.add(id);
      return false;
    }
    active.add(id);
    let report: StoredReport = { cursor: 0, issues: [], incomplete: true };
    try {
      report = reset ? report : await read(id);
      do {
        pending.delete(id);
        if (rescans.delete(id)) {
          report = { cursor: 0, issues: [], incomplete: true };
          reset = true;
        }
        const config = await settings.get();
        const events = await bb.sdk.threads.events.list({
          threadId: id,
          types: [
            "item/completed",
            "client/turn/start",
            "client/turn/requested",
            "provider/error",
            "system/error",
            "turn/diff/updated",
          ],
          afterSeq: report.cursor,
          limit: 50,
        });
        const current = events.length
          ? await bb.sdk.threads.get({ threadId: id })
          : undefined;
        const project = current
          ? await localProject(current.environmentId)
          : undefined;
        for (const row of events) {
          if (disposed) return false;
          try {
            const view = eventView(row);
            if (view.text.length) {
              const scope =
                row.type === "client/turn/requested" && current
                  ? auditScope(current.projectId, row.data, view.text)
                  : undefined;
              const decision = await inspectText(
                view.text,
                config.auditMode,
                config.auditFallback,
                config.keepStrong,
                false,
                project,
                view.messages,
                view.references,
                scope,
              );
              if (decision.invalid) report.invalidExceptions = true;
              else if (scope) delete report.invalidExceptions;
              if (decision.fallback)
                report.fallbacks = (report.fallbacks ?? 0) + 1;
              const approved = receipts.match(id, row.seq, row.type, view);
              const muted: string[] = [];
              for (const { hit, tag } of groupMatches(
                id,
                view.text,
                decision.hits,
              )) {
                const issue = {
                  ...(tag && { tag }),
                  kind: hit.category,
                  ...(hit.presets && { presets: hit.presets }),
                  seq: row.seq,
                  location: locate(view, hit),
                };
                report.issues.push(issue);
                if (
                  approved &&
                  hit.start >= approved.start &&
                  hit.end <= approved.end
                )
                  muted.push(issueKey(issue));
              }
              if (muted.length) await mark(id, muted, true);
            }
          } catch {
            report.issues.push({ kind: "incomplete", seq: row.seq });
          }
          report.cursor = row.seq;
        }
        if (events.length === 50) pending.add(id);
        report.issues = report.issues.slice(-200);
        report.incomplete = pending.has(id);
        if (disposed) return false;
        await kv.set("thread:" + id, report);
        if (events.length || reset) bb.realtime.publish("reports", { id });
      } while (pending.has(id) && !disposed);
      return true;
    } catch {
      if (!disposed) {
        await kv.set("thread:" + id, { ...report, incomplete: true });
        bb.realtime.publish("reports", { id });
      }
      return false;
    } finally {
      active.delete(id);
    }
  }
  bb.events.on("experimental_thread.events", async ({ thread }) => {
    const config = await settings.get();
    if (config.enabled && config.auditMode !== "off") await audit(thread.id);
  });
  async function environments() {
    const rows = [];
    for (let offset = 0; ; offset += 100) {
      const page = await bb.sdk.environments.list({ limit: 100, offset });
      rows.push(...page);
      if (page.length < 100) break;
    }
    return rows.filter((e) => e.path && e.status === "ready");
  }
  async function gitEnvironment(id: string) {
    const env = await bb.sdk.environments.get({ environmentId: id });
    if (env.id !== id || !env.path || env.status !== "ready")
      throw new Error("Environment unavailable");
    return { path: env.path, hostId: env.hostId };
  }
  bb.rpc.register(rpc, {
    async submissions({ id }) {
      const thread = await bb.sdk.threads.get({ threadId: id });
      const project = thread.projectId;
      if (
        thread.id !== id ||
        !(await bb.sdk.projects.list({ includePersonal: true })).some(
          (p) => p.id === project,
        )
      )
        throw new Error("Project unavailable");
      prune();
      return {
        project,
        entries: recent
          .filter((e) => e.project === project)
          .map(({ project: _, ...entry }) => entry),
      };
    },
    async gitInbox({ id, details }) {
      const { path, hostId } = await gitEnvironment(id);
      const opts = { hostId, signal: AbortSignal.timeout(6000) };
      const reviews = await host.call(
        "gitReview",
        { path, action: { kind: "list" } },
        opts,
      );
      const hooks = details
        ? await host
            .call("hooks", { path, operation: "status" }, opts)
            .catch(() => null)
        : null;
      return { path, reviews, hooks };
    },
    async gitSnippet({ id, ...input }, { experimental_caller }) {
      if (experimental_caller.kind !== "client")
        throw new Error("Snippet unavailable");
      const env = await gitEnvironment(id);
      if (env.path !== input.path) throw new Error("Environment changed");
      return host.call("gitSnippet", input, {
        hostId: env.hostId,
        signal: AbortSignal.timeout(6000),
      });
    },
    async gitReview({ id, path, action }) {
      const env = await gitEnvironment(id);
      if (env.path !== path) throw new Error("Environment changed");
      const reviews = await host.call(
        "gitReview",
        { path, action },
        { hostId: env.hostId, signal: AbortSignal.timeout(6000) },
      );
      if (action.kind !== "list") bb.realtime.publish("git-reviews", { id });
      return reviews;
    },
    report: ({ id }) => reportFor(id),
    async suppress({ id, keys, hidden: hide }) {
      const available = new Set((await read(id)).issues.map(issueKey));
      if (!keys.every((k) => available.has(k)))
        throw new Error("Report changed");
      await mark(id, keys, hide);
      bb.realtime.publish("reports", { id });
      return true;
    },
    rescan: async ({ id }) => {
      if ((await settings.get()).auditMode === "off") return false;
      void audit(id, true).catch(() => {});
      return true;
    },
    async counts({ ids }) {
      const result: Record<string, Counts> = {};
      for (const id of ids) {
        const counts = activeCounts(await reportFor(id));
        if (counts) result[id] = counts;
      }
      return result;
    },
    async projects() {
      const projects = await bb.sdk.projects.list({ includePersonal: true });
      const rows = [];
      for (const env of await environments()) {
        const path = env.path!;
        const hooks = await host
          .call(
            "hooks",
            { path, operation: "status" },
            { hostId: env.hostId, signal: AbortSignal.timeout(6000) },
          )
          .catch(() => null);
        rows.push({
          name:
            projects.find((p) => p.id === env.projectId)?.name ?? env.projectId,
          id: env.id,
          path,
          hooks,
        });
      }
      return rows;
    },
    async install({ id, path, operation }) {
      const env = (await environments()).find(
        (e) => e.id === id && e.path === path,
      );
      if (!env) throw new Error("Environment changed");
      const hooks = await host.call(
        "hooks",
        { path, operation },
        { hostId: env.hostId, signal: AbortSignal.timeout(6000) },
      );
      if (operation === "git") bb.realtime.publish("git-reviews", { id });
      return hooks;
    },
  });
}
