import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { Issue } from "./contract.ts";
import { findingMention, issueKey, kinds, locationSchema } from "./exposure.ts";

// UUIDv5 in a private namespace. The name uses only the first occurrence's
// stable coordinates in this thread. Never derive a public ID from a value.
export function findingId(source: string, firstKey: string) {
  const bytes = createHash("sha1")
    .update(Buffer.from("8b80c0547c1b461a863087fc2f8a7407", "hex"))
    .update(JSON.stringify([source, firstKey]))
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6] & 15) | 0x50;
  bytes[8] = (bytes[8] & 63) | 0x80;
  const hex = bytes.toString("hex");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
}

// Archive only the coordinates needed to revalidate an occurrence on reveal.
const metadata = z.object({
  seq: z.number().int().nonnegative(),
  kind: kinds,
  location: locationSchema,
});

export function createFindingStore(storage: BbPluginApi["storage"]) {
  const db = storage.database();
  storage.migrate(db, [
    "CREATE TABLE finding_history (thread TEXT NOT NULL, uuid TEXT NOT NULL, reference TEXT NOT NULL, metadata TEXT NOT NULL, PRIMARY KEY(thread,uuid))",
    "CREATE INDEX finding_legacy ON finding_history(thread, reference)",
    "CREATE TABLE large_thread_state (key TEXT PRIMARY KEY, payload TEXT NOT NULL)",
  ]);
  // BB limits each KV value to 256 KB. Once a report or decision list
  // outgrows KV, keep it in SQLite even if a later scan makes it smaller.
  const load = db
    .prepare("SELECT payload FROM large_thread_state WHERE key=?")
    .pluck();
  const exists = db.prepare("SELECT 1 FROM large_thread_state WHERE key=?");
  const save = db.prepare(
    "INSERT OR REPLACE INTO large_thread_state VALUES (?,?)",
  );
  const clear = db.prepare("DELETE FROM large_thread_state WHERE key=?");
  type StateKey = `thread:${string}` | `hidden:${string}`;
  async function get<T>(key: StateKey): Promise<T | undefined> {
    const payload = load.get(key);
    if (payload === undefined) return storage.kv.get<T>(key);
    if (typeof payload !== "string") throw new Error("Invalid thread state");
    return JSON.parse(payload);
  }
  async function set(key: StateKey, value: unknown) {
    const payload = JSON.stringify(value);
    const migrated = exists.get(key);
    if (!migrated && Buffer.byteLength(payload) <= 250_000)
      return storage.kv.set(key, value);
    save.run(key, payload);
    if (!migrated) await storage.kv.delete(key);
  }
  const insert = db.prepare(
    "INSERT OR IGNORE INTO finding_history (thread,uuid,reference,metadata) VALUES (?,?,?,?)",
  );
  const remember = db.transaction((thread: string, issues: Issue[]) => {
    for (const issue of issues) {
      if (!issue.location) continue;
      const parsed = metadata.safeParse(issue);
      if (!parsed.success) continue;
      const ref = findingMention(thread, parsed.data);
      if (!ref) continue;
      insert.run(
        thread,
        findingId(thread, issueKey(parsed.data)),
        ref.id,
        JSON.stringify(parsed.data),
      );
    }
  });
  const byId = db.prepare(
    "SELECT uuid,metadata FROM finding_history WHERE thread=? AND uuid=?",
  );
  const legacy = db.prepare(
    "SELECT uuid,metadata FROM finding_history WHERE thread=? AND reference=? ORDER BY rowid LIMIT 1",
  );
  const remove = db.prepare("DELETE FROM finding_history WHERE thread=?");
  function decode(thread: string, row: unknown): Issue | undefined {
    if (
      !row ||
      typeof row !== "object" ||
      !("metadata" in row) ||
      typeof row.metadata !== "string" ||
      !("uuid" in row)
    )
      return;
    try {
      const issue = metadata.parse(JSON.parse(row.metadata));
      const uuid = findingId(thread, issueKey(issue));
      if (uuid === row.uuid) return { ...issue, uuid };
    } catch {
      return;
    }
  }
  return {
    get,
    set,
    remember,
    all(thread: string) {
      return db
        .prepare(
          "SELECT uuid,metadata FROM finding_history WHERE thread=? ORDER BY rowid",
        )
        .all(thread)
        .map((row: unknown) => {
          const item = decode(thread, row);
          if (!item) throw new Error("Invalid history");
          return item;
        });
    },
    byId: (thread: string, uuid: string) =>
      decode(thread, byId.get(thread, uuid)),
    legacy: (thread: string, ref: string) =>
      decode(thread, legacy.get(thread, ref)),
    async forget(thread: string) {
      remove.run(thread);
      for (const key of ["thread:" + thread, "hidden:" + thread]) {
        await storage.kv.delete(key);
        clear.run(key);
      }
    },
  };
}
