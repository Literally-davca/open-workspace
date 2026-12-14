import test from "node:test";
import assert from "node:assert/strict";
import { getFeatureFlags, isFeatureEnabled, setFeatureFlag } from "../src/lib/features/ep-features.ts";
import { getFileExtension, sanitizeConvertFilename } from "../src/lib/drive/converter.ts";
import { evaluateCell, gridToCsv } from "../src/lib/editor/sheets-engine.ts";
import { locales } from "../src/lib/i18n/locales.ts";

function createMockFlagDb() {
	const store = new Map();
	return {
		prepare(sql) {
			const exec = (params = []) => ({
				async run() {
					if (/INSERT INTO ep_feature_flags/i.test(sql)) {
						store.set(params[0], params[1]);
					} else if (/UPDATE ep_feature_flags/i.test(sql)) {
						store.set(params[2], params[0]);
					}
					return { meta: { changes: 1 } };
				},
				async first() {
					if (/SELECT feature_key FROM ep_feature_flags/i.test(sql)) {
						return store.has(params[0]) ? { feature_key: params[0] } : null;
					}
					return null;
				},
				async all() {
					return { results: [...store.entries()].map(([feature_key, enabled]) => ({ feature_key, enabled })) };
				},
			});
			return { ...exec([]), bind: (...p) => exec(p) };
		},
	};
}

test("feature toggles respect env locks and allow DB overrides when unlocked", async () => {
	const db = createMockFlagDb();
	const env = { FEATURE_AI_ASSISTANT: "0" };

	assert.equal(await isFeatureEnabled("aiAssistant", env, db), false);
	await assert.rejects(() => setFeatureFlag(db, "aiAssistant", true, env), /locked by environment variable/i);

	assert.equal(await isFeatureEnabled("bookingPublic", env, db), false);
	await setFeatureFlag(db, "bookingPublic", true, env);
	assert.equal(await isFeatureEnabled("bookingPublic", env, db), true);

	const flags = await getFeatureFlags(env, db);
	assert.equal(flags.find((f) => f.key === "aiAssistant")?.lockedByEnv, true);
	assert.equal(flags.find((f) => f.key === "bookingPublic")?.enabled, true);
});

test("sheets formula engine evaluates SUM, AVG, MIN, MAX, arithmetic, cycle detection, and CSV export", () => {
	const grid = {
		A1: "10",
		A2: "20",
		A3: "30",
		B1: "=SUM(A1:A3)",
		B2: "=AVG(A1:A3)",
		B3: "=MIN(A1:A3)",
		B4: "=MAX(A1:A3)",
		C1: "=B1*2+5",
		D1: "=D2",
		D2: "=D1",
	};

	assert.equal(evaluateCell(grid, "B1"), "60");
	assert.equal(evaluateCell(grid, "B2"), "20");
	assert.equal(evaluateCell(grid, "B3"), "10");
	assert.equal(evaluateCell(grid, "B4"), "30");
	assert.equal(evaluateCell(grid, "C1"), "125");
	assert.equal(evaluateCell(grid, "D1"), "#CYCLE!");

	const csv = gridToCsv({ A1: "Název, s čárkou", B1: "100", A2: "Celkem", B2: "=B1*2" }, 2, 2);
	assert.equal(csv, '"Název, s čárkou",100\nCelkem,200');
});

test("converter filename sanitization and Czech locale registration", () => {
	assert.equal(sanitizeConvertFilename("../../secret/rozpočet 2026.xlsx"), "rozpo_et_2026.xlsx");
	assert.equal(getFileExtension("smlouva.DOCX"), "docx");
	assert.equal(locales.cs.label, "Čeština");
});
