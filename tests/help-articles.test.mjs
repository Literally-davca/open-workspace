import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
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

const { HELP_ARTICLES, HELP_CATEGORIES, getHelpArticle, searchHelpArticles } = await import(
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
