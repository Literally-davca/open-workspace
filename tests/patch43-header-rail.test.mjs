import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => readFileSync(join(root, path), "utf8");

/*
 * App header + right rail consistency across modules (patch43). The shared
 * AppHeader is one 64px bar; standalone modules reserve the rail width on
 * their page wrapper (header and content alike), keep the module icon +
 * palette search in the header, link the title to the module home, and clear
 * the mobile companion pill at the bottom of the scroll.
 */

const RAIL_WRAPPER =
	"min-h-dvh bg-canvas text-fg lg:pr-(--ep-right-rail-width) transition-[padding-right] duration-200 motion-reduce:transition-none";

test("newer standalone modules reserve the rail on the wrapper, not just the header", () => {
	for (const page of [
		"src/components/automate/automate-app.tsx",
		"src/app/market/page.tsx",
		"src/app/sign/page.tsx",
		"src/app/sign/[id]/page.tsx",
		"src/app/sites/page.tsx",
		"src/app/mind/page.tsx",
		"src/app/forms/page.tsx",
	]) {
		assert.ok(read(page).includes(RAIL_WRAPPER), `${page} reserves the right rail for header and content`);
	}
	// The header-only reservation left the centred content column under the
	// rail between lg and ~1120px; it must not come back on those pages.
	for (const page of [
		"src/components/automate/automate-app.tsx",
		"src/app/sign/page.tsx",
		"src/app/sign/[id]/page.tsx",
	]) {
		assert.ok(
			!read(page).includes("lg:pr-[calc(var(--ep-right-rail-width)+0.5rem)]"),
			`${page} does not reserve the rail on the header alone`,
		);
	}
});

test("every standalone module header has icon, title, palette search and own-home link", () => {
	const headers = [
		["src/app/market/page.tsx", "WORKSPACE_APP_ICONS.market", 'href="/market"'],
		["src/components/automate/automate-app.tsx", "WORKSPACE_APP_ICONS.automate", 'href="/automate"'],
		["src/app/sign/page.tsx", "WORKSPACE_APP_ICONS.sign", 'href="/sign"'],
		["src/app/mind/page.tsx", "WORKSPACE_APP_ICONS.mind", 'href="/mind"'],
		["src/app/tasks/page.tsx", "WORKSPACE_APP_ICONS.tasks", 'href="/tasks"'],
		["src/app/meet/page.tsx", "WORKSPACE_APP_ICONS.meet", 'href="/meet"'],
		["src/app/chat/page.tsx", "WORKSPACE_APP_ICONS.chat", 'href="/chat"'],
		["src/components/workspace/overview-hub.tsx", "WORKSPACE_APP_ICONS.overview", 'href="/overview"'],
	];
	for (const [page, icon, href] of headers) {
		const src = read(page);
		assert.ok(src.includes(`icon={${icon}}`), `${page} header icon`);
		assert.ok(src.includes(href), `${page} title links to the module home`);
		assert.ok(src.includes("HeaderPaletteSearch"), `${page} header search`);
		assert.ok(!src.includes('href="/launch"'), `${page} title no longer links to the launcher`);
	}
	const hub = read("src/components/workspace/workspace-hub.tsx");
	assert.ok(hub.includes("href={cfg.home}"), "docs/sheets/slides hub title links to its own home");
	for (const home of ['home: "/docs"', 'home: "/sheets"', 'home: "/slides"']) {
		assert.ok(hub.includes(home), `hub config ${home}`);
	}
	// Hub headers sat 8px from the rail while every other module keeps 24px.
	for (const page of ["src/components/workspace/workspace-hub.tsx", "src/components/workspace/overview-hub.tsx"]) {
		assert.ok(!read(page).includes('className="lg:pr-2"'), `${page} header padding matches the other modules`);
	}
});

test("hub-style pages clear the mobile companion pill at the bottom", () => {
	for (const page of [
		"src/components/automate/automate-app.tsx",
		"src/app/market/page.tsx",
		"src/app/sign/page.tsx",
		"src/app/sign/[id]/page.tsx",
		"src/app/sites/page.tsx",
		"src/app/mind/page.tsx",
		"src/app/forms/page.tsx",
		"src/app/tasks/page.tsx",
		"src/app/keep/page.tsx",
		"src/app/shared-drives/shared-drives-client.tsx",
		"src/components/workspace/workspace-hub.tsx",
		"src/components/workspace/overview-hub.tsx",
	]) {
		assert.ok(read(page).includes("max-md:pb-24"), `${page} bottom clearance for the mobile pill`);
	}
});

test("floating AI assistant reaches the modules without a header AI button", () => {
	const src = read("src/components/agent/floating-assistant.tsx");
	for (const prefix of ["/sites", "/mind", "/market", "/overview", "/calls", "/craft"]) {
		assert.ok(src.includes(`"${prefix}"`), `floating assistant on ${prefix}`);
	}
	for (const prefix of ["/sign", "/guard", "/vault"]) {
		assert.ok(!src.includes(`"${prefix}"`), `no floating assistant on ${prefix} (disabled / admin-only)`);
	}
});

test("right rail hides on public/auth surfaces and for guests, not on /booking", () => {
	const src = read("src/components/workspace/workspace-side-panel.tsx");
	for (const prefix of ["/sign-doc/", "/mail/confidential/", "/help", "/book/", "/f/", "/d/", "/c/"]) {
		assert.ok(src.includes(`"${prefix}"`), `rail hidden on ${prefix}`);
	}
	assert.ok(!src.includes('"/book",'), '"/book" must not hide the rail on the signed-in /booking page');
	// A Meet guest has no session: /api/apps fails and the empty rail strip
	// must not paint over the room header.
	assert.ok(src.includes("useVisibleAppsState"), "rail knows when the app list could not be read");
	assert.ok(src.includes("appsFailed"), "rail hidden when there is no session");
});

test("right rail marks the current module and mirrors custom links on mobile", () => {
	const src = read("src/components/workspace/workspace-side-panel.tsx");
	assert.ok(src.includes("RAIL_CURRENT_PREFIXES"), "current-module routes per rail app");
	assert.ok(src.includes('aria-current={isCurrentRailApp(id) ? "page" : undefined}'), "aria-current on the current module");
	assert.ok(src.includes("ChevronDown"), "mobile pill hide chevron points down");
	// Custom links render in the mobile pill as well as the desktop rail.
	assert.equal(src.split("(prefs.customLinks ?? [])").length - 1 >= 3, true, "custom links on desktop and mobile");
	// Companion drawer starts below the editor title/ribbon stack on desktop.
	assert.ok(src.includes('inEditor ? "lg:top-[12.5rem]" : "lg:top-16"'), "drawer offset in editors");
});

test("one AppToaster per frame: Drive and Calendar/Booking mount it in the layout", () => {
	const driveLayout = read("packages/plugin-app-drive/src/pages/(drive)/layout.tsx");
	assert.ok(driveLayout.includes("<AppToaster bottomOffset={132} />"), "drive layout toaster keeps the storage offset");
	assert.ok(
		!read("packages/plugin-app-drive/src/pages/(drive)/drive/page.tsx").includes("AppToaster"),
		"drive page does not mount a second toaster",
	);
	const calendarLayout = read("packages/plugin-app-calendar/src/pages/(calendar)/layout.tsx");
	assert.ok(calendarLayout.includes("<AppToaster />"), "calendar frame toaster");
	for (const page of [
		"packages/plugin-app-calendar/src/pages/(calendar)/calendar/page.tsx",
		"packages/plugin-app-booking/src/pages/booking/page.tsx",
	]) {
		assert.ok(!read(page).includes("AppToaster"), `${page} does not mount a second toaster`);
	}
});

test("forms editor header stacks like the other editor headers", () => {
	assert.ok(
		read("src/app/forms/[id]/page.tsx").includes('<header className="sticky top-0 z-30 border-b'),
		"forms editor header z-30, above the rail (z-20) like editor-header",
	);
	assert.ok(
		read("src/components/workspace/editor-header.tsx").includes("sticky top-0 z-30"),
		"editor header reference z-30",
	);
});
