import React, { useLayoutEffect, useRef, useSyncExternalStore } from "react";
import {
  experimental_useAppPanel,
  experimental_showErrorToast,
  useRpc,
  useComposer,
  useSdk,
} from "@get-bb/plugin-sdk/app";

import type { Issue, rpc } from "./contract.ts";
import { reviewMessage, reviewMention } from "./explain.ts";
import {
  findingMention,
  issueKey,
  privacyPlugin,
  type FindingMention,
} from "./exposure.ts";

// A gesture spans independent composer slots. Never read an external payload
// or keep a revealed selection alive when the panel hides it.
type Drag = { mention: FindingMention; source: WeakRef<Element> };
let dragging: Drag | null = null;
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
function setDrag(next: Drag | null) {
  dragging?.source.deref()?.removeEventListener("dragend", endDrag);
  dragging = next;
  dragging?.source.deref()?.addEventListener("dragend", endDrag);
  for (const listener of listeners) listener();
}

// A live update can remove the source before the browser delivers dragend.
export function trackFinding(node: HTMLElement | null) {
  if (!node) return;
  return () => {
    const source = dragging?.source.deref();
    if (source && node.contains(source)) endDrag();
  };
}

export function startDrag(event: React.DragEvent, reference?: FindingMention) {
  const button = event.currentTarget.querySelector(".issue");
  if (!reference || !button || !(event.target instanceof Element)) {
    event.preventDefault();
    return;
  }
  // The browser may already have populated text/html from a selection.
  const transfer = event.dataTransfer;
  transfer.clearData();
  transfer.effectAllowed = "copy";
  transfer.setData("text/plain", reference.label);
  transfer.setDragImage(button, 8, 8);
  setDrag({ mention: reference, source: new WeakRef(event.target) });
}

function endDrag() {
  setDrag(null);
}

export function FindingDropTarget() {
  const composer = useComposer();
  const reference = useSyncExternalStore(subscribe, () => dragging);
  const marker = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = marker.current;
    if (!node || !reference) return;
    // Match BB's thread drop area. A custom composer may only expose the banner.
    const shell = node.closest<HTMLElement>("[data-promptbox-shell]") ?? node;
    function over(event: DragEvent) {
      event.preventDefault();
      event.stopPropagation();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
      shell.classList.add("apg-over");
    }
    function leave(event: DragEvent) {
      if (
        event.relatedTarget instanceof Node &&
        shell.contains(event.relatedTarget)
      )
        return;
      shell.classList.remove("apg-over");
    }
    function drop(event: DragEvent) {
      event.preventDefault();
      event.stopPropagation();
      if (!dragging) return;
      const { mention } = dragging;
      endDrag();
      composer.insert(composer.isEmpty ? [mention, " "] : [" ", mention, " "]);
      composer.focus();
    }
    shell.addEventListener("dragover", over, true);
    shell.addEventListener("dragleave", leave, true);
    shell.addEventListener("drop", drop, true);
    return () => {
      shell.removeEventListener("dragover", over, true);
      shell.removeEventListener("dragleave", leave, true);
      shell.removeEventListener("drop", drop, true);
      shell.classList.remove("apg-over");
    };
  }, [composer, reference]);
  return reference ? (
    <div ref={marker} className="apg-drop">
      Mention finding
    </div>
  ) : null;
}

export function useExplain(source: string, setNotice: (s: string) => void) {
  const panel = experimental_useAppPanel();
  const client = useRpc<typeof rpc>();
  const sdk = useSdk();
  const busy = useRef(false);
  return async (suppressed: boolean, issue?: Issue) => {
    if (busy.current) return;
    busy.current = true;
    setNotice("");
    try {
      const ref = issue ? findingMention(source, issue) : null;
      if (issue && !ref) throw new Error();
      const { threadId, token } = await client.call("startReview", {
        id: source,
        key: issue ? issueKey(issue) : null,
        suppressed,
      });
      const mention = reviewMention(ref ?? { source, suppressed }, token);
      // panel.openTab is limited to this plugin's own tabs. Append BB's
      // Side chat using the revision-checked thread tab API, then select it.
      const tab = {
        kind: "plugin-panel" as const,
        id: crypto.randomUUID(),
        pluginId: "side-chat",
        actionId: "side-chat",
        title: "Side chat",
        paramsJson: JSON.stringify({
          threadId,
          sourceThreadId: source,
          sourceMessageText: "",
          sourceSeqEnd: null,
        }),
      };
      const { revision, tabs } = await sdk.threads.tabs.get({
        threadId: source,
      });
      await sdk.threads.tabs.update({
        threadId: source,
        expectedRevision: revision,
        tabs: [...tabs, tab],
      });
      let selected = false;
      for (let attempt = 0; attempt < 100; attempt++) {
        const match = panel
          .getTabs()
          .tabs.find(
            ({ detail }) =>
              detail.kind === "plugin" &&
              detail.pluginId === "side-chat" &&
              detail.params &&
              typeof detail.params === "object" &&
              "threadId" in detail.params &&
              detail.params.threadId === threadId,
          );
        if (match) {
          selected = panel.selectTab(match.key);
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      if (!selected) {
        setNotice("Could not select Side chat. No explanation was sent.");
        return;
      }
      try {
        // BB queues sends made while the fork is still provisioning.
        // Wait for this fork only. Never steer a turn started by the user.
        const deadline = Date.now() + 60_000;
        for (let delay = 100; ; delay = Math.min(delay * 2, 1000)) {
          const fork = await sdk.threads.get({ threadId });
          if (fork.id !== threadId) throw new Error();
          if (fork.status === "idle") break;
          if (
            (fork.status !== "starting" && fork.status !== "pending") ||
            Date.now() >= deadline
          )
            throw new Error();
          await new Promise((resolve) => setTimeout(resolve, delay));
        }
        const response = await sdk.threads.send({
          threadId,
          mode: "start",
          originPluginId: privacyPlugin,
          input: [reviewMessage(mention)],
        });
        if (response.delivery === "queued") {
          setNotice(
            "Explanation queued. Check Side chat before starting another review.",
          );
        }
      } catch {
        experimental_showErrorToast({
          fallbackMessage: "Could not start the explanation",
          error: new Error("Check Side chat before trying again in Privacy."),
        });
      }
    } catch {
      setNotice(
        "Could not open Side chat. Check that the conversation can be forked and try again.",
      );
    } finally {
      busy.current = false;
    }
  };
}
