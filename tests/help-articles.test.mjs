import assert from "node:assert/strict";
import { globSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(join(tmpdir(), "mailflare-help-test-"));
after(() => rmSync(outDir, { recursive: true, force: true }));
const outfile = join(outDir, "help.mjs");

await build({
	stdin: {
		contents: `export * from "./src/lib/help/articles.ts";`,
		resolveDir: root,
		sourcefile: "help-test-entry.ts",
		loader: "ts",
	},
	outfile,
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node22",
	tsconfig: join(root, "tsconfig.json"),
	logLevel: "silent",
});

const { HELP_ARTICLES, HELP_CATEGORIES, getHelpArticle, searchHelpArticles, filterHelpArticles, helpArticleModuleUnavailable } = await import(
	pathToFileURL(outfile).href
);

test("help articles have unique slugs, known categories and both locales", () => {
	const slugs = HELP_ARTICLES.map((article) => article.slug);
	assert.equal(new Set(slugs).size, slugs.length, "duplicate slug");
	const categoryIds = new Set(HELP_CATEGORIES.map((category) => category.id));
	for (const article of HELP_ARTICLES) {
		assert.ok(categoryIds.has(article.category), `${article.slug}: unknown category`);
		for (const lang of ["cs", "en"]) {
			assert.ok(article.title[lang].trim(), `${article.slug}: empty ${lang} title`);
			assert.ok(article.summary[lang].trim(), `${article.slug}: empty ${lang} summary`);
			assert.ok(article.body[lang].length >= 3, `${article.slug}: ${lang} body too short`);
			assert.ok(article.keywords[lang].length > 0, `${article.slug}: no ${lang} keywords`);
		}
		for (const related of article.related ?? []) {
			assert.ok(getHelpArticle(related), `${article.slug}: related ${related} does not exist`);
			assert.notEqual(related, article.slug, `${article.slug}: relates to itself`);
		}
	}
	// Every category shown in the help center has at least one article.
	for (const category of HELP_CATEGORIES) {
		assert.ok(
			HELP_ARTICLES.some((article) => article.category === category.id),
			`category ${category.id} is empty`,
		);
	}
});

test("help search matches titles, keywords, error codes and ignores diacritics", () => {
	assert.ok(searchHelpArticles("WebClient 67").some((a) => a.slug === "network-drive-webclient-errors"));
	assert.ok(searchHelpArticles("DRIVE_ENCRYPTION_KEY").some((a) => a.slug === "drive-encryption-key"));
	assert.ok(searchHelpArticles("skenovani").some((a) => a.slug === "antivirus-scanning-clamav"));
	assert.ok(searchHelpArticles("7882").some((a) => a.slug === "meet-call-not-working"));
	assert.equal(searchHelpArticles("").length, HELP_ARTICLES.length);
	assert.equal(searchHelpArticles("zzz-no-such-topic").length, 0);
});

test("every article deep-links into existing app routes in both locales", () => {
	// Routes from page.tsx files, with route groups stripped: (admin)/backups -> /backups.
	const routes = new Set();
	for (const base of ["src/app", ...globSync("packages/plugin-app-*/src/pages", { cwd: root })]) {
		for (const page of globSync("**/page.tsx", { cwd: join(root, base) })) {
			const segments = page.replace(/\/page\.tsx$/, "").split("/").filter((segment) => segment && !segment.startsWith("("));
			routes.add(segments.length ? `/${segments.join("/")}` : "/");
		}
	}
	for (const article of HELP_ARTICLES) {
		const hrefsByLang = {};
		for (const lang of ["cs", "en"]) {
			const blocks = article.body[lang].filter((block) => block.kind === "links");
			assert.equal(blocks.length, 1, `${article.slug}: ${lang} must have exactly one links block`);
			hrefsByLang[lang] = blocks[0].items.map((item) => item.href);
			for (const item of blocks[0].items) {
				assert.ok(item.label.trim(), `${article.slug}: empty ${lang} link label for ${item.href}`);
				assert.ok(routes.has(item.href), `${article.slug}: ${item.href} is not an existing route`);
			}
		}
		assert.deepEqual(hrefsByLang.cs, hrefsByLang.en, `${article.slug}: cs/en link targets differ`);
	}
});

test("help articles carry audience/module tags, OpenTables exists, CRM is not admin-only", () => {
	for (const article of HELP_ARTICLES) {
		assert.ok(["user", "admin"].includes(article.audience), `${article.slug}: audience`);
	}
	const tables = getHelpArticle("opentables-bases-records-views");
	assert.ok(tables, "OpenTables article exists");
	assert.equal(tables.moduleId, "tables");
	assert.equal(tables.audience, "user");
	const crm = getHelpArticle("opencrm-companies-deals-tickets");
	assert.equal(crm.moduleId, "crm");
	assert.ok(!JSON.stringify(crm.body).includes("administrators-only"), "CRM article must not claim admin-only");
	assert.ok(JSON.stringify(crm.body).includes("access matrix"), "CRM article describes the access matrix");
});

test("help search is full-text over bodies and filters by audience/module", () => {
	// "thumbnails" appears only in the OpenTables body, not title/summary/keywords.
	assert.ok(searchHelpArticles("thumbnails").some((a) => a.slug === "opentables-bases-records-views"));
	// Diacritic-insensitive body search in Czech.
	assert.ok(searchHelpArticles("nahledy obrazkovych").some((a) => a.slug === "opentables-bases-records-views"));
	const adminOnly = filterHelpArticles(HELP_ARTICLES, { audience: "admin" });
	assert.ok(adminOnly.length > 0 && adminOnly.every((a) => a.audience === "admin"));
	const enabled = new Set(["drive"]);
	const visible = filterHelpArticles(HELP_ARTICLES, { enabledModuleIds: enabled, onlyEnabledModules: true });
	assert.ok(!visible.some((a) => a.slug === "opentables-bases-records-views"));
	assert.ok(visible.some((a) => a.slug === "getting-started-first-steps"), "module-less articles stay");
	assert.equal(helpArticleModuleUnavailable(getHelpArticle("opentables-bases-records-views"), enabled), true);
	assert.equal(helpArticleModuleUnavailable(getHelpArticle("opentables-bases-records-views"), null), false);
});
