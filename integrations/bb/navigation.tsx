import { useEffect } from "react";
import {
  experimental_readPromptMentionClipboard,
  experimental_useAppPanel,
  experimental_usePluginId,
  useBbContext,
  useBbNavigate,
} from "@get-bb/plugin-sdk/app";
import { findingProvider, parseFindingReference } from "./exposure.ts";
import { listDestination } from "./explain.ts";

export const tab = {
  id: "privacy",
  context: { kind: "thread" },
  availability: "fixed",
  experimental_target: {
    validate(value: unknown): value is string {
      return (
        value === "requests" ||
        value === "active" ||
        value === "suppressed" ||
        !!parseFindingReference(value)
      );
    },
  },
} as const;

// A mention can be clicked in another thread or in a Side Chat. Wait for
// the source thread's own panel controller before delivering its target.
const panels = new Map<string, ReturnType<typeof experimental_useAppPanel>>();
let pending: { threadId: string; target: string; until: number } | undefined;
export function usePrivacyPanel(threadId: string) {
  const panel = experimental_useAppPanel();
  useEffect(() => {
    panels.set(threadId, panel);
    if (pending?.threadId === threadId) {
      const { target, until } = pending;
      pending = undefined;
      if (Date.now() < until) panel.openTab({ tab, target });
    }
    return () => {
      panels.delete(threadId);
    };
  }, [threadId, panel]);
  return panel;
}

export function FindingLinks() {
  const pluginId = experimental_usePluginId();
  const panel = experimental_useAppPanel();
  const navigate = useBbNavigate();
  const current = useBbContext().threadId;
  useEffect(() => {
    function click(event: MouseEvent) {
      if (
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.shiftKey
      )
        return;
      if (!(event.target instanceof Element)) return;
      const pill = event.target.closest('[data-prompt-mention="true"]');
      // Clicks from a native eye are retargeted to its shadow host.
      if (!pill || event.target.closest("[data-apg-eye]")) return;
      const mention = experimental_readPromptMentionClipboard(pill)?.mention;
      if (
        mention?.kind !== "plugin" ||
        mention.pluginId !== pluginId ||
        mention.provider !== findingProvider
      )
        return;
      const list = listDestination(mention.id);
      const finding = parseFindingReference(mention.id);
      const target = list?.target ?? finding?.reference;
      const threadId = list?.threadId ?? finding?.thread;
      if (!threadId || !target) return;
      event.preventDefault();
      event.stopPropagation();
      pending = undefined;
      const source =
        panels.get(threadId) ?? (threadId === current ? panel : undefined);
      if (source?.openTab({ tab, target })) return;
      pending = { threadId, target, until: Date.now() + 10000 };
      navigate.toThread(threadId);
    }
    document.addEventListener("click", click, true);
    return () => document.removeEventListener("click", click, true);
  }, [current, pluginId, panel, navigate]);
  useEffect(
    () => () => {
      pending = undefined;
    },
    [],
  );
  return null;
}

export function highlightFinding(node: HTMLButtonElement) {
  const reduced = window.matchMedia?.(
    "(prefers-reduced-motion: reduce)",
  ).matches;
  node.scrollIntoView({
    block: "center",
    behavior: reduced ? "instant" : "smooth",
  });
  const glow = { backgroundColor: "#d68a2744", boxShadow: "0 0 0 2px #d68a27" };
  node.animate(
    reduced
      ? [glow, glow]
      : [
          glow,
          glow,
          { backgroundColor: "#d68a2710", boxShadow: "0 0 0 2px transparent" },
        ],
    { duration: 1400, easing: "ease-out" },
  );
}
