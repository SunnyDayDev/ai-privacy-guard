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
// Accepted v1 wire pairs. The CLI controls which passes run and which
// Findings survive. A mismatched reply cannot stand in for the request.
const coverage = {
  configured: ["configured"],
  rules: ["rules"],
  model: ["model", "rules_fallback"],
  confirm: ["rules", "rules_model", "rules_fallback"],
  reverse: ["model", "model_rules", "rules_fallback"],
  both: ["rules_model", "rules_fallback"],
  screen: ["model_rules", "rules_fallback"],
} as const;
const reply = z
  .object({
    version: z.literal(1),
    mode: z.enum(Object.keys(coverage) as (keyof typeof coverage)[]),
    coverage: z.string(),
    status: z.literal("complete"),
    withholdContext: z.literal(true).optional(),
    bb: z
      .object({
        version: z.literal(1),
        invalid: z.boolean(),
        matched: z.array(z.number().int().nonnegative()).max(32),
      })
      .strict()
      .optional(),
    decision: z.enum(["allow", "review", "block"]),
    findings: z
      .array(
        z
          .object({
            category: kinds,
            presets: presetLabels.optional(),
            start: z.number().int().nonnegative(),
            end: z.number().int().positive(),
            decision: z.enum(["block", "review"]),
          })
          .strict(),
      )
      .max(20096),
  })
  .strict();

// JSON.parse silently overwrites duplicate keys. Strategy v1 strings are all
// closed identifiers without colons, so every colon must have one surviving key.
function strategyBody(text: string): unknown {
  let members = 0;
  const body: unknown = JSON.parse(text, (_key, value: unknown) => {
    if (value && typeof value === "object" && !Array.isArray(value))
      members += Object.keys(value).length;
    return value;
  });
  for (const char of text) if (char === ":") members--;
  if (members !== 0) throw new Error("Invalid strategy response");
  return body;
}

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
        const code = err ? err.code : 0;
        if (err?.killed || typeof code !== "number" || code < 0 || code > 2)
          return fail();
        try {
          const body: unknown =
            args[0] === "strategy" ? strategyBody(stdout) : JSON.parse(stdout);
          resolve({ code, body });
        } catch {
          fail();
        }
      },
    );
    child.stdin?.on("error", fail);
    child.stdin?.end(input);
  });
}
type StrategyReply = z.infer<typeof reply>;
export type Finding = StrategyReply["findings"][number];

// Check the evidence a short circuit can actually return, before any BB
// exception. Two-pass replies can be empty after a custom selection.
function validCoverage(
  r: StrategyReply,
  keepStrong: boolean,
  fallback: string,
) {
  const expected: readonly string[] = coverage[r.mode];
  if (!expected.includes(r.coverage)) return false;
  if (r.mode === "reverse" && r.coverage === "model")
    return !keepStrong && !r.withholdContext && r.findings.length === 0;
  const degraded = r.coverage === "rules_fallback";
  if (degraded && (fallback !== "rules" || r.withholdContext)) return false;
  if (!degraded && r.coverage !== "rules") return true;
  if (
    r.findings.length > 4096 ||
    r.findings.some(
      (h) =>
        h.category === "model_secret" ||
        h.category === "token" ||
        h.category === "license_key",
    )
  )
    return false;
  if (r.mode !== "confirm") return true;
  // Rules fallback preserves every rule, including the one needing confirmation.
  const needsConfirmation = r.findings.some(
    (h) => !keepStrong || h.decision === "review",
  );
  return !r.withholdContext && degraded === needsConfirmation;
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
  const spans: [number, number][] = [];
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
      spans.push([start, end]);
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
    excluded: spans,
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
  if (mode === "off")
    return {
      hits: [],
      fallback: false,
      invalid: false,
      excepted: false,
      withholdContext: false,
    };

  const context = view.excluded.length ? undefined : scope;
  // Match event byte offsets even when BB supplied an unpaired surrogate.
  const bytes = Buffer.from(view.text);
  const timeout = !interactive
    ? 10000
    : mode === "rules" || mode === "configured"
      ? 1200
      : 3200;
  const { code, body } = await execute(
    ["strategy"],
    JSON.stringify({
      version: 1,
      mode,
      fallback,
      keepStrong,
      interactive,
      text: bytes.toString("utf8"),
      excluded: view.excluded,
    }),
    cwd,
    timeout,
    !interactive || !!context,
    context,
  );
  const parsed = reply.safeParse(body);
  if (!parsed.success) throw new Error("Invalid strategy response");
  const r = parsed.data;
  const degraded = r.coverage === "rules_fallback";
  if (
    code !== 0 ||
    mode !== r.mode ||
    !validCoverage(r, keepStrong, fallback) ||
    r.findings.some(
      (h) =>
        h.start >= h.end ||
        h.end > bytes.length ||
        (bytes[h.start] & 192) === 128 ||
        (bytes[h.end] & 192) === 128,
    ) ||
    (r.findings.length === 0) !== (r.decision === "allow") ||
    r.findings.some((h) => h.decision === "block") !== (r.decision === "block")
  )
    throw new Error("Invalid strategy response");
  const matched = r.bb?.matched ?? [];
  // Narrowing implies at least one additional original Finding. Eligibility
  // is capped before selection, and a rules-first model check implies a rule veto.
  const minimumOriginal = r.findings.length + (r.withholdContext ? 1 : 0);
  if (
    !!r.bb !== !!context ||
    (matched.length > 0 &&
      (r.bb?.invalid ||
        degraded ||
        r.coverage === "rules" ||
        r.mode === "confirm" ||
        minimumOriginal > 32)) ||
    matched.some(
      (i, j) =>
        (j > 0 && i <= matched[j - 1]) ||
        r.findings[i]?.category !== "model_secret" ||
        r.findings[i].decision !== "review",
    )
  )
    throw new Error("Invalid exception metadata");
  const excepted = matched.length > 0;
  return {
    hits: r.findings.filter((_, i) => !matched.includes(i)),
    fallback: degraded,
    invalid: r.bb?.invalid ?? false,
    excepted,
    withholdContext: r.withholdContext === true || excepted,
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
