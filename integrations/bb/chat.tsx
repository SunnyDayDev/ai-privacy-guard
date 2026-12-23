import React, {
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  experimental_NewThreadComposer as NewThreadComposer,
  experimental_useAppPanel,
  ThreadChat,
  useBbContext,
  useComposer,
  useSdk,
} from "@get-bb/plugin-sdk/app";
import { z } from "zod";
import { type FindingMention, threadIdPattern } from "./exposure.ts";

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

export const sideChat = {
  id: "explain",
  context: { kind: "thread" },
  availability: "action",
} as const;

const chatParams = z
  .object({ threadId: z.string().regex(threadIdPattern) })
  .strict();

export function ExplanationChat({ params }: { params: unknown }) {
  const parsed = chatParams.safeParse(params);
  if (!parsed.success) return <p role="alert">Side chat unavailable.</p>;
  return (
    <ThreadChat
      threadId={parsed.data.threadId}
      variant="compact"
      layout="contained"
      className="h-full"
    />
  );
}

export function ExplanationDraft({
  threadId,
  environment,
  reference,
  back,
}: {
  threadId: string;
  environment: { id: string } | null;
  reference: FindingMention;
  back: () => void;
}) {
  const panel = experimental_useAppPanel();
  const sdk = useSdk();
  const { projectId } = useBbContext();
  const [created, setCreated] = useState<string>();
  function open(id: string) {
    if (
      panel.openTab({
        tab: sideChat,
        title: "Privacy · Side Chat",
        params: { threadId: id },
      })
    )
      back();
    else setCreated(id);
  }
  return (
    <>
      <div className="apg">
        <button onClick={back}>← Review</button>
        <h3>Explain in Side Chat</h3>
        <p>
          Starts a separate chat without the original conversation. Only the
          finding location is shared.
        </p>
      </div>
      {created ? (
        <ExplanationChat params={{ threadId: created }} />
      ) : (
        <NewThreadComposer
          defaultProjectId={projectId ?? undefined}
          defaultEnvironment={
            environment
              ? { type: "reuse", environmentId: environment.id }
              : undefined
          }
          layout="document"
          draftKey={JSON.stringify(["privacy-explain", reference.id])}
          initialPrompt={[
            "Explain ",
            reference,
            ". Why might this be sensitive? How can I check for a false positive, and what should I do if it was exposed? Use the location metadata only. Do not retrieve the value.",
          ]}
          focusRequest={1}
          onSubmit={async (request) => {
            // A fork would carry the potentially exposed history into the new chat.
            const chat = await sdk.threads
              .spawn({
                ...request,
                visibility: "hidden",
                lifecycleOwnerThreadId: threadId,
              })
              .catch(() => {
                throw new Error(
                  "Could not start the side chat. Check the draft and project settings.",
                );
              });
            open(chat.id);
          }}
        />
      )}
    </>
  );
}
