import { usagePrompt } from "./explain.ts";
import type { Scope } from "./exceptions.ts";
import {
  categoryLabel,
  eventLimit,
  kinds,
  locationSchema,
  presetLabels,
  privacyPlugin,
} from "./exposure.ts";
import { evaluate, type Detector } from "./policy.ts";
import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";

export const binary = join(homedir(), ".local", "bin", "privacy-guard");
const hookState = z.enum(["installed", "missing", "outdated", "conflict"]);
export const states = z.record(z.string(), hookState);
// The CLI also reports per-user state. Only project hooks belong in BB.
export const hookStatus = z.object({
  codex: hookState,
  claude: hookState,
  "pre-commit": hookState,
  "post-commit": hookState.optional(),
  "pre-push": hookState,
});
const reply = z
  .object({
    status: z.literal("complete"),
    bb: z
      .object({
        version: z.literal(1),
        invalid: z.boolean(),
        matched: z.array(z.number().int().nonnegative()).max(32),
      })
      .strict()
      .optional(),
    decision: z.enum(["allow", "review", "block"]),
    findings: z.array(
      z
        .object({
          category: kinds,
          presets: presetLabels.optional(),
          start: z.number().int().nonnegative(),
          end: z.number().int().positive(),
          decision: z.enum(["block", "review"]),
        })
        .strict(),
    ),
  })
  .strict();

export function execute(
  args: string[],
  input: string,
  cwd: string,
  timeout: number,
  showPresets = false,
  scope?: Scope,
): Promise<{ code: number; body: unknown }> {
  return new Promise((resolve, reject) => {
    const fail = () => reject(new Error("Guard unavailable"));
    const child = execFile(
      binary,
      args,
      {
        cwd,
        env: {
          ...process.env,
          APG_SHOW_PRESETS: showPresets ? "1" : undefined,
          APG_BB_CONTEXT: scope ? JSON.stringify(scope) : undefined,
        },
        timeout,
        killSignal: "SIGKILL",
        maxBuffer: args[0] === "vault" ? 4194304 : 1024 * 1024,
        encoding: "utf8",
      },
      (err, stdout) => {
        const code = err?.code ?? 0;
        if (err?.killed || typeof code !== "number" || code < 0 || code > 2)
          return fail();
        try {
          resolve({ code, body: JSON.parse(stdout) });
        } catch {
          fail();
        }
      },
    );
    child.stdin?.on("error", fail);
    child.stdin?.end(input);
  });
}
export type Finding = z.infer<typeof reply>["findings"][number];
async function inspect(
  text: string,
  detector: Detector,
  interactive: boolean,
  cwd: string,
  scope?: Scope,
) {
  const args =
    detector === "configured" ? ["scan"] : ["scan", "--detector", detector];
  const timeout = interactive ? (detector === "model" ? 2000 : 1200) : 8000;
  if (Buffer.byteLength(text) > eventLimit) throw new Error("Limit");
  const { code, body } = await execute(
    args,
    text,
    cwd,
    timeout,
    !interactive || !!scope,
    scope,
  );
  const r = reply.parse(body);
  const bytes = Buffer.from(text);
  if (
    r.findings.some(
      (h) =>
        h.start >= h.end ||
        h.end > bytes.length ||
        (bytes[h.start] & 192) === 128 ||
        (bytes[h.end] & 192) === 128,
    ) ||
    (r.findings.length === 0) !== (r.decision === "allow") ||
    code !== (r.findings.length ? 1 : 0)
  )
    throw new Error("Invalid response");
  if (
    r.bb &&
    (!scope ||
      (r.bb.invalid && r.bb.matched.length > 0) ||
      new Set(r.bb.matched).size !== r.bb.matched.length ||
      r.bb.matched.some(
        (i) =>
          detector === "rules" ||
          r.findings[i]?.category !== "model_secret" ||
          r.findings[i].decision !== "review",
      ))
  )
    throw new Error("Invalid exception metadata");
  return r;
}

// BB retains the rendered mention in message text, including on replay when
// the structured mention may be gone. Match only our closed label grammar.
const kindsPattern = kinds.options.map(categoryLabel).join("|");
const sourcesPattern = locationSchema.shape.source.options.join("|");
const label = String.raw`(?:${kindsPattern}) #[0-9]{1,16}`;
const labels = new RegExp(String.raw`(?:@(${label})(?!\w)|^(${label})$)`, "g");
// On replay BB may keep only the agent-only context block. Accept exactly
// the provider's metadata format, never arbitrary text after the header.
const contextHeader = String.raw`^Context for @((?:${kindsPattern}) #([0-9]{1,16})) \(resolved by plugin "${privacyPlugin}"\):\n\n`;
const contexts = new RegExp(
  contextHeader +
    String.raw`Privacy Guard flagged \[SECRET\] in @thread:thr_[23456789abcdefghijkmnpqrstuvwxyz]{10}#msg=\2` +
    String.raw`(?:, (?:${sourcesPattern}), line [0-9]{1,6}, UTF-8 byte [0-9]{1,6})?\. Discuss this location without retrieving or repeating the value\.$`,
  "gm",
);
// The ID in the CLI fallback must be the same as the one in the prompt.
const [prefix, middle, suffix] = usagePrompt("@")
  .split("@")
  .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
const usageContexts = new RegExp(
  contextHeader +
    prefix +
    String.raw`([a-f0-9]{8}-[a-f0-9]{4}-5[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})` +
    middle +
    String.raw`\3` +
    suffix +
    "$",
  "gm",
);
type Field = { start: number; text: string };

export function inspectionView(
  text: string,
  messages: Field[] = [{ start: 0, text }],
  references = new Set<string>(),
) {
  if (Buffer.byteLength(text) > eventLimit) throw new Error("Limit");
  const spans: { start: number; end: number }[] = [];
  let bytes: Buffer | undefined;
  function mask(field: Field, pattern: RegExp, context: boolean) {
    let offset = field.start,
      last = 0;
    for (const match of field.text.matchAll(pattern)) {
      if (context) references.add(match[1]);
      else if (!references.has(match[1] ?? match[2])) continue;
      const start =
        offset + Buffer.byteLength(field.text.slice(last, match.index));
      const end = start + Buffer.byteLength(match[0]);
      bytes ??= Buffer.from(text);
      if (bytes[start] === 32) continue; // Label inside an already blanked context.
      // Preserve UTF-8 byte ranges and line numbers for findings elsewhere.
      for (let i = start; i < end; i++) if (bytes[i] !== 10) bytes[i] = 32;
      if (!context) bytes.write("[SECRET]", start);
      spans.push({ start, end });
      offset = end;
      last = match.index + match[0].length;
    }
  }
  for (const field of messages) {
    mask(field, contexts, true);
    mask(field, usageContexts, true);
  }
  if (references.size) for (const field of messages) mask(field, labels, false);
  return {
    text: bytes?.toString() ?? text,
    keep: (hit: Finding) =>
      !spans.some((s) => s.start <= hit.start && hit.end <= s.end),
  };
}

export async function inspectText(
  text: string,
  mode: string,
  fallback: string,
  keepStrong: boolean,
  interactive = false,
  cwd = "/",
  messages?: Field[],
  references?: Set<string>,
  scope?: Scope,
) {
  const view = inspectionView(text, messages, references);
  // Keep the original objects through detector combination. A confirming
  // model prediction never grants an exception to the rule it confirms.
  const allowed = new Set<Finding>();
  let invalid = false;
  const result = await evaluate(
    mode,
    fallback,
    keepStrong,
    async (detector) => {
      const scan = await inspect(
        view.text,
        detector,
        interactive,
        cwd,
        view.text === text ? scope : undefined,
      );
      if (scan.bb?.invalid) invalid = true;
      for (const i of scan.bb?.matched ?? []) allowed.add(scan.findings[i]);
      return scan.findings.filter(view.keep);
    },
  );
  const hits =
    result.fallback || invalid
      ? result.hits
      : result.hits.filter((h) => !allowed.has(h));
  return {
    hits,
    fallback: result.fallback,
    invalid,
    excepted: hits.length !== result.hits.length,
  };
}

export function rejection(text: string, hit: Finding, degraded: boolean) {
  const line = Buffer.from(text)
    .subarray(0, hit.start)
    .toString()
    .split("\n").length;
  return {
    action: "reject" as const,
    message:
      "Privacy Guard · " +
      hit.category +
      " · line " +
      line +
      ". " +
      (degraded ? "Model unavailable. Rules applied. " : "") +
      "Remove the value, use BB Secrets or choose “Not a secret” in the send menu.",
  };
}
