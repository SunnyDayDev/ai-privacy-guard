import type { MessageDispatchHookContext } from "@get-bb/plugin-sdk";
import { z } from "zod";

export type Scope = {
  version: 1;
  project: string;
  plugin: string;
  boundary: "dispatch" | "audit";
  operation: "startup" | "followup" | "steer";
  delivery?: "direct" | "queued" | "retry";
};

const id = z
  .string()
  .regex(/^[A-Za-z0-9_.-]{1,128}$/)
  .refine((s) => s !== "mixed");
const plain = z.tuple([
  z
    .object({
      type: z.literal("text"),
      text: z.string().min(1).max(524288),
      mentions: z.array(z.unknown()).max(0).optional(),
    })
    .strict(),
]);

export function origin(ctx: MessageDispatchHookContext) {
  if (
    ctx.origin !== "plugin" ||
    !id.safeParse(ctx.project.id).success ||
    ctx.thread.projectId !== ctx.project.id ||
    !ctx.originPluginId ||
    !id.safeParse(ctx.originPluginId).success
  )
    return;
  return { project: ctx.project.id, plugin: ctx.originPluginId };
}

function sameText(blocks: unknown, text: string) {
  const parsed = plain.safeParse(blocks);
  return (
    parsed.success &&
    parsed.data[0].text === text &&
    Buffer.from(text).toString() === text
  );
}

export function dispatchScope(
  ctx: MessageDispatchHookContext,
): Scope | undefined {
  const source = origin(ctx);
  const { input, thread, queuedMessages: queue } = ctx;
  if (
    !source ||
    ctx.initiator !== "user" ||
    ctx.senderThreadId !== null ||
    queue.length > 1 ||
    (ctx.attempt !== "start-turn" && ctx.attempt !== "join-turn") ||
    !["pending", "active", "idle", "error"].includes(thread.status) ||
    (ctx.attempt === "join-turn" && thread.status !== "active") ||
    !sameText(input.blocks, input.text)
  )
    return;
  const row = queue[0];
  if (
    row &&
    (row.threadId !== thread.id ||
      row.initiator !== ctx.initiator ||
      row.senderThreadId !== null ||
      row.origin !== ctx.origin ||
      (row.payload?.kind !== "inline" && row.payload?.kind !== "retry") ||
      row.originPluginId !== source.plugin ||
      !sameText(row.content, input.text))
  )
    return;
  const operation =
    ctx.attempt === "join-turn"
      ? "steer"
      : thread.status === "pending"
        ? "startup"
        : "followup";
  return {
    version: 1,
    ...source,
    boundary: "dispatch",
    operation,
    delivery:
      row?.payload?.kind === "retry" ? "retry" : row ? "queued" : "direct",
  };
}

// Only request metadata on this event can establish attribution. The creator
// of the thread says nothing about who sent a subsequent message.
const request = z.object({
  direction: z.literal("outbound"),
  initiator: z.literal("user"),
  senderThreadId: z.null(),
  originPluginId: id,
  input: plain,
  source: z.enum(["spawn", "tell"]),
  target: z.object({ kind: z.enum(["thread-start", "new-turn", "steer"]) }),
  retryOfRequestId: z.string().min(1).optional(),
});
export function auditScope(
  project: string,
  data: unknown,
  text: string,
): Scope | undefined {
  const parsed = request.safeParse(data);
  if (
    !id.safeParse(project).success ||
    !parsed.success ||
    !sameText(parsed.data.input, text)
  )
    return;
  const { source, target, originPluginId, retryOfRequestId } = parsed.data;
  if ((source === "spawn") !== (target.kind === "thread-start")) return;
  return {
    version: 1,
    project,
    plugin: originPluginId,
    boundary: "audit",
    operation:
      source === "spawn"
        ? "startup"
        : target.kind === "steer"
          ? "steer"
          : "followup",
    // The event cannot generally distinguish direct and queued delivery.
    delivery: retryOfRequestId ? "retry" : undefined,
  };
}
