import { Notifications } from "./notifications.ts";
import { usagePrompt } from "./explain.ts";
import { createFindingStore, findingId } from "./history.ts";
import { registerExplanationTools } from "./explain-server.ts";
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
  matchesFindingReference,
  parseFindingReference,
  privacyPlugin,
} from "./exposure.ts";

import { fallbacks, modes } from "./policy.ts";
import {
  applyDismissals,
  createGrouper,
  Receipts,
  type ReviewDecision,
} from "./review.ts";

import * as vault from "./vault.ts";
import type { StoredReport, SubmissionEvent } from "./vault.ts";

function emptyReport(incomplete: boolean): StoredReport {
  return { cursor: 0, issues: [], incomplete, legacyTruncated: false };
}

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
    enforcement: choice(
      "Outgoing messages",
      {
        block: "Block on findings",
        notify: "Notify only · check in background",
      },
      "block",
    ),
    dispatchMode: choice("Send inspection", modes, "configured"),
    dispatchFallback: choice(
      "Send inspection · model failure",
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
  const groupMatches = createGrouper();
  let database: ReturnType<typeof createFindingStore> | undefined;
  const store = () => (database ??= createFindingStore(bb.storage));
  const storage = vault.bridge(bb.storage.kv);
  const migrating = new Set<string>();
  async function readLegacy(id: string): Promise<StoredReport> {
    const report = await store().get<StoredReport>(`thread:${id}`);
    if (!report) return emptyReport(false);
    // Only older reports could have lost neighbors from their first event.
    report.legacyTruncated ??= report.issues.length === 200;
    return report;
  }
  async function archived(source: string, reference: string, legacy = false) {
    const state = await storage.get(source);
    if (
      state &&
      legacy &&
      state.report.withheld?.includes(Number(reference.split(":")[1]))
    )
      throw new Error("Partial history");
    if (state)
      return state.history.find((i) =>
        legacy
          ? matchesFindingReference(source, i, reference)
          : i.uuid === reference,
      );
    return legacy
      ? store().legacy(source, reference)
      : store().byId(source, reference);
  }
  async function occurrence(source: string, uuid: string) {
    const report = await reportFor(source);
    return (
      report.issues.find((i) => i.uuid === uuid) ??
      (await archived(source, uuid))
    );
  }
  async function mentionFinding({ reference }: { reference: string }) {
    const parsed = parseFindingReference(reference);
    if (!parsed || parsed.token) return null;
    const { thread: source, uuid } = parsed;
    // For old start-only references prefer the original range over a later
    // rescan that happens to start at the same byte.
    const issue = uuid
      ? await occurrence(source, uuid)
      : ((await archived(source, reference, true)) ??
        (await reportFor(source)).issues.find((i) =>
          matchesFindingReference(source, i, reference),
        ));
    return issue && matchesFindingReference(source, issue, reference)
      ? issue
      : null;
  }
  bb.ui.registerMentionProvider({
    id: findingProvider,
    label: "Privacy findings",
    search: () => [],
    async resolve(itemId) {
      if (itemId.includes(":review-")) return explanations.resolve(itemId);
      // The client may supply any ID. Never use it to fetch event contents.
      const unavailable = new Error(
        "Finding unavailable. Refresh Privacy and attach it again.",
      );
      const issue = await mentionFinding({ reference: itemId });
      if (!issue?.uuid) throw unavailable;
      return { context: usagePrompt(issue.uuid) };
    },
  });
  const receipts = new Receipts();
  const fallbackThreads = new Set<string>();
  const notifications = new Notifications((id) =>
    bb.realtime.publish("reports", { id }),
  );
  async function legacyDecisions(id: string) {
    const rows =
      (await store().get<(string | [string, ReviewDecision])[]>(
        `hidden:${id}`,
      )) ?? [];
    const result = new Map<string, ReviewDecision>();
    // Older reports stored only locations. User messages may be send-once
    // receipts, so they cannot safely seed repeat dismissals.
    if (rows.some((row) => typeof row === "string")) {
      const report = await readLegacy(id);
      const manual = new Set(
        report.issues
          .filter((i) => i.location && i.location.source !== "Message")
          .map(issueKey),
      );
      for (const row of rows)
        if (typeof row === "string")
          result.set(row, manual.has(row) ? report.cursor : "once");
    }
    for (const row of rows) {
      if (!Array.isArray(row) || row.length !== 2) continue;
      const [key, decision] = row;
      if (
        typeof key === "string" &&
        (decision === "restored" ||
          decision === "once" ||
          (Number.isSafeInteger(decision) && decision >= 0))
      )
        result.set(key, decision);
    }
    return result;
  }
  let writes = Promise.resolve();
  function updateDecisions(
    id: string,
    update: (entries: Map<string, ReviewDecision>) => boolean,
  ) {
    const op = writes.then(async () => {
      const state = await storage.get(id);
      const entries = state?.decisions ?? (await legacyDecisions(id));
      if (update(entries)) {
        if (state) await storage.save(id, state);
        else await store().set(`hidden:${id}`, [...entries]);
      }
    });
    writes = op.catch(() => {});
    return op;
  }
  const epochs = new Map<string, string>();
  async function reportFor(id: string, includeIds = true): Promise<Report> {
    const state = await storage.get(id);
    if (state?.epoch && epochs.get(id) !== state.epoch) {
      explanations.invalidate(id);
      epochs.set(id, state.epoch);
    }
    const [report, entries] = state
      ? ([state.report, state.decisions] as const)
      : await Promise.all([readLegacy(id), legacyDecisions(id)]);
    // Group numbers are report-local. Occurrence UUIDs survive rescans.
    const groups = new Map<string, number>();
    const generations = new Map<string, number>();
    function index(map: Map<string, number>, key: string) {
      if (!map.has(key)) map.set(key, map.size);
      return map.get(key)!;
    }
    return {
      ...report,
      dispatchFallback: fallbackThreads.has(id),
      ...(notifications.get(id) && { dispatchNotice: notifications.get(id) }),
      issues: report.issues.map(({ tag, ...issue }) => ({
        ...issue,
        ...(includeIds &&
          issue.location && { uuid: findingId(id, issueKey(issue)) }),
        ...(tag && {
          group: index(groups, tag),
          generation: index(generations, tag.split(".")[0]),
        }),
        suppressed: (entries.get(issueKey(issue)) ?? "restored") !== "restored",
      })),
    };
  }
  async function mark(id: string, keys: string[], hide: boolean) {
    const report = await reportFor(id);
    const available = new Set(report.issues.map(issueKey));
    if (keys.length > available.size || !keys.every((k) => available.has(k)))
      throw new Error("Report changed");
    await updateDecisions(id, (entries) => {
      for (const key of keys) {
        entries.delete(key);
        entries.set(key, hide ? report.cursor : "restored");
      }
      return true;
    });
    bb.realtime.publish("reports", { id });
  }
  const explanations = registerExplanationTools(
    bb,
    reportFor,
    occurrence,
    mentionFinding,
    mark,
  );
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
    const explaining = explanations.isReview(ctx);
    const mentioned = input.blocks.some(
      (block) =>
        block.type === "text" &&
        block.mentions?.some(
          ({ resource }) =>
            resource?.kind === "plugin" && resource.pluginId === privacyPlugin,
        ),
    );
    if (!explaining && !mentioned && (!config.enabled || !text.length))
      return { action: "proceed" };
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
      const userOverride =
        initiator === "user" &&
        !queuedMessages.length &&
        stamp?.pluginId === privacyPlugin &&
        stamp.data === "not-secret-once";
      const review = explaining
        ? await explanations.verify(ctx).catch(() => null)
        : undefined;
      if (review === null) {
        note("incomplete");
        return {
          action: "reject",
          message:
            "Privacy Guard could not verify the finding mention. Choose Explain or Explain all again in Privacy.",
        };
      }
      const references = new Set<string>();
      for (const block of input.blocks)
        if (block.type === "text")
          for (const mention of block.mentions ?? [])
            collectReference(references, mention.resource);
      const inspect = async (interactive: boolean) =>
        inspectText(
          text,
          config.enabled ? config.dispatchMode : "off",
          config.dispatchFallback,
          config.keepStrong,
          interactive,
          await localProject(thread.environmentId),
          undefined,
          references,
          scope,
        );
      const coverage = (decision: Awaited<ReturnType<typeof inspect>>) => {
        if (decision.invalid) note("invalid");
        if (decision.fallback !== fallbackThreads.has(thread.id)) {
          if (decision.fallback) fallbackThreads.add(thread.id);
          else fallbackThreads.delete(thread.id);
          bb.realtime.publish("reports", { id: thread.id });
        }
      };
      // Authorizing masked context always requires a verified review or mention.
      const authorize = async () => {
        review?.accept();
        if (!review && mentioned) await explanations.authorizeMentions(ctx);
      };
      if (config.enforcement === "notify") {
        if (review || mentioned) await authorize();
        if (config.enabled && config.dispatchMode !== "off" && text.length) {
          notifications.start(
            thread.id,
            () => inspect(false),
            (decision) => {
              if (!decision) {
                note("incomplete");
                return "incomplete";
              }
              coverage(decision);
              if (decision.hits.length) {
                note("warned", decision.hits[0]);
                return "finding";
              }
              if (decision.excepted) note("excepted");
              return undefined;
            },
          );
        }
        return { action: "proceed" };
      }
      notifications.forget(thread.id);
      const decision = await inspect(true);
      coverage(decision);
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
      await authorize();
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

  const deletions = setInterval(
    () => void storage.retry().catch(() => {}),
    60000,
  );
  let disposed = false;
  const deletedDuringAudit = new Set<string>();
  const active = new Set<string>(),
    pending = new Set<string>(),
    rescans = new Set<string>();
  bb.onDispose(() => {
    clearInterval(deletions);
    clearInterval(sweep);
    disposed = true;
    notifications.clear();
    recent = [];
    pending.clear();
    rescans.clear();
  });
  async function audit(id: string, reset = false, backfill = false) {
    if (migrating.has(id)) {
      pending.add(id);
      return false;
    }
    if (backfill && active.has(id)) return false;
    if (active.has(id)) {
      if (reset) rescans.add(id);
      pending.add(id);
      return false;
    }
    active.add(id);
    const cancelled = () => disposed || deletedDuringAudit.has(id);
    try {
      let state = await storage.get(id);
      let report = state?.report ?? (await readLegacy(id));
      const currentVault = state && (await vault.status());
      if (state && currentVault?.id !== state.vault) throw new Error();
      const enabled = currentVault?.status === "enabled";
      let restart = reset;
      do {
        if (cancelled()) return false;
        pending.delete(id);
        if (rescans.delete(id) || restart) {
          if (!state && report.issues.length)
            store().remember(id, report.issues);
          restart = false;
          report = emptyReport(true);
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
        const muted = new Set<string>();
        const captures: SubmissionEvent[] = [];
        const survivors = new Set(
          state && state.cut
            ? [...state.history, ...state.report.issues].map(issueKey)
            : [],
        );
        if (
          backfill &&
          (!enabled || !config.enabled || config.auditMode === "off")
        )
          throw new Error();
        for (const row of events) {
          if (cancelled()) return false;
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
              const hits: SubmissionEvent["hits"] = [];
              const start = report.issues.length;
              const approved = receipts.match(id, row.seq, row.type, view);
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
                if (
                  state &&
                  !backfill &&
                  row.seq <= state.cut &&
                  !survivors.has(issueKey(issue))
                )
                  continue;
                report.issues.push(issue);
                if (
                  state &&
                  enabled &&
                  (backfill || row.seq > state.seen) &&
                  issue.location
                ) {
                  const field = view.boundaries.find(
                    ([a, b]) => hit.start >= a && hit.end <= b,
                  );
                  if (field)
                    hits.push({ issue, field, decision: hit.decision });
                  else report.storageIncomplete = true;
                }
                if (
                  approved &&
                  hit.start >= approved.start &&
                  hit.end <= approved.end
                )
                  muted.add(issueKey(issue));
              }
              // Omitted neighbors cannot be masked by a later reader. Keep
              // the selection available without sharing surrounding text.
              if (decision.withholdContext && report.issues.length > start) {
                (report.withheld ??= []).push(row.seq);
                for (const hit of hits) {
                  const { start, end } = hit.issue.location!;
                  hit.field = [start, end];
                }
              }
              if (hits.length)
                captures.push({
                  text: Buffer.from(view.text).toString(),
                  hits,
                });
            }
          } catch {
            report.issues.push({ kind: "incomplete", seq: row.seq });
          }
          report.cursor = row.seq;
        }
        if (cancelled()) return false;
        if (events.length === 50) pending.add(id);
        if (state) applyDismissals(report.issues, muted, state.decisions);
        else if (events.length && report.issues.length)
          await updateDecisions(
            id,
            (entries) =>
              (entries.size > 0 || muted.size > 0) &&
              applyDismissals(report.issues, muted, entries),
          );
        // Avoid rewriting a large report for unrelated thread events.
        if (!events.length && !reset && !report.incomplete) continue;
        report.incomplete = pending.has(id);
        if (cancelled()) return false;
        if (state) {
          state.report = report;
          const version = await storage.save(id, state, captures, backfill);
          if (cancelled()) return false;
          state = await storage.get(id);
          if (!state || state.version !== version) throw new Error();
          report = state.report;
        } else await store().set(`thread:${id}`, report);
        bb.realtime.publish("reports", { id });
      } while (pending.has(id) && !disposed);
      return true;
    } catch {
      // Never replace a report whose outgoing coordinates failed to persist.
      if (cancelled()) return false;
      if (await storage.lookup(id)) {
        storage.failed.add(id);
        bb.realtime.publish("reports", { id });
        return false;
      }
      const previous = await readLegacy(id);
      if (!cancelled()) {
        await store().set(`thread:${id}`, { ...previous, incomplete: true });
        bb.realtime.publish("reports", { id });
      }
      return false;
    } finally {
      active.delete(id);
      deletedDuringAudit.delete(id);
    }
  }
  bb.events.on("thread.deleted", async ({ thread: { id } }) => {
    if (active.has(id) || migrating.has(id)) deletedDuringAudit.add(id);
    pending.delete(id);
    rescans.delete(id);
    fallbackThreads.delete(id);
    epochs.delete(id);
    notifications.forget(id);
    await writes;
    await storage.forget(id).catch(() => {});
    await store().forget(id);
  });
  bb.events.on("experimental_thread.events", async ({ thread }) => {
    const config = await settings.get();
    if (config.enabled && config.auditMode !== "off") await audit(thread.id);
  });
  async function projectThread(threadId: string) {
    const thread = await bb.sdk.threads.get({ threadId });
    if (thread.id !== threadId || !thread.projectId)
      throw new Error("Project unavailable");
    return thread;
  }
  async function environments(projectId: string) {
    const rows = [];
    for (let offset = 0; ; offset += 100) {
      const page = await bb.sdk.environments.list({
        projectId,
        status: "ready",
        limit: 100,
        offset,
      });
      rows.push(...page);
      if (page.length < 100) break;
    }
    return rows.filter(
      (e) => e.projectId === projectId && e.path && e.status === "ready",
    );
  }
  async function gitEnvironment(id: string) {
    const env = await bb.sdk.environments.get({ environmentId: id });
    if (env.id !== id || !env.path || env.status !== "ready")
      throw new Error("Environment unavailable");
    return { path: env.path, hostId: env.hostId, projectId: env.projectId };
  }
  async function selectedProject({
    threadId,
    id,
    path,
    hostId,
  }: {
    id: string;
    path: string;
    hostId: string;
    threadId: string;
  }) {
    const thread = await projectThread(threadId);
    const env = await gitEnvironment(id);
    if (
      env.projectId !== thread.projectId ||
      env.path !== path ||
      env.hostId !== hostId
    )
      throw new Error("Environment changed");
    return { env, thread };
  }
  async function adopt(id: string, target: string) {
    if (active.has(id) || migrating.has(id)) throw new Error();
    migrating.add(id);
    try {
      await writes;
      const marker = await storage.lookup(id);
      if (marker && (marker.vault !== target || marker.phase === "delete"))
        throw new Error();
      if (marker?.phase === "ready") return;
      await storage.set(id, { vault: target, phase: "import" });
      if (!(await storage.get(id, true))) {
        const report = await readLegacy(id);
        const thread = await bb.sdk.threads.get({ threadId: id });
        if (thread.id !== id) throw new Error();
        // The SDK exposes the tip only through list. Discard the payload
        // without inspecting it or forwarding anything but the sequence.
        const tip = (
          await bb.sdk.threads.events.list({
            threadId: id,
            limit: 1,
            order: "desc",
          })
        ).reduce((n, e) => Math.max(n, e.seq), report.cursor);
        const history = store().all(id);
        const decisions = await legacyDecisions(id);
        if (deletedDuringAudit.has(id)) throw new Error();
        const version = await storage.save(id, {
          vault: target,
          seen: Math.max(tip, report.cursor),
          cut: 0,
          report,
          history,
          decisions,
        });
        const checked = await storage.get(id, true);
        if (
          !checked ||
          checked.version !== version ||
          checked.report.cursor !== report.cursor ||
          checked.report.issues.length !== report.issues.length ||
          checked.history.length !== history.length ||
          checked.decisions.size !== decisions.size
        )
          throw new Error();
      }
      if (deletedDuringAudit.has(id)) throw new Error();
      await store().forget(id);
      if (deletedDuringAudit.has(id)) throw new Error();
      await storage.set(id, { vault: target, phase: "ready" });
      explanations.invalidate(id);
    } finally {
      migrating.delete(id);
      if (deletedDuringAudit.delete(id))
        await storage.forget(id).catch(() => {});
      else if (pending.has(id)) void audit(id);
    }
  }
  bb.rpc.register(rpc, {
    async vault(input, { experimental_caller }) {
      try {
        if (experimental_caller.kind !== "client") throw new Error();
        const { id, action } = input;
        const info = await vault.status();
        if (action !== "status" && (!info.id || info.id !== input.vault))
          throw new Error();
        if (action === "status" && info.status === "plaintext")
          return { status: info.status, adopted: false };
        // A valid UUID and cleanup token from B cannot authorize an action
        // through a thread owned by A. Check before any mutation or retry.
        const owner = await storage.lookup(id);
        if (owner && owner.vault !== info.id) throw new Error();
        if (action === "status" && info.id) await storage.retry(info.id);
        let result = {};
        if (action === "adopt") await adopt(id, input.vault!);
        if (action === "backfill") {
          const config = await settings.get();
          if (
            !config.enabled ||
            config.auditMode === "off" ||
            info.status !== "enabled" ||
            owner?.phase !== "ready" ||
            !(await audit(id, true, true))
          )
            throw new Error();
        }
        if (action === "preview" || action === "confirm") {
          if (owner && owner.phase !== "ready") throw new Error();
          if (action === "preview" ? !input.scope : !input.token)
            throw new Error();
          result = await vault.clear(input);
        }
        if (action !== "status") bb.realtime.publish("reports", { id });
        const marker = await storage.lookup(id);
        if (marker && marker.vault !== info.id) throw new Error();
        const state =
          marker?.phase === "ready" ? await storage.get(id) : undefined;
        return {
          status: info.status,
          ...(info.id && { id: info.id, recipients: info.recipients }),
          ...result,
          adopted: !!state,
          pending: marker?.phase === "import",
          ...(state?.session && { session: state.session }),
          incomplete:
            !!state &&
            (state.report.incomplete ||
              state.report.storageIncomplete ||
              state.report.issues.some(
                (i) => i.kind === "incomplete" || i.vault === "metadata",
              )),
        };
      } catch {
        throw new Error(
          "Vault unavailable or changed. Refresh Privacy and try again.",
        );
      }
    },
    async openCodex(target, { experimental_caller, experimental_signal }) {
      try {
        if (experimental_caller.kind !== "client") throw new Error();
        const { id: environmentId, threadId } = target;
        const verify = async () => {
          const { env, thread } = await selectedProject(target);
          if (
            thread.environmentId !== environmentId &&
            !thread.workEnvironmentIds.includes(environmentId)
          )
            throw new Error();
          return env;
        };
        const { path, hostId } = await verify();
        const program = await host.call(
          "codexExecutable",
          { path },
          {
            hostId,
            signal: AbortSignal.any([
              experimental_signal,
              AbortSignal.timeout(6000),
            ]),
          },
        );
        await verify();
        experimental_signal.throwIfAborted();
        const terminal = await bb.sdk.terminals.create({
          scope: { kind: "thread", threadId, environmentId },
          title: "Codex · Review with /hooks",
          cols: 100,
          rows: 30,
          start: { mode: "argv", argv: [program] },
        });
        if (
          terminal.hostId !== hostId ||
          terminal.threadId !== threadId ||
          terminal.environmentId !== environmentId ||
          terminal.initialCwd !== path ||
          terminal.status === "exited" ||
          experimental_signal.aborted
        ) {
          await bb.sdk.terminals.close({
            terminalId: terminal.id,
            mode: "if-clean",
          });
          throw new Error();
        }
        return terminal.id;
      } catch {
        throw new Error("Could not start Codex");
      }
    },
    async codexTrust(target, { experimental_caller, experimental_signal }) {
      try {
        if (experimental_caller.kind !== "client") throw new Error();
        const {
          env: { path, hostId },
        } = await selectedProject(target);
        const result = await host.call(
          "codexTrust",
          { path },
          {
            hostId,
            signal: AbortSignal.any([
              experimental_signal,
              AbortSignal.timeout(6000),
            ]),
          },
        );
        await selectedProject(target);
        return result;
      } catch {
        throw new Error("Trust unavailable");
      }
    },
    startReview: explanations.start,
    reviewFinding: explanations.lookup,
    mentionFinding,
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
      await mark(id, keys, hide);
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
        const counts = activeCounts(await reportFor(id, false));
        if (counts) result[id] = counts;
      }
      return result;
    },
    async projects({ threadId }) {
      const { projectId } = await projectThread(threadId);
      const project = await bb.sdk.projects.get({ projectId });
      if (project.id !== projectId) throw new Error("Project unavailable");
      const rows = [];
      for (const env of await environments(projectId)) {
        const path = env.path!;
        const hooks = await host
          .call(
            "hooks",
            { path, operation: "status" },
            { hostId: env.hostId, signal: AbortSignal.timeout(6000) },
          )
          .catch(() => null);
        rows.push({
          name: project.name,
          id: env.id,
          hostId: env.hostId,
          path,
          hooks,
        });
      }
      return rows;
    },
    async install(target) {
      const { env } = await selectedProject(target);
      const { id, path, operation } = target;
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
