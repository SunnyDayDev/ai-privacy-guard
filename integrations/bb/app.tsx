import React, { useEffect, useState, useCallback, useRef } from "react";
import {
  definePluginApp,
  experimental_useAppPanel,
  experimental_useTabVisible,
  experimental_useFixedTabTarget,
  useBbNavigate,
  useSdk,
  useRpc,
  useRealtime,
  useSettings,
} from "@get-bb/plugin-sdk/app";
import { gitTab, reviewTab, GitReviewPanel } from "./git-preview.tsx";
import {
  useInbox,
  canIncludePush,
  approvalLabel,
  approvalError,
} from "./git-inbox.ts";
import { modes } from "./policy.ts";
import {
  startDrag,
  trackFinding,
  FindingDropTarget,
  ExplanationChat,
  ExplanationDraft,
  sideChat,
} from "./chat.tsx";
import {
  categoryLabel,
  activeCounts,
  groupIssues,
  describeCounts,
  issueKey,
  findingMention,
  type FindingMention,
  matchInEvent,
  type Location,
} from "./exposure.ts";
import type {
  rpc,
  Report,
  Submission,
  Counts,
  Issue,
  Inbox,
  GitReviews,
  GitReviewAction,
} from "./contract.ts";
import type { ExperimentalThreadRowMetadataDataInput } from "@get-bb/plugin-sdk";
import "./app.css";

import {
  tab,
  FindingLinks,
  usePrivacyPanel,
  highlightFinding,
} from "./navigation.tsx";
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
type ThreadProps = { threadId: string; environment: { id: string } | null };

function Alert({ threadId, environment }: ThreadProps) {
  const report = useReport(threadId),
    panel = usePrivacyPanel(threadId);
  const { inbox } = useInbox(environment?.id, false);
  const pending = inbox?.reviews.filter((r) => !r.approved) ?? [];
  const counts = report && activeCounts(report);
  const summary = counts && describeCounts(counts);
  if (!pending.length && !summary) return null;
  return (
    <div className="apg">
      {pending.length > 0 && (
        <button
          className="alert"
          onClick={() => panel.openTab({ tab: gitTab, target: "requests" })}
        >
          Git ·{" "}
          {pending.length === 1
            ? "Review " + pending[0].operation
            : pending.length + " requests"}{" "}
          →
        </button>
      )}
      {summary && (
        <button
          className="alert"
          onClick={() => panel.openTab({ tab, target: "active" })}
        >
          ⚠ Privacy · {summary} →
        </button>
      )}
    </div>
  );
}
type Project = {
  name: string;
  id: string;
  path: string;
  hooks: Inbox["hooks"];
};
function GitPanel({ environment }: ThreadProps) {
  const [projects, showProjects] = useState(!environment);
  const destination = experimental_useFixedTabTarget(gitTab);
  const requests = useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    if (!destination) return;
    showProjects(false);
    requests.current?.scrollIntoView?.({ block: "start" });
    destination.clear();
  }, [destination]);
  return (
    <div className="apg" ref={requests}>
      {environment && (
        <CurrentReviews
          key={environment.id}
          id={environment.id}
          openProjects={() => showProjects(true)}
        />
      )}
      <button aria-expanded={projects} onClick={() => showProjects(!projects)}>
        Project hooks
      </button>
      {projects && <Projects currentId={environment?.id} />}
    </div>
  );
}

function CurrentReviews({
  id,
  openProjects,
}: {
  id: string;
  openProjects: () => void;
}) {
  const { inbox, failed, refresh, replace } = useInbox(
    id,
    true,
    experimental_useTabVisible(),
  );
  return (
    <section>
      <div className="line">
        <strong>Git review</strong>
        <button onClick={() => void refresh()}>Refresh Git</button>
      </div>
      {failed && (
        <p role="alert">
          Cannot refresh Git review. Check the host CLI and project permissions.
        </p>
      )}
      {inbox && (
        <>
          <code>{inbox.path}</code>
          {inbox.hooks?.["pre-push"] === "outdated" && (
            <p className="conflict">
              This push hook cannot request approval.{" "}
              <button onClick={openProjects}>Open Project hooks</button> then
              choose Update Git hooks and retry Git.
            </p>
          )}
          {!inbox.reviews.length && !failed && <p>No pending Git requests</p>}
          <GitRequests
            key={inbox.path}
            project={{ id, path: inbox.path, hooks: inbox.hooks }}
            current={inbox.reviews}
            replace={replace}
          />
        </>
      )}
    </section>
  );
}
function GitRequests({
  project,
  current,
  replace,
}: {
  project: Omit<Project, "name">;
  current?: GitReviews;
  replace?: (rows: GitReviews) => void;
}) {
  const client = useRpc<typeof rpc>();
  const [listed, setRows] = useState<GitReviews>([]);
  const rows = [...(current ?? listed)].sort(
    (a, b) => Number(a.approved) - Number(b.approved),
  );
  const panel = experimental_useAppPanel();
  const [targets, setTargets] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  async function run(action: GitReviewAction) {
    setBusy(true);
    setNotice("");
    try {
      const next = await client.call("gitReview", {
        id: project.id,
        path: project.path,
        action,
      });
      (replace ?? setRows)(next);
      if (action.kind === "approve")
        setNotice("Retry the same Git command in the original client.");
    } catch {
      setNotice(approvalError);
    } finally {
      setBusy(false);
    }
  }
  const { id, path } = project;
  const visible = experimental_useTabVisible();
  const standalone = !current && visible;
  useEffect(() => {
    if (!standalone) return;
    let active = true;
    void client
      .call("gitReview", { id, path, action: { kind: "list" } })
      .then((next) => {
        if (active) setRows(next);
      })
      .catch(() => {
        if (active)
          setNotice(
            "Git review unavailable. Refresh projects and check the host CLI.",
          );
      });
    return () => {
      active = false;
    };
  }, [client, id, path, standalone, project]);
  return (
    <>
      {notice && <p role="status">{notice}</p>}
      {rows.map((r) => {
        const commit = r.operation === "commit";
        const canPush = canIncludePush(r, project.hooks);
        const pushTo = canPush ? targets[r.id]?.trim() : undefined;
        return (
          <div className="finding" key={r.id}>
            <strong>
              {r.approved
                ? "Approved once"
                : commit
                  ? "Review commit"
                  : "Review push"}
            </strong>
            <code>
              {commit ? "Tree" : "Commit"} {r.revision.slice(0, 12)}{" "}
              {r.target && " → " + r.target}
            </code>
            <details open={r.findings.length <= 3}>
              <summary>
                {r.findings.length}{" "}
                {r.findings.length === 1 ? "finding" : "findings"} · show
                locations
              </summary>
              {r.findings.map((f, i) => (
                <div key={i}>
                  {f.category} · blob {f.blob.slice(0, 10)} · line {f.line}
                </div>
              ))}
            </details>
            {!r.approved && commit && (
              <p>
                Only this tree, branch and parents. Retry the original Git
                command after approval.
              </p>
            )}
            {!r.approved && canPush && (
              <label>
                Push destination
                <input
                  placeholder="origin/main (optional)"
                  disabled={busy}
                  value={targets[r.id] ?? ""}
                  onChange={(event) =>
                    setTargets({ ...targets, [r.id]: event.target.value })
                  }
                />
              </label>
            )}
            <div className="buttons">
              {!r.approved && (
                <button
                  disabled={busy}
                  onClick={() =>
                    void run({
                      kind: "approve",
                      id: r.id,
                      ...(pushTo ? { pushTo } : {}),
                    })
                  }
                >
                  {approvalLabel(r, pushTo)}
                </button>
              )}
              <button
                disabled={busy}
                onClick={() => {
                  if (
                    !panel.openTab({
                      tab: reviewTab,
                      params: { environmentId: id, request: r.id },
                      title: "Review · " + r.revision.slice(0, 8),
                    })
                  )
                    setNotice("Could not open the review tab. Try again.");
                }}
              >
                Review
              </button>
              <button
                disabled={busy}
                onClick={() => void run({ kind: "reject", id: r.id })}
              >
                {r.approved ? "Revoke" : "Reject"}
              </button>
            </div>
          </div>
        );
      })}
    </>
  );
}
function Projects({ currentId }: { currentId?: string }) {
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
      {[...rows]
        .sort((a, b) => Number(b.id === currentId) - Number(a.id === currentId))
        .map((p) => (
          <article key={p.id}>
            <strong>{p.name}</strong>
            <code>{p.path}</code>
            {p.hooks ? (
              <>
                {p.id !== currentId &&
                  (p.hooks["pre-commit"] === "installed" ||
                    p.hooks["pre-push"] === "installed") && (
                    <GitRequests key={p.path} project={p} />
                  )}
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
                      {key === "git" && p.hooks?.["pre-push"] === "outdated"
                        ? "Update Git hooks"
                        : "Install " + key}
                    </button>
                  ))}
                </div>
                {(["codex", "claude", "git"] as const).map((key) =>
                  choice === p.id + key ? (
                    <div key={key}>
                      <p>
                        Add {key} hooks to this folder? Review the resulting
                        files before trusting them.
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
type Match = NonNullable<ReturnType<typeof matchInEvent>>;

function RevealedMatch({ match, hide }: { match: Match; hide: () => void }) {
  const [context, setContext] = useState(false);
  const highlight = useRef<HTMLElement>(null);
  useEffect(() => {
    // Wrapped lines can push the match below the visible part of the snippet.
    const mark = highlight.current;
    const box = mark?.parentElement;
    if (mark && box) box.scrollTop = mark.offsetTop - box.clientHeight / 2;
  }, [context]);
  return (
    <>
      <code
        key={context ? "context" : "match"}
        ref={trackFinding}
        dir="auto"
        className={context ? "value context" : "value"}
      >
        {context ? (
          <>
            {match.before}
            <mark ref={highlight}>{match.value}</mark>
            {match.after}
          </>
        ) : (
          match.value
        )}
      </code>
      <div className="buttons">
        <button onClick={hide}>Hide</button>
        <button aria-expanded={context} onClick={() => setContext(!context)}>
          {context ? "Скрыть окружение" : "Показать окружение"}
        </button>
      </div>
    </>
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
  const [detail, setDetail] = useState<{ name?: string; match?: Match }>();
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const visible = experimental_useTabVisible();
  const attempt = React.useRef(0);
  const hide = useCallback(() => {
    attempt.current++;
    setBusy(false);
    setDetail((old) => old && { name: old.name });
  }, []);
  React.useLayoutEffect(() => {
    if (!visible) hide();
  }, [visible, hide]);
  useEffect(() => {
    if (!busy && !detail?.match) return;
    const timer = setTimeout(hide, 10000);
    window.addEventListener("blur", hide);
    document.addEventListener("visibilitychange", hide);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("blur", hide);
      document.removeEventListener("visibilitychange", hide);
    };
  }, [hide, busy, detail?.match]);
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
      setDetail({ name: match.name, match: reveal ? match : undefined });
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
          {detail.match ? (
            <RevealedMatch match={detail.match} hide={hide} />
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

function reviewAction({ suppressed, kind }: Issue, count: number) {
  if (count > 1)
    return `${suppressed ? "Restore all" : "Mark all as not secret"} (${count})`;
  if (suppressed) return "Restore";
  return kind === "incomplete" ? "Dismiss" : "Not a secret";
}

function ExposureGroup({
  threadId,
  group,
  change,
  explain,
  target,
  onLocated,
}: {
  threadId: string;
  group: Issue[];
  target?: Issue;
  onLocated: () => void;
  explain: (reference: FindingMention) => void;
  change: (keys: string[], hidden: boolean) => void;
}) {
  const navigate = useBbNavigate();
  const [expanded, toggle] = useState(false);
  const selected = useRef<HTMLButtonElement>(null);
  const collapsed = !expanded && group.length > 1;
  const [linked, setLinked] = useState<{ seq: number }>();
  useEffect(() => {
    if (!linked) return;
    const timer = window.setTimeout(() => setLinked(undefined), 1800);
    return () => window.clearTimeout(timer);
  }, [linked]);
  React.useLayoutEffect(() => {
    if (!target || !selected.current) return;
    setLinked(
      collapsed && target !== group[0] ? { seq: target.seq } : undefined,
    );
    highlightFinding(selected.current);
    onLocated();
  }, [target, collapsed, group, onLocated]);
  return (
    <div className="finding">
      {(collapsed ? group.slice(0, 1) : group).map((issue, index) => {
        const { seq, kind, location, suppressed } = issue;
        const targets = collapsed ? group : [issue];
        const reference = findingMention(threadId, issue);
        return (
          <div
            key={issueKey(issue)}
            ref={trackFinding}
            onDragStartCapture={(event) => startDrag(event, reference)}
          >
            <div className="occurrence">
              <button
                ref={collapsed || issue === target ? selected : undefined}
                className="issue"
                draggable={!!reference}
                title={
                  reference
                    ? "Drag to mention the location in chat or click to open the event"
                    : undefined
                }
                onClick={() => navigate.toThread(threadId, { messageSeq: seq })}
              >
                <b>
                  {kind === "incomplete"
                    ? "Inspection failed"
                    : kind.replaceAll("_", " ")}
                </b>
                <span>#{seq} ↗</span>
              </button>
              {index === 0 && group.length > 1 && (
                <button
                  className="multiplicity"
                  aria-expanded={expanded}
                  aria-label={`${expanded ? "Collapse" : "Show"} ${group.length} occurrences`}
                  onClick={() => toggle(!expanded)}
                >
                  ×{group.length}
                </button>
              )}
            </div>
            {kind !== "incomplete" && issue.presets && (
              <div
                className="presets"
                role="group"
                aria-label="Matching presets"
              >
                {issue.presets.map((name) => (
                  <span key={name}>{name}</span>
                ))}
              </div>
            )}
            {collapsed && linked && (
              <small className="conflict" role="status">
                Linked event #{linked.seq}
              </small>
            )}
            {location ? (
              <Details threadId={threadId} seq={seq} location={location} />
            ) : (
              kind !== "incomplete" && (
                <small>Scan history again for details.</small>
              )
            )}
            <div className="finding-actions">
              {reference && (
                <button onClick={() => explain(reference)}>
                  Explain in Side Chat
                </button>
              )}
              <button
                onClick={() => change(targets.map(issueKey), !suppressed)}
              >
                {reviewAction(issue, targets.length)}
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}

// Report group numbers can change when old issues expire. Reuse a card
// while any of its occurrences survives, even if the newest one changes.
function useGroupKeys(groups: Issue[][]) {
  const previous = useRef({ members: new Map<string, number>(), next: 0 });
  const members = new Map<string, number>();
  const used = new Set<number>();
  let { next } = previous.current;
  const keys = groups.map((group) => {
    const ids = group.map(issueKey);
    const existing = ids
      .map((id) => previous.current.members.get(id))
      .find((key) => key !== undefined && !used.has(key));
    const key = existing ?? next++;
    used.add(key);
    for (const id of ids) members.set(id, key);
    return key;
  });
  React.useLayoutEffect(() => {
    previous.current = { members, next };
  });
  return keys;
}

const outcomes = {
  blocked: "Blocked",
  incomplete: "Inspection incomplete",
  excepted: "Exception applied",
  invalid: "Invalid bb.toml · exceptions disabled",
};

function Submissions({ id }: { id: string }) {
  const client = useRpc<typeof rpc>();
  const [data, set] = useState<{
    project: string;
    entries: Submission[];
  } | null>();
  const [picker, openPicker] = useState(false);
  const seq = useRef(0);
  const refresh = useCallback(() => {
    const ticket = ++seq.current;
    void client
      .call("submissions", { id })
      .then((result) => {
        if (ticket === seq.current) set(result);
      })
      .catch(() => {
        if (ticket === seq.current) set(null);
      });
  }, [client, id]);
  useRealtime("submissions", refresh);
  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, 30000);
    return () => {
      ++seq.current;
      clearInterval(timer);
    };
  }, [refresh]);
  return (
    <section>
      <h3>Plugin submissions</h3>
      <p>
        Blocks and exception decisions from this project in the last 15 minutes.
        A blocked request may have no chat event.
      </p>
      {!data ? (
        <p>{data === null ? "History unavailable" : "Loading…"}</p>
      ) : (
        <>
          <code>{data.project}</code>
          {data.entries.length === 0 && <p>No recent decisions.</p>}
          {data.entries.map((entry, i) => (
            <div className="submission" key={i}>
              <div className="line">
                <strong>{outcomes[entry.outcome]}</strong>
                <time>{new Date(entry.at).toLocaleTimeString()}</time>
              </div>
              <div>
                {entry.plugin}
                {entry.operation && " · " + entry.operation}
              </div>
              {entry.kind && (
                <p>
                  {categoryLabel(entry.kind)} · line {entry.line}
                  {entry.presets && " · " + entry.presets.join(", ")}
                </p>
              )}
            </div>
          ))}
          <p>
            Manage personal exceptions on the BB server in{" "}
            <code>~/.config/ai-privacy-guard/bb.toml</code>
          </p>
          <details onToggle={(e) => openPicker(e.currentTarget.open)}>
            <summary>Choose project and plugin IDs</summary>
            {picker && <ScopePicker project={data.project} />}
          </details>
        </>
      )}
    </section>
  );
}

function ScopePicker({ project }: { project: string }) {
  const sdk = useSdk();
  const [choices, set] = useState<{
    projects: { name: string; id: string }[];
    plugins: { name: string | null; id: string }[];
  } | null>();
  const [ids, select] = useState({
    projects: [project],
    plugins: [] as string[],
  });
  useEffect(() => {
    let active = true;
    Promise.all([
      sdk.projects.list({ includePersonal: true }),
      sdk.plugins.list(),
    ])
      .then(([projects, result]) => {
        if (active) set({ projects, plugins: result.plugins });
      })
      .catch(() => {
        if (active) set(null);
      });
    return () => {
      active = false;
    };
  }, [sdk]);
  if (!choices)
    return <p>{choices === null ? "IDs unavailable" : "Loading…"}</p>;
  return (
    <>
      {(["projects", "plugins"] as const).map((key) => (
        <label key={key}>
          {key}
          <select
            multiple
            value={ids[key]}
            onChange={(event) =>
              select({
                ...ids,
                [key]: Array.from(
                  event.currentTarget.selectedOptions,
                  (o) => o.value,
                ),
              })
            }
          >
            {choices[key].map((item) => (
              <option key={item.id} value={item.id}>
                {item.name && item.name + " · "}
                {item.id}
              </option>
            ))}
          </select>
        </label>
      ))}
      {ids.plugins.length > 0 && ids.projects.length > 0 && (
        <>
          <p>
            Copy these two lines into a rule. All selected combinations apply.
          </p>
          <pre>
            projects = {JSON.stringify(ids.projects)}
            {"\n"}plugins = {JSON.stringify(ids.plugins)}
          </pre>
        </>
      )}
    </>
  );
}

function Panel({ threadId, environment }: ThreadProps) {
  const [draft, setDraft] = useState<{
    threadId: string;
    reference: FindingMention;
  }>();
  const report = useReport(threadId),
    client = useRpc<typeof rpc>(),
    { values } = useSettings();
  const [page, show] = useState<"review" | "submissions">("review"),
    [notice, setNotice] = useState("");
  useRealtime("reports", () => setNotice(""));
  const [suppressed, toggle] = useState(false);
  const destination = experimental_useFixedTabTarget(tab);
  const contextRoot = useRef<HTMLDivElement>(null);
  const target =
    destination &&
    report?.issues.find(
      (issue) => findingMention(threadId, issue)?.id === destination.target,
    );
  React.useLayoutEffect(() => {
    if (!destination) return;
    setDraft(undefined);
    show("review");
    if (destination.target === "active") {
      toggle(false);
      setNotice("");
      if (contextRoot.current) {
        contextRoot.current.scrollIntoView?.({ block: "start" });
        destination.clear();
      }
      return;
    }
    if (!report) return;
    if (target) toggle(!!target.suppressed);
    else {
      setNotice(
        "Finding unavailable. Scan session history to refresh the report.",
      );
      destination.clear();
    }
  }, [report, destination, target, draft]);
  const active = report?.issues.filter((i) => !i.suppressed) ?? [];
  const hidden = report?.issues.filter((i) => i.suppressed) ?? [];
  const visible = groupIssues(suppressed ? hidden : active);
  const groupKeys = useGroupKeys(visible.groups);
  const modeName = (key: string) =>
    modes[String(values?.[key] ?? "configured")];
  const change = (keys: string[], hidden: boolean) => {
    client
      .call("suppress", { id: threadId, keys, hidden })
      .catch(() => setNotice("Report changed. Try again."));
  };
  if (draft?.threadId === threadId)
    return (
      <ExplanationDraft
        threadId={threadId}
        environment={environment}
        reference={draft.reference}
        back={() => setDraft(undefined)}
      />
    );
  return (
    <div className="apg" ref={contextRoot}>
      <div className="buttons">
        <button aria-pressed={page === "review"} onClick={() => show("review")}>
          Review
        </button>
        <button
          aria-pressed={page === "submissions"}
          onClick={() => show("submissions")}
        >
          Submissions
        </button>
      </div>
      {page === "submissions" ? (
        <Submissions key={threadId} id={threadId} />
      ) : (
        <section>
          <h3>Possible exposures</h3>
          {visible.counts.unique > 0 && (
            <p>
              Drag a finding into chat to mention its location or click to open
              its event.
            </p>
          )}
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
          {report?.invalidExceptions && (
            <p role="status">
              Last plugin audit found invalid bb.toml. Personal exceptions were
              disabled.
            </p>
          )}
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
          {visible.groups.length > 0 && <p>{describeCounts(visible.counts)}</p>}
          {visible.counts.needsRescan && (
            <p>
              Use Scan session history to compare older matches with new ones.
            </p>
          )}
          {visible.groups.map((group, index) => (
            <ExposureGroup
              key={JSON.stringify([threadId, suppressed, groupKeys[index]])}
              threadId={threadId}
              group={group}
              target={target && group.includes(target) ? target : undefined}
              onLocated={() => destination?.clear()}
              change={change}
              explain={(reference) => setDraft({ threadId, reference })}
            />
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
  const [counts, set] = useState<Record<string, Counts>>({});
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
  app.slots.experimental_appOverlay({
    id: "finding-links",
    component: FindingLinks,
  });
  app.composer.customize({
    id: "review",
    scopes: ["thread", "new-thread"],
    banners: [
      { id: "finding-drop", chrome: "bare", component: FindingDropTarget },
    ],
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
    title: "Privacy · Context",
    icon: "Shield",
    component: Panel,
    layout: "padded",
  });
  app.slots.experimental_tab({
    ...gitTab,
    title: "Privacy · Git",
    icon: "Shield",
    component: GitPanel,
    layout: "padded",
  });
  app.slots.experimental_tab({
    ...reviewTab,
    title: "Review Git finding",
    icon: "FileText",
    component: GitReviewPanel,
    layout: "flush",
    run: ({ panel }) => {
      panel.openTab({ tab: gitTab });
    },
  });
  app.slots.experimental_tab({
    ...sideChat,
    title: "Explain a privacy finding",
    icon: "SideChat",
    component: ExplanationChat,
    layout: "flush",
    run: ({ panel }) => {
      panel.openTab({ tab });
    },
  });
  app.slots.experimental_threadHeaderRow({ id: "exposure", component: Alert });
  app.slots.experimental_threadRowMetadata<Record<string, Counts>>({
    id: "risk",
    useData: useCounts,
    component: ({ thread, data }) => {
      const counts = data[thread.id];
      if (!counts) return null;
      const label = "Privacy · " + describeCounts(counts);
      return (
        <span title={label} aria-label={label} style={{ color: "#d68a27" }}>
          ⚠ {counts.unique || ""}
          {counts.repeats > 0 && ` +${counts.repeats}`}
          {(counts.failures > 0 || counts.incomplete) && " !"}
        </span>
      );
    },
  });
});
