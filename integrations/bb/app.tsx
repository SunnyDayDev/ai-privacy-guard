import { VaultPanel } from "./vault-panel.tsx";
import React, { useEffect, useState, useCallback, useRef } from "react";
import {
  definePluginApp,
  experimental_useAppPanel,
  experimental_useTabVisible,
  experimental_useThread,
  experimental_useFixedTabTarget,
  useBbNavigate,
  useSdk,
  useRpc,
  useRealtime,
  useSettings,
} from "@get-bb/plugin-sdk/app";
import { Submissions } from "./submissions.tsx";
import { proposals } from "./explain.ts";
import { InlineFinding, NativeFindingEyes } from "./mention-eye.tsx";
import {
  Eye,
  Listing,
  SnippetMask,
  readMatch,
  useRevealTimeout,
} from "./snippet.tsx";
import { reviewTab, GitReviewPanel } from "./git-preview.tsx";
import { CodexHooks } from "./codex-hooks.tsx";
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
  useExplain,
} from "./chat.tsx";
import {
  categoryLabel,
  activeCounts,
  groupIssues,
  describeCounts,
  issueKey,
  findingMention,
  parseFindingReference,
  findingIdSchema,
  matchInEvent,
  type Location,
} from "./exposure.ts";
import type {
  rpc,
  Report,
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
  const ticket = useRef(0);
  const load = useCallback(() => {
    const request = ++ticket.current;
    void client
      .call("report", { id: threadId })
      .then((data) => {
        if (ticket.current === request) set({ id: threadId, data });
      })
      .catch(() => {
        if (ticket.current === request) set(undefined);
      });
  }, [threadId, client]);
  useEffect(load, [load]);
  useRealtime("reports", load);
  return entry?.id === threadId ? entry.data : undefined;
}
type ThreadProps = { threadId: string; environment: { id: string } | null };

function dispatchWarning(report?: Report) {
  if (report?.dispatchNotice === "finding")
    return "Possible secret in last send";
  if (report?.dispatchNotice === "incomplete")
    return "Dispatch inspection incomplete";
}

function Alert({ threadId, environment }: ThreadProps) {
  const report = useReport(threadId),
    panel = usePrivacyPanel(threadId);
  const { inbox } = useInbox(environment?.id, false);
  const pending = inbox?.reviews.filter((r) => !r.approved) ?? [];
  const counts = report && activeCounts(report);
  const summary = (counts && describeCounts(counts)) || dispatchWarning(report);
  if (!pending.length && !summary) return null;
  return (
    <div className="apg">
      {pending.length > 0 && (
        <button
          className="alert"
          onClick={() => panel.openTab({ tab, target: "requests" })}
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
  hostId: string;
  path: string;
  hooks: Inbox["hooks"];
};
function GitPanel({ environment, threadId, destination }: SectionProps) {
  const [projects, showProjects] = useState(!environment);
  const requests = useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    if (!destination) return;
    showProjects(!environment);
    requests.current?.scrollIntoView?.({ block: "start" });
    destination.clear();
  }, [destination, environment]);
  return (
    <div ref={requests}>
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
      {projects && (
        <Projects
          key={threadId}
          threadId={threadId}
          currentId={environment?.id}
        />
      )}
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
  project: Omit<Project, "name" | "hostId">;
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
            "Git review unavailable. Refresh folders and check the host CLI.",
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
function Projects({
  currentId,
  threadId,
}: {
  currentId?: string;
  threadId: string;
}) {
  const { thread } = experimental_useThread(threadId);
  const client = useRpc<typeof rpc>();
  const [generation, invalidate] = useState(0);
  const [choice, choose] = useState("");
  const [rows, set] = useState<Project[]>([]),
    [busy, lock] = useState(true),
    [error, fail] = useState(false);
  const load = useCallback(() => {
    lock(true);
    invalidate((n) => n + 1);
    choose("");
    set([]);
    fail(false);
    client
      .call("projects", { threadId })
      .then(set)
      .catch(() => fail(true))
      .finally(() => lock(false));
  }, [client, threadId]);
  useEffect(load, [load]);
  async function install(p: Project, operation: "codex" | "claude" | "git") {
    invalidate((n) => n + 1);
    choose("");
    lock(true);
    fail(false);
    try {
      const hooks = await client.call("install", {
        threadId,
        hostId: p.hostId,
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
        {busy ? "Checking…" : "Refresh folders"}
      </button>
      {error && (
        <p role="alert">
          Could not complete the request. Check the host CLI and permissions.
        </p>
      )}
      {!busy && !error && !rows.length && (
        <p>No ready folders in this project.</p>
      )}
      {[...rows]
        .sort((a, b) => Number(b.id === currentId) - Number(a.id === currentId))
        .map((p) => (
          <article key={p.id}>
            <strong>
              {p.name} · {p.hostId}
              {p.id === currentId && " · Current"}
            </strong>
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
                {!busy && p.hooks.codex && (
                  <CodexHooks
                    key={JSON.stringify([
                      generation,
                      p.hostId,
                      p.path,
                      p.hooks.codex,
                    ])}
                    project={p}
                    threadId={threadId}
                    canLaunch={
                      p.id === currentId ||
                      !!thread?.workEnvironmentIds.includes(p.id)
                    }
                  />
                )}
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
        Ready folders in this project only. Installed means registered on disk.
        Review Claude hooks in Claude Code.
      </p>
    </section>
  );
}
type Match = NonNullable<ReturnType<typeof matchInEvent>>;

function EventListing({
  threadId,
  seq,
  location: initialLocation,
  issue,
  id,
  hide,
}: {
  threadId: string;
  seq: number;
  location: Location;
  issue: Issue;
  id: string;
  hide: (id: string) => void;
}) {
  const sdk = useSdk();
  // Keyed by location. A live report recreates the same metadata objects.
  const location = useRef(initialLocation).current;
  const [match, setMatch] = useState<Match | null>();
  useRevealTimeout(id, hide);
  useEffect(() => {
    let active = true;
    async function load() {
      if (issue.vault) return;
      const match = await readMatch(sdk, threadId, seq, location);
      if (active) setMatch(match);
    }
    void load().catch(() => {
      if (active) setMatch(null);
    });
    return () => {
      active = false;
    };
  }, [threadId, sdk, seq, location, issue.vault]);
  if (issue.vault)
    return issue.vault === "sealed" && issue.uuid ? (
      <div role="status">
        Open in your registered reader or use privacy-guard vault reveal with
        this ID
        <br />
        <code>{issue.uuid}</code>
      </div>
    ) : (
      <small>Metadata only. No protected value available.</small>
    );
  if (match === undefined) return <small role="status">Loading snippet…</small>;
  if (!match)
    return (
      <small role="alert">Match unavailable. Open the original event.</small>
    );
  return (
    <div ref={trackFinding}>
      <code>{match.name || "Unnamed match"}</code>
      <Listing line={location.line} {...match} />
    </div>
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
  explain: () => void;
  change: (keys: string[], hidden: boolean) => void;
}) {
  const navigate = useBbNavigate();
  const [expanded, toggle] = useState(false);
  const selected = useRef<HTMLButtonElement>(null);
  const collapsed = !expanded && group.length > 1;
  const visible = experimental_useTabVisible();
  const [shown, setShown] = useState<Set<string>>(() => new Set());
  const hide = useCallback((key: string) => {
    setShown((old) => {
      const next = new Set(old);
      next.delete(key);
      return next;
    });
  }, []);
  const available = group.filter((i) => i.location).map(issueKey);
  const anyShown = available.some((id) => shown.has(id));
  React.useLayoutEffect(() => {
    if (
      shown.size &&
      (!visible || [...shown].some((id) => !available.includes(id)))
    )
      setShown(new Set(visible ? available.filter((id) => shown.has(id)) : []));
  }, [visible, group, shown]);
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
  const first = group[0];
  const presets = [...new Set(group.flatMap((i) => i.presets ?? []))];
  return (
    <div className="exposure match">
      {presets.length > 0 && (
        <div className="presets" role="group" aria-label="Matching presets">
          {presets.map((name) => (
            <span key={name}>{name}</span>
          ))}
        </div>
      )}
      {(collapsed ? group.slice(0, 1) : group).map((issue, index) => {
        const { seq, kind, location, suppressed } = issue;

        const reference = findingMention(threadId, issue);
        const id = issueKey(issue);
        const revealed = visible && shown.has(id);
        const label = revealed
          ? `Hide occurrence ${index + 1}`
          : `Reveal occurrence ${index + 1} for 10s`;
        return (
          <div
            key={id}
            className={index ? "event-match repeat" : "event-match"}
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
                    ? "Drag to share masked usage in chat or click to open the event"
                    : undefined
                }
                onClick={() => navigate.toThread(threadId, { messageSeq: seq })}
              >
                {index === 0 && (
                  <b>
                    {kind === "incomplete"
                      ? "Inspection failed"
                      : kind.replaceAll("_", " ")}
                  </b>
                )}
                {location && (
                  <small>
                    {location.source} · line {location.line}
                  </small>
                )}
                <span>#{seq} ↗</span>
              </button>
              {location && (
                <button
                  title={label}
                  aria-label={label}
                  aria-pressed={revealed}
                  onClick={() =>
                    revealed
                      ? hide(id)
                      : setShown((old) => new Set(old).add(id))
                  }
                >
                  <Eye state={revealed ? "all" : "none"} />
                </button>
              )}
              {expanded && group.length > 1 && (
                <details>
                  <summary aria-label={`Actions for occurrence ${index + 1}`}>
                    ···
                  </summary>
                  <button onClick={() => change([id], !suppressed)}>
                    {reviewAction(issue, 1)}
                  </button>
                </details>
              )}
            </div>
            {collapsed && linked && (
              <small className="conflict" role="status">
                Linked event #{linked.seq}
              </small>
            )}
            {location ? (
              <div className="snippet-box">
                {revealed ? (
                  <EventListing
                    key={JSON.stringify([location, issue.vault])}
                    issue={issue}
                    threadId={threadId}
                    seq={seq}
                    location={location}
                    id={id}
                    hide={hide}
                  />
                ) : (
                  <SnippetMask label="Hidden match" />
                )}
              </div>
            ) : (
              kind !== "incomplete" && (
                <small>Scan history again for details.</small>
              )
            )}
            {index === 0 && group.length > 1 && (
              <div className="review-bar">
                <button
                  className="multiplicity"
                  aria-expanded={expanded}
                  onClick={() => {
                    if (expanded) setShown(new Set());
                    toggle(!expanded);
                  }}
                >
                  {expanded ? "Collapse" : "Show all"} ({group.length})
                </button>
                {expanded && available.length > 1 && (
                  <button
                    aria-pressed={
                      anyShown && shown.size !== available.length
                        ? "mixed"
                        : anyShown
                    }
                    onClick={() => setShown(new Set(anyShown ? [] : available))}
                  >
                    <Eye
                      state={
                        anyShown
                          ? shown.size === available.length
                            ? "all"
                            : "some"
                          : "none"
                      }
                    />
                    {anyShown ? "Hide all" : "Reveal all for 10s"}
                  </button>
                )}
              </div>
            )}
          </div>
        );
      })}
      <div className="finding-actions">
        {available.length === group.length && first.kind !== "incomplete" && (
          <button
            title="Start an explanation in Side chat with conversation history and masked usage."
            onClick={explain}
          >
            Explain
          </button>
        )}
        <button onClick={() => change(group.map(issueKey), !first.suppressed)}>
          {reviewAction(first, group.length)}
        </button>
      </div>
    </div>
  );
}

// Report group numbers can change on rescan. Reuse a card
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

// A legacy target may share its start byte with a different current match.
// Resolve its complete identity before allowing the panel to highlight it.
function useFindingTarget(reference?: string) {
  const client = useRpc<typeof rpc>();
  const [resolved, setResolved] = useState<{
    reference: string;
    target: string | null;
  }>();
  const parsed = parseFindingReference(reference);
  const source = parsed?.thread;
  const legacy = parsed && !parsed.uuid;
  useEffect(() => {
    if (!legacy || !source || !reference) return;
    let active = true;
    void client
      .call("mentionFinding", { reference })
      .then((issue) => {
        if (active)
          setResolved({
            reference,
            target: issue ? (findingMention(source, issue)?.id ?? null) : null,
          });
      })
      .catch(() => {
        if (active) setResolved({ reference, target: null });
      });
    return () => {
      active = false;
    };
  }, [client, legacy, source, reference]);
  if (!legacy) return reference;
  return resolved?.reference === reference ? resolved?.target : undefined;
}

const sections = ["Context", "Submissions", "Git"] as const;
type Section = (typeof sections)[number];
type SectionProps = ThreadProps & {
  destination: ReturnType<typeof experimental_useFixedTabTarget<string>>;
};

function Panel(props: ThreadProps) {
  return <Privacy key={props.threadId} {...props} />;
}

function Privacy(props: ThreadProps) {
  const id = React.useId();
  const destination = experimental_useFixedTabTarget(tab);
  const [selected, select] = useState<Section>("Context");
  const section = destination
    ? destination.target === "requests"
      ? "Git"
      : "Context"
    : selected;
  // Retain the section after its content consumes the transient BB target.
  React.useLayoutEffect(() => {
    select(section);
  }, [section]);
  function choose(next: Section) {
    destination?.clear();
    select(next);
  }
  return (
    <div className="apg">
      <div className="privacy-tabs" role="tablist" aria-label="Privacy">
        {sections.map((name, index) => (
          <button
            key={name}
            id={id + name}
            role="tab"
            aria-selected={section === name}
            aria-controls={id}
            tabIndex={section === name ? 0 : -1}
            onClick={() => choose(name)}
            onKeyDown={(event) => {
              const next =
                event.key === "ArrowRight"
                  ? (index + 1) % sections.length
                  : event.key === "ArrowLeft"
                    ? (index + sections.length - 1) % sections.length
                    : event.key === "Home"
                      ? 0
                      : event.key === "End"
                        ? sections.length - 1
                        : undefined;
              if (next === undefined) return;
              event.preventDefault();
              choose(sections[next]);
              event.currentTarget.parentElement
                ?.querySelectorAll("button")
                [next]?.focus();
            }}
          >
            {name}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={id} aria-labelledby={id + section}>
        {section === "Git" ? (
          <GitPanel {...props} destination={destination} />
        ) : section === "Submissions" ? (
          <Submissions id={props.threadId} />
        ) : (
          <ContextPanel {...props} destination={destination} />
        )}
      </div>
    </div>
  );
}

function ContextPanel({ threadId, destination }: SectionProps) {
  const report = useReport(threadId),
    client = useRpc<typeof rpc>(),
    { values } = useSettings();
  const [notice, setNotice] = useState("");
  const explain = useExplain(threadId, setNotice);
  useRealtime("reports", () => setNotice(""));
  const [suppressed, toggle] = useState(false);
  const contextRoot = useRef<HTMLDivElement>(null);
  const targetId = useFindingTarget(destination?.target);
  const target = targetId
    ? report?.issues.find(
        (issue) => findingMention(threadId, issue)?.id === targetId,
      )
    : undefined;
  React.useLayoutEffect(() => {
    if (!destination) return;
    if (
      destination.target === "active" ||
      destination.target === "suppressed"
    ) {
      toggle(destination.target === "suppressed");
      setNotice("");
      if (contextRoot.current) {
        contextRoot.current.scrollIntoView?.({ block: "start" });
        destination.clear();
      }
      return;
    }
    if (!report || targetId === undefined) return;
    if (target) toggle(!!target.suppressed);
    else {
      setNotice(
        "Finding unavailable in this report. Use the eye in chat to check the original match.",
      );
      destination.clear();
    }
  }, [report, destination, target, targetId]);
  const active = report?.issues.filter((i) => !i.suppressed) ?? [];
  const hidden = report?.issues.filter((i) => i.suppressed) ?? [];
  const visible = groupIssues(suppressed ? hidden : active);
  const groupKeys = useGroupKeys(visible.groups);
  const reviewable = visible.groups.filter((g) => g[0].kind !== "incomplete");
  const modeName = (key: string) =>
    modes[String(values?.[key] ?? "configured")];
  const change = (keys: string[], hidden: boolean) => {
    client
      .call("suppress", { id: threadId, keys, hidden })
      .catch(() => setNotice("Report changed. Try again."));
  };
  return (
    <div ref={contextRoot}>
      <VaultPanel key={threadId} id={threadId} />
      {report?.storageIncomplete && (
        <p role="alert">
          Vault write incomplete. The last saved report is shown.
        </p>
      )}
      <section>
        <h3>Possible exposures</h3>
        {visible.counts.unique > 0 && (
          <p>
            Drag a finding into chat to mention its location or click to open
            its event. Marking a value as not secret also hides new matches in
            other fields in this thread.
          </p>
        )}
        <p>
          {values?.enabled ? (
            <>
              {values.enforcement === "notify"
                ? "Notify only"
                : "Block on findings"}
              <br />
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
        {dispatchWarning(report) && (
          <p role="status">{dispatchWarning(report)} · message allowed</p>
        )}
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
          {reviewable.length > 0 && (
            <button
              disabled={reviewable.some((g) => g.some((i) => !i.location))}
              title="Start a review of this list in Side chat with conversation history and masked usage."
              onClick={() => void explain(suppressed)}
            >
              Explain all
            </button>
          )}
          {!suppressed && active.length > 1 && (
            <button onClick={() => change(active.map(issueKey), true)}>
              Dismiss all
            </button>
          )}
        </div>
        {visible.groups.length > 0 && <p>{describeCounts(visible.counts)}</p>}
        {report?.legacyTruncated ? (
          <p>
            Use Scan session history to check for earlier findings that the
            previous version may have omitted.
          </p>
        ) : (
          report &&
          groupIssues(report.issues).counts.needsRescan && (
            <p>
              Use Scan session history to compare older matches with new ones.
            </p>
          )
        )}
        {visible.groups.map((group, index) => (
          <ExposureGroup
            key={JSON.stringify([threadId, suppressed, groupKeys[index]])}
            threadId={threadId}
            group={group}
            target={target && group.includes(target) ? target : undefined}
            onLocated={() => destination?.clear()}
            change={change}
            explain={() => void explain(suppressed, group[0])}
          />
        ))}
        <p>
          Opening an event may reveal the original value. Rotate exposed
          credentials.
        </p>
      </section>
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
  app.slots.messageDirective({
    id: "privacy-finding",
    component: ({ attributes, message }) => {
      const raw = attributes.id;
      if (
        Object.keys(attributes).length !== 1 ||
        !findingIdSchema.safeParse(raw).success
      )
        return null;
      return (
        <InlineFinding
          key={JSON.stringify([message.threadId, message.id, raw])}
          threadId={message.threadId}
          findingId={raw}
        />
      );
    },
  });
  app.slots.pendingInteraction({
    id: "confirm-dismissals",
    component: ({ interaction, submit }) => {
      const list = proposals.safeParse(interaction.payload);
      return (
        <div className="apg">
          <strong>{interaction.title}</strong>
          {list.success ? (
            <ul>
              {list.data.map((row) => (
                <li key={row.number}>
                  Finding {row.number} · {categoryLabel(row.category)} · #
                  {row.event} · ×{row.count}
                </li>
              ))}
            </ul>
          ) : (
            <p>Review unavailable.</p>
          )}
          <p>
            Future matches of these values in the source thread will also be
            suppressed.
          </p>
          <div className="buttons">
            {list.success && (
              <button onClick={() => void submit(true)}>
                Mark as not secret
              </button>
            )}
            <button onClick={() => void submit(false)}>Keep active</button>
          </div>
        </div>
      );
    },
  });
  app.slots.experimental_appOverlay({
    id: "finding-links",
    component: () => (
      <>
        <FindingLinks />
        <NativeFindingEyes />
      </>
    ),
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
        icon: "ai-privacy-guard/shield",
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
    icon: "ai-privacy-guard/shield",
    component: Panel,
    layout: "padded",
  });
  app.slots.experimental_tab({
    ...reviewTab,
    title: "Review Git finding",
    icon: "FileText",
    component: GitReviewPanel,
    layout: "flush",
    run: ({ panel }) => {
      panel.openTab({ tab, target: "requests" });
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
