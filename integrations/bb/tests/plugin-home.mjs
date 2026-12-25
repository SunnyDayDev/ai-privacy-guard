import assert from "node:assert/strict";
import { after } from "node:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { register } from "tsx/esm/api";
register();
export const home = mkdtempSync(join(tmpdir(), "apg-bb-"));
process.env.HOME = home;
after(() => rmSync(home, { recursive: true }));
mkdirSync(join(home, ".local/bin"), { recursive: true });
symlinkSync(
  resolve("../../target/debug/privacy-guard"),
  join(home, ".local/bin/privacy-guard"),
);

// Rescan schedules background work. Wait for this thread's report, even
// when other channels publish while CI is still running the scanner.
export async function rescanAndWait(t, harness, id) {
  const start = harness.realtimeSignals.length;
  assert.equal(await harness.callRpc("rescan", { id }), true);
  await t.waitFor(
    () => {
      const updated = harness.realtimeSignals
        .slice(start)
        .some(
          ({ channel, payload }) => channel === "reports" && payload?.id === id,
        );
      assert.ok(updated, "Expected a report update after rescan");
    },
    { timeout: 15000 },
  );
}
