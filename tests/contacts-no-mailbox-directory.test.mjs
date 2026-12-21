import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => readFileSync(join(root, path), "utf8");

// Production QA 2026-12-21 (Mail module off, OpenContacts on):
// 1. "Add contact" was disabled with no mailbox selected, and the list never
//    loaded — contacts are user-scoped, so no mailbox must mean the signed-in
//    user's own address book, not a dead end.
// 2. Org Directory was always empty: the API returned { directory } while
//    both clients read data.entries.

test("contacts API: mailboxId is optional, own address book without it", () => {
	const route = read("packages/plugin-app-contacts/src/routes/contacts.ts");
	assert.match(route, /if \(!mailboxId\) return \{ ownerUserId: user\.id, isOwner: true, mailboxId: null \}/);
	assert.doesNotMatch(route, /!body\.mailboxId/);
	assert.doesNotMatch(route, /Mailbox and contact are required/);
	// A named mailbox keeps the access check + delegate filtering.
	assert.match(route, /getMailboxAccessLevel\(db, user, mailboxId\)/);
	assert.match(route, /delegateMayTouch/);
	for (const level of ['"read"', '"manage"']) assert.ok(route.includes(level), level);

	const avatar = read("packages/plugin-app-contacts/src/routes/avatar/route.ts");
	assert.match(avatar, /if \(!mailboxId\) return \{ ownerUserId: user\.id, isOwner: true, mailboxId: null \}/);
	assert.doesNotMatch(avatar, /!mailboxId \|\| !email/);
});

test("contacts page: Add and list work with no mailbox selected", () => {
	const page = read("packages/plugin-app-contacts/src/components/contacts-page.tsx");
	assert.doesNotMatch(page, /disabled=\{!mailboxId\}/);
	assert.doesNotMatch(page, /addNeedsMailbox/);
	assert.match(page, /enabled: tab === "contacts"/);
	const utils = read("packages/plugin-app-contacts/src/components/contacts-page-utils.ts");
	assert.match(utils, /if \(mailboxId\) params\.set\("mailboxId", mailboxId\)/);
	assert.doesNotMatch(utils, /\{ mailboxId,/);
});

test("org directory: API returns entries (the key both clients read)", () => {
	const route = read("src/app/api/contacts/directory/route.ts");
	assert.match(route, /\{ entries: page, directory: page \}/);
	// Workspace members only: disabled/deleted accounts stay out.
	assert.match(route, /eq\(users\.disabled, false\)/);
	assert.match(route, /isNull\(users\.deletedAt\)/);
	const page = read("packages/plugin-app-contacts/src/components/contacts-page.tsx");
	assert.match(page, /data\.entries/);
});
