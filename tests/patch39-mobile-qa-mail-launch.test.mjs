import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("calendar never links into Mail while the Email app is off", () => {
	const dialog = read("packages/plugin-app-calendar/src/pages/(calendar)/calendar/invite-response-dialog.tsx");
	assert.match(dialog, /useVisibleApps\(\)/);
	assert.match(dialog, /const mailOn = visibleApps\?\.some\(\(app\) => app\.id === "app-email"\) \?\? false;/);
	assert.match(dialog, /\{!internal && mailOn && <a href=\{`\/inbox\/\$\{event\.inviteMessageId\}`\}/);

	const page = read("packages/plugin-app-calendar/src/pages/(calendar)/calendar/page.tsx");
	assert.match(page, /const mailOn = visibleApps\?\.some\(\(app\) => app\.id === "app-email"\) \?\? false;/);
	assert.match(page, /if \(mailOn && event\.inviteMessageId && !event\.inviteMessageId\.startsWith\("internal:"\)\)/);
});

test("command palette gates module filters by the enabled apps", () => {
	const palette = read("src/components/workspace/global-command-palette.tsx");
	assert.match(palette, /const mailEnabled = enabledAppIds\?\.has\("app-email"\) === true;/);
	assert.match(palette, /const driveEnabled = enabledAppIds\?\.has\("app-drive"\) === true;/);
	assert.match(palette, /const calendarEnabled = enabledAppIds\?\.has\("app-calendar"\) === true;/);
	// Unread/From and the file type only render for an enabled module, and
	// the date fields need at least one of mail/drive/calendar.
	assert.match(palette, /const showMailFilters = mailEnabled && \(scope === "all" \|\| scope === "mail"\);/);
	assert.match(palette, /const showDriveTypeFilter = driveEnabled && \(scope === "all" \|\| scope === "drive"\);/);
	assert.match(palette, /scope === "all"\s*\n\s*\? mailEnabled \|\| driveEnabled \|\| calendarEnabled/);
	assert.match(palette, /\{showMailFilters && \(/);
	assert.match(palette, /\{showDateFilters && \(/);
	// Leftover filter values of a disabled module are not sent either.
	assert.match(palette, /if \(mailEnabled && fromFilter\.trim\(\)\) params\.set\("from"/);
	assert.match(palette, /if \(mailEnabled && unreadOnly\) params\.set\("unread", "1"\);/);
	assert.match(palette, /if \(driveEnabled && driveType\) params\.set\("type", driveType\);/);
	// A scope whose module was turned off falls back to "all".
	assert.match(palette, /if \(appId && !enabledAppIds\.has\(appId\)\) setScope\("all"\);/);
});

test("side panel lifts above the /launch assistant box on phones", () => {
	const panel = read("src/components/workspace/workspace-side-panel.tsx");
	assert.match(panel, /const isLauncher = pathname === "\/launch";/);
	assert.match(panel, /const hasBottomActionBar = isLauncher \|\| pathname\.startsWith\("\/chat"\)/);
	// Show-panel tab: lifted on phones, usual corner spot on desktop.
	assert.match(panel, /isLauncher \? "bottom-20 lg:bottom-4" : hasBottomActionBar \? "bottom-20" : "bottom-4"/);

	const launcher = read("packages/plugin-app-launcher/src/pages/launcher/page.tsx");
	// Close button stacks above the lifted tab/pill on phones only; the
	// hidden-assistant sparkle stays below them there.
	assert.match(launcher, /assistantHidden \? "bottom-5 right-5 lg:bottom-20" : "bottom-36 right-4 lg:bottom-28"/);
	assert.match(launcher, /className="h-44 lg:h-36"/);
});
