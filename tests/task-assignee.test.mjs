import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = mkdtempSync(join(tmpdir(), "mailflare-task-assignee-"));
after(() => rmSync(dir, { recursive: true, force: true }));
await build({
	entryPoints: {
		t: join(root, "src/lib/workspace/task-assignee-utils.ts"),
		m: join(root, "src/lib/workspace/member-utils.ts"),
	},
	outdir: dir, outExtension: { ".js": ".mjs" }, bundle: true, platform: "node", format: "esm", logLevel: "silent",
});
const { taskMatchesAssignmentFilter, canEditTask, canDeleteTask, shouldNotifyAssignee } =
	await import(pathToFileURL(join(dir, "t.mjs")).href);
const { memberInitials, memberLabel } = await import(pathToFileURL(join(dir, "m.mjs")).href);

const mine = { ownerId: "me", assigneeId: null };
const mineAssignedOut = { ownerId: "me", assigneeId: "ana" };
const assignedToMe = { ownerId: "ana", assigneeId: "me" };
const selfAssigned = { ownerId: "me", assigneeId: "me" };
const foreign = { ownerId: "ana", assigneeId: "bob" };

test("assignment filters: all / mine / assigned to me", () => {
	assert.equal(taskMatchesAssignmentFilter(mine, "me", "all"), true);
	assert.equal(taskMatchesAssignmentFilter(assignedToMe, "me", "all"), true);
	assert.equal(taskMatchesAssignmentFilter(foreign, "me", "all"), false);

	assert.equal(taskMatchesAssignmentFilter(mineAssignedOut, "me", "mine"), true);
	assert.equal(taskMatchesAssignmentFilter(assignedToMe, "me", "mine"), false);

	assert.equal(taskMatchesAssignmentFilter(assignedToMe, "me", "assigned"), true);
	assert.equal(taskMatchesAssignmentFilter(selfAssigned, "me", "assigned"), false);
	assert.equal(taskMatchesAssignmentFilter(mine, "me", "assigned"), false);
});

test("owner and assignee can edit, only the owner can delete", () => {
	assert.equal(canEditTask(assignedToMe, "me"), true);
	assert.equal(canEditTask(assignedToMe, "ana"), true);
	assert.equal(canEditTask(assignedToMe, "bob"), false);
	assert.equal(canDeleteTask(assignedToMe, "me"), false);
	assert.equal(canDeleteTask(assignedToMe, "ana"), true);
});

test("assignee is notified only on a real change to someone else", () => {
	assert.equal(shouldNotifyAssignee(null, "ana", "me"), true);
	assert.equal(shouldNotifyAssignee("ana", "ana", "me"), false);
	assert.equal(shouldNotifyAssignee("bob", "ana", "me"), true);
	assert.equal(shouldNotifyAssignee(null, "me", "me"), false);
	assert.equal(shouldNotifyAssignee("ana", null, "me"), false);
});

test("member initials and labels", () => {
	assert.equal(memberInitials({ name: "David Novák", email: "d@example.com" }), "DN");
	assert.equal(memberInitials({ name: "David", email: "d@example.com" }), "D");
	assert.equal(memberInitials({ name: "", email: "ana@example.com" }), "A");
	assert.equal(memberLabel({ name: " Ana ", email: "ana@example.com" }), "Ana");
	assert.equal(memberLabel({ name: "", email: "ana@example.com" }), "ana@example.com");
});
