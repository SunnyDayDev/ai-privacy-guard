import React, { useRef, useEffect } from "react";
import type { useSdk } from "@get-bb/plugin-sdk/app";
import { matchInEvent, type Location } from "./exposure.ts";

export function useRevealTimeout(id: string, hide: (id: string) => void) {
  useEffect(() => {
    const clear = () => hide(id);
    const timer = setTimeout(clear, 10000);
    window.addEventListener("blur", clear);
    document.addEventListener("visibilitychange", clear);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("blur", clear);
      document.removeEventListener("visibilitychange", clear);
    };
  }, [id, hide]);
}

export async function readMatch(
  sdk: ReturnType<typeof useSdk>,
  threadId: string,
  seq: number,
  location: Location,
) {
  const [row] = await sdk.threads.events.list({
    threadId,
    afterSeq: seq - 1,
    limit: 1,
  });
  if (row?.threadId !== threadId || row.seq !== seq)
    throw new Error("Event unavailable");
  return matchInEvent(row, location) ?? null;
}

export function Eye({
  state,
  size = 17,
}: {
  state: "none" | "some" | "all";
  size?: number;
}) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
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

export function SnippetMask({ label }: { label: string }) {
  return (
    <div className="snippet-mask" aria-hidden="true">
      <code>{label}</code>
      <div className="listing">
        <i />
        <i />
        <i />
        <i />
        <i />
      </div>
    </div>
  );
}

export function Listing({
  line,
  before: beforeText,
  value,
  after: afterText,
  wrap = true,
}: {
  line: number;
  before: string;
  value: string;
  after: string;
  wrap?: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const highlight = useRef<HTMLElement>(null);

  // Scroll inside the code cell only. Never move the surrounding review.
  React.useLayoutEffect(() => {
    const cell = box.current;
    const mark = highlight.current;
    if (!cell || !mark) return;
    cell.scrollTop = mark.offsetTop - cell.clientHeight / 2;
    cell.scrollLeft = wrap ? 0 : mark.offsetLeft - cell.clientWidth / 3;
  }, [beforeText, value, afterText, wrap]);

  const before = beforeText.split("\n");
  const after = afterText.split("\n");
  const matched = value.split("\n");
  const prefix = before.pop(),
    suffix = after.shift();
  return (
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
  );
}
