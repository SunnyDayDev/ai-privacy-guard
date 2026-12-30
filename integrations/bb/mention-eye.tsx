import { useEffect, useCallback, useState } from "react";
import { createPortal } from "react-dom";
import {
  experimental_describePromptMention as describePromptMention,
  experimental_PromptMentionIcon as PromptMentionIcon,
  experimental_promptMentionClipboardAttributes as promptMentionClipboardAttributes,
  experimental_usePluginId,
  experimental_useTabVisible,
  experimental_readPromptMentionClipboard,
  useRpc,
  useSdk,
} from "@get-bb/plugin-sdk/app";
import {
  findingMention,
  matchesFindingReference,
  parseFindingReference,
  findingProvider,
  type FindingMention,
} from "./exposure.ts";
import { Eye, readMatch, useRevealTimeout } from "./snippet.tsx";
import type { rpc } from "./contract.ts";

type Review = { threadId: string; findingId: string };
type Target = { reference: FindingMention; review?: Review };

function InlineValue({
  reference,
  review,
  hide,
}: Target & { hide: () => void }) {
  const client = useRpc<typeof rpc>();
  const sdk = useSdk();
  const [value, setValue] = useState<string | null>();
  useRevealTimeout(reference.id, hide);
  useEffect(() => {
    let active = true;
    async function load() {
      const source = parseFindingReference(reference.id)?.thread;
      if (!source) throw new Error("Invalid finding");
      // A reply must still belong to its review. Native mentions resolve
      // against their source thread, including historical occurrences.
      const result = review
        ? await client.call("reviewFinding", {
            id: review.threadId,
            findingId: review.findingId,
          })
        : {
            source,
            issue: await client.call("mentionFinding", {
              reference: reference.id,
            }),
          };
      if (!active) return;
      if (
        !result?.issue?.location ||
        !matchesFindingReference(result.source, result.issue, reference.id)
      )
        throw new Error("Review unavailable");
      if (result.issue.vault) {
        setValue(
          result.issue.vault === "sealed" && result.issue.uuid
            ? "Reader · match:" + result.issue.uuid
            : null,
        );
        return;
      }
      const match = await readMatch(
        sdk,
        result.source,
        result.issue.seq,
        result.issue.location,
      );
      if (active) setValue(match?.value ?? null);
    }
    void load().catch(() => {
      if (active) setValue(null);
    });
    return () => {
      active = false;
    };
  }, [client, sdk, reference, review?.threadId, review?.findingId]);
  if (value === undefined) return <small role="status">Loading…</small>;
  if (value === null) return <small role="alert">Finding unavailable.</small>;
  return (
    <code style={{ overflowX: "auto", whiteSpace: "pre", textAlign: "left" }}>
      {value}
    </code>
  );
}

export function InlineFinding({ threadId, findingId }: Review) {
  const client = useRpc<typeof rpc>();
  const [reference, setReference] = useState<FindingMention | null>();
  // Resolve only the mention here. InlineValue rechecks the review on click
  // before reading the event, even when the reply has been open for a while.
  useEffect(() => {
    let active = true;
    void client
      .call("reviewFinding", { id: threadId, findingId })
      .then((result) => {
        if (active)
          setReference(
            result
              ? (findingMention(result.source, result.issue) ?? null)
              : null,
          );
      })
      .catch(() => {
        if (active) setReference(null);
      });
    return () => {
      active = false;
    };
  }, [client, threadId, findingId]);

  if (reference === undefined) return null;
  if (!reference) return <small>Finding unavailable</small>;

  return (
    <ReplyMention reference={reference} review={{ threadId, findingId }} />
  );
}

function eyeRoot(host: HTMLSpanElement) {
  // Give long values the remaining width without squeezing the label.
  host.style.flex = "1 0 0px";
  host.style.minWidth = "18px";
  return host.shadowRoot ?? host.attachShadow({ mode: "open" });
}

function ReplyMention({ reference, review }: Target) {
  const pluginId = experimental_usePluginId();
  const mention = { kind: "plugin" as const, pluginId, ...reference };
  const { className, title } = describePromptMention(mention);
  const [root, setRoot] = useState<ShadowRoot>();
  const attach = useCallback((host: HTMLSpanElement | null) => {
    if (host) setRoot(eyeRoot(host));
  }, []);
  return (
    <span
      {...promptMentionClipboardAttributes(mention, "@" + reference.label)}
      data-prompt-mention="true"
      data-apg-reveal=""
      title={title}
      className={
        className +
        " bg-surface-raised/50 font-normal no-underline cursor-pointer"
      }
    >
      <PromptMentionIcon
        mention={mention}
        className="size-3.5 shrink-0 self-center text-muted-foreground"
      />
      <span
        className="truncate"
        role="link"
        tabIndex={0}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            event.currentTarget.click();
          }
        }}
      >
        {reference.label}
      </span>
      <span data-apg-eye="" contentEditable={false} ref={attach} />
      {root &&
        createPortal(
          <MentionButton reference={reference} review={review} />,
          root,
        )}
    </span>
  );
}

function MentionButton({ reference, review }: Target) {
  const [shown, setShown] = useState(false);
  const visible = experimental_useTabVisible();
  const hide = useCallback(() => setShown(false), []);
  useEffect(() => {
    if (!visible) hide();
  }, [visible, hide]);

  const label = shown
    ? "Hide " + reference.label
    : "Reveal " + reference.label + " for 10s";
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-expanded={shown}
      onDragStart={(event) => event.preventDefault()}
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => {
        event.stopPropagation();
        setShown(!shown);
      }}
      style={{
        display: "inline-flex",
        alignItems: "center",
        verticalAlign: "middle",
        gap: 4,
        padding: "1px 2px",
        border: 0,
        background: "transparent",
        color: "inherit",
        cursor: "pointer",
        font: "inherit",
        userSelect: "none",
        maxWidth: "100%",
        overflowWrap: "anywhere",
        whiteSpace: "pre-wrap",
      }}
    >
      <span style={{ display: "inline-flex", flexShrink: 0 }}>
        <Eye state={shown ? "all" : "none"} size={14} />
      </span>
      {shown && (
        <InlineValue reference={reference} review={review} hide={hide} />
      )}
    </button>
  );
}

const selector = '[data-prompt-mention="true"]:not([data-apg-reveal])';
type Entry = { root: ShadowRoot; reference: FindingMention };

// BB owns the composer and sent-message DOM. Keep both the control and
// temporary text out of the editor's textContent and copied mention HTML.
export function NativeFindingEyes() {
  const pluginId = experimental_usePluginId();
  const [eyes, setEyes] = useState<Entry[]>([]);
  useEffect(() => {
    const mounted = new Map<Element, Entry>();
    function attach(pill: Element) {
      if (!pill.isConnected || mounted.has(pill)) return;
      const mention = experimental_readPromptMentionClipboard(pill)?.mention;
      if (
        mention?.kind !== "plugin" ||
        mention.pluginId !== pluginId ||
        mention.provider !== findingProvider
      )
        return;
      const finding = parseFindingReference(mention.id);
      if (!finding?.hasLocation || mention.label !== finding.label) return;
      const host = document.createElement("span");
      host.dataset.apgEye = "";
      host.contentEditable = "false";
      const root = eyeRoot(host);
      pill.appendChild(host);
      mounted.set(pill, {
        root,
        reference: { ...mention, id: finding.reference },
      });
    }
    function scan(node: Element) {
      if (node.matches(selector)) attach(node);
      node.querySelectorAll(selector).forEach(attach);
    }
    scan(document.body);
    setEyes([...mounted.values()]);
    const observer = new MutationObserver((records) => {
      const updated = new Set<Element>();
      const added: Element[] = [];
      let removed = false;
      for (const record of records) {
        if (record.type === "attributes" && record.target instanceof Element)
          updated.add(record.target);
        if (record.removedNodes.length) removed = true;
        for (const node of record.addedNodes)
          if (node instanceof Element) added.push(node);
      }
      let changed = false;
      if (removed || updated.size) {
        // Never fight an editor that removes the extra node. Wait for a
        // new mention or resource change before attaching again.
        for (const [pill, { root }] of mounted) {
          if (
            !pill.isConnected ||
            root.host.parentElement !== pill ||
            updated.has(pill)
          ) {
            root.host.remove();
            mounted.delete(pill);
            changed = true;
          }
        }
      }
      const before = mounted.size;
      for (const node of updated) if (node.matches(selector)) attach(node);
      for (const node of added) scan(node);
      if (changed || mounted.size !== before) setEyes([...mounted.values()]);
    });
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributeFilter: ["data-prompt-mention-resource", "data-prompt-mention"],
    });
    return () => {
      observer.disconnect();
      for (const { root } of mounted.values()) root.host.remove();
    };
  }, [pluginId]);
  return (
    <>
      {eyes.map(({ root, reference }) =>
        createPortal(<MentionButton reference={reference} />, root),
      )}
    </>
  );
}
