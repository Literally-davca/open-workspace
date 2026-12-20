import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => readFileSync(path, "utf8");
const en = JSON.parse(read("src/lib/i18n/en.json"));
const cs = JSON.parse(read("public/locales/cs.json"));

test("admin icon exists and is wired into the workspace icons", () => {
	assert.ok(existsSync("public/icons/apps/admin.svg"));
	assert.match(read("src/lib/apps/workspace-icons.ts"), /admin: "\/icons\/apps\/admin\.svg"/);
	assert.match(read("src/lib/apps/workspace-icons.ts"), /"app-admin": WORKSPACE_APP_ICONS\.admin/);
	assert.ok(en["apps.admin"] && cs["apps.admin"]);
});

test("distribution groups are reachable from admin nav and the admin overview", () => {
	const nav = read("src/components/admin-nav.tsx");
	// No narrower permission than the groups API allows, and a real label key
	// (the cast hid that mail.groups.* existed in no catalog, so the nav showed
	// the literal key).
	assert.match(nav, /\{ href: "\/groups", labelKey: "mail\.groups\.title", icon: Users \}/);
	assert.doesNotMatch(nav, /mail\.groups\.title" as TranslationKey/);
	assert.match(read("src/app/(admin)/admin/page.tsx"), /href: "\/groups",\s+titleKey: "mail\.groups\.title",\s+descriptionKey: "admin\.section\.groups"/);
	assert.match(read("src/components/admin-page-titles.ts"), /"\/groups": "mail\.groups\.title"/);
	assert.match(read("src/components/admin-search-utils.ts"), /"\/groups": \["mail\.groups\."\]/);
	for (const key of ["mail.groups.title", "mail.groups.hint", "mail.groups.create", "mail.groups.addMember", "mail.groups.noDomains", "admin.section.groups"]) {
		assert.ok(en[key], `en ${key}`);
		assert.ok(cs[key], `cs ${key}`);
	}
});

test("groups page toasts and scrolls to errors, keeps input on failure", () => {
	const page = read("src/app/(admin)/groups/page.tsx");
	assert.match(page, /toast\.error\(error\)/);
	assert.match(page, /errorRef\.current\?\.scrollIntoView/);
	assert.match(page, /const created = await act\(/);
	assert.match(page, /if \(created\) \{/);
	assert.doesNotMatch(page, /<select[\s>]/, "no native dropdowns");
	assert.doesNotMatch(page, /<main className="mx-auto w-full max-w-4xl/, "no nested main inside the admin layout");
});

test("mailboxes page explains a disabled Mail module instead of an empty list", () => {
	const page = read("src/app/(admin)/mailboxes/page.tsx");
	// HTTP errors are no longer swallowed into an empty list.
	assert.match(page, /if \(!res\.ok\) throw Object\.assign\(new Error\(data\.error \?\? t\("mailboxes\.loadFailed"\)\), \{ status: res\.status \}\)/);
	assert.match(page, /const mailDisabled = mailboxes\.isError && \(mailboxes\.error as \{ status\?: number \}\)\?\.status === 404;/);
	assert.match(page, /t\("mailboxes\.mailDisabled"\)/);
	assert.match(page, /!mailboxes\.isLoading && !mailboxes\.isError && \(mailboxes\.data\?\.mailboxes \?\? \[\]\)\.length === 0/);
	// The domain picker keeps a real width and explains a missing domain.
	assert.match(page, /containerClassName="min-w-0 max-w-\[55%\] flex-1 basis-44 shrink-0/);
	assert.match(page, /t\("mailboxes\.noDomains"\)/);
	assert.match(page, /toast\.error\(error instanceof Error \? error\.message : t\("mailboxes\.failed"\)\)/);
	for (const key of ["mailboxes.mailDisabled", "mailboxes.loadFailed", "mailboxes.noDomains", "mailboxes.domainsLoadFailed", "common.retry"]) {
		assert.ok(en[key], `en ${key}`);
		assert.ok(cs[key], `cs ${key}`);
	}
});

test("contacts layout and page share one column width and clear the phone action", () => {
	const layout = read("src/app/contacts/layout.tsx");
	assert.match(layout, /<main className="mx-auto w-full min-w-0 max-w-5xl flex-1 px-4 py-6 max-md:pb-24 sm:px-6">/);
	assert.match(layout, /<AppToaster \/>/);
	const page = read("packages/plugin-app-contacts/src/components/contacts-page.tsx");
	assert.match(page, /<div className="w-full min-w-0 space-y-6">/);
	assert.doesNotMatch(page, /max-w-3xl/);
	for (const key of ["contacts.myContacts", "contacts.orgDirectory", "contacts.exportCsv", "contacts.directoryLoadFailed", "contacts.directoryEmpty"]) {
		assert.ok(page.includes(`t("${key}")`), key);
		assert.ok(en[key] && cs[key], `catalog ${key}`);
	}
	for (const dialog of ["contact-edit-dialog", "contact-delete-dialog"]) {
		const source = read(`packages/plugin-app-contacts/src/components/${dialog}.tsx`);
		assert.match(source, /toast\.error\(error\)/, dialog);
		assert.match(source, /errorRef\.current\?\.scrollIntoView/, dialog);
	}
});
