import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { rpc, hostContract, type Report } from "./contract.ts";
import { dispatch, eventText, inspect } from "./guard.ts";

export default function plugin(bb: BbPluginApi) {
  const settings = bb.settings.define({
    enabled: {
      type: "boolean",
      label: "Check outgoing text and audit new events on this BB server",
      default: false,
    },
  });
  const host = bb.hosts.experimental_client({ contract: hostContract });
  const kv = bb.storage.kv;
  const read = async (id: string): Promise<Report> =>
    (await kv.get<Report>("thread:" + id)) ?? {
      cursor: 0,
      issues: [],
      incomplete: false,
    };
  bb.experimental_hooks.on("message.dispatch", async ({ input }) => {
    if (!(await settings.get()).enabled) return { action: "proceed" };
    return dispatch(
      input.text,
      input.blocks.some((b) => b.type !== "text"),
    );
  });

  let disposed = false;
  const active = new Set<string>(),
    pending = new Set<string>();
  bb.onDispose(() => {
    disposed = true;
    pending.clear();
  });
  async function audit(id: string, reset = false) {
    if (active.has(id)) {
      pending.add(id);
      return false;
    }
    active.add(id);
    let report: Report = { cursor: 0, issues: [], incomplete: true };
    try {
      report = reset ? report : await read(id);
      do {
        pending.delete(id);
        const events = await bb.sdk.threads.events.list({
          threadId: id,
          types: [
            "item/completed",
            "client/turn/start",
            "provider/error",
            "system/error",
            "turn/diff/updated",
          ],
          afterSeq: report.cursor,
          limit: 50,
        });
        for (const row of events) {
          if (disposed) return false;
          try {
            const text = eventText(row.data);
            if (text.length)
              for (const kind of await inspect(text, 8000))
                report.issues.push({ kind, seq: row.seq });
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
    if ((await settings.get()).enabled) await audit(thread.id);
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
  bb.rpc.register(rpc, {
    report: ({ id }) => read(id),
    rescan: ({ id }) => {
      void audit(id, true).catch(() => {});
      return true;
    },
    async counts({ ids }) {
      const result: Record<string, number> = {};
      for (const id of ids) {
        const r = await read(id);
        if (r.issues.length || r.incomplete) result[id] = r.issues.length || 1;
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
      return host.call(
        "hooks",
        { path, operation },
        { hostId: env.hostId, signal: AbortSignal.timeout(6000) },
      );
    },
  });
}
