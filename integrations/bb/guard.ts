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
export const states = z.record(
  z.string(),
  z.enum(["installed", "missing", "conflict"]),
);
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
export async function inspect(text: string, timeout: number, exe = binary) {
  if (Buffer.byteLength(text) > 524288) throw new Error("Limit");
  const { code, body } = await execute(["scan"], text, homedir(), timeout, exe);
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
  return [...new Set(r.findings.map((h) => h.category))];
}
export async function dispatch(
  text: string,
  attachments: boolean,
  exe = binary,
) {
  if (attachments)
    return {
      action: "reject" as const,
      message:
        "Privacy Guard cannot inspect attachments. Remove the attachment to send.",
    };
  try {
    const hits = await inspect(text, 1200, exe);
    return hits.length
      ? {
          action: "reject" as const,
          message:
            "Privacy Guard blocked a possible " +
            hits[0] +
            ". Remove the value or use BB Secrets.",
        }
      : { action: "proceed" as const };
  } catch {
    return {
      action: "reject" as const,
      message:
        "Privacy Guard could not inspect this message. Check the local CLI or reduce message size.",
    };
  }
}

// Include visible text, arguments and results, never fetch a referenced file.
export function eventText(data: unknown) {
  const lines: string[] = [];
  function visit(value: unknown) {
    if (typeof value === "string") lines.push(value);
    else if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === "object")
      for (const [k, v] of Object.entries(value)) {
        if (/^(id|threadId|turnId|requestId|itemId|base64|imageData)$/i.test(k))
          continue;
        if (/(password|token|key|secret)$/i.test(k) && typeof v === "string")
          lines.push(k + "=" + v);
        else visit(v);
      }
  }
  visit(data);
  return lines.join("\n");
}
