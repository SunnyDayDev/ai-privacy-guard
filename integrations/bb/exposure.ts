// Shared by the server and the review panel. Keep raw text out of reports.
import { z } from "zod";

export const locationSchema = z
  .object({
    eventId: z.string().min(1).max(256),
    source: z.enum([
      "Message",
      "Tool input",
      "Tool output",
      "Assistant",
      "Diff",
      "Error",
      "Event",
    ]),
    line: z.number().int().positive(),
    start: z.number().int().nonnegative(),
    end: z.number().int().positive(),
    size: z.number().int().positive(),
  })
  .strict();
export type Location = z.infer<typeof locationSchema>;
type Source = Location["source"];
type Event = { id: string; type: string; data: unknown };
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function sourceFor(key: string, fallback: Source): Source {
  if (/^(command|arguments|tool_input|args)$/i.test(key)) return "Tool input";
  if (
    /^(tool_response|result|output|stdout|stderr|aggregatedOutput)$/i.test(key)
  )
    return "Tool output";
  if (/^(patch|diff|turn\/diff\/updated)$/i.test(key)) return "Diff";
  if (/^(error|provider\/error|system\/error)$/i.test(key)) return "Error";
  if (/^(userMessage|client\/turn\/start)$/i.test(key)) return "Message";
  if (/^(agentMessage|assistantMessage)$/i.test(key)) return "Assistant";
  return fallback;
}

export function eventView(event: Event) {
  const fields: string[] = [];
  const messages: { start: number; end: number; text: string }[] = [];
  const lines: { start: number; end: number; line: number; source: Source }[] =
    [];
  let offset = 0;
  function add(text: string, source: Source) {
    if (offset + text.length > 524288) throw new Error("Limit");
    fields.push(text);
    const start = offset;
    let line = 1;
    for (const part of text.split("\n")) {
      const end = offset + encoder.encode(part).length;
      if (end > 524288) throw new Error("Limit");
      lines.push({ start: offset, end, line: line++, source });
      offset = end + 1;
    }
    if (source === "Message") messages.push({ start, end: offset - 1, text });
  }
  function visit(value: unknown, source: Source) {
    if (typeof value === "string") add(value, source);
    else if (Array.isArray(value))
      for (const item of value) visit(item, source);
    else if (value && typeof value === "object") {
      if ("type" in value && typeof value.type === "string")
        source = sourceFor(value.type, source);
      for (const [key, child] of Object.entries(value)) {
        if (
          /^(id|threadId|turnId|requestId|itemId|base64|imageData)$/i.test(key)
        )
          continue;
        if (
          /(password|token|key|secret)$/i.test(key) &&
          typeof child === "string"
        )
          add(key + "=" + child, source);
        else visit(child, sourceFor(key, source));
      }
    }
  }
  visit(event.data, sourceFor(event.type, "Event"));
  return {
    eventId: event.id,
    text: fields.join("\n"),
    messages,
    lines,
    size: offset - 1,
  };
}

export function locate(
  view: ReturnType<typeof eventView>,
  hit: { start: number; end: number },
): Location {
  const { start, end } = hit;
  const { eventId, lines, size } = view;
  let lo = 0,
    hi = lines.length;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >>> 1;
    if (lines[mid].start <= start) lo = mid;
    else hi = mid;
  }
  const { source, line } = lines[lo];
  return { eventId, source, line, start, end, size };
}

// Re-read through the viewer's own BB session. Never send values via plugin RPC.
export function matchInEvent(event: Event, location: Location) {
  const view = eventView(event);
  const { start, end } = location;
  if (
    event.id !== location.eventId ||
    view.size !== location.size ||
    start >= end
  )
    return;
  const row = view.lines.find((l) => l.start <= start && l.end >= end);
  if (!row || row.source !== location.source || row.line !== location.line)
    return;
  const bytes = encoder.encode(view.text);
  const prefix = decoder.decode(bytes.subarray(row.start, start)).slice(-128);
  const field = prefix.match(
    /(?:^|[^\p{L}\p{N}_.-])([\p{L}_][\p{L}\p{N}_.-]{0,62})["']?\s*(?:[:=]| is )\s*["']?$/u,
  )?.[1];
  const name =
    field &&
    /(?:password|passwd|passphrase|pwd|token|key|secret|sig|signature|authorization|пароль|токен)$/iu.test(
      field,
    )
      ? field
      : undefined;
  return { name, value: decoder.decode(bytes.subarray(start, end)) };
}

// Stable across rescans and independent of list order.
export function issueKey(issue: {
  seq: number;
  kind: string;
  location?: Location;
}) {
  const l = issue.location;
  return JSON.stringify([issue.seq, issue.kind, l?.eventId, l?.start, l?.end]);
}
