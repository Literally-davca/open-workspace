import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => readFileSync(join(root, path), "utf8");
const dir = mkdtempSync(join(tmpdir(), "open-workspace-patch43-"));
after(() => rmSync(dir, { recursive: true, force: true }));
await build({
	entryPoints: { definition: join(root, "src/lib/automate/definition.ts") },
	outdir: dir, outExtension: { ".js": ".mjs" }, bundle: true, platform: "node", format: "esm", logLevel: "silent",
});
const { parseDefinition, validateCodeSyntax, validateDefinition } = await import(
	pathToFileURL(join(dir, "definition.mjs")).href
);

const flowWithCode = (code) => ({
	version: 1,
	trigger: { type: "manual", params: {} },
	steps: [{ id: "script", type: "code", params: { code } }],
	variables: {},
});

/* ------------------------------------------------------- App Script syntax */

test("validateDefinition rejects syntactically broken App Script code at save time", () => {
	for (const bad of ["return ;;{{", "if (true) {", "const = 3;", "return ow.trigger.;", "await await;"]) {
		const result = validateDefinition(flowWithCode(bad));
		assert.equal(result.ok, false, bad);
		assert.ok(result.errors.some((error) => error.includes("syntax error")), `${bad}: ${result.errors}`);
	}
});

test("validateCodeSyntax accepts the sandbox shape (top-level return/await) without executing", () => {
	assert.equal(validateCodeSyntax("return 1;"), null);
	assert.equal(validateCodeSyntax("await ow.sleep(1); return ow.trigger.subject;"), null);
	assert.equal(validateCodeSyntax(""), null);
	// Parse-only: a syntactically valid program must not run during the check.
	delete globalThis.__patch43Probe;
	assert.equal(validateCodeSyntax("globalThis.__patch43Probe = 1; return 2;"), null);
	assert.equal(globalThis.__patch43Probe, undefined);
	assert.equal(validateDefinition(flowWithCode("return ow.variables.x ?? 'y';")).ok, true);
});

test("a flow stored with broken code before the check still loads for fixing", () => {
	const stored = JSON.stringify(flowWithCode("return ;;{{"));
	const parsed = parseDefinition(stored);
	assert.ok(parsed, "legacy broken definition must remain openable");
	assert.equal(parsed.steps[0].params.code, "return ;;{{");
	// …but re-saving it is refused until the code is fixed.
	assert.equal(validateDefinition(parsed).ok, false);
});

/* ------------------------------------------- automate errors/history wiring */

test("automate page toasts errors, surfaces run failures and history load errors", () => {
	const page = read("src/components/automate/automate-app.tsx");
	const layout = read("src/app/automate/layout.tsx");
	assert.match(layout, /AppToaster/);
	assert.match(page, /toast\.error\(message/);
	// Run failure (e.g. code timeout) is toasted with the run's own error,
	// the new run is opened and the history scrolled into view.
	assert.match(page, /showError\(run\?\.error/);
	assert.match(page, /setOpenRunId\(run\.id\)/);
	assert.match(page, /runsSectionRef\.current\?\.scrollIntoView/);
	// History load failure is distinct from "no runs yet", with a refresh.
	assert.match(page, /setRunsError\(true\)/);
	assert.match(page, /automate\.runsLoadError/);
	assert.match(page, /automate\.refreshRuns/);
	assert.match(page, /automate\.runsSaveFirst/);
	// Broken code: inline error + save gate that scrolls to the step.
	assert.match(page, /validateCodeSyntax\(step\.params\.code\)/);
	assert.match(page, /automate-step-\$\{badStepIndex\}/);
});

/* ------------------------------------------------------------- forms trash */

test("forms delete is a soft delete with restore and explicit permanent delete", () => {
	const lib = read("src/lib/workspace/forms.ts");
	assert.match(lib, /ALTER TABLE ep_forms ADD COLUMN trashed_at BIGINT/);

	const list = read("src/app/api/workspace/forms/route.ts");
	assert.match(list, /trashed_at IS \$\{trashedOnly \? "NOT NULL" : "NULL"\}/);

	const item = read("src/app/api/workspace/forms/[id]/route.ts");
	assert.match(item, /UPDATE ep_forms SET trashed_at = \? WHERE id = \?/);
	assert.match(item, /searchParams\.get\("permanent"\) === "1"/);
	assert.match(item, /parsed\.data\.restore/);
	assert.match(item, /WHERE id = \? AND trashed_at IS NULL/);

	// A trashed form stops working publicly and in owner sub-routes.
	for (const path of [
		"src/app/api/workspace/forms/[id]/submit/route.ts",
		"src/app/api/workspace/forms/[id]/upload/route.ts",
		"src/app/api/workspace/forms/[id]/ai/route.ts",
		"src/app/api/workspace/forms/[id]/release/route.ts",
		"src/app/api/workspace/forms/[id]/responses/[responseId]/route.ts",
		"src/app/api/workspace/forms/[id]/result/route.ts",
	]) {
		assert.match(read(path), /trashed_at IS NULL/, path);
	}

	const hub = read("src/app/forms/page.tsx");
	assert.match(hub, /forms\.trashConfirm/);
	assert.match(hub, /undo\.button/);
	assert.match(hub, /deleteFormForever/);
	assert.match(hub, /\?permanent=1/);
	assert.match(read("src/app/forms/layout.tsx"), /AppToaster/);
});

/* ------------------------------------------------------------ sheets perf */

test("sheets editor does not serialize/publish on navigation, scroll or idle ticks", () => {
	const editor = read("src/components/workspace/sheets-editor.tsx");
	// keyup/pointerup (navigation, selection, scrollbar) only count after typing.
	assert.match(editor, /addEventListener\("keyup", scheduleCheckAfterEdit, true\)/);
	assert.match(editor, /addEventListener\("pointerup", scheduleCheckAfterEdit, true\)/);
	assert.doesNotMatch(editor, /addEventListener\("keyup", scheduleCheck, true\)/);
	// Safety poll: edit hint or once a minute, in idle time.
	assert.match(editor, /editHintRef\.current && Date\.now\(\) - lastSnapshotCheckRef\.current < 60_000/);
	assert.match(editor, /requestIdleCallback/);
	// Assistant-bridge publish: bounded read + signature dedupe.
	assert.match(editor, /Math\.min\(parsed\.endRow - parsed\.startRow \+ 1, 30\)/);
	assert.match(editor, /signature === publishedSelectionRef\.current/);
	// Remote cursors memoized; no presence interval without peers.
	assert.match(editor, /useMemo\(\s*\(\) => collectRemoteCursors/);
	assert.match(editor, /remoteSheetCursors\.length === 0\) return;/);
});

/* ------------------------------------------------------------------- i18n */

test("new automate/forms strings exist in EN and CS", () => {
	const en = JSON.parse(read("src/lib/i18n/en.json"));
	const cs = JSON.parse(read("public/locales/cs.json"));
	for (const key of [
		"automate.codeSyntaxError", "automate.runsSaveFirst", "automate.refreshRuns",
		"automate.runsLoadError", "automate.noStepResults",
		"forms.trash", "forms.trashHint", "forms.trashEmptyTitle", "forms.trashConfirm",
		"forms.trashed", "forms.restored", "forms.errorRestore",
		"forms.deleteForever", "forms.deleteForeverConfirm",
	]) {
		assert.ok(en[key], `en ${key}`);
		assert.ok(cs[key], `cs ${key}`);
	}
});
