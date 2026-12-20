import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
	isWorkspaceMediaContextEnabled,
	WORKSPACE_KIND_MODULE,
	WORKSPACE_MEDIA_MODULES,
} from "../src/lib/workspace/modules.ts";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

/** D1-shaped fake whose module table holds exactly `rows`. */
function fakeDb(rows) {
	return {
		prepare() {
			return {
				async run() {
					return { meta: { changes: 0 } };
				},
				async all() {
					return { results: rows };
				},
			};
		},
	};
}

test("workspace kinds map to their owning module", () => {
	assert.deepEqual(
		{ ...WORKSPACE_KIND_MODULE },
		{ doc: "docs", sheet: "sheets", slide: "slides", form: "forms", task: "tasks", keep: "keep", chat: "chat", mind: "mind" },
	);
	assert.ok(WORKSPACE_MEDIA_MODULES.includes("meet"), "Meet chat images use the media pipeline");
});

test("media context gate follows the context module, with the Meet exception", async () => {
	const meetOnly = fakeDb([{ module_id: "meet", enabled: 1 }]);
	assert.equal(await isWorkspaceMediaContextEnabled(meetOnly, "chat", "meet:abcd-efgh"), true, "Meet images work while Chat is off");
	assert.equal(await isWorkspaceMediaContextEnabled(meetOnly, "chat", "room-1"), false, "chat images need Chat");
	assert.equal(await isWorkspaceMediaContextEnabled(meetOnly, "doc", "file-1"), false, "doc images need Docs");
	assert.equal(await isWorkspaceMediaContextEnabled(meetOnly, null), true, "no context: one media module is enough");

	const none = fakeDb([]);
	assert.equal(await isWorkspaceMediaContextEnabled(none, null), false, "all modules off: pipeline closed");
	assert.equal(await isWorkspaceMediaContextEnabled(none, "keep", null), false);
});

test("editor file routes gate signed-in users, not only share sessions", () => {
	const files = read("src/app/api/workspace/files/route.ts");
	assert.match(files, /isWorkspaceModuleEnabled\(env\.DB, WORKSPACE_KIND_MODULE\[parsed\.data\.kind\]\)/, "create is gated by kind");
	assert.match(files, /enabledModules\[WORKSPACE_KIND_MODULE\[kind\]\]/, "recent list hides disabled kinds");

	const file = read("src/app/api/workspace/files/[id]/route.ts");
	assert.doesNotMatch(file, /if \(share && !\(await isWorkspaceModuleEnabled/, "GET gate is not share-only");
	assert.doesNotMatch(file, /if \(share\) \{\s*const fileKind/, "PUT gate is not share-only");
	assert.match(file, /classifiedKind && !\(await isWorkspaceModuleEnabled/, "unclassified Craft files stay ungated here");

	const chart = read("src/app/api/workspace/files/[id]/chart/route.ts");
	assert.match(chart, /isWorkspaceModuleEnabled\(env\.DB, "sheets"\)/, "linked-chart data needs Sheets");
});

test("previously ungated workspace routes check their module", () => {
	assert.match(read("src/app/api/workspace/mini-calendar/route.ts"), /isWorkspaceModuleEnabled\(env\.DB, "calendar"\)/);
	assert.match(read("src/app/api/workspace/keep/image/route.ts"), /isWorkspaceModuleEnabled\(env\.DB, "keep"\)/);
	assert.match(read("src/app/api/workspace/chat/attachments/[id]/route.ts"), /row\.room_id\.startsWith\("meet:"\) \? "meet" : "chat"/);
	assert.match(read("src/app/api/workspace/chat/messages/route.ts"), /export async function DELETE[\s\S]*isWorkspaceModuleEnabled\(env\.DB, "chat"\)/);
	assert.match(read("src/app/api/workspace/templates/route.ts"), /WORKSPACE_KIND_MODULE\[parsed\.data\.kind\]/);
	assert.match(read("src/app/api/workspace/media/generate/route.ts"), /isWorkspaceMediaContextEnabled/);
	assert.match(read("src/app/api/workspace/media/route.ts"), /isWorkspaceMediaContextEnabled/);
	assert.match(read("src/app/api/workspace/media/search/route.ts"), /isWorkspaceMediaContextEnabled/);
	assert.match(read("src/app/api/workspace/heading-presets/route.ts"), /isWorkspaceModuleEnabled\(env\.DB, "docs"\)/);
});

test("search and file mentions never link into a disabled module", () => {
	const search = read("src/app/api/workspace/search/route.ts");
	assert.match(search, /enabledModules\.mail/);
	assert.match(search, /enabledModules\.calendar/);
	assert.match(search, /enabledModules\.contacts/);
	assert.match(search, /docKind && enabledModules\[WORKSPACE_KIND_MODULE\[docKind\]\]/);
	const mentions = read("src/app/api/workspace/file-mentions/route.ts");
	assert.match(mentions, /docKind && enabledModules\[WORKSPACE_KIND_MODULE\[docKind\]\]/);
});

test("heading presets cannot overwrite another user's preset and run on MySQL", () => {
	const route = read("src/app/api/workspace/heading-presets/route.ts");
	assert.doesNotMatch(route, /ON CONFLICT/, "raw ON CONFLICT breaks MySQL");
	assert.match(route, /existing\.owner_id !== user\.id/);
	assert.match(route, /WHERE id = \? AND owner_id = \?/);
});

test("deletes report a missing row instead of silent success", () => {
	for (const path of [
		"src/app/api/workspace/keep/route.ts",
		"src/app/api/workspace/heading-presets/route.ts",
	]) {
		assert.match(read(path), /result\.meta\?\.changes/, `${path} checks the delete result`);
	}
	// Chat delete first proves the message is the caller's own (404 otherwise),
	// then removes the thread and its reactions.
	const chatDelete = read("src/app/api/workspace/chat/messages/route.ts");
	assert.match(chatDelete, /SELECT id FROM ep_chat_messages WHERE id = \? AND user_id = \?/);
	assert.match(chatDelete, /Message not found/);
});

test("drive version size is BIGINT with a widening path for existing tables", () => {
	const versions = read("src/lib/drive/versions.ts");
	assert.match(versions, /size BIGINT NOT NULL DEFAULT 0/);
	assert.doesNotMatch(versions, /size INTEGER/);
	assert.match(versions, /ALTER COLUMN size TYPE BIGINT/);
	assert.match(versions, /MODIFY size BIGINT/);
});

test("raw upserts spell the conflict clause per dialect (MySQL has no ON CONFLICT)", () => {
	const helper = read("src/lib/upsert.ts");
	assert.match(helper, /schemaDialect\(\) === "mysql"/);
	assert.match(helper, /ON DUPLICATE KEY UPDATE/);
	assert.match(helper, /VALUES\(\$\{column\}\)/);
	assert.match(helper, /ON CONFLICT \(\$\{conflictColumns\.join/);
	assert.match(helper, /Invalid SQL identifier/, "identifiers are validated, values are bound");
	// The dialect-aware helper (and the older rag/store upsert) are the only
	// places raw conflict syntax may appear in lib/api code.
	for (const path of [
		"src/lib/compose/preferences.ts",
		"src/lib/workspace/ai-image.ts",
		"src/app/api/admin/quotas/route.ts",
		"src/app/api/profile/theme/route.ts",
		"src/app/api/profile/assistant-panel/route.ts",
		"src/app/api/profile/side-panel/route.ts",
		"src/app/api/workspace/heading-presets/route.ts",
	]) {
		assert.doesNotMatch(read(path), /ON CONFLICT/, `${path} still has raw ON CONFLICT`);
		assert.match(read(path), /upsertRow|owner_id/, `${path} uses the shared upsert or an owner-checked write`);
	}
});

test("media generation input is bounded", () => {
	const generate = read("src/app/api/workspace/media/generate/route.ts");
	assert.match(generate, /readJsonBody\(request, 16 \* 1024\)/);
	assert.match(generate, /prompt\.length > 2000/);
});
