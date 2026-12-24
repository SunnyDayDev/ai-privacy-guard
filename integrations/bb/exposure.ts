// Shared by the server and the review panel. Keep raw text out of reports.
import type { Counts, Issue, Report } from "./contract.ts";
import { z } from "zod";

export const kinds = z.enum([
  "credential",
  "authorization",
  "private_key",
  "provider_token",
  "url_credentials",
  "token",
  "model_secret",
  "license_key",
  "signed_url",
  "password",
  "otp",
]);

const preset = z.enum([
  "uuid",
  "git_hash",
  "git_short_hash",
  "git_ref",
  "checksum",
  "env_ref_extended",
  "ci_ref",
  "template_ref",
  "placeholder",
  "docker_digest",
  "ulid",
  "env_ref",
  "redacted",
  "simple_file_path",
  "full_file_path",
  "unix_permissions",
  "invisible_chars",
  "file_path", // Reports created before the path presets were split.
]);
export const presetLabels = z
  .array(preset)
  .min(1)
  .max(preset.options.length)
  .refine((names) => new Set(names).size === names.length);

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

export const findingProvider = "finding";
export const threadIdPattern = /^[a-zA-Z0-9_-]{1,128}$/;

export function categoryLabel(kind: string) {
  if (kind === "otp") return "OTP Code";
  return kind.replaceAll("_", " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

export function findingThread(id: unknown) {
  if (typeof id !== "string" || id.length > 200) return;
  const [thread, seq, kind, start, ...rest] = id.split(":");
  if (
    rest.length ||
    !threadIdPattern.test(thread) ||
    !kinds.safeParse(kind).success ||
    !/^[0-9]{1,16}$/.test(seq) ||
    !Number.isSafeInteger(Number(seq)) ||
    !/^(?:-|[0-9]{1,6})$/.test(start)
  )
    return;
  return thread;
}

// A short label alone (for example a number after a token name) is not
// evidence of a plugin mention. Derive eligible labels from BB resources.
export function collectReference(labels: Set<string>, value: unknown) {
  if (
    !value ||
    typeof value !== "object" ||
    !("pluginId" in value) ||
    value.pluginId !== "ai-privacy-guard" ||
    !("kind" in value) ||
    value.kind !== "plugin" ||
    !("itemId" in value) ||
    typeof value.itemId !== "string" ||
    !value.itemId.startsWith(findingProvider + ":")
  )
    return;
  const id = value.itemId.slice(findingProvider.length + 1);
  if (!findingThread(id)) return;
  const [, seq, kind] = id.split(":");
  labels.add(`${categoryLabel(kind)} #${seq}`);
}

// Build the pill from report metadata only, even when Details is visible.
export function findingMention(
  threadId: string,
  { kind, seq, location }: Issue,
) {
  if (
    !threadIdPattern.test(threadId) ||
    !kinds.safeParse(kind).success ||
    !Number.isSafeInteger(seq) ||
    seq < 0
  )
    return;
  if (location && !locationSchema.safeParse(location).success) return;
  return {
    provider: findingProvider,
    id: `${threadId}:${seq}:${kind}:${location?.start ?? "-"}`,
    label: `${categoryLabel(kind)} #${seq}`,
  };
}
export type FindingMention = NonNullable<ReturnType<typeof findingMention>>;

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
  const references = new Set<string>();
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
      if (source === "Message") collectReference(references, value);
      for (const [key, child] of Object.entries(value)) {
        if (
          /^(id|threadId|turnId|requestId|itemId|base64|imageData)$/i.test(key)
        )
          continue;
        // Preserve byte positions for existing dismissals and event links.
        if (
          value === event.data &&
          key === "providerThreadId" &&
          typeof child === "string" &&
          /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(child)
        ) {
          add(" ".repeat(child.length), source);
          continue;
        }
        if (
          /(password|token|key|secret)$/i.test(key) &&
          typeof child === "string"
        )
          add(key + "=" + child, source);
        else visit(child, sourceFor(key, source));
      }
    }
  }
  if (event.type === "client/turn/requested") {
    // Inspect only the attributed input, never a duplicate request envelope.
    const d = event.data;
    if (
      d &&
      typeof d === "object" &&
      "originPluginId" in d &&
      typeof d.originPluginId === "string" &&
      d.originPluginId &&
      "input" in d &&
      Array.isArray(d.input)
    ) {
      for (const block of d.input) {
        if (block?.type === "text" && typeof block.text === "string") {
          for (const mention of block.mentions ?? [])
            collectReference(references, mention.resource);
          add(block.text, "Message");
        }
      }
    }
  } else visit(event.data, sourceFor(event.type, "Event"));
  return {
    eventId: event.id,
    text: fields.join("\n"),
    messages,
    references,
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
  const { lines } = view;
  const index = lines.findIndex((l) => l.start <= start && l.end >= end);
  const row = lines[index];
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
  // Line numbers restart at 1 for every field, even with the same source.
  const first = index - Math.min(2, row.line - 1);
  let last = index;
  while (last < index + 2 && lines[last + 1]?.line > 1) last++;
  return {
    name,
    value: decoder.decode(bytes.subarray(start, end)),
    before: decoder.decode(bytes.subarray(lines[first].start, start)),
    after: decoder.decode(bytes.subarray(end, lines[last].end)),
  };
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

// Filter suppressed issues before grouping. A missing group (older reports
// and private key markers) must never merge unrelated occurrences.
export function groupIssues(issues: Issue[], incomplete = false) {
  const groups = new Map<number | Issue, Issue[]>();
  const generations = new Set<number>();
  const counts: Counts = { unique: 0, repeats: 0, failures: 0, incomplete };
  for (const issue of issues.slice().reverse()) {
    const failed = issue.kind === "incomplete";
    if (!failed && issue.kind !== "private_key") {
      if (issue.generation !== undefined) generations.add(issue.generation);
      if (issue.group === undefined || generations.size > 1)
        counts.needsRescan = true;
    }
    const key = failed ? issue : (issue.group ?? issue);
    const group = groups.get(key);
    if (group) {
      group.push(issue);
      counts.repeats++;
    } else {
      groups.set(key, [issue]);
      if (failed) counts.failures++;
      else counts.unique++;
    }
  }
  return { groups: [...groups.values()], counts };
}

export function activeCounts(report: Report) {
  const active = report.issues.filter((i) => !i.suppressed);
  if (!active.length && !report.incomplete) return;
  return groupIssues(active, report.incomplete).counts;
}

export function describeCounts({
  needsRescan,
  unique,
  repeats,
  failures,
  incomplete,
}: Counts) {
  return [
    unique &&
      (needsRescan
        ? `${unique} group${unique === 1 ? "" : "s"}`
        : `${unique} unique`),
    unique && `${repeats} repeat${repeats === 1 ? "" : "s"}`,
    failures && `${failures} failed`,
    incomplete && "scan incomplete",
    needsRescan && "rescan to group",
  ]
    .filter(Boolean)
    .join(" · ");
}
