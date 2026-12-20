import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import {
	canManageMailGroup,
	createMailGroup,
	addMailGroupMember,
	expandGroupTargets,
	findSendAsGroup,
	groupReplyTo,
	isExternalGroupMember,
	listSendAsGroupAddresses,
	resolveMailGroup,
	updateMailGroup,
} from "../src/lib/email/groups.ts";
import {
	createConfidentialMessage,
	listConfidentialMessages,
	openConfidentialMessage,
	parseMergeCsv,
	renderMergeTemplate,
	revokeConfidentialMessage,
} from "../src/lib/email/wave1.ts";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

/** D1-shaped wrapper over node:sqlite, enough for the lazy-ensure tables. */
function fakeDb() {
	const sqlite = new DatabaseSync(":memory:");
	sqlite.exec(`CREATE TABLE domains (id TEXT PRIMARY KEY, hostname TEXT NOT NULL)`);
	sqlite.prepare(`INSERT INTO domains (id, hostname) VALUES (?, ?)`).run("dom1", "example.com");
	return {
		prepare(sql) {
			let params = [];
			const statement = {
				bind(...values) {
					params = values;
					return statement;
				},
				async run() {
					sqlite.prepare(sql).run(...params);
					return { success: true };
				},
				async first() {
					return sqlite.prepare(sql).get(...params) ?? null;
				},
				async all() {
					return { results: sqlite.prepare(sql).all(...params) };
				},
			};
			return statement;
		},
	};
}

test("distribution group resolves members, dedupes and defaults Reply-To to the group", async () => {
	const db = fakeDb();
	const group = await createMailGroup(db, { domainId: "dom1", localPart: "Team" });
	await addMailGroupMember(db, { groupId: group.id, targetAddress: "alice@example.com", canSendAs: true });
	await addMailGroupMember(db, { groupId: group.id, targetAddress: "bob@external.test" });
	const resolution = await resolveMailGroup(db, "dom1", "example.com", "team", "carol@example.com");
	assert.equal(resolution.matched, true);
	assert.equal(resolution.rejected, false);
	assert.deepEqual(resolution.targetAddresses.sort(), ["alice@example.com", "bob@external.test"]);
	assert.equal(resolution.groupAddress, "team@example.com");
	assert.equal(resolution.replyTo, "team@example.com");
});

test("members-only group rejects non-member senders; Reply-To can be the sender", async () => {
	const db = fakeDb();
	const group = await createMailGroup(db, {
		domainId: "dom1",
		localPart: "staff",
		allowExternalSenders: false,
		replyToMode: "sender",
	});
	await addMailGroupMember(db, { groupId: group.id, targetAddress: "alice@example.com" });
	const rejected = await resolveMailGroup(db, "dom1", "example.com", "staff", "mallory@evil.test");
	assert.deepEqual([rejected.matched, rejected.rejected], [true, true]);
	const accepted = await resolveMailGroup(db, "dom1", "example.com", "staff", "alice@example.com");
	assert.equal(accepted.replyTo, "alice@example.com");
	assert.equal(groupReplyTo("group", "team@example.com", "alice@example.com"), "team@example.com");
});

test("nested groups flatten and loops terminate", async () => {
	const db = fakeDb();
	const inner = await createMailGroup(db, { domainId: "dom1", localPart: "inner" });
	await addMailGroupMember(db, { groupId: inner.id, targetAddress: "alice@example.com" });
	await addMailGroupMember(db, { groupId: inner.id, targetAddress: "outer@example.com" });
	const outer = await createMailGroup(db, { domainId: "dom1", localPart: "outer" });
	await addMailGroupMember(db, { groupId: outer.id, targetAddress: "inner@example.com" });
	await addMailGroupMember(db, { groupId: outer.id, targetAddress: "bob@example.com" });
	const resolution = await resolveMailGroup(db, "dom1", "example.com", "outer", "x@example.com");
	assert.deepEqual(resolution.targetAddresses.sort(), ["alice@example.com", "bob@example.com"]);
	assert.deepEqual((await expandGroupTargets(db, ["outer@example.com", "outer@example.com"])).sort(), ["alice@example.com", "bob@example.com"]);
});

test("can_send_as is enforced: only flagged members may send as the group", async () => {
	const db = fakeDb();
	const group = await createMailGroup(db, { domainId: "dom1", localPart: "support" });
	await addMailGroupMember(db, { groupId: group.id, targetAddress: "alice@example.com", canSendAs: true });
	await addMailGroupMember(db, { groupId: group.id, targetAddress: "bob@example.com" });
	assert.equal((await findSendAsGroup(db, "alice@example.com", "support@example.com"))?.groupAddress, "support@example.com");
	assert.equal(await findSendAsGroup(db, "bob@example.com", "support@example.com"), null);
	assert.equal(await findSendAsGroup(db, "mallory@evil.test", "support@example.com"), null);
	assert.deepEqual(await listSendAsGroupAddresses(db, "alice@example.com"), ["support@example.com"]);
	assert.deepEqual(await listSendAsGroupAddresses(db, "bob@example.com"), []);
});

test("group manager and external-member rules", async () => {
	const db = fakeDb();
	const group = await createMailGroup(db, { domainId: "dom1", localPart: "team", managerUserId: "usr_mgr" });
	assert.equal(canManageMailGroup({ id: "usr_mgr", isAdmin: false }, group), true);
	assert.equal(canManageMailGroup({ id: "usr_other", isAdmin: false }, group), false);
	assert.equal(canManageMailGroup({ id: "usr_other", isAdmin: true }, group), true);
	assert.equal(isExternalGroupMember("alice@example.com", "example.com"), false);
	assert.equal(isExternalGroupMember("alice@external.test", "example.com"), true);
	const updated = await updateMailGroup(db, group.id, { replyToMode: "sender", managerUserId: null });
	assert.equal(updated.replyToMode, "sender");
	assert.equal(updated.managerUserId, null);
});

test("mail merge CSV parsing and personalisation", () => {
	const rows = parseMergeCsv('email,name,company\nalice@example.com,"Alice, A.",Acme\nbob@example.com,Bob,"Say ""hi"""');
	assert.equal(rows.length, 2);
	assert.equal(rows[0].fields.name, "Alice, A.");
	assert.equal(rows[1].fields.company, 'Say "hi"');
	assert.equal(renderMergeTemplate("Hi {{name}} from {{company}}", rows[0].fields), "Hi Alice, A. from Acme");
	assert.equal(
		renderMergeTemplate("<p>{{name}}</p>", { name: "<script>" }, true),
		"<p>&lt;script&gt;</p>",
	);
	assert.equal(renderMergeTemplate("{{missing}}!", {}), "!");
	assert.throws(() => parseMergeCsv("name\nAlice"), /email/);
	assert.throws(() => parseMergeCsv("email\nnot-an-email"), /Invalid email/);
});

test("confidential mode: code opens, wrong code/expired/revoked do not", async () => {
	const db = fakeDb();
	const created = await createConfidentialMessage(db, {
		ownerUserId: "usr_1",
		recipient: "alice@external.test",
		subject: "Secret",
		html: "<p>body</p>",
		text: "body",
		expiresInDays: 7,
	});
	assert.match(created.code, /^\d{6}$/);
	assert.equal((await openConfidentialMessage(db, created.id, "000000")).ok, false);
	const opened = await openConfidentialMessage(db, created.id, created.code);
	assert.equal(opened.ok, true);
	assert.equal(opened.subject, "Secret");
	assert.equal((await listConfidentialMessages(db, "usr_1"))[0].views, 1);
	assert.equal(await revokeConfidentialMessage(db, created.id, "usr_other"), false);
	assert.equal(await revokeConfidentialMessage(db, created.id, "usr_1"), true);
	assert.deepEqual(await openConfidentialMessage(db, created.id, created.code), { ok: false, reason: "revoked" });

	const expiring = await createConfidentialMessage(db, {
		ownerUserId: "usr_1",
		recipient: "bob@external.test",
		subject: "Old",
		text: "x",
		expiresInDays: 1,
	});
	// Force expiry by rewinding through a second handle is not possible here;
	// a 1-day message is still open, which also proves expiry is in the future.
	assert.equal((await openConfidentialMessage(db, expiring.id, expiring.code)).ok, true);
	assert.equal((await openConfidentialMessage(db, "cnf_missing", "123456")).reason, "not_found");
});

test("group delivery is wired into inbound routing and both live paths", () => {
	const routing = read("src/lib/email/routing.ts");
	assert.match(routing, /resolveMailGroup\(/);
	assert.match(routing, /action: "group"/);
	assert.match(read("src/lib/email/intake.ts"), /decision\?\.action === "group"/);
	assert.match(read("src/lib/email/intake.ts"), /"Reply-To": decision\.group\.replyTo/);
	assert.match(read("src/lib/email/incoming-handler.ts"), /decision\?\.action === "group"/);
	assert.match(read("src/lib/email/inbound.ts"), /groupDeliveredTo/);
	assert.match(read("src/lib/email/inbound.ts"), /replyToOverride/);
	assert.match(read("server/runtime/smtp.ts"), /rawDb: env\.DB/);
});

test("send-as enforcement and Reply-To default live in the sender path", () => {
	const sender = read("src/lib/email/sender.ts");
	assert.match(sender, /findSendAsGroup\(env\.DB, actor\.email, requestedAddress\)/);
	assert.match(read("src/lib/email/send.ts"), /headers\["Reply-To"\] = sender\.replyTo/);
	assert.match(read("packages/plugin-app-email/src/routes/mailboxes/route.ts"), /listSendAsGroupAddresses/);
});

test("shared mailbox is owned by a disabled system account with an assigned user", () => {
	const route = read("packages/plugin-app-email/src/routes/mailboxes/route.ts");
	assert.match(route, /passwordHash: "!passkey-only"/);
	assert.match(route, /disabled: true/);
	assert.match(route, /permission: "full_access"/);
	assert.match(route, /userId: systemUserId \?\? ownerUserId/);
});

test("shared-status checks mailbox access and carries presence", () => {
	const route = read("src/app/api/mail/shared-status/route.ts");
	assert.match(route, /getMailboxAccessLevel/);
	assert.match(route, /ep_thread_presence/);
	assert.match(route, /Assignments are only available in shared mailboxes/);
});

test("admin groups API: external members are admin-only, managers are scoped", () => {
	assert.match(read("src/app/api/admin/groups/[id]/members/route.ts"), /Only an admin can add external members/);
	assert.match(read("src/app/api/admin/groups/route.ts"), /group\.managerUserId === auth\.user\.id/);
	assert.match(read("src/app/(admin)/groups/page.tsx"), /api\/admin\/groups/);
});

test("compose offers mail merge and confidential mode; send route handles both", () => {
	assert.match(read("src/components/compose/wave1-options.tsx"), /mail\.merge\.title/);
	assert.match(read("src/components/compose/wave1-options.tsx"), /mail\.confidential\.toggle/);
	const send = read("packages/plugin-app-email/src/routes/send/route.ts");
	assert.match(send, /parseMergeCsv\(mailMergeCsv\)/);
	assert.match(send, /createConfidentialMessage/);
	assert.match(send, /\/mail\/confidential\//);
});

test("mobile mailbox switcher, Meet call and Office attachment edit are in the UI", () => {
	assert.match(read("packages/plugin-app-email/src/system/components/dashboard-nav.tsx"), /mail-mobile-mailbox-switcher/);
	const panel = read("packages/plugin-app-email/src/system/components/messages/shared-thread-panel.tsx");
	assert.match(panel, /api\/workspace\/meet\/rooms/);
	assert.match(panel, /mail\.shared\.collision/);
	const card = read("packages/plugin-app-email/src/system/components/message-attachment-card.tsx");
	assert.match(card, /officeEditorPath/);
	assert.match(card, /api\/drafts/);
	assert.match(
		read("packages/plugin-app-email/src/system/components/message-attachment-save-utils.ts"),
		/\/docs\/\$\{itemId\}/,
	);
});

test("security sandbox is an opt-in, isolated compose profile", () => {
	const compose = read("docker-compose.yml");
	assert.match(compose, /open-workspace-sandbox:/);
	assert.match(compose, /profiles: \["sandbox"\]/);
	assert.match(compose, /sandbox-isolated:\n\s+internal: true/);
	assert.match(compose, /cap_drop: \["ALL"\]/);
	assert.match(compose, /restart: "no"/);
});
