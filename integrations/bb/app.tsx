import React, { useEffect, useState, useCallback } from "react";
import {
  definePluginApp,
  experimental_useAppPanel,
  useBbNavigate,
  useRpc,
  useRealtime,
  useSettings,
} from "@get-bb/plugin-sdk/app";
import type { rpc, Report } from "./contract.ts";
import type { ExperimentalThreadRowMetadataDataInput } from "@get-bb/plugin-sdk";
import "./app.css";

const tab = {
  id: "privacy",
  context: { kind: "thread" },
  availability: "fixed",
} as const;
function useReport(threadId: string) {
  const client = useRpc<typeof rpc>();
  const [entry, set] = useState<{ id: string; data: Report }>();
  const load = useCallback(() => {
    void client
      .call("report", { id: threadId })
      .then((data) => set({ id: threadId, data }))
      .catch(() => set(undefined));
  }, [threadId, client]);
  useEffect(load, [load]);
  useRealtime("reports", load);
  return entry?.id === threadId ? entry.data : undefined;
}
function Alert({ threadId }: { threadId: string }) {
  const report = useReport(threadId),
    panel = experimental_useAppPanel();
  if (!report || (!report.issues.length && !report.incomplete)) return null;
  return (
    <div className="apg">
      <button className="alert" onClick={() => panel.openTab({ tab })}>
        ⚠ Privacy · {report.issues.length} flags{" "}
        {report.incomplete ? " · scan incomplete" : ""} →
      </button>
    </div>
  );
}
type Project = {
  name: string;
  id: string;
  path: string;
  hooks: Record<string, string> | null;
};
function Projects() {
  const client = useRpc<typeof rpc>();
  const [choice, choose] = useState("");
  const [rows, set] = useState<Project[]>([]),
    [busy, lock] = useState(true),
    [error, fail] = useState(false);
  const load = useCallback(() => {
    lock(true);
    fail(false);
    client
      .call("projects")
      .then(set)
      .catch(() => fail(true))
      .finally(() => lock(false));
  }, [client]);
  useEffect(load, [load]);
  async function install(p: Project, operation: "codex" | "claude" | "git") {
    choose("");
    lock(true);
    fail(false);
    try {
      const hooks = await client.call("install", {
        id: p.id,
        path: p.path,
        operation,
      });
      set((old) => old.map((r) => (r.id === p.id ? { ...r, hooks } : r)));
    } catch {
      fail(true);
    } finally {
      lock(false);
    }
  }
  return (
    <section>
      <button disabled={busy} onClick={load}>
        {busy ? "Checking…" : "Refresh projects"}
      </button>
      {error && (
        <p role="alert">
          Could not complete the request. Check the host CLI and permissions.
        </p>
      )}
      {rows.map((p) => (
        <article key={p.id}>
          <strong>{p.name}</strong>
          <code>{p.path}</code>
          {p.hooks ? (
            <>
              {Object.entries(p.hooks).map(([k, v]) => (
                <div className="line" key={k}>
                  {k}
                  <span className={v}>{v}</span>
                </div>
              ))}
              <div className="buttons">
                {(["codex", "claude", "git"] as const).map((key) => (
                  <button
                    key={key}
                    disabled={busy}
                    onClick={() => choose(p.id + key)}
                  >
                    Install {key}
                  </button>
                ))}
              </div>
              {(["codex", "claude", "git"] as const).map((key) =>
                choice === p.id + key ? (
                  <div key={key}>
                    <p>
                      Add {key} hooks to this folder? Review the resulting files
                      before trusting them.
                    </p>
                    <div className="buttons">
                      <button disabled={busy} onClick={() => install(p, key)}>
                        Confirm {key}
                      </button>
                      <button onClick={() => choose("")}>Cancel</button>
                    </div>
                  </div>
                ) : null,
              )}
            </>
          ) : (
            <small>CLI unavailable on this host</small>
          )}
        </article>
      ))}
      <p>
        Ready environments only. Installed means registered on disk. Check trust
        in each agent.
      </p>
    </section>
  );
}
function Panel({ threadId }: { threadId: string }) {
  const report = useReport(threadId),
    client = useRpc<typeof rpc>(),
    navigate = useBbNavigate(),
    { values } = useSettings();
  const [projects, show] = useState(false),
    [notice, setNotice] = useState("");
  useRealtime("reports", () => setNotice(""));
  return (
    <div className="apg">
      <div className="buttons">
        <button aria-pressed={!projects} onClick={() => show(false)}>
          Review
        </button>
        <button aria-pressed={projects} onClick={() => show(true)}>
          Project hooks
        </button>
      </div>
      {projects ? (
        <Projects />
      ) : (
        <section>
          <h3>Possible exposures</h3>
          <p>
            {values?.enabled
              ? "Text checks enabled"
              : "Automatic checks off · enable in plugin settings"}
          </p>
          <button
            onClick={() => {
              setNotice("Review requested…");
              client
                .call("rescan", { id: threadId })
                .catch(() => setNotice("Request failed"));
            }}
          >
            Scan session history
          </button>
          <p role="status">
            {notice ||
              (!report
                ? "Report unavailable"
                : report.incomplete
                  ? "Scan incomplete"
                  : report.cursor
                    ? "Checked through event " + report.cursor
                    : "No events checked yet")}
          </p>
          {report?.issues
            .slice()
            .reverse()
            .map(({ seq, kind }, i) => (
              <button
                className="issue"
                key={seq + ":" + i}
                onClick={() => navigate.toThread(threadId, { messageSeq: seq })}
              >
                <b>
                  {kind === "incomplete"
                    ? "Inspection failed"
                    : kind.replaceAll("_", " ")}
                </b>
                <span>#{seq} ↗</span>
              </button>
            ))}
          <p>
            Up to 200 recent flags. Opening an event may reveal the original
            value. Rotate exposed credentials.
          </p>
        </section>
      )}
    </div>
  );
}
function useCounts({ threads }: ExperimentalThreadRowMetadataDataInput) {
  const client = useRpc<typeof rpc>();
  const [counts, set] = useState<Record<string, number>>({});
  const keys = JSON.stringify(threads.map((t) => t.id));
  const load = useCallback(() => {
    client
      .call("counts", { ids: JSON.parse(keys) })
      .then(set)
      .catch(() => set({}));
  }, [client, keys]);
  useEffect(load, [load]);
  useRealtime("reports", load);
  return counts;
}
export default definePluginApp((app) => {
  app.slots.experimental_tab({
    ...tab,
    title: "Privacy",
    icon: "Shield",
    component: Panel,
    layout: "padded",
  });
  app.slots.experimental_threadHeaderRow({ id: "exposure", component: Alert });
  app.slots.experimental_threadRowMetadata<Record<string, number>>({
    id: "risk",
    useData: useCounts,
    component: ({ thread, data }) =>
      data[thread.id] ? (
        <span title="Review privacy flags" style={{ color: "#d68a27" }}>
          ⚠ {data[thread.id]}
        </span>
      ) : null,
  });
});
