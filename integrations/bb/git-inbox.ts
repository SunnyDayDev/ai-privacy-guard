import { useCallback, useEffect, useRef, useState } from "react";
import { useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import type { GitReviews, Inbox, rpc } from "./contract.ts";

export function useInbox(
  id: string | undefined,
  details: boolean,
  active = true,
) {
  const client = useRpc<typeof rpc>();
  const [data, set] = useState<{ id: string; inbox: Inbox }>();
  const [failed, fail] = useState(false);
  const seq = useRef(0);
  const refresh = useCallback(async () => {
    if (!active || !id) return;
    const generation = ++seq.current;
    try {
      const inbox = await client.call("gitInbox", { id, details });
      if (generation !== seq.current) return;
      set({ id, inbox });
      fail(false);
    } catch {
      if (generation === seq.current) fail(true);
    }
  }, [client, id, details, active]);
  useRealtime("git-reviews", refresh);
  useEffect(() => {
    if (!active || !id) return;
    void refresh();
    const update = () => {
      if (!document.hidden) void refresh();
    };
    const timer = window.setInterval(update, 15000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", update);
    return () => {
      ++seq.current;
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", update);
    };
  }, [id, refresh, active]);
  const replace = (reviews: GitReviews) => {
    ++seq.current;
    set((old) =>
      old && old.id === id ? { ...old, inbox: { ...old.inbox, reviews } } : old,
    );
  };
  return {
    inbox: data && data.id === id ? data.inbox : undefined,
    failed,
    refresh,
    replace,
  };
}

export function canIncludePush(
  review: GitReviews[number],
  hooks: Inbox["hooks"],
) {
  return (
    review.operation === "commit" &&
    hooks?.["post-commit"] === "installed" &&
    hooks["pre-push"] === "installed"
  );
}

export function approvalLabel(review: GitReviews[number], pushTo?: string) {
  return pushTo ? "Allow commit and push" : "Allow " + review.operation;
}

export const approvalError =
  "Could not apply this decision. Refresh Git, check the branch and destination, then retry.";
