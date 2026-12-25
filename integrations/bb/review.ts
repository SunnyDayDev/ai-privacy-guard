import { createHmac, randomBytes } from "node:crypto";
import { valueRange, issueKey, type eventView } from "./exposure.ts";
import type { Issue } from "./contract.ts";
import type { Finding } from "./guard.ts";

// Compare only validated scanner spans. Never keep the key or matched bytes in BB.
export function createGrouper() {
  const key = randomBytes(32);
  const generation = randomBytes(8).toString("hex");
  return (thread: string, text: string, hits: Finding[]) => {
    if (!hits.length) return [];
    const bytes = Buffer.from(text);
    const seen = new Set<string>();
    const matches = [];
    for (const hit of hits) {
      const { start, end } = valueRange(bytes, hit.category, hit);
      const span = start + ":" + end;
      if (seen.has(span)) continue;
      seen.add(span);
      // A PEM header alone says nothing about whether two keys are equal.
      const tag =
        hit.category === "private_key"
          ? undefined
          : generation +
            "." +
            createHmac("sha256", key)
              .update(JSON.stringify(thread))
              .update(bytes.subarray(start, end))
              .digest("hex");
      matches.push({ hit, tag });
    }
    return matches;
  };
}

// A numeric decision is the last event already reviewed when dismissing.
// Never apply it retroactively to active siblings during a history scan.
export type ReviewDecision = number | "once" | "restored";

export function applyDismissals(
  issues: (Issue & { tag?: string })[],
  receipts: Set<string>,
  entries: Map<string, ReviewDecision>,
) {
  const after = new Map<string, number>();
  const size = entries.size;
  for (const issue of issues) {
    const { tag, seq } = issue;
    const key = issueKey(issue);
    const decision = entries.get(key);
    if (tag && typeof decision === "number") {
      after.set(tag, Math.min(decision, after.get(tag) ?? Infinity));
    } else if (decision === undefined) {
      if (receipts.has(key)) entries.set(key, "once");
      else if (tag && seq > (after.get(tag) ?? Infinity)) entries.set(key, seq);
    }
  }
  return entries.size !== size;
}

// The composer stamp authorizes only the live dispatch. These short-lived
// receipts can hide a matching event, never authorize another dispatch.
export class Receipts {
  private key = randomBytes(32);
  private entries: {
    thread: string;
    after: number;
    expires: number;
    digest: string;
    types: Set<string>;
  }[] = [];
  private digest(text: string) {
    return createHmac("sha256", this.key).update(text).digest("hex");
  }
  remember(thread: string, after: number, text: string) {
    this.entries = this.entries
      .filter((r) => r.expires > Date.now())
      .slice(-63);
    this.entries.push({
      thread,
      after,
      expires: Date.now() + 120000,
      digest: this.digest(text),
      types: new Set(["client/turn/start", "item/completed"]),
    });
  }
  match(
    thread: string,
    seq: number,
    type: string,
    view: ReturnType<typeof eventView>,
  ) {
    if (!view.messages.length) return;
    for (const r of this.entries) {
      if (
        r.thread !== thread ||
        seq <= r.after ||
        !r.types.has(type) ||
        r.expires <= Date.now()
      )
        continue;
      const field = view.messages.find((f) => this.digest(f.text) === r.digest);
      if (field) {
        r.types.delete(type);
        return field;
      }
    }
  }
}
