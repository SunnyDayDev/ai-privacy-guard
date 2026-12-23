import { locationSchema } from "./exposure.ts";
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { states, kinds } from "./guard.ts";

export const operation = z.enum(["status", "codex", "claude", "git"]);
export const hostContract = defineRpcContract({
  hooks: {
    input: z.object({ path: z.string(), operation }).strict(),
    output: states,
  },
});
const issue = z.object({
  seq: z.number(),
  suppressed: z.boolean().optional(),
  location: locationSchema.optional(),
  kind: z.union([kinds, z.literal("incomplete")]),
});
export type Issue = z.infer<typeof issue>;
const report = z.object({
  issues: z.array(issue),
  fallbacks: z.number().optional(),
  dispatchFallback: z.boolean().optional(),
  cursor: z.number(),
  incomplete: z.boolean(),
});
export type Report = z.infer<typeof report>;
const thread = z.object({ id: z.string().min(1).max(128) });
export const rpc = defineRpcContract({
  report: { input: thread, output: report },
  suppress: {
    input: thread
      .extend({
        keys: z.array(z.string().max(2048)).min(1).max(200),
        hidden: z.boolean(),
      })
      .strict(),
    output: z.boolean(),
  },
  rescan: { input: thread, output: z.boolean() },
  counts: {
    input: z.object({ ids: z.array(z.string()) }),
    output: z.record(z.string(), z.number()),
  },
  projects: {
    input: z.null(),
    output: z.array(
      z.object({
        name: z.string(),
        id: z.string(),
        path: z.string(),
        hooks: states.nullable(),
      }),
    ),
  },
  install: {
    input: z.object({ id: z.string(), path: z.string(), operation }),
    output: states,
  },
});
