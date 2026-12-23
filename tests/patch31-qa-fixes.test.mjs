import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => readFileSync(join(root, path), "utf8");

// 1. Calendar timezone: wall-clock fields round-trip in every zone, and the
// profile-zone arrival re-renders instead of mixing parse/display zones.
const built = await build({
	stdin: {
		contents: `export { dateFromZonedFields, zonedDateFields } from "./src/lib/time/utils.ts";`,
		resolveDir: root,
		sourcefile: "patch31-entry.ts",
	},
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node24",
	write: false,
	logLevel: "silent",
});
const { dateFromZonedFields, zonedDateFields } = await import(
	`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString("base64")}`
);

test("calendar wall-clock round-trips in Prague, Los Angeles, Denver and UTC", () => {
	for (const zone of ["Europe/Prague", "America/Los_Angeles", "America/Denver", "UTC"]) {
		const fields = new Date(Date.UTC(2026, 11, 18, 12, 0, 0));
		const instant = dateFromZonedFields(fields, zone);
		assert.equal(zonedDateFields(instant, zone).toISOString(), fields.toISOString(), zone);
	}
	// The reported +8h: 12:00 Los Angeles is 20:00 UTC, 12:00 Prague is 11:00 UTC.
	assert.equal(dateFromZonedFields(new Date(Date.UTC(2026, 11, 18, 12)), "America/Los_Angeles").toISOString(), "2026-12-18T20:00:00.000Z");
	assert.equal(dateFromZonedFields(new Date(Date.UTC(2026, 11, 18, 12)), "Europe/Prague").toISOString(), "2026-12-18T11:00:00.000Z");
});

test("timezone preference always clears the resolved-zone cache", () => {
	const client = read("src/lib/time/client.ts");
	const clear = client.indexOf("clearUserTimeZoneCache();");
	const dispatch = client.indexOf("dispatchEvent");
	assert.ok(clear > 0 && clear < dispatch);
	assert.ok(!client.includes("=== next) return"), "early return must not skip cache clearing");
});

test("calendar shows its zone and listens for zone changes", () => {
	const page = read("packages/plugin-app-calendar/src/pages/(calendar)/calendar/page.tsx");
	assert.ok(page.includes("USER_TIME_ZONE_CHANGED_EVENT"));
	assert.ok(page.includes('t("calendar.timeZone", { timeZone })'));
	const panel = read("src/components/workspace/workspace-side-panel.tsx");
	assert.ok(panel.includes("formatUserDate(new Date(ev.startsAt)"), "side panel must use the user zone");
});

// 2. Forms delete: in-app confirm everywhere, no native window.confirm left.
test("no window.confirm outside the confirm-dialog fallback", () => {
	for (const path of [
		"src/app/forms/page.tsx",
		"src/components/workspace/overview-hub.tsx",
		"src/components/automate/automate-app.tsx",
		"src/app/(admin)/workspace-security/page.tsx",
		"src/components/workspace/editor-header.tsx",
	]) {
		const source = read(path);
		assert.ok(!source.includes("window.confirm("), path);
		assert.ok(source.includes("confirmDestructive"), path);
	}
	const forms = read("src/app/forms/page.tsx");
	assert.ok(forms.includes('setError(t("forms.errorDelete"))'), "delete failure must surface");
});

// 3. Navigation: loading boundaries, no stale dynamic router cache,
// creating state kept during navigation, instant Drive folder switch,
// optimistic chat send.
test("workspace segments have loading boundaries", () => {
	for (const segment of ["docs", "sheets", "slides", "chat", "overview", "launch", "(drive)", "(calendar)"]) {
		assert.ok(existsSync(join(root, "src/app", segment, "loading.tsx")), segment);
	}
});

test("dynamic pages are not reused from the router cache", () => {
	assert.ok(read("next.config.ts").includes("staleTimes: { dynamic: 0, static: 300 }"));
});

test("creating state survives until the editor replaces the hub", () => {
	for (const path of ["src/components/workspace/workspace-hub.tsx", "src/app/forms/page.tsx"]) {
		assert.ok(read(path).includes("Keep the creating state"), path);
	}
});

test("drive folder navigation is instant pushState, chat send is optimistic", () => {
	const drive = read("packages/plugin-app-drive/src/pages/(drive)/drive/page.tsx");
	assert.ok(drive.includes('window.history.pushState(null, "", `/drive?folder='));
	const chat = read("src/app/chat/page.tsx");
	assert.ok(chat.includes("optimistic-"));
	assert.ok(chat.includes("loadingRooms"));
});

// 4. Share dialog view count refreshes while open.
test("editor share dialog refetches view counts on focus and by polling", () => {
	const header = read("src/components/workspace/editor-header.tsx");
	assert.ok(header.includes('window.addEventListener("focus", reload)'));
	assert.ok(header.includes("window.setInterval(reload, 10_000)"));
});
