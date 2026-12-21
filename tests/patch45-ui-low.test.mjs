import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => readFileSync(join(root, path), "utf8");

test("booking header says Booking, not Calendar", () => {
	for (const path of [
		"packages/plugin-app-calendar/src/pages/(calendar)/calendar-logo-block.tsx",
		"packages/plugin-app-calendar/src/pages/(calendar)/calendar-mobile-upcoming.tsx",
	]) {
		const source = read(path);
		assert.match(source, /startsWith\("\/booking"\)/);
		assert.match(source, /href="\/booking" icon="\/icons\/apps\/booking\.svg" label=\{t\("module\.booking"\)\}/);
		assert.match(source, /label=\{t\("module\.calendar"\)\}/);
	}
});

test("calendar current-time line is scrolled into view and centred on the time", () => {
	const source = read("packages/plugin-app-calendar/src/pages/(calendar)/calendar/page.tsx");
	assert.match(source, /data-now-line="true"/);
	assert.match(source, /scrolledToNowFor/);
	assert.match(source, /container\.scrollTop = Math\.max\(0, 56 \+ currentTimePosition\(new Date\(\)\)/);
	assert.match(source, /ref=\{gridScrollRef\}/);
});

test("launcher and apps-menu labels wrap long one-word app names", () => {
	for (const path of [
		"packages/plugin-app-launcher/src/pages/launcher/page.tsx",
		"src/components/apps-menu.tsx",
	]) {
		assert.match(read(path), /\[overflow-wrap:anywhere\]/, path);
	}
});

test("forms: save/copy show a toast, file inputs are labelled, styled and reset", () => {
	const editor = read("src/app/forms/[id]/page.tsx");
	assert.match(editor, /toast\.success\(t\("common\.saved"\)/);
	assert.match(editor, /toast\.success\(t\("forms\.linkCopied"\)/);
	assert.match(read("src/app/forms/page.tsx"), /toast\.success\(t\("forms\.linkCopied"\)/);
	const publicForm = read("src/app/f/[id]/page.tsx");
	assert.match(publicForm, /aria-label=\{field\.label\}/);
	assert.match(publicForm, /file:rounded-full/);
	assert.match(publicForm, /e\.target\.value = "";/);
	assert.match(publicForm, /existing\.length \+ files\.length > \(field\.upload\?\.maxFiles \?\? 1\)/);
	const panels = read("src/app/forms/[id]/wave1-panels.tsx");
	assert.match(panels, /aria-label=\{w1\(locale, "forms\.ai\.fromPdf"\)\}/);
	assert.match(panels, /file:rounded-full/);
});

test("forms editor does not download all responses on open", () => {
	const editor = read("src/app/forms/[id]/page.tsx");
	assert.match(editor, /void load\(false\)/);
	assert.match(editor, /responsesTotal/);
	assert.match(editor, /const pageSize = includeResponses \? 500 : 1;/);
});

test("sheets/editor menu stays reachable below xl via the hamburger", () => {
	const header = read("src/components/workspace/editor-header.tsx");
	assert.match(header, /relative shrink-0 xl:hidden/);
	assert.match(header, /hidden flex-nowrap items-center gap-0\.5 xl:flex/);
});

test("icon-only buttons in main modules have accessible names", () => {
	assert.match(read("src/components/workspace/editor-ribbon.tsx"), /aria-label=\{cs \? "Možnosti zobrazení pásu karet"/);
	assert.match(read("src/components/workspace/sheets-editor.tsx"), /aria-label=\{t\("contextMenu\.deleteImage"\)\}/);
	for (const path of [
		"src/components/workspace/font-picker.tsx",
		"src/components/workspace/headings-configurator.tsx",
		"src/components/workspace/workspace-link-dialog.tsx",
	]) {
		assert.match(read(path), /aria-label=\{cs \? "Zavřít" : "Close"\}/, path);
	}
	assert.match(read("src/components/workspace/resizable-media-frame.tsx"), /aria-label=\{cs \? "Smazat" : "Delete"\}/);
	const editor = read("src/app/forms/[id]/page.tsx");
	assert.match(editor, /aria-pressed=\{form\.themeColor === color\}/);
	assert.match(editor, /aria-label=\{t\("docs\.insertImage"\)\}/);
});

test("avatars show the initial underneath while the image loads", () => {
	const selector = read("src/components/mailbox-selector.tsx");
	assert.match(selector, /getAccountInitial\(name\)\}[\s\S]*?<ProgressiveAvatarImage/);
	assert.match(selector, /absolute inset-0 h-full w-full rounded-full/);
	const booking = read("packages/plugin-app-booking/src/pages/booking/booking-host-avatar.tsx");
	assert.match(booking, /slice\(0, 1\)\.toUpperCase\(\)\}[\s\S]*?<ProgressiveAvatarImage/);
});

test("task badge counts use the same predicate as the visible list", () => {
	const page = read("src/app/tasks/page.tsx");
	assert.match(page, /const taskVisibleIn = useCallback/);
	assert.match(page, /tasks\.filter\(\(task\) => taskVisibleIn\(task, view, assignment\)\)/);
	assert.match(page, /const assignmentCount = \(filter: TaskAssignmentFilter\) => openCountIn\(view, filter\);/);
	assert.match(page, /openCountIn\("all"\)/);
	assert.match(page, /openCountIn\("starred"\)/);
	assert.match(page, /openCountIn\(listView\(name\)\)/);
	assert.match(page, /openCountIn\(planView\(plan\.id\)\)/);
	assert.doesNotMatch(page, /openCount\(\(task\) =>/);
});
