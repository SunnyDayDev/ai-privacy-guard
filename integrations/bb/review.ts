import { createHmac, randomBytes } from "node:crypto";
import type { eventView } from "./exposure.ts";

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
