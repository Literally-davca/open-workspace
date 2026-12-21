import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

// users.disabled / mailboxes.disabled are BOOLEAN on PostgreSQL and integer
// on SQLite/MySQL. `disabled = 0` throws "operator does not exist:
// boolean = integer" on PG (OpenCRM 500 on production, patch45). The
// dialect-safe predicate is `disabled IS NOT TRUE`.
function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(path);
  }
  return out;
}

test("no SQL compares a boolean disabled column to integer 0", () => {
  const offenders = [];
  for (const root of ["src", "packages"]) {
    for (const file of walk(root)) {
      if (readFileSync(file, "utf8").includes("disabled = 0")) offenders.push(file);
    }
  }
  assert.deepEqual(offenders, []);
});
