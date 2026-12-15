import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => readFileSync(join(root, file), "utf8");

test("the deliverability job is a daily job, not a frequent one", () => {
	const source = read("src/lib/scheduled/jobs.ts");
	assert.ok(source.indexOf("runDeliverabilityDaily(env, now)") > source.indexOf("export function dailyJobs"));
});

test("the Node scheduler runs the daily jobs only in the 02:00 UTC hour, after the day guard", () => {
	const source = read("server/runtime/scheduler.ts");
	assert.match(source, /now\.getUTCHours\(\) !== 2 \|\| lastRunDay === day/);
	assert.ok(source.indexOf("dailyJobs(env, now)") > source.indexOf("lastRunDay = day"));
});
