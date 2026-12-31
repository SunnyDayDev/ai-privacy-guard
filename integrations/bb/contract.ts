import {
  findingIdSchema,
  kinds,
  locationSchema,
  presetLabels,
} from "./exposure.ts";
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { states } from "./guard.ts";
import { trustReport } from "./codex-trust.ts";

const folder = z.object({ path: z.string().min(1).max(4096) }).strict();
const identifier = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const projectScope = z.object({ threadId: identifier }).strict();
const projectTarget = folder.extend({
  ...projectScope.shape,
  id: identifier,
  hostId: identifier,
});

export const operation = z.enum(["status", "codex", "claude", "git"]);
const objectId = z.string().regex(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/);
const gitReviewAction = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("list") }).strict(),
  z.object({ kind: z.literal("reject"), id: objectId }).strict(),
  z
    .object({
      kind: z.literal("approve"),
      id: objectId,
      pushTo: z
        .string()
        .max(512)
        .regex(/^[a-zA-Z0-9_.][a-zA-Z0-9_.-]*\/[^\s:\x00-\x1f]+$/u)
        .optional(),
    })
    .strict(),
]);
export const gitReviews = z.array(
  z
    .object({
      id: objectId,
      revision: objectId,
      approved: z.boolean(),
      operation: z.enum(["commit", "push"]),
      target: z.string().max(512).nullable(),
      findings: z
        .array(
          z
            .object({
              category: kinds,
              blob: objectId,
              line: z.number().int().positive(),
              start: z.number().int().nonnegative(),
              end: z.number().int().positive(),
            })
            .strict(),
        )
        .min(1),
    })
    .strict(),
);
export type GitReviews = z.infer<typeof gitReviews>;
export type GitReviewAction = z.infer<typeof gitReviewAction>;
const reviewInput = z
  .object({ path: z.string(), action: gitReviewAction })
  .strict();
const snippetInput = z
  .object({
    path: z.string().min(1).max(4096),
    request: objectId,
    number: z.number().int().positive().max(8192),
    publicKey: z
      .string()
      .max(256)
      .regex(
        /^-----BEGIN PUBLIC KEY-----\n[A-Za-z0-9+/=\n]+-----END PUBLIC KEY-----$/,
      ),
  })
  .strict();
const encryptedSnippet = z
  .string()
  .min(1)
  .max(640 * 1024);
export const hostContract = defineRpcContract({
  codexExecutable: {
    input: folder,
    output: z
      .string()
      .max(4096)
      .regex(/^\/[^\0\r\n]*\/bin\/codex$/),
  },
  codexTrust: { input: folder, output: trustReport },
  gitSnippet: { input: snippetInput, output: encryptedSnippet },
  gitReview: { input: reviewInput, output: gitReviews },
  hooks: {
    input: z.object({ path: z.string(), operation }).strict(),
    output: states,
  },
});
export const issue = z.object({
  vault: z.enum(["sealed", "metadata"]).optional(),
  uuid: findingIdSchema.optional(),
  seq: z.number().int().nonnegative(),
  suppressed: z.boolean().optional(),
  generation: z.number().int().nonnegative().optional(),
  group: z.number().int().nonnegative().optional(),
  location: locationSchema.optional(),
  presets: presetLabels.optional(),
  kind: z.union([kinds, z.literal("incomplete")]),
});
export type Issue = z.infer<typeof issue>;
export const report = z.object({
  withheld: z.array(z.int().nonnegative()).optional(),
  storageIncomplete: z.literal(true).optional(),
  issues: z.array(issue),
  legacyTruncated: z.boolean().optional(),
  fallbacks: z.number().optional(),
  dispatchFallback: z.boolean().optional(),
  dispatchNotice: z.enum(["finding", "incomplete"]).optional(),
  invalidExceptions: z.literal(true).optional(),
  cursor: z.number(),
  incomplete: z.boolean(),
});
export type Report = z.infer<typeof report>;
const counts = z.object({
  needsRescan: z.literal(true).optional(),
  unique: z.number().int().nonnegative(),
  repeats: z.number().int().nonnegative(),
  failures: z.number().int().nonnegative(),
  incomplete: z.boolean(),
});
export type Counts = z.infer<typeof counts>;
const thread = z.object({ id: z.string().min(1).max(128) });
const inbox = z.object({
  path: z.string(),
  reviews: gitReviews,
  hooks: states.nullable(),
});
export type Inbox = z.infer<typeof inbox>;
const submission = z
  .object({
    at: z.number().int().nonnegative(),
    plugin: z.string().max(128),
    operation: z.enum(["startup", "followup", "steer"]).optional(),
    outcome: z.enum(["blocked", "warned", "incomplete", "excepted", "invalid"]),
    kind: kinds.optional(),
    presets: presetLabels.optional(),
    line: z.number().int().positive().optional(),
  })
  .strict();
export type Submission = z.infer<typeof submission>;
const vaultScope = z.union([
  z.object({ all: z.literal(true) }).strict(),
  z.object({ session: z.uuid() }).strict(),
  z.object({ older_than: z.int().min(1).max(36500) }).strict(),
]);
export const vaultInput = z
  .object({
    id: identifier,
    action: z.enum(["status", "adopt", "backfill", "preview", "confirm"]),
    vault: z.uuid().optional(),
    scope: vaultScope.optional(),
    token: z.uuid().optional(),
  })
  .strict();
export const vaultResult = z.object({
  status: z.enum([
    "enabled",
    "paused",
    "unconfigured",
    "incompatible",
    "plaintext",
  ]),
  id: z.uuid().optional(),
  adopted: z.boolean(),
  pending: z.boolean().optional(),
  session: z.uuid().optional(),
  recipients: z
    .array(
      z.object({
        fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
        verified: z.boolean(),
      }),
    )
    .optional(),
  count: z.int().nonnegative().optional(),
  sessions: z.int().nonnegative().optional(),
  includesOtherOrigins: z.boolean().optional(),
  token: z.uuid().optional(),
  expires: z.int().optional(),
  scope: z
    .union([
      z.literal("all"),
      z.object({ session: z.uuid() }),
      z.object({ before: z.int().nonnegative() }),
    ])
    .optional(),
  incomplete: z.boolean().optional(),
});
export type VaultResult = z.infer<typeof vaultResult>;
export type VaultInput = z.infer<typeof vaultInput>;
export const rpc = defineRpcContract({
  vault: { input: vaultInput, output: vaultResult },
  openCodex: {
    input: projectTarget,
    output: identifier,
  },
  codexTrust: { input: projectTarget, output: trustReport },
  submissions: {
    input: thread,
    output: z.object({
      project: z.string(),
      entries: z.array(submission).max(64),
    }),
  },
  gitSnippet: {
    input: snippetInput.extend({ id: z.string().min(1).max(128) }),
    output: encryptedSnippet,
  },
  gitInbox: { input: thread.extend({ details: z.boolean() }), output: inbox },
  gitReview: {
    input: reviewInput.extend({ id: z.string() }),
    output: gitReviews,
  },
  report: { input: thread, output: report },
  startReview: {
    input: thread
      .extend({
        key: z.string().min(1).max(2048).nullable(),
        suppressed: z.boolean(),
      })
      .strict(),
    output: z.object({
      threadId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
      token: z.string().regex(/^[a-f0-9]{32}$/),
    }),
  },
  mentionFinding: {
    input: z.object({ reference: z.string().min(1).max(256) }).strict(),
    output: issue.nullable(),
  },
  reviewFinding: {
    input: thread.extend({ findingId: findingIdSchema }).strict(),
    output: z.object({ source: z.string().min(1).max(128), issue }).nullable(),
  },
  suppress: {
    input: thread
      .extend({
        keys: z.array(z.string().min(1).max(2048)).min(1),
        hidden: z.boolean(),
      })
      .strict(),
    output: z.boolean(),
  },
  rescan: { input: thread, output: z.boolean() },
  counts: {
    input: z.object({ ids: z.array(z.string()) }),
    output: z.record(z.string(), counts),
  },
  projects: {
    input: projectScope,
    output: z.array(
      z.object({
        name: z.string(),
        id: z.string(),
        hostId: z.string(),
        path: z.string(),
        hooks: states.nullable(),
      }),
    ),
  },
  install: {
    input: projectTarget.extend({ operation: operation.exclude(["status"]) }),
    output: states,
  },
});
