import React, { useEffect, useState, useCallback } from "react";
import {
  definePluginApp,
  experimental_useAppPanel,
  useBbNavigate,
  useSdk,
  useRpc,
  useRealtime,
  useSettings,
} from "@get-bb/plugin-sdk/app";
import { modes } from "./policy.ts";
import { issueKey, matchInEvent, type Location } from "./exposure.ts";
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
  const count = report?.issues.filter((i) => !i.suppressed).length ?? 0;
  if (!report || (!count && !report.incomplete)) return null;
  return (
    <div className="apg">
      <button className="alert" onClick={() => panel.openTab({ tab })}>
        ⚠ Privacy · {count} flags{" "}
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
function Details({
  threadId,
  seq,
  location,
}: {
  threadId: string;
  seq: number;
  location: Location;
}) {
  const sdk = useSdk();
  const [detail, setDetail] = useState<{ name?: string; value?: string }>();
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const attempt = React.useRef(0);
  const hide = useCallback(() => {
    attempt.current++;
    setBusy(false);
    setDetail((old) => old && { name: old.name });
  }, []);
  useEffect(() => {
    if (!busy && !detail?.value) return;
    const timer = setTimeout(hide, 10000);
    window.addEventListener("blur", hide);
    document.addEventListener("visibilitychange", hide);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("blur", hide);
      document.removeEventListener("visibilitychange", hide);
    };
  }, [hide, busy, detail?.value]);
  async function load(reveal: boolean) {
    const current = ++attempt.current;
    setBusy(true);
    setError(false);
    try {
      const [row] = await sdk.threads.events.list({
        threadId,
        afterSeq: seq - 1,
        limit: 1,
      });
      if (current !== attempt.current) return;
      if (row?.threadId !== threadId || row.seq !== seq) throw new Error();
      const match = matchInEvent(row, location);
      if (!match) throw new Error();
      setDetail({ name: match.name, value: reveal ? match.value : undefined });
    } catch {
      if (current === attempt.current) setError(true);
    } finally {
      if (current === attempt.current) setBusy(false);
    }
  }
  return (
    <>
      <div className="line">
        <small>
          {location.source} · line {location.line}
        </small>
        {!detail && (
          <button disabled={busy} onClick={() => load(false)}>
            Details
          </button>
        )}
      </div>
      {detail && (
        <div className="match">
          <code>{detail.name || "Unnamed match"}</code>
          {detail.value && (
            <code dir="auto" className="value">
              {detail.value}
            </code>
          )}
          {detail.value ? (
            <button onClick={hide}>Hide</button>
          ) : (
            <button disabled={busy} onClick={() => load(true)}>
              Reveal for 10s
            </button>
          )}
        </div>
      )}
      {error && (
        <small role="alert">Match unavailable. Open the original event.</small>
      )}
    </>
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
  const [suppressed, toggle] = useState(false);
  const active = report?.issues.filter((i) => !i.suppressed) ?? [];
  const hidden = report?.issues.filter((i) => i.suppressed) ?? [];
  const modeName = (key: string) =>
    modes[String(values?.[key] ?? "configured")];
  const change = (keys: string[], hidden: boolean) => {
    client
      .call("suppress", { id: threadId, keys, hidden })
      .catch(() => setNotice("Report changed. Try again."));
  };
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
            {values?.enabled ? (
              <>
                Send · {modeName("dispatchMode")}
                <br />
                Audit · {modeName("auditMode")}
                <br />
                Attachments sent unchecked
              </>
            ) : (
              "Automatic checks off · enable in plugin settings"
            )}
          </p>
          {(report?.dispatchFallback || !!report?.fallbacks) && (
            <p role="status">
              Model unavailable · rules used{" "}
              {report.dispatchFallback ? "on last submission " : ""}
              {report.fallbacks
                ? "on " + report.fallbacks + " recorded events"
                : ""}
            </p>
          )}
          <button
            disabled={values?.auditMode === "off"}
            onClick={() => {
              setNotice("Review requested…");
              client
                .call("rescan", { id: threadId })
                .then((ok) => {
                  if (!ok) setNotice("Enable recorded event checks first");
                })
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
          <div className="buttons">
            <button aria-pressed={!suppressed} onClick={() => toggle(false)}>
              Active ({active.length})
            </button>
            <button aria-pressed={suppressed} onClick={() => toggle(true)}>
              Suppressed ({hidden.length})
            </button>
            {!suppressed && active.length > 1 && (
              <button onClick={() => change(active.map(issueKey), true)}>
                Dismiss all
              </button>
            )}
          </div>
          {(suppressed ? hidden : active)
            .slice()
            .reverse()
            .map(({ seq, kind, location }) => (
              <div
                className="finding"
                key={[
                  threadId,
                  seq,
                  kind,
                  location?.eventId,
                  location?.start,
                  location?.end,
                ].join(":")}
              >
                <button
                  className="issue"
                  onClick={() =>
                    navigate.toThread(threadId, { messageSeq: seq })
                  }
                >
                  <b>
                    {kind === "incomplete"
                      ? "Inspection failed"
                      : kind.replaceAll("_", " ")}
                  </b>
                  <span>#{seq} ↗</span>
                </button>
                {location ? (
                  <Details threadId={threadId} seq={seq} location={location} />
                ) : (
                  kind !== "incomplete" && (
                    <small>Scan history again for details.</small>
                  )
                )}
                <button
                  className="dismiss"
                  onClick={() =>
                    change([issueKey({ seq, kind, location })], !suppressed)
                  }
                >
                  {suppressed
                    ? "Restore"
                    : kind === "incomplete"
                      ? "Dismiss"
                      : "Not a secret"}
                </button>
              </div>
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
  app.composer.customize({
    id: "review",
    scopes: ["thread", "new-thread"],
    sendMenu: [
      {
        id: "not-secret-once",
        label: "Not a secret · send once",
        icon: "Shield",
        description:
          "Override BB Privacy Guard for this submission only. Other hooks still apply.",
        run: ({ composer }) =>
          composer.submit({ experimental_data: "not-secret-once" }),
      },
    ],
  });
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
