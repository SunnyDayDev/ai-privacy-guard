import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { z } from "zod";
import { mapTrust } from "./codex-trust.ts";
import { binary } from "./guard.ts";

function unavailable(): never {
  throw new Error("Trust unavailable");
}

// Only host-owned installation locations. Never search the working directory.
export async function codexExecutable(path: string) {
  if (
    !isAbsolute(path) ||
    (await realpath(path).catch(() => null)) !== path ||
    !(await stat(path).catch(() => null))?.isDirectory()
  )
    unavailable();
  for (const candidate of [
    join(homedir(), ".local/bin/codex"),
    "/opt/homebrew/bin/codex",
    "/usr/local/bin/codex",
    "/usr/bin/codex",
  ]) {
    try {
      await access(candidate, constants.X_OK);
      if ((await stat(candidate)).isFile()) return candidate;
    } catch {
      continue;
    }
  }
  return unavailable();
}

const message = z.object({
  id: z.number().int().optional(),
  method: z.string().optional(),
  result: z.unknown().optional(),
  error: z.never().optional(),
});

export async function checkTrust(path: string, signal: AbortSignal) {
  try {
    const program = await codexExecutable(path);
    const guard = await realpath(binary);
    signal.throwIfAborted();
    const result = await queryHooks(
      program,
      path,
      AbortSignal.any([signal, AbortSignal.timeout(4500)]),
    );
    return mapTrust(result, path, guard);
  } catch {
    return unavailable();
  }
}

async function queryHooks(program: string, path: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const child = spawn(program, ["app-server", "--stdio"], {
    cwd: "/",
    stdio: ["pipe", "pipe", "ignore"],
  });
  const closed = new Promise<void>((resolve) =>
    child.once("close", () => resolve()),
  );
  const stop = () => {
    child.stdin.destroy();
    child.stdout.destroy();
    child.kill("SIGKILL");
  };
  child.on("error", stop);
  child.stdin.on("error", stop);
  signal.addEventListener("abort", stop, { once: true });
  try {
    const send = (request: object) =>
      child.stdin.write(JSON.stringify(request) + "\n");
    send({
      id: 1,
      method: "initialize",
      params: {
        clientInfo: { name: "privacy_guard", version: "1" },
        capabilities: { experimentalApi: true },
      },
    });
    let expected = 1,
      total = 0,
      pending = "";
    const decoder = new TextDecoder("utf-8", { fatal: true });
    for await (const chunk of child.stdout) {
      total += chunk.length;
      if (total > 1024 * 1024) unavailable();
      const lines = (pending + decoder.decode(chunk, { stream: true })).split(
        "\n",
      );
      pending = lines.pop()!;
      if (pending.length > 512 * 1024) unavailable();
      for (const line of lines) {
        if (Buffer.byteLength(line) > 512 * 1024) unavailable();
        const reply = message.parse(JSON.parse(line));
        if (reply.method && reply.id === undefined) continue;
        if (reply.id !== expected || reply.method !== undefined) unavailable();
        if (expected === 2) return reply.result;
        z.object({ userAgent: z.string().min(1).max(1024) }).parse(
          reply.result,
        );
        send({ method: "initialized", params: {} });
        send({ id: 2, method: "hooks/list", params: { cwds: [path] } });
        expected = 2;
      }
    }
    return unavailable();
  } finally {
    signal.removeEventListener("abort", stop);
    child.stdin.end();
    const kill = setTimeout(stop, 300);
    await closed;
    clearTimeout(kill);
  }
}
