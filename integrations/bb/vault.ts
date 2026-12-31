import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { z } from "zod";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { execute, type Finding } from "./guard.ts";
import {
  issue,
  report,
  vaultResult,
  type Report,
  type Issue,
  type VaultInput,
} from "./contract.ts";
import { findingId } from "./history.ts";
import { issueKey } from "./exposure.ts";
import type { ReviewDecision } from "./review.ts";

export type StoredReport = Omit<Report, "issues"> & {
  issues: (Omit<Issue, "group" | "generation"> & { tag?: string })[];
};
export type SubmissionEvent = {
  text: string;
  hits: {
    issue: StoredReport["issues"][number];
    field: [number, number];
    decision: Finding["decision"];
  }[];
};
const item = issue
  .omit({ uuid: true, group: true, generation: true, suppressed: true })
  .extend({
    tag: z
      .string()
      .regex(/^[a-f0-9]{16}\.[a-f0-9]{64}$/)
      .optional(),
  });
const entries = z.array(
  z.tuple([
    z.string().max(2048),
    z.union([z.int().nonnegative(), z.literal("once"), z.literal("restored")]),
  ]),
);
const metadata = report
  .pick({
    legacyTruncated: true,
    fallbacks: true,
    invalidExceptions: true,
    storageIncomplete: true,
    cursor: true,
    incomplete: true,
  })
  .extend({ cursor: z.int().nonnegative() });
const snapshot = z
  .object({
    session: z.uuid(),
    epoch: z.uuid(),
    version: z.uuid(),
    pages: z.int().min(1).max(100000),
    report: metadata,
    seen: z.int().nonnegative(),
    cut: z.int().nonnegative(),
    page: z
      .object({
        issues: z.array(item).max(256),
        history: z.array(item).max(256),
        decisions: entries.max(256),
        withheld: z.array(z.int().nonnegative()).max(256),
      })
      .strict(),
  })
  .strict();
const owner = z
  .object({ vault: z.uuid(), phase: z.enum(["import", "ready", "delete"]) })
  .strict();
type Owner = z.infer<typeof owner>;
export type State = {
  vault: string;
  session?: string;
  epoch?: string;
  version?: string;
  seen: number;
  cut: number;
  report: StoredReport;
  history: Issue[];
  decisions: Map<string, ReviewDecision>;
};
const error = () => new Error("Vault unavailable or changed. Refresh Privacy.");
async function request(op: string, params: unknown) {
  const id = randomUUID();
  const body = JSON.stringify({ version: 1, id, op, params });
  if (Buffer.byteLength(body) > 4194304) throw error();
  const result = await execute(["vault", "request"], body, homedir(), 30000);
  const frame = z
    .object({
      id: z.literal(id),
      version: z.literal(1),
      outcome: z.literal("ok"),
      revision: z.int().nonnegative(),
      result: z.unknown(),
    })
    .strict()
    .safeParse(result.body);
  if (result.code !== 0 || !frame.success) throw error();
  return frame.data.result;
}
export async function status() {
  const { body, code } = await execute(
    ["vault", "status"],
    "",
    homedir(),
    8000,
  );
  const result = z
    .object({
      version: z.literal(1),
      status: z.enum(["enabled", "paused", "unconfigured"]),
      protection: z.enum(["encrypted", "plaintext"]).optional(),
      id: z.uuid().optional(),
      recipients: vaultResult.shape.recipients,
    })
    .safeParse(body);
  if (code !== 0 || !result.success)
    return {
      status: "incompatible" as const,
      id: undefined,
      recipients: undefined,
    };
  const { id, recipients, status, protection } = result.data;
  if (protection === "plaintext")
    return {
      status: "plaintext" as const,
      id: undefined,
      recipients: undefined,
    };
  if (status === "unconfigured" && (id || recipients)) throw error();
  if (status !== "unconfigured" && (!id || !recipients?.length)) throw error();
  return { id, status, recipients };
}
export async function clear({ action, vault, scope, token }: VaultInput) {
  const result = await request("clear", {
    vault,
    scope: action === "preview" ? scope : { confirm: token },
  });
  return z
    .object({
      vault: z.literal(vault!),
      scope: vaultResult.shape.scope.unwrap(),
      count: z.int().nonnegative(),
      sessions: z.int().nonnegative(),
      includesOtherOrigins: z.boolean(),
      token: z.uuid().optional(),
      expires: z.int().optional(),
      cleared: z.literal(action === "confirm"),
    })
    .strict()
    .parse(result);
}
export function bridge(kv: BbPluginApi["storage"]["kv"]) {
  const key = (id: string) => "vault-owner:" + id;
  const set = (id: string, value: Owner) => kv.set(key(id), value);
  const failed = new Set<string>();
  async function lookup(id: string) {
    const marker = await kv.get(key(id));
    if (marker === undefined) return;
    const parsed = owner.safeParse(marker);
    if (!parsed.success) throw error();
    return parsed.data;
  }
  async function forget(thread: string) {
    const m = await lookup(thread);
    if (!m) return;
    await set(thread, { vault: m.vault, phase: "delete" });
    failed.delete(thread);
    if (
      (await request("bb.forget", { vault: m.vault, thread, index: 0 })) !==
      true
    )
      throw error();
    await kv.delete(key(thread));
  }
  async function retry(selected?: string) {
    for (const k of await kv.list("vault-owner:")) {
      const id = k.slice("vault-owner:".length);
      const marker = await lookup(id);
      if (marker?.phase !== "delete") continue;
      selected ??= (await status()).id;
      if (!selected) return;
      if (marker.vault === selected) await forget(id).catch(() => {});
    }
  }
  async function get(
    thread: string,
    migrating = false,
  ): Promise<State | undefined> {
    const m = await lookup(thread);
    if (!m) return;
    if (m.phase === "delete" || (!migrating && m.phase !== "ready"))
      throw error();
    const vault = m.vault;
    let state: State | undefined;
    let pages = 1;
    for (let index = 0; index < pages; index++) {
      const response = await request("bb.get", {
        vault,
        thread,
        index,
        version: state?.version,
      });
      if (!index && migrating && response === null) return;
      const parsed = snapshot.safeParse(response);
      if (!parsed.success) throw error();
      const data = parsed.data;
      if (!state) {
        pages = data.pages;
        state = {
          vault,
          session: data.session,
          epoch: data.epoch,
          version: data.version,
          seen: data.seen,
          cut: data.cut,
          report: { ...data.report, issues: [], withheld: [] },
          history: [],
          decisions: new Map(),
        };
      }
      if (
        data.version !== state.version ||
        data.pages !== pages ||
        data.session !== state.session
      )
        throw error();
      for (const i of [...data.page.issues, ...data.page.history])
        if (i.location && !i.vault) throw error();
      state.report.issues.push(...data.page.issues);
      state.report.withheld!.push(...data.page.withheld);
      state.history.push(
        ...data.page.history.map((i) => ({
          ...i,
          uuid: findingId(thread, issueKey(i)),
        })),
      );
      for (const [k, v] of data.page.decisions) state.decisions.set(k, v);
    }
    if (state && failed.has(thread)) state.report.storageIncomplete = true;
    return state;
  }
  async function save(
    thread: string,
    state: State,
    events: SubmissionEvent[] = [],
    backfill = false,
  ) {
    const { vault, version, report, decisions } = state;
    const issues = z.array(item).parse(report.issues);
    const withheld = new Set(report.withheld);
    const history = version ? [] : z.array(item).parse(state.history);
    const rows = entries.parse([...decisions]);
    const batch = randomUUID();
    let index = 0;
    const target = () => ({ thread, vault, version, index });
    async function stage(offset: number, events: SubmissionEvent[]) {
      const current = issues.slice(offset, offset + 256);
      const page = {
        issues: current,
        withheld: [
          ...new Set(
            current.map((i) => i.seq).filter((seq) => withheld.has(seq)),
          ),
        ],
        history: history.slice(offset, offset + 256),
        decisions: rows.slice(offset, offset + 256),
      };
      if (
        (await request("bb.stage", {
          target: target(),
          batch,
          page,
          events,
        })) !== batch
      )
        throw error();
      index++;
    }
    const n = Math.max(issues.length, history.length, rows.length, 1);
    for (let i = 0; i < n; i += 256) await stage(i, []);
    for (const event of events) await stage(n, [event]);
    const m = await lookup(thread);
    if (m?.vault !== vault || m.phase === "delete") throw error();
    const next = z.uuid().parse(
      await request("bb.commit", {
        target: target(),
        batch,
        report: metadata.parse(report),
        backfill,
        tip: state.seen,
      }),
    );
    failed.delete(thread);
    return next;
  }
  return { get, save, lookup, set, failed, forget, retry };
}
