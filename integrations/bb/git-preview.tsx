import React, { useEffect, useRef, useState } from "react";
import { z } from "zod";
import {
  experimental_useTabVisible,
  experimental_useAppPanel,
  experimental_usePluginId,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import type { GitReviews, Inbox, rpc } from "./contract.ts";
import { categoryLabel } from "./exposure.ts";
import {
  useInbox,
  canIncludePush,
  approvalLabel,
  approvalError,
} from "./git-inbox.ts";
import { readSnippet, type Snippet } from "./git-snippet.ts";

type Review = GitReviews[number];

export const gitTab = {
  id: "git",
  context: { kind: "thread" },
  availability: "fixed",
  experimental_target: {
    validate(value: unknown): value is "requests" {
      return value === "requests";
    },
  },
} as const;
export const reviewTab = {
  id: "git-review",
  context: { kind: "thread" },
  availability: "action",
} as const;
const reviewParams = z
  .object({
    environmentId: z.string().min(1).max(128),
    request: z.string().regex(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/),
  })
  .strict();
type Params = z.infer<typeof reviewParams>;

export function GitReviewPanel({ params }: { params: unknown }) {
  const visible = experimental_useTabVisible();
  if (!visible) return null;
  const parsed = reviewParams.safeParse(params);
  if (!parsed.success) return <p role="alert">Review unavailable.</p>;
  return <RequestDetail key={JSON.stringify(parsed.data)} {...parsed.data} />;
}

function RequestDetail({ environmentId: id, request }: Params) {
  const { inbox, failed, refresh } = useInbox(id, true);
  const review = inbox?.reviews.find((r) => r.id === request);
  if (failed || (inbox && !review))
    return (
      <div className="apg git-status" role="alert">
        Review unavailable. Check that the request is still listed.{" "}
        <button onClick={() => void refresh()}>Retry</button>
      </div>
    );
  if (!inbox || !review)
    return (
      <p className="git-status" role="status">
        Loading review…
      </p>
    );
  return (
    <ReviewList
      key={JSON.stringify([inbox.path, review.approved])}
      id={id}
      inbox={inbox}
      review={review}
    />
  );
}

function ReviewList({
  id,
  inbox,
  review,
}: {
  id: string;
  inbox: Inbox;
  review: Review;
}) {
  const panel = experimental_useAppPanel();
  const pluginId = experimental_usePluginId();
  const client = useRpc<typeof rpc>();
  const [shown, setShown] = useState<Set<number>>(() => new Set());
  const [wrap, setWrap] = useState(true);
  const [target, setTarget] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const { path, hooks } = inbox;
  const canPush = !review.approved && canIncludePush(review, hooks);
  const pushTo = canPush ? target.trim() : undefined;
  const total = review.findings.length;
  const all = shown.size === total;
  const anyShown = shown.size > 0;
  const toggleLabel = anyShown ? "Hide all" : "Show all";

  useEffect(() => {
    const hide = () => setShown(new Set());
    window.addEventListener("blur", hide);
    document.addEventListener("visibilitychange", hide);
    return () => {
      window.removeEventListener("blur", hide);
      document.removeEventListener("visibilitychange", hide);
    };
  }, []);

  async function decide() {
    // Capture this instance before the RPC. The user can switch tabs or
    // reopen the same request while the host is applying the decision.
    const current = panel.getTabs().tabs.find(({ detail }) => {
      if (
        detail.kind !== "plugin" ||
        detail.pluginId !== pluginId ||
        detail.tab.id !== reviewTab.id
      )
        return false;
      const parsed = reviewParams.safeParse(detail.params);
      return (
        parsed.success &&
        parsed.data.environmentId === id &&
        parsed.data.request === review.id
      );
    });
    setBusy(true);
    setError(false);
    try {
      await client.call("gitReview", {
        id,
        path,
        action: review.approved
          ? { kind: "reject", id: review.id }
          : {
              kind: "approve",
              id: review.id,
              ...(pushTo ? { pushTo } : {}),
            },
      });
    } catch {
      setError(true);
      setBusy(false);
      return;
    }
    setShown(new Set());
    const selected = panel.getTabs().selectedKey;
    if (current) panel.closeTab(current.key);
    if (!current || selected === current.key) panel.openTab({ tab: gitTab });
  }

  return (
    <div className="apg git-detail">
      <header>
        <div className="review-bar">
          <strong>
            {review.approved ? "Approved" : "Review"} {review.operation} ·{" "}
            {total} {total === 1 ? "finding" : "findings"}
          </strong>
          <button
            className={review.approved ? undefined : "git-allow"}
            disabled={busy}
            onClick={() => void decide()}
          >
            {review.approved ? "Revoke" : approvalLabel(review, pushTo)}
          </button>
        </div>
        <div className="revision">
          <code title={path}>{path}</code>
          <code>
            {review.revision.slice(0, 12)}
            {review.target && " → " + review.target}
          </code>
        </div>
        {canPush && (
          <label className="destination">
            Push destination
            <input
              disabled={busy}
              value={target}
              placeholder="origin/main (optional)"
              onChange={(event) => setTarget(event.target.value)}
            />
          </label>
        )}
        <div className="review-bar">
          <button
            className="visibility"
            aria-label={toggleLabel}
            aria-pressed={all ? true : anyShown ? "mixed" : false}
            onClick={() =>
              setShown(anyShown ? new Set() : new Set(review.findings.keys()))
            }
          >
            <Eye state={all ? "all" : anyShown ? "some" : "none"} />
            {toggleLabel}
            <span style={{ minWidth: String(total).length * 2 + 1 + "ch" }}>
              {shown.size}/{total}
            </span>
          </button>
          <label>
            <input
              type="checkbox"
              checked={wrap}
              onChange={(event) => setWrap(event.target.checked)}
            />{" "}
            Wrap lines
          </label>
        </div>
        {error && <p role="alert">{approvalError}</p>}
      </header>
      <ol aria-label="Findings">
        {review.findings.map((finding, index) => {
          const visible = shown.has(index);
          const label = (visible ? "Hide" : "Show") + " finding " + (index + 1);
          return (
            <li
              key={index}
              className="git-preview match"
              onDragStart={(event) => event.preventDefault()}
            >
              <div className="review-bar">
                <strong>
                  {index + 1}. {categoryLabel(finding.category)} · line{" "}
                  {finding.line}
                </strong>
                <button
                  title={label}
                  aria-label={label}
                  aria-pressed={visible}
                  onClick={() =>
                    setShown((old) => {
                      const next = new Set(old);
                      if (next.has(index)) next.delete(index);
                      else next.add(index);
                      return next;
                    })
                  }
                >
                  <Eye state={visible ? "all" : "none"} />
                </button>
              </div>
              <div className="snippet-box">
                {visible ? (
                  <GitListing
                    id={id}
                    path={path}
                    request={review.id}
                    number={index + 1}
                    finding={finding}
                    wrap={wrap}
                  />
                ) : (
                  <div className="snippet-mask" aria-hidden="true">
                    <code>blob {finding.blob.slice(0, 10)}</code>
                    <div className="listing">
                      <i />
                      <i />
                      <i />
                      <i />
                      <i />
                    </div>
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function Eye({ state }: { state: "none" | "some" | "all" }) {
  return (
    <svg
      aria-hidden="true"
      width="17"
      height="17"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M2 12Q12 -3 22 12Q12 27 2 12Z" />
      {state === "some" ? (
        <path d="M8.5 12h7" strokeWidth="2.6" />
      ) : (
        <circle cx="12" cy="12" r="3" />
      )}
      {state === "none" && <path d="M3 3l18 18" />}
    </svg>
  );
}

function GitListing({
  id,
  path,
  request,
  number,
  finding,
  wrap,
}: {
  id: string;
  path: string;
  request: string;
  number: number;
  finding: Review["findings"][number];
  wrap: boolean;
}) {
  const client = useRpc<typeof rpc>();
  const [data, setData] = useState<Snippet | null>();
  const { line, start, end } = finding;
  const box = useRef<HTMLDivElement>(null);
  const highlight = useRef<HTMLElement>(null);

  // Scroll inside the code cell only. Never move the surrounding review.
  React.useLayoutEffect(() => {
    const cell = box.current;
    const mark = highlight.current;
    if (!cell || !mark) return;
    cell.scrollTop = mark.offsetTop - cell.clientHeight / 2;
    cell.scrollLeft = wrap ? 0 : mark.offsetLeft - cell.clientWidth / 3;
  }, [data, wrap]);

  useEffect(() => {
    let active = true;
    function load() {
      void readSnippet((publicKey) => {
        if (!active) throw new Error();
        return client.call("gitSnippet", {
          id,
          path,
          request,
          number,
          publicKey,
        });
      })
        .then((result) => {
          if (
            result.line !== line ||
            new TextEncoder().encode(result.value).length !== end - start
          )
            throw new Error();
          if (active) setData(result);
        })
        .catch(() => {
          if (active) setData(null);
        });
    }
    // A large review should not start a host process for every offscreen row.
    let observer: IntersectionObserver | undefined;
    if (typeof IntersectionObserver !== "undefined" && box.current) {
      observer = new IntersectionObserver((entries) => {
        if (active && entries.some((e) => e.isIntersecting)) {
          observer?.disconnect();
          load();
        }
      });
      observer.observe(box.current);
    } else load();
    return () => {
      active = false;
      observer?.disconnect();
    };
  }, [client, id, path, request, number, line, start, end]);

  if (data === undefined)
    return (
      <div ref={box} role="status">
        Loading snippet…
      </div>
    );
  if (!data)
    return (
      <small role="alert">
        Snippet unavailable. Refresh Git or check the host CLI.
      </small>
    );
  const before = data.before.split("\n");
  const after = data.after.split("\n");
  const matched = data.value.split("\n");
  const prefix = before.pop(),
    suffix = after.shift();
  return (
    <>
      <code className="git-path" title={data.path}>
        {data.path}
      </code>
      <div ref={box} className={wrap ? "listing" : "listing nowrap"}>
        {before.map((s, i) => (
          <div key={i}>
            <span>{line - before.length + i}</span>
            <code>{s}</code>
          </div>
        ))}
        {matched.map((s, i) => (
          <div className="hit" key={i}>
            <span>{line + i}</span>
            <code>
              {i === 0 && prefix}
              <mark ref={i === 0 ? highlight : undefined}>{s}</mark>
              {i === matched.length - 1 && suffix}
            </code>
          </div>
        ))}
        {after.map((s, i) => (
          <div key={i}>
            <span>{line + matched.length + i}</span>
            <code>{s}</code>
          </div>
        ))}
      </div>
    </>
  );
}
