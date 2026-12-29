import { z } from "zod";

const trust = z.enum(["trusted", "untrusted", "modified", "managed"]);
const status = z.union([
  z.object({ trust, enabled: z.boolean() }).strict(),
  z.object({ trust: z.enum(["not-listed", "unknown"]) }).strict(),
]);
export const trustReport = z
  .object({
    UserPromptSubmit: status,
    PreToolUse: status,
    PostToolUse: status,
  })
  .strict();
export type TrustReport = z.infer<typeof trustReport>;

const hook = z
  .object({
    eventName: z.string().min(1).max(128),
    source: z.string().min(1).max(64),
    sourcePath: z.string().min(1).max(4096),
    handlerType: z.enum(["command", "prompt", "agent", "mcpTool"]),
    command: z.string().max(16384).optional(),
    async: z.boolean().optional(),
    matcher: z.string().max(4096).nullable(),
    enabled: z.boolean(),
    trustStatus: trust,
  })
  .refine(
    (h) =>
      h.handlerType !== "command" ||
      (h.command !== undefined && h.async !== undefined),
  );

export function mapTrust(
  value: unknown,
  path: string,
  executable: string,
): TrustReport {
  const row = z.object({
    cwd: z.literal(path),
    errors: z.tuple([]),
    warnings: z.tuple([]),
    hooks: z.array(hook).max(512),
  });
  const result = z.object({ data: z.tuple([row]) }).safeParse(value);
  if (!result.success) throw new Error("Trust unavailable");
  const hooks = result.data.data[0].hooks;
  function match(event: keyof TrustReport): z.infer<typeof status> {
    const name = event[0].toLowerCase() + event.slice(1);
    // Keep the command spellings in sync with src/setup.rs. Never parse shell input.
    const suffix = " hook codex " + event;
    const absolute = "'" + executable.replaceAll("'", "'\\''") + "'" + suffix;
    const local = '"$HOME/.local/bin/privacy-guard"' + suffix;
    const matches = hooks.filter(
      (h) =>
        h.source === "project" &&
        h.sourcePath === path + "/.codex/hooks.json" &&
        h.eventName === name &&
        h.handlerType === "command" &&
        h.async === false &&
        h.matcher === null &&
        (h.command === local || h.command === absolute),
    );
    if (matches.length !== 1)
      return { trust: matches.length ? "unknown" : "not-listed" };
    return { trust: matches[0].trustStatus, enabled: matches[0].enabled };
  }
  return {
    UserPromptSubmit: match("UserPromptSubmit"),
    PreToolUse: match("PreToolUse"),
    PostToolUse: match("PostToolUse"),
  };
}
