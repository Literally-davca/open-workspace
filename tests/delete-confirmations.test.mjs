import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => readFileSync(join(root, path), "utf8");

// Every DELETE call in these module UIs must sit behind a confirm dialog;
// soft deletes (warehouse archive, mind trash) must offer Undo/restore, and
// hard deletes must say they are permanent in the confirm text.
test("OpenTables/OpenDashboards/OpenWarehouse deletes confirm first", () => {
	const tables = read("src/app/tables/[baseId]/page.tsx");
	for (const key of ["confirmDeleteRecord", "confirmDeleteView", "confirmRemoveMember", "confirmDeleteTable", "confirmDeleteBase", "confirmDeleteField"]) {
		assert.match(tables, new RegExp(`window\\.confirm\\(t\\("tables\\.${key}"\\)\\)`), key);
	}
	const dashboards = read("src/app/dashboards/[dashboardId]/page.tsx");
	for (const key of ["confirmRemoveMember", "confirmRemoveWidget", "confirmDelete"]) {
		assert.match(dashboards, new RegExp(`window\\.confirm\\(t\\("dashboards\\.${key}"\\)\\)`), key);
	}
	const warehouse = read("src/app/warehouse/page.tsx");
	assert.match(warehouse, /window\.confirm\(t\("warehouse\.confirmDelete", \{ name: item\.sku \}\)\)/);
	assert.match(warehouse, /window\.confirm\(t\("warehouse\.confirmDelete", \{ name: warehouse\.code \}\)\)/);
	assert.match(warehouse, /window\.confirm\(t\("warehouse\.confirmDelete", \{ name: location\.code \}\)\)/);
	assert.match(warehouse, /window\.confirm\(t\("warehouse\.confirmRemoveMember"\)\)/);
	// Archived (soft-deleted) warehouse rows: Undo toast + Restore buttons.
	assert.match(warehouse, /showUndoToast\(t\("warehouse\.archivedDone"\), t\("warehouse\.undo"\)/);
	assert.match(warehouse, /warehouse\.restore/);
	assert.match(warehouse, /archived: false/);
});

test("hard deletes warn they are permanent; soft deletes say restorable", () => {
	for (const path of ["src/lib/tables/i18n.ts", "src/lib/dashboards/i18n.ts"]) {
		const strings = read(path);
		assert.match(strings, /Permanently delete/, path);
		assert.match(strings, /Trvale smazat/, path);
		assert.match(strings, /cannot be undone/, path);
		assert.match(strings, /nelze vrátit zpět/, path);
	}
	const warehouse = read("src/lib/warehouse/i18n.ts");
	assert.match(warehouse, /archived instead \(restorable\); without history the deletion is permanent/);
	assert.match(warehouse, /bez historie je smazání trvalé/);
});

test("OpenMind map delete goes to Drive trash with confirm + Undo, owner only", () => {
	const route = read("src/app/api/mind/maps/[id]/route.ts");
	assert.match(route, /export async function DELETE/);
	assert.match(route, /trashedAt: new Date\(\)/);
	assert.match(route, /Only the owner can delete/);
	assert.match(route, /export async function PATCH/);
	assert.match(route, /trashedAt: null/);
	for (const path of ["src/app/mind/page.tsx", "src/app/mind/[id]/page.tsx"]) {
		const page = read(path);
		assert.match(page, /window\.confirm\(t\("mind\.confirmDeleteMap"/, path);
		assert.match(page, /showUndoToast\(t\("mind\.trashed"\), t\("mind\.undo"\)/, path);
		assert.match(page, /method: "DELETE"/, path);
		assert.match(page, /trashed: false/, path);
	}
	// Shared maps get no delete button in the list; detail is owner-only.
	assert.match(read("src/app/mind/page.tsx"), /!map\.shared/);
	assert.match(read("src/app/mind/[id]/page.tsx"), /isOwner && doc/);
});
