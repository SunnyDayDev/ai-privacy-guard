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
