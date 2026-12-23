import { evaluate, type Detector } from "./policy.ts";
import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";

export const binary = join(homedir(), ".local", "bin", "privacy-guard");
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
    decision: z.enum(["allow", "review", "block"]),
    findings: z.array(
      z
        .object({
          category: kinds,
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
  exe = binary,
): Promise<{ code: number; body: unknown }> {
  return new Promise((resolve, reject) => {
    const fail = () => reject(new Error("Guard unavailable"));
    const child = execFile(
      exe,
      args,
      {
        cwd,
        timeout,
        killSignal: "SIGKILL",
        maxBuffer: 1024 * 1024,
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
) {
  const args =
    detector === "configured" ? ["scan"] : ["scan", "--detector", detector];
  const timeout = interactive ? (detector === "model" ? 2000 : 1200) : 8000;
  if (Buffer.byteLength(text) > 524288) throw new Error("Limit");
  const { code, body } = await execute(args, text, cwd, timeout);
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
  return r.findings;
}

export function inspectText(
  text: string,
  mode: string,
  fallback: string,
  keepStrong: boolean,
  interactive = false,
  cwd = "/",
) {
  return evaluate(mode, fallback, keepStrong, (detector) =>
    inspect(text, detector, interactive, cwd),
  );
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
