import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const dir = mkdtempSync(join(tmpdir(), "mailflare-calendar-internal-invites-"));
after(() => rmSync(dir, { recursive: true, force: true }));
await build({
	entryPoints: { u: join(root, "packages/plugin-app-calendar/src/system/lib/calendar/internal-invite-utils.ts") },
	outdir: dir, outExtension: { ".js": ".mjs" }, bundle: true, platform: "node", format: "esm", logLevel: "silent",
});
const {
	internalInviteMarker,
	parseInternalInviteMarker,
	normalizeAttendeeEmails,
	planInternalInvites,
	nextMirrorResponseStatus,
	isRsvpAnswer,
	mergeAttendeeResponse,
} = await import(pathToFileURL(join(dir, "u.mjs")).href);

const members = [
	{ id: "usr_org", name: "Organizer", email: "org@example.com" },
	{ id: "usr_ana", name: "Ana", email: "ana@example.com" },
	{ id: "usr_bob", name: "Bob", email: "bob@example.com" },
	{ id: "usr_cid", name: "Cid", email: "cid@example.com" },
];

test("internal invite marker round-trips and rejects mailed invitations", () => {
	assert.equal(internalInviteMarker("evt_1"), "internal:evt_1");
	assert.equal(parseInternalInviteMarker("internal:evt_1"), "evt_1");
	assert.equal(parseInternalInviteMarker("msg_123"), null);
	assert.equal(parseInternalInviteMarker("internal:"), null);
	assert.equal(parseInternalInviteMarker(null), null);
	assert.equal(parseInternalInviteMarker(undefined), null);
});

test("attendee addresses are normalized, de-duplicated and capped", () => {
	assert.deepEqual(
		normalizeAttendeeEmails([" Ana@Example.com ", "ana@example.com", "not-an-email", "", "bob@example.com"]),
		["ana@example.com", "bob@example.com"],
	);
	assert.equal(normalizeAttendeeEmails(["a@x.io", "b@x.io", "c@x.io"], 2).length, 2);
	assert.deepEqual(normalizeAttendeeEmails(null), []);
});

test("plan invites new members, keeps existing and removes dropped ones", () => {
	const plan = planInternalInvites({
		previousAttendees: ["ana@example.com", "bob@example.com", "external@elsewhere.io"],
		nextAttendees: ["bob@example.com", "cid@example.com", "external@elsewhere.io"],
		organizerId: "usr_org",
		organizerEmail: "org@example.com",
		members,
	});
	assert.deepEqual(plan.invite.map((m) => m.id), ["usr_cid"]);
	assert.deepEqual(plan.keep.map((m) => m.id), ["usr_bob"]);
	assert.deepEqual(plan.remove.map((m) => m.id), ["usr_ana"]);
});

test("the organizer never invites themselves", () => {
	const plan = planInternalInvites({
		previousAttendees: [],
		nextAttendees: ["org@example.com", "ana@example.com"],
		organizerId: "usr_org",
		organizerEmail: "Org@Example.com",
		members,
	});
	assert.deepEqual(plan.invite.map((m) => m.id), ["usr_ana"]);
});

test("a moved event asks again, other edits keep the answer", () => {
	assert.equal(nextMirrorResponseStatus(null, false), "needs-action");
	assert.equal(nextMirrorResponseStatus("accepted", false), "accepted");
	assert.equal(nextMirrorResponseStatus("accepted", true), "needs-action");
	assert.equal(nextMirrorResponseStatus("declined", true), "needs-action");
});

test("RSVP answers merge into the organizer response map", () => {
	assert.equal(isRsvpAnswer("accepted"), true);
	assert.equal(isRsvpAnswer("maybe"), false);
	const merged = JSON.parse(mergeAttendeeResponse('{"bob@example.com":"tentative"}', "Ana@Example.com", "accepted"));
	assert.deepEqual(merged, { "bob@example.com": "tentative", "ana@example.com": "accepted" });
	assert.deepEqual(JSON.parse(mergeAttendeeResponse("not json", "ana@example.com", "declined")), {
		"ana@example.com": "declined",
	});
});
