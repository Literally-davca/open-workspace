import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = mkdtempSync(join(tmpdir(), "mailflare-warehouse-"));
after(() => rmSync(dir, { recursive: true, force: true }));
await build({
	entryPoints: {
		core: join(root, "src/lib/warehouse/core.ts"),
		i18n: join(root, "src/lib/warehouse/i18n.ts"),
		service: join(root, "src/lib/warehouse/service.ts"),
	},
	outdir: dir,
	outExtension: { ".js": ".mjs" },
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node22",
	alias: { "@": join(root, "src") },
	logLevel: "silent",
});
const core = await import(pathToFileURL(join(dir, "core.mjs")).href);
const i18n = await import(pathToFileURL(join(dir, "i18n.mjs")).href);
const service = await import(pathToFileURL(join(dir, "service.mjs")).href);

/* ------------------------------------------------------------------- core */

test("EAN-13 check digit validation", () => {
	assert.equal(core.isValidEan13("5901234123457"), true);
	assert.equal(core.isValidEan13("5901234123458"), false);
	assert.equal(core.isValidEan13("590123412345"), false);
	assert.equal(core.isValidEan13("590123412345a"), false);
	assert.equal(core.ean13CheckDigit("590123412345"), 7);
	assert.deepEqual(core.cleanEan("5901 234-123457"), { ok: true, value: "5901234123457" });
	assert.deepEqual(core.cleanEan(""), { ok: true, value: null });
	assert.equal(core.cleanEan("5901234123458").ok, false);
	assert.equal(core.cleanEan("12345").ok, false);
});

test("EAN-13 and Code 128 bar encoders", () => {
	const ean = core.ean13Runs("5901234123457");
	assert.equal(ean.reduce((sum, [, width]) => sum + width, 0), 95);
	assert.equal(ean[0][0], true);
	assert.equal(core.ean13Runs("5901234123458"), null);
	// Every Code 128 pattern is 6 widths summing to 11 (stop: 7 widths, 13), all unique.
	assert.equal(core.CODE128_PATTERNS.length, 107);
	assert.equal(new Set(core.CODE128_PATTERNS).size, 107);
	for (const [index, pattern] of core.CODE128_PATTERNS.entries()) {
		const sum = [...pattern].reduce((total, digit) => total + Number(digit), 0);
		if (index === 106) assert.equal(sum, 13);
		else {
			assert.equal(pattern.length, 6, pattern);
			assert.equal(sum, 11, pattern);
		}
	}
	const code128 = core.code128Runs("SKU-1");
	assert.ok(code128.length > 0);
	// Start B (104) + 5 chars + checksum + stop: 7 symbols, stop is 13 modules.
	assert.equal(code128.reduce((sum, [, width]) => sum + width, 0), 7 * 11 + 13);
	assert.equal(core.code128Checksum("A"), (104 + 33) % 103);
	assert.equal(core.code128Runs("příliš"), null);
	assert.equal(core.itemBarcode({ sku: "ABC", ean: "5901234123457" }).kind, "ean13");
	assert.equal(core.itemBarcode({ sku: "ABC", ean: null }).kind, "code128");
	const svg = core.barcodeSvgPath(ean, 2, 64);
	assert.equal(svg.width, 190);
	assert.match(svg.path, /^M0 0h2v64h-2z/);
});

test("quantities are integer milli-units, prices integer cents", () => {
	assert.deepEqual(core.parseQtyMilli("12", "pcs"), { ok: true, value: 12000 });
	assert.deepEqual(core.parseQtyMilli("1,5", "kg"), { ok: true, value: 1500 });
	assert.deepEqual(core.parseQtyMilli(2.25, "l"), { ok: true, value: 2250 });
	assert.deepEqual(core.parseQtyMilli("-3", "pcs"), { ok: true, value: -3000 });
	assert.equal(core.parseQtyMilli("1.5", "pcs").ok, false);
	assert.equal(core.parseQtyMilli("1.0001", "kg").ok, false);
	assert.equal(core.parseQtyMilli("abc", "kg").ok, false);
	assert.equal(core.parseQtyMilli("", "kg").ok, false);
	assert.equal(core.formatQtyMilli(1500), "1.5");
	assert.equal(core.formatQtyMilli(-3000), "-3");
	assert.equal(core.formatQtyMilli(1), "0.001");
	assert.deepEqual(core.parsePriceCents("199,90"), { ok: true, value: 19990 });
	assert.deepEqual(core.parsePriceCents(""), { ok: true, value: null });
	assert.equal(core.parsePriceCents("1.234").ok, false);
	assert.equal(core.parsePriceCents("-5").ok, false);
	assert.equal(core.formatPriceCents(19990), "199.90");
	assert.equal(core.formatPriceCents(null), "");
});

test("item and movement input validation fails closed", () => {
	assert.equal(core.validateItemInput({ sku: "has space", name: "X" }).ok, false);
	assert.equal(core.validateItemInput({ sku: "A-1", name: "X", ean: "5901234123458" }).ok, false);
	assert.equal(core.validateItemInput({ sku: "A-1", name: "X", unit: "parsecs" }).ok, false);
	const item = core.validateItemInput({ sku: "A-1", name: "Widget", ean: "5901234123457", unit: "kg", minStock: "2,5", price: "10.50" });
	assert.equal(item.ok, true);
	assert.equal(item.value.minStockMilli, 2500);
	assert.equal(item.value.priceCents, 1050);
	assert.equal(item.value.currency, "CZK");

	const base = { itemId: "i1", warehouseId: "w1" };
	assert.equal(core.validateMovementInput({ ...base, kind: "receipt", qty: "-1" }, "pcs").ok, false);
	assert.equal(core.validateMovementInput({ ...base, kind: "issue", qty: "0" }, "pcs").ok, false);
	assert.equal(core.validateMovementInput({ ...base, kind: "correction", qty: "-2" }, "pcs").ok, false, "correction needs a reason");
	assert.equal(core.validateMovementInput({ ...base, kind: "transfer_out", qty: "1" }, "pcs").ok, false, "manual kinds only");
	const issue = core.validateMovementInput({ ...base, kind: "issue", qty: "3" }, "pcs");
	assert.equal(issue.value.qtyMilli, -3000);
	const correction = core.validateMovementInput({ ...base, kind: "correction", qty: "-2", reason: "damaged" }, "pcs");
	assert.equal(correction.value.qtyMilli, -2000);
});

test("transfer and stocktake state machines", () => {
	assert.deepEqual(core.transferCanTransition("draft", "send"), { ok: true, value: "sent" });
	assert.equal(core.transferCanTransition("draft", "receive").ok, false);
	assert.deepEqual(core.transferCanTransition("sent", "receive"), { ok: true, value: "received" });
	assert.deepEqual(core.transferCanTransition("sent", "cancel"), { ok: true, value: "cancelled" });
	assert.equal(core.transferCanTransition("received", "cancel").ok, false);
	assert.deepEqual(core.stocktakeCanTransition("counting", "approve"), { ok: true, value: "approved" });
	assert.equal(core.stocktakeCanTransition("approved", "count").ok, false);
});

test("alerts: low stock, expiry, stale", () => {
	const now = Date.UTC(2026, 11, 21);
	const alerts = core.computeAlerts({
		items: [
			{ id: "i1", sku: "LOW", name: "Low", unit: "pcs", minStockMilli: 5000, archived: false },
			{ id: "i2", sku: "EXP", name: "Expiring", unit: "pcs", minStockMilli: 0, archived: false },
			{ id: "i3", sku: "OLD", name: "Stale", unit: "pcs", minStockMilli: 0, archived: false },
			{ id: "i4", sku: "GONE", name: "Archived", unit: "pcs", minStockMilli: 5000, archived: true },
		],
		stock: [
			{ itemId: "i1", warehouseId: "w1", batch: "", expiryDate: "", qtyMilli: 3000 },
			{ itemId: "i2", warehouseId: "w1", batch: "B1", expiryDate: "2026-12-25", qtyMilli: 2000 },
			{ itemId: "i2", warehouseId: "w1", batch: "B0", expiryDate: "2026-12-01", qtyMilli: 1000 },
			{ itemId: "i3", warehouseId: "w1", batch: "", expiryDate: "", qtyMilli: 9000 },
		],
		lastMovementAt: new Map([["i1", now], ["i2", now], ["i3", now - 120 * 86_400_000]]),
		now,
	});
	assert.deepEqual(alerts.map((alert) => alert.kind), ["expired", "low_stock", "expiring", "stale"]);
	assert.equal(alerts.find((alert) => alert.kind === "expiring").daysLeft, 4);
});

test("CSV item/stock parsing with per-row errors", () => {
	const items = core.itemsFromCsv("sku,name,ean,unit,min_stock\nA-1,Widget,5901234123457,pcs,5\nBAD EAN,Nope,5901234123458,pcs,0\n");
	assert.equal(items.ok, true);
	assert.equal(items.value.rows.length, 1);
	assert.equal(items.value.errors.length, 1);
	assert.equal(core.itemsFromCsv("sku,unknown\nA,1\n").ok, false);
	const semicolon = core.itemsFromCsv("sku;name\nA-2;Gadget\n");
	assert.equal(semicolon.value.rows[0].sku, "A-2");
	const stock = core.stockFromCsv("sku,warehouse_code,location_code,qty\nA-1,MAIN,A1,12\n,MAIN,,3\n");
	assert.equal(stock.value.rows.length, 1);
	assert.equal(stock.value.errors.length, 1);
	assert.match(core.toCsv(["a"], [["x,y"]]), /"x,y"/);
});

test("i18n has the same keys in EN and CS", () => {
	assert.deepEqual(Object.keys(i18n.WAREHOUSE_STRINGS.cs).sort(), Object.keys(i18n.WAREHOUSE_STRINGS.en).sort());
	assert.equal(i18n.warehouseText("cs", "warehouse.role.keeper"), "Skladník");
	assert.equal(i18n.warehouseText("en", "warehouse.counts", { warehouses: 2, items: 3, stockRows: 4, alerts: 1 }), "2 warehouse(s) · 3 item(s) · 4 stock row(s) · 1 alert(s)");
});

/* --------------------------------------------------------- service on SQLite */

function makeDb() {
	const sqlite = new DatabaseSync(":memory:");
	sqlite.exec(`
		CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT, name TEXT, role TEXT DEFAULT 'user', disabled INTEGER DEFAULT 0, deleted_at INTEGER);
		INSERT INTO users VALUES
			('admin','admin@example.com','Admin','admin',0,NULL),
			('keeper','keeper@example.com','Keeper','user',0,NULL),
			('manager','manager@example.com','Manager','user',0,NULL),
			('reader','reader@example.com','Reader','user',0,NULL);
	`);
	const wrap = (sql, args = []) => ({
		bind: (...next) => wrap(sql, next),
		first: async () => sqlite.prepare(sql).get(...args) ?? null,
		all: async () => ({ results: sqlite.prepare(sql).all(...args) }),
		run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...args).changes) } }),
	});
	return { db: { prepare: (sql) => wrap(sql) }, sqlite };
}

const admin = { id: "admin", email: "admin@example.com", name: "Admin", role: "admin" };
const keeper = { id: "keeper", email: "keeper@example.com", name: "Keeper", role: "user" };
const manager = { id: "manager", email: "manager@example.com", name: "Manager", role: "user" };
const reader = { id: "reader", email: "reader@example.com", name: "Reader", role: "user" };

test("service: roles, ledger, transfers, stocktake, alerts, CSV", async () => {
	const { db, sqlite } = makeDb();

	// Reader cannot create master data or record movements; admin grants roles.
	await assert.rejects(() => service.createWarehouse(db, reader, { code: "MAIN", name: "Main" }), /manager role/);
	await assert.rejects(() => service.setMember(db, keeper, { email: "keeper@example.com", role: "keeper" }), /administrator/);
	await service.setMember(db, admin, { email: "keeper@example.com", role: "keeper" });
	await service.setMember(db, admin, { email: "manager@example.com", role: "manager" });
	assert.equal(await service.warehouseAccess(db, keeper), "keeper");
	assert.equal(await service.warehouseAccess(db, reader), "reader");
	await assert.rejects(() => service.setMember(db, admin, { email: "admin@example.com", role: "keeper" }), /already manage/);
	await assert.rejects(() => service.setMember(db, admin, { email: "nobody@example.com", role: "keeper" }), /No active/);

	// Warehouses + locations (manager), duplicate codes refused.
	const main = await service.createWarehouse(db, manager, { code: "MAIN", name: "Main warehouse" });
	const branch = await service.createWarehouse(db, manager, { code: "BRANCH", name: "Branch" });
	await assert.rejects(() => service.createWarehouse(db, manager, { code: "main", name: "Dupe" }), /already used/);
	const shelf = await service.createLocation(db, manager, main.id, { code: "A-R3-S2", zone: "A", rack: "R3", shelf: "S2", bin: "B7" });
	assert.equal(shelf.label, "A-R3-S2 (A / R3 / S2 / B7)");
	await assert.rejects(() => service.createLocation(db, keeper, main.id, { code: "X1" }), /manager role/);

	// Items: EAN validated + unique, SKU unique.
	const widget = await service.createItem(db, manager, {
		sku: "WID-1", name: "Widget", ean: "5901234123457", unit: "pcs", minStock: "5", price: "199,90",
	});
	assert.equal(widget.priceCents, 19990);
	await assert.rejects(() => service.createItem(db, manager, { sku: "WID-2", name: "Dupe EAN", ean: "5901234123457" }), /already belongs/);
	await assert.rejects(() => service.createItem(db, manager, { sku: "wid-1", name: "Dupe SKU" }), /already used/);
	const milk = await service.createItem(db, manager, { sku: "MILK-1", name: "Milk", unit: "l", trackBatch: true });

	// Ledger: receipt/issue/correction, never below zero, reader cannot write.
	await assert.rejects(
		() => service.recordMovement(db, reader, { itemId: widget.id, warehouseId: main.id, kind: "receipt", qty: "1" }),
		/keeper role/,
	);
	const receipt = await service.recordMovement(db, keeper, {
		itemId: widget.id, warehouseId: main.id, locationId: shelf.id, kind: "receipt", qty: "20", reason: "delivery",
	});
	assert.equal(receipt.qtyAfterMilli, 20000);
	assert.equal(receipt.lowStock, false);
	await assert.rejects(
		() => service.recordMovement(db, keeper, { itemId: widget.id, warehouseId: main.id, locationId: shelf.id, kind: "issue", qty: "21" }),
		/Not enough stock/,
	);
	const issue = await service.recordMovement(db, keeper, {
		itemId: widget.id, warehouseId: main.id, locationId: shelf.id, kind: "issue", qty: "16",
	});
	assert.equal(issue.qtyAfterMilli, 4000);
	assert.equal(issue.lowStock, true, "4 left, minimum 5");
	// Batch-tracked item needs a batch on receipt; decimal litres work.
	await assert.rejects(
		() => service.recordMovement(db, keeper, { itemId: milk.id, warehouseId: main.id, kind: "receipt", qty: "1.5" }),
		/tracks batches/,
	);
	await service.recordMovement(db, keeper, {
		itemId: milk.id, warehouseId: main.id, kind: "receipt", qty: "1,5", batch: "B2026", expiryDate: "2026-12-25",
	});
	const movements = await service.listMovements(db, { itemId: widget.id });
	assert.deepEqual(new Set(movements.map((movement) => movement.kind)), new Set(["issue", "receipt"]));
	assert.equal(movements.find((movement) => movement.kind === "issue").userName, "Keeper");
	// The ledger has no update path in the service surface.
	assert.equal(typeof service.updateMovement, "undefined");
	assert.equal(typeof service.deleteMovement, "undefined");

	// Lookup by SKU / EAN (scan).
	assert.equal((await service.lookupByCode(db, "5901234123457")).item.sku, "WID-1");
	assert.equal((await service.lookupByCode(db, "wid-1")).item.sku, "WID-1");
	assert.equal(await service.lookupByCode(db, "nope"), null);

	// Transfer: draft -> sent (stock leaves) -> received short.
	const transfer = await service.createTransfer(db, keeper, {
		fromWarehouseId: main.id, fromLocationId: shelf.id, toWarehouseId: branch.id,
		lines: [{ itemId: widget.id, qty: "3" }],
	});
	await assert.rejects(() => service.receiveTransfer(db, keeper, transfer.id), /cannot be received/);
	await service.sendTransfer(db, keeper, transfer.id);
	let stock = await service.listStock(db, { itemId: widget.id });
	assert.equal(stock.find((row) => row.warehouseCode === "MAIN").qtyMilli, 1000);
	const received = await service.receiveTransfer(db, keeper, transfer.id, [{ lineId: transfer.lines[0].id, qty: "2" }]);
	assert.equal(received.status, "received");
	assert.equal(received.lines[0].receivedQtyMilli, 2000);
	stock = await service.listStock(db, { itemId: widget.id });
	assert.equal(stock.find((row) => row.warehouseCode === "BRANCH").qtyMilli, 2000);
	await assert.rejects(() => service.cancelTransfer(db, keeper, transfer.id), /cannot be cancelled/);

	// Cancelling a sent transfer returns the stock.
	const second = await service.createTransfer(db, keeper, {
		fromWarehouseId: branch.id, toWarehouseId: main.id, toLocationId: shelf.id,
		lines: [{ itemId: widget.id, qty: "2" }],
	});
	await service.sendTransfer(db, keeper, second.id);
	await service.cancelTransfer(db, keeper, second.id);
	stock = await service.listStock(db, { itemId: widget.id });
	assert.equal(stock.find((row) => row.warehouseCode === "BRANCH").qtyMilli, 2000, "cancelled transfer returns stock to its source");
	assert.equal(stock.find((row) => row.warehouseCode === "MAIN").qtyMilli, 1000);

	// Stocktake: snapshot, count, manager approves the difference.
	const stocktake = await service.createStocktake(db, keeper, { warehouseId: main.id });
	const widgetLine = stocktake.lines.find((line) => line.sku === "WID-1");
	assert.equal(widgetLine.expectedMilli, 1000);
	await assert.rejects(() => service.approveStocktake(db, manager, stocktake.id), /not counted/);
	await service.countStocktake(db, keeper, stocktake.id, stocktake.lines.map((line) => ({
		lineId: line.id,
		qty: line.sku === "WID-1" ? "0" : "1.5",
	})));
	await assert.rejects(() => service.approveStocktake(db, keeper, stocktake.id), /manager role/);
	const approved = await service.approveStocktake(db, manager, stocktake.id);
	assert.equal(approved.status, "approved");
	stock = await service.listStock(db, { itemId: widget.id });
	assert.equal(stock.length, 1, "counted 0 at MAIN shelf; the branch balance is untouched");
	assert.equal(stock[0].warehouseCode, "BRANCH");
	const ledgerKinds = (await service.listMovements(db, { itemId: widget.id })).map((movement) => movement.kind);
	assert.ok(ledgerKinds.includes("stocktake"));
	assert.ok(ledgerKinds.includes("transfer_out") && ledgerKinds.includes("transfer_in"));

	// Alerts: milk expires 2026-12-25, low widget stock.
	const alerts = await service.listAlerts(db, { now: Date.UTC(2026, 11, 21) });
	assert.ok(alerts.some((alert) => alert.kind === "low_stock" && alert.sku === "WID-1"));
	assert.ok(alerts.some((alert) => alert.kind === "expiring" && alert.sku === "MILK-1"));

	// CSV round trip: export items, import a new one + opening stock.
	const exported = await service.exportItemsCsv(db);
	assert.match(exported, /WID-1,Widget,,5901234123457/);
	const imported = await service.importItemsCsv(db, manager, "sku,name,unit\nNEW-1,New thing,pcs\nWID-1,Widget renamed,pcs\n");
	assert.deepEqual({ created: imported.created, updated: imported.updated }, { created: 1, updated: 1 });
	const opening = await service.importStockCsv(db, keeper, "sku,warehouse_code,location_code,qty\nNEW-1,MAIN,A-R3-S2,7\nNOPE,MAIN,,1\n");
	assert.equal(opening.applied, 1);
	assert.equal(opening.errors.length, 1);
	const newItem = (await service.lookupByCode(db, "NEW-1")).item;
	assert.equal(newItem.totalMilli, 7000);
	const stockCsv = await service.exportStockCsv(db);
	assert.match(stockCsv, /NEW-1,MAIN,A-R3-S2,,,7/);

	// Deleting with history archives; unused warehouse deletes. Stock blocks it.
	await assert.rejects(() => service.deleteWarehouse(db, manager, main.id), /still holds stock/);
	await service.recordMovement(db, keeper, {
		itemId: newItem.id, warehouseId: main.id, locationId: shelf.id, kind: "issue", qty: "7",
	});
	await service.recordMovement(db, keeper, {
		itemId: milk.id, warehouseId: main.id, kind: "correction", qty: "-1.5", batch: "B2026", expiryDate: "2026-12-25", reason: "expired",
	});
	const deleted = await service.deleteWarehouse(db, manager, main.id);
	assert.equal(deleted.archived, true);
	const temp = await service.createWarehouse(db, manager, { code: "TEMP", name: "Temp" });
	assert.equal((await service.deleteWarehouse(db, manager, temp.id)).archived, false);
	assert.ok(sqlite.prepare("SELECT COUNT(*) AS n FROM ep_warehouse_movements").get().n >= 8);
});

/* ------------------------------------------------------------ static wiring */

test("module is registered default-off with app tile, scopes, migrations and backups", () => {
	const modules = readFileSync(join(root, "src/lib/workspace/modules.ts"), "utf8");
	assert.match(modules, /\| "warehouse"/);
	assert.match(modules, /id: "warehouse", name: "OpenWarehouse"[^}]*defaultEnabled: false, appId: "app-warehouse"/);
	const availability = readFileSync(join(root, "src/lib/apps/availability-utils.ts"), "utf8");
	assert.match(availability, /app-warehouse.*\/warehouse.*apps\.warehouse/);
	const appsMenu = readFileSync(join(root, "src/components/apps-menu.tsx"), "utf8");
	assert.match(appsMenu, /app-warehouse.*\/warehouse.*apps\.warehouse/);
	const icons = readFileSync(join(root, "src/lib/apps/workspace-icons.ts"), "utf8");
	assert.match(icons, /warehouse: "\/icons\/apps\/warehouse\.svg"/);
	assert.ok(existsSync(join(root, "public/icons/apps/warehouse.svg")));
	const scopes = readFileSync(join(root, "src/lib/api/scopes.ts"), "utf8");
	assert.match(scopes, /"warehouse:read", "warehouse:write"/);
	const floating = readFileSync(join(root, "src/components/agent/floating-assistant.tsx"), "utf8");
	assert.match(floating, /"\/warehouse"/);
	const registry = readFileSync(join(root, "src/lib/tools/registry.ts"), "utf8");
	assert.match(registry, /warehouseTools\(env\)/);
	const context = readFileSync(join(root, "src/lib/agent/assistant-context.ts"), "utf8");
	assert.match(context, /"warehouse"/);
	assert.match(context, /warehouse_propose_movement/);
	const tables = [
		"ep_warehouse_warehouses", "ep_warehouse_locations", "ep_warehouse_items", "ep_warehouse_stock",
		"ep_warehouse_movements", "ep_warehouse_transfers", "ep_warehouse_transfer_lines",
		"ep_warehouse_stocktakes", "ep_warehouse_stocktake_lines", "ep_warehouse_members",
	];
	for (const [dirName, tag] of [
		["drizzle/migrations", "0147_ep_warehouse.sql"],
		["drizzle/migrations-pg", "0071_ep_warehouse.sql"],
		["drizzle/migrations-mysql", "0071_ep_warehouse.sql"],
	]) {
		const path = join(root, dirName, tag);
		assert.ok(existsSync(path), path);
		const sql = readFileSync(path, "utf8");
		for (const table of tables) {
			assert.ok(sql.includes(`CREATE TABLE IF NOT EXISTS ${table}`), `${tag} ${table}`);
		}
		const journal = JSON.parse(readFileSync(join(root, dirName, "meta/_journal.json"), "utf8"));
		assert.ok(journal.entries.some((entry) => entry.tag === tag.replace(".sql", "")), `${tag} journal`);
	}
	for (const bundle of ["bundle.json", "bundle-postgres.json", "bundle-mysql.json"]) {
		const content = readFileSync(join(root, "src/lib/migrations", bundle), "utf8");
		assert.ok(content.includes("ep_warehouse_movements"), bundle);
	}
	for (const file of ["src/lib/backups/tables.ts", "src/lib/backups/table-groups.ts"]) {
		const content = readFileSync(join(root, file), "utf8");
		for (const table of tables) {
			assert.ok(content.includes(`"${table}"`), `${file} ${table}`);
		}
	}
	// Fail-closed gate on every surface.
	const http = readFileSync(join(root, "src/lib/warehouse/http.ts"), "utf8");
	assert.match(http, /isWorkspaceModuleEnabled\(env\.DB, "warehouse"\)/);
	assert.match(http, /status: 404/);
	// Assistant never writes stock: proposal tool is read-only, no movement recorder imported.
	const tools = readFileSync(join(root, "src/lib/warehouse/tools.ts"), "utf8");
	assert.doesNotMatch(tools, /recordMovement|createTransfer|sendTransfer|receiveTransfer/);
	assert.match(tools, /warehouse_propose_movement/);
	// Help + docs exist.
	assert.match(readFileSync(join(root, "src/lib/help/articles.ts"), "utf8"), /openwarehouse-stock/);
	assert.ok(existsSync(join(root, "docs/warehouse.md")));
});

/* ------------------------------------------- patch46: tx, paging, CRM links */

test("warehousePage clamps limit to the cap and offset to >= 0", () => {
	assert.deepEqual(service.warehousePage(9999, 50, 200, -5), { limit: 200, offset: 0 });
	assert.deepEqual(service.warehousePage(undefined, 50, 100, 25), { limit: 50, offset: 25 });
	assert.deepEqual(service.warehousePage(0, 50, 100, Number.NaN), { limit: 1, offset: 0 });
});

test("service: transaction rollback, paging caps and CRM links", async () => {
	const { db: baseDb, sqlite } = makeDb();
	// A pooled-driver stand-in: withTransaction pins one connection and hands
	// back a tx-bound view; a raw BEGIN through the outer handle is never used.
	let txViews = 0;
	const db = {
		...baseDb,
		withTransaction: async (work) => {
			txViews += 1;
			sqlite.exec("BEGIN");
			try {
				const result = await work({ prepare: baseDb.prepare });
				sqlite.exec("COMMIT");
				return result;
			} catch (error) {
				sqlite.exec("ROLLBACK");
				throw error;
			}
		},
	};
	await service.setMember(db, admin, { email: "keeper@example.com", role: "keeper" });
	await service.setMember(db, admin, { email: "manager@example.com", role: "manager" });
	const main = await service.createWarehouse(db, manager, { code: "MAIN", name: "Main" });
	const branch = await service.createWarehouse(db, manager, { code: "BRANCH", name: "Branch" });
	const itemA = await service.createItem(db, manager, { sku: "A-1", name: "Alpha", unit: "pcs" });
	const itemB = await service.createItem(db, manager, { sku: "B-1", name: "Beta", unit: "pcs" });
	for (const item of [itemA, itemB]) {
		await service.recordMovement(db, keeper, { itemId: item.id, warehouseId: main.id, kind: "receipt", qty: "5" });
	}

	// Stocktake approval rolls back as one unit when a later line cannot post:
	// counted A=4 (diff -1) and B=0 (diff -5), but B drops to 2 meanwhile.
	const stocktake = await service.createStocktake(db, keeper, { warehouseId: main.id });
	await service.countStocktake(db, keeper, stocktake.id, stocktake.lines.map((line) => ({
		lineId: line.id, qty: line.sku === "A-1" ? "4" : "0",
	})));
	await service.recordMovement(db, keeper, { itemId: itemB.id, warehouseId: main.id, kind: "issue", qty: "3" });
	await assert.rejects(() => service.approveStocktake(db, manager, stocktake.id), /Not enough stock/);
	assert.ok(txViews > 0, "multi-line ops ran through withTransaction");
	const after = await service.getStocktake(db, stocktake.id);
	assert.equal(after.status, "counting", "failed approval did not claim the stocktake");
	const stockA = await service.listStock(db, { itemId: itemA.id });
	assert.equal(stockA[0].qtyMilli, 5000, "first line's movement rolled back with the rest");
	assert.equal(
		sqlite.prepare("SELECT COUNT(*) AS n FROM ep_warehouse_movements WHERE kind = 'stocktake'").get().n, 0);

	// A bad count line late in the batch writes nothing.
	await assert.rejects(
		() => service.countStocktake(db, keeper, stocktake.id, [
			{ lineId: stocktake.lines[0].id, qty: "1" },
			{ lineId: "missing", qty: "1" },
		]),
		/not found/,
	);
	assert.equal((await service.getStocktake(db, stocktake.id)).lines[0].countedMilli, 4000);

	// Transfers/stocktakes page with caps (200/100) instead of fixed dumps.
	for (let i = 0; i < 3; i += 1) {
		await service.createTransfer(db, keeper, {
			fromWarehouseId: main.id, toWarehouseId: branch.id, lines: [{ itemId: itemA.id, qty: "1" }],
		});
	}
	assert.equal((await service.listTransfers(db, { limit: 2, offset: 0 })).length, 2);
	assert.equal((await service.listTransfers(db, { limit: 2, offset: 2 })).length, 1);
	assert.equal((await service.listTransfers(db, { status: "draft", limit: 9999 })).length, 3);
	assert.equal((await service.listStocktakes(db, { limit: 1, offset: 0 })).length, 1);
	assert.equal((await service.listItems(db, { limit: 1, offset: 1 })).length, 1);
	assert.equal((await service.listMovements(db, { kind: "receipt" })).length, 2);
	assert.equal((await service.listMovements(db, { search: "alpha" })).length, 1);

	// CRM link seam: validated target, idempotent, manager-only, label resolved.
	sqlite.exec(`CREATE TABLE ep_crm_companies (id TEXT PRIMARY KEY, name TEXT);
		INSERT INTO ep_crm_companies VALUES ('co1', 'Acme s.r.o.');`);
	await assert.rejects(
		() => service.addItemCrmLink(db, reader, itemA.id, { crmEntityType: "company", crmEntityId: "co1" }),
		/manager role/);
	await assert.rejects(
		() => service.addItemCrmLink(db, manager, itemA.id, { crmEntityType: "company", crmEntityId: "nope" }),
		/CRM record not found/);
	let links = await service.addItemCrmLink(db, manager, itemA.id, { crmEntityType: "company", crmEntityId: "co1" });
	assert.equal(links.length, 1);
	assert.equal(links[0].label, "Acme s.r.o.");
	links = await service.addItemCrmLink(db, manager, itemA.id, { crmEntityType: "company", crmEntityId: "co1" });
	assert.equal(links.length, 1, "re-adding the same link is a no-op");
	assert.equal((await service.getItemDetail(db, itemA.id)).crmLinks.length, 1);
	links = await service.removeItemCrmLink(db, manager, itemA.id, links[0].linkId ?? links[0].id);
	assert.equal(links.length, 0);
});

test("patch46 wiring: export param, no pooled BEGIN, write UI present", () => {
	const settings = readFileSync(join(root, "src/app/warehouse/settings/page.tsx"), "utf8");
	assert.match(settings, /export\?kind=items/);
	assert.match(settings, /export\?kind=stock/);
	assert.doesNotMatch(settings, /export\?entity=/);
	const exportRoute = readFileSync(join(root, "src/app/api/warehouse/export/route.ts"), "utf8");
	assert.match(exportRoute, /params\.get\("entity"\)/, "legacy entity alias still accepted");
	const store = readFileSync(join(root, "src/lib/warehouse/store.ts"), "utf8");
	assert.doesNotMatch(store, /prepare\("BEGIN"\)/, "no BEGIN through the pooled handle");
	assert.match(store, /withTransaction/);
	const compat = readFileSync(join(root, "src/db/d1-compat.ts"), "utf8");
	assert.match(compat, /async withTransaction/);
	for (const page of ["movements", "items", "transfers", "stocktakes"]) {
		const source = readFileSync(join(root, `src/app/warehouse/${page}/page.tsx`), "utf8");
		assert.match(source, /method: "POST"|jsonInit\("POST"/, `${page} page can write`);
		assert.match(source, /WarehousePager/, `${page} page pages`);
	}
	assert.ok(existsSync(join(root, "drizzle/migrations/0149_ep_warehouse_crm_links.sql")));
	assert.ok(existsSync(join(root, "drizzle/migrations-pg/0073_ep_warehouse_crm_links.sql")));
	assert.ok(existsSync(join(root, "drizzle/migrations-mysql/0073_ep_warehouse_crm_links.sql")));
});
