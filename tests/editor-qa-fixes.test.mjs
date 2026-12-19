import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const built = await build({
	stdin: {
		contents: `export { recordDriveVersion, listDriveVersions } from "./src/lib/drive/versions.ts";`,
		resolveDir: root,
		sourcefile: "editor-qa-entry.ts",
	},
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node24",
	write: false,
	logLevel: "silent",
});
const { recordDriveVersion, listDriveVersions } = await import(
	`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString("base64")}`
);

/** Minimal in-memory stand-in for the D1 prepare/bind/first/run/all surface. */
function fakeDb() {
	const rows = [];
	return {
		rows,
		prepare(sql) {
			return {
				bind(...args) {
					return {
						async run() {
							if (sql.startsWith("INSERT INTO ep_drive_versions")) {
								const [id, item_id, sha256, object_key, size, content_type, message, created_by, created_at] = args;
								rows.push({ id, item_id, sha256, object_key, size, content_type, message, created_by, created_at });
							} else if (sql.startsWith("UPDATE ep_drive_versions")) {
								const [sha256, object_key, size, content_type, message, created_at, id] = args;
								Object.assign(rows.find((r) => r.id === id), { sha256, object_key, size, content_type, message, created_at });
							}
							return {};
						},
						async first() {
							const mine = rows.filter((r) => r.item_id === args[0]).sort((a, b) => b.created_at - a.created_at);
							return mine[0] ?? null;
						},
						async all() {
							const mine = rows.filter((r) => r.item_id === args[0]).sort((a, b) => b.created_at - a.created_at);
							return { results: mine };
						},
					};
				},
				async run() {
					return {};
				},
			};
		},
	};
}

const fakeBucket = () => {
	const store = new Map();
	return {
		store,
		async head(key) {
			return store.has(key) ? {} : null;
		},
		async put(key, bytes) {
			store.set(key, bytes);
		},
	};
};

const save = (db, bucket, text, extra = {}) =>
	recordDriveVersion(db, bucket, {
		itemId: "file-1",
		bytes: new TextEncoder().encode(text),
		contentType: "text/plain",
		createdBy: "user-1",
		message: "Saved version",
		coalesceWindowMs: 10 * 60_000,
		...extra,
	});

test("autosave versions coalesce within the window instead of flooding history", async () => {
	const db = fakeDb();
	const bucket = fakeBucket();
	const first = await save(db, bucket, "draft one");
	const second = await save(db, bucket, "draft one, edited");
	const third = await save(db, bucket, "draft one, edited again");
	assert.equal(second.id, first.id);
	assert.equal(third.id, first.id);
	assert.equal(db.rows.length, 1);
	const versions = await listDriveVersions(db, "file-1");
	assert.equal(versions.length, 1);
	assert.equal(versions[0].sha256, third.sha256);
});

test("coalescing never folds another user's save or a non-autosave version", async () => {
	const db = fakeDb();
	const bucket = fakeBucket();
	await save(db, bucket, "mine");
	await save(db, bucket, "theirs", { createdBy: "user-2" });
	await save(db, bucket, "restored", { message: "Restored version" });
	assert.equal(db.rows.length, 3);
});

test("without a coalesce window every save is its own version (WebDAV/restore)", async () => {
	const db = fakeDb();
	const bucket = fakeBucket();
	await save(db, bucket, "one", { coalesceWindowMs: undefined });
	await save(db, bucket, "two", { coalesceWindowMs: undefined });
	assert.equal(db.rows.length, 2);
});

test("editor header: title cannot collapse, toolbar wraps, dates are localized", () => {
	const header = readFileSync(join(root, "src/components/workspace/editor-header.tsx"), "utf8");
	assert.match(header, /w-32 min-w-16 flex-1 truncate[^\"]*sm:w-60 sm:min-w-24/);
	assert.match(header, /flex-wrap items-start/);
	assert.match(header, /flex max-w-full flex-nowrap[^"]*overflow-x-auto[^"]*sm:flex-wrap sm:overflow-x-visible/);
	assert.match(header, /locale === "en" \? "en-GB" : locale === "cs" \? "cs-CZ"/);
	assert.doesNotMatch(header, /toLocaleString\(locale\)/);
});

test("move to trash navigates with a toast instead of a confirm dialog", () => {
	for (const file of ["docs-editor.tsx", "slides-editor.tsx", "sheets-editor.tsx"]) {
		const src = readFileSync(join(root, "src/components/workspace", file), "utf8");
		assert.match(src, /trashEditorFile\(/, file);
		assert.doesNotMatch(src, /window\.confirm\(t\("drive\.moveToTrash"\)/, file);
	}
	const hub = readFileSync(join(root, "src/components/workspace/workspace-hub.tsx"), "utf8");
	assert.match(hub, /consumeEditorFlash/);
	assert.match(hub, /drive\.undo/);
});

test("slides theme applies to all slides and renaming never overwrites the first slide title", () => {
	const src = readFileSync(join(root, "src/components/workspace/slides-editor.tsx"), "utf8");
	assert.match(src, /slidesRef\.current\.map\(\(slide\) => \(\{ \.\.\.slide, bg \}\)\)/);
	assert.match(src, /onClick: \(\) => applyTheme\(bgKey\)/);
	assert.match(src, /onClick=\{\(\) => applyTheme\(bgKey\)\}/);
	assert.doesNotMatch(src, /syncFirst/);
});

test("side-panel show button sits fully inside the viewport", () => {
	const src = readFileSync(join(root, "src/components/workspace/workspace-side-panel.tsx"), "utf8");
	assert.match(src, /right-\[calc\(env\(safe-area-inset-right\)\+0\.75rem\)\]/);
	assert.doesNotMatch(src, /rounded-l-full border border-r-0/);
});
