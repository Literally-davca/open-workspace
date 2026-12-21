import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

// Bundled like tests/wave2-sites.test.mjs: lib modules use extensionless
// relative imports that plain Node cannot resolve.
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = mkdtempSync(join(tmpdir(), "open-workspace-custom-code-"));
after(() => rmSync(dir, { recursive: true, force: true }));
await build({
	entryPoints: {
		blocks: join(root, "src/lib/sites/blocks.ts"),
		modules: join(root, "src/lib/workspace/modules.ts"),
		assistantContext: join(root, "src/lib/agent/assistant-context.ts"),
		siteI18n: join(root, "src/lib/sites/i18n.ts"),
		marketI18n: join(root, "src/lib/market/i18n.ts"),
		help: join(root, "src/lib/help/articles.ts"),
	},
	outdir: dir,
	outExtension: { ".js": ".mjs" },
	bundle: true,
	platform: "node",
	format: "esm",
	logLevel: "silent",
	alias: { "@": join(root, "src") },
});
const blocks = await import(pathToFileURL(join(dir, "blocks.mjs")).href);
const modules = await import(pathToFileURL(join(dir, "modules.mjs")).href);
const assistant = await import(pathToFileURL(join(dir, "assistantContext.mjs")).href);
const siteI18n = await import(pathToFileURL(join(dir, "siteI18n.mjs")).href);
const marketI18n = await import(pathToFileURL(join(dir, "marketI18n.mjs")).href);
const help = await import(pathToFileURL(join(dir, "help.mjs")).href);
const read = (path) => readFileSync(join(root, path), "utf8");

test("custom HTML sanitizer keeps safe markup, drops script/iframe/handlers/js URLs", () => {
	const dirty = [
		`<section class="hero" onclick="evil()"><h2 style="color: red; background: url(https://evil.example/x)">Hi &amp; bye</h2>`,
		`<script>alert(1)</script><iframe src="https://evil.example"></iframe>`,
		`<a href="javascript:alert(1)">bad</a> <a href="https://example.com" target="_blank">ok</a>`,
		`<a href="&#106;avascript:alert(1)">entity</a>`,
		`<img src="https://evil.example/x.png" alt="x" onerror="evil()"><img src="/s/site/asset/abc" alt="mine">`,
		`<form action="/x"><input name="q"></form><svg onload="evil()"><circle/></svg>`,
		`<p title="a&quot;b">text</p><unknown-tag>kept</unknown-tag></section>`,
	].join("");
	const clean = blocks.sanitizeSiteHtml(dirty);
	assert.match(clean, /<section class="hero">/);
	assert.match(clean, /Hi &amp; bye/);
	assert.match(clean, /style="color: red"/);
	assert.doesNotMatch(clean, /script|iframe|onclick|onerror|onload|javascript:|evil\.example|<form|<svg|<input/i);
	assert.match(clean, /<a>bad<\/a>/);
	assert.match(clean, /<a href="https:\/\/example\.com\/" target="_blank" rel="noopener noreferrer">ok<\/a>/);
	assert.match(clean, /<img src="\/s\/site\/asset\/abc" alt="mine">/);
	assert.match(clean, /kept/);
	assert.equal(blocks.sanitizeSiteHtml("<script>alert(1)</script>"), "");
	assert.equal(blocks.sanitizeSiteHtml(42), "");
	// Full-document paste: html/head/body unwrap, title drops with content.
	assert.equal(
		blocks.sanitizeSiteHtml("<html><head><title>T</title><meta charset=utf-8></head><body><p>Body</p></body></html>"),
		"<p>Body</p>",
	);
});

test("custom CSS sanitizer drops @import/foreign url/expression, keeps media/keyframes", () => {
	const dirty = [
		`@import url("https://evil.example/x.css");`,
		`.hero { color: red; background: url(https://evil.example/x.png); width: expression(alert(1)); }`,
		`.local { background-image: url(/s/site/asset/abc); }`,
		`@media (max-width: 40rem) { .hero { padding: 1rem; } }`,
		`@keyframes pulse { from { opacity: 0; } to { opacity: 1; } }`,
		`@font-face { font-family: X; src: url(https://evil.example/x.woff2); }`,
		`.x { behavior: url(evil.htc); } </style><script>alert(1)</script>`,
	].join("\n");
	const clean = blocks.sanitizeSiteCss(dirty);
	assert.match(clean, /\.hero \{ color: red; \}/);
	assert.match(clean, /url\(\/s\/site\/asset\/abc\)/);
	assert.match(clean, /@media \(max-width: 40rem\)/);
	assert.match(clean, /@keyframes pulse/);
	assert.doesNotMatch(clean, /@import|@font-face|evil\.example|expression|behavior|<|script/i);
	assert.equal(blocks.sanitizeSiteCss(null), "");
});

test("html block, page source and CSS flow through normalize/snapshot/render", () => {
	const normalized = blocks.normalizeBlocks([
		{ id: "h", type: "html", html: `<div onclick="x()"><strong>Bold</strong></div>` },
		{ id: "s", type: "html", html: "<script>alert(1)</script>" },
	]);
	assert.deepEqual(normalized, [{ id: "h", type: "html", html: "<div><strong>Bold</strong></div>" }]);

	const snapshot = blocks.parseSiteSnapshot(JSON.stringify({
		title: "Site",
		description: "",
		themeColor: "#2563eb",
		visibility: "public",
		customCss: "body { background: #fff; } @import 'https://evil.example/x.css';",
		pages: [
			{ path: "", title: "Home", blocks: normalized, html: "", css: ".hero { color: blue; }" },
			{ path: "raw", title: "Raw", blocks: [{ id: "t", type: "text", text: "hidden" }], html: "<main><h1>Source</h1><script>x()</script></main>", css: "" },
		],
		publishedAt: 1,
	}));
	assert.ok(snapshot);
	assert.doesNotMatch(snapshot.customCss, /@import/);
	const ctx = {
		basePath: "/s/site",
		appOrigin: "",
		locale: "en",
		embeddableFormIds: new Set(),
		labels: { formUnavailable: "no", documentDownload: "dl", calendarEmpty: "none", poweredBy: "OW" },
	};
	const home = blocks.renderSitePageHtml(snapshot, snapshot.pages[0], ctx);
	assert.match(home, /<div><strong>Bold<\/strong><\/div>/);
	assert.match(home, /body \{ background: #fff; \}/);
	assert.match(home, /\.hero \{ color: blue; \}/);
	assert.doesNotMatch(home, /<script/i);
	assert.match(blocks.siteContentSecurityPolicy(null), /script-src 'none'/);
	// Page HTML source replaces the blocks.
	const raw = blocks.renderSitePageHtml(snapshot, snapshot.pages[1], ctx);
	assert.match(raw, /<main><h1>Source<\/h1><\/main>/);
	assert.doesNotMatch(raw, /hidden/);
	// Old snapshots without the new fields still parse.
	const legacy = blocks.parseSiteSnapshot(JSON.stringify({
		title: "Old", pages: [{ path: "", title: "H", blocks: [] }],
	}));
	assert.equal(legacy.customCss, "");
	assert.equal(legacy.pages[0].html, "");
	assert.equal(legacy.pages[0].css, "");
});

test("sites storage/API/editor carry custom code; migration in all dialects", () => {
	const store = read("src/lib/sites/store.ts");
	assert.match(store, /customCss: sanitizeSiteCss\(site\.customCss\)/);
	assert.match(store, /html: sanitizeSiteHtml\(page\.html\)/);
	assert.match(store, /ALTER TABLE ep_sites ADD COLUMN custom_css/);
	assert.match(store, /ALTER TABLE ep_sites_pages ADD COLUMN custom_html/);
	assert.match(read("src/app/api/sites/[id]/route.ts"), /customCss: z\.string\(\)/);
	assert.match(read("src/app/api/sites/[id]/pages/[pageId]/route.ts"), /sanitizeSiteHtml\(parsed\.data\.html\)/);
	assert.match(read("src/app/sites/[id]/block-editor.tsx"), /block\.type === "html"/);
	const editor = read("src/app/sites/[id]/page.tsx");
	assert.match(editor, /sites\.pageHtml/);
	assert.match(editor, /sites\.pageCss/);
	assert.match(editor, /name="customCss"/);
	for (const key of ["sites.block.html", "sites.pageHtml", "sites.pageCss", "sites.customCss", "sites.customCssHint"]) {
		assert.ok(siteI18n.SITE_STRINGS[key].en && siteI18n.SITE_STRINGS[key].cs, key);
	}
	for (const file of [
		"drizzle/migrations/0141_ep_sites_custom_code.sql",
		"drizzle/migrations-pg/0065_ep_sites_custom_code.sql",
		"drizzle/migrations-mysql/0065_ep_sites_custom_code.sql",
	]) {
		assert.ok(existsSync(join(root, file)), file);
		const sql = read(file);
		assert.match(sql, /ALTER TABLE ep_sites ADD COLUMN custom_css/);
		assert.match(sql, /ALTER TABLE ep_sites_pages ADD COLUMN custom_html/);
		assert.match(sql, /ALTER TABLE ep_sites_pages ADD COLUMN custom_css/);
	}
	// MySQL cannot default LONGTEXT.
	assert.doesNotMatch(read("drizzle/migrations-mysql/0065_ep_sites_custom_code.sql"), /DEFAULT/);
	// Backup already carries both tables (columns are dynamic).
	assert.match(read("src/lib/backups/tables.ts"), /"ep_sites", "ep_sites_pages"/);
});

test("market detail is a dialog with sections and pinned actions, not below the catalog", () => {
	const page = read("src/app/market/page.tsx");
	assert.match(page, /<Dialog open=\{selected !== null\}/);
	assert.match(page, /<DialogContent/);
	assert.match(page, /market\.about/);
	assert.match(page, /market\.declaredScopes/);
	assert.doesNotMatch(page, /detailRef/);
	// Token issue closes the dialog so the one-time banner is visible.
	assert.match(page, /setSelectedId\(null\);\s*\n\s*setTokenOnce\(body\.token\)/);
	for (const key of ["market.about", "market.versionLabel", "market.vendor", "market.source", "market.homepage"]) {
		assert.ok(marketI18n.MARKET_STRINGS.en[key] && marketI18n.MARKET_STRINGS.cs[key], key);
	}
});

test("whiteboard stays unavailable like OpenSign; CRM/accounting/dashboards/warehouse shipped as default-off modules", () => {
	const whiteboard = modules.WORKSPACE_MODULES.find((candidate) => candidate.id === "whiteboard");
	assert.equal(whiteboard.defaultEnabled, false);
	assert.equal(whiteboard.unavailable, true);
	assert.equal(whiteboard.appId, undefined);
	assert.match(whiteboard.unavailableReason, /thinking phase/);
	assert.equal(modules.isWorkspaceModuleUnavailable("whiteboard"), true);
	for (const id of ["crm", "accounting", "dashboards", "warehouse"]) {
		const mod = modules.WORKSPACE_MODULES.find((candidate) => candidate.id === id);
		assert.ok(mod, id);
		assert.equal(mod.defaultEnabled, false, id);
		assert.equal(mod.unavailable, undefined, id);
		assert.equal(mod.appId, `app-${id}`, id);
		assert.equal(modules.defaultEnabledModulesMap()[id], false, id);
		assert.equal(modules.isWorkspaceModuleUnavailable(id), false, id);
		assert.equal(modules.APP_ID_TO_MODULE_ID[`app-${id}`], id, id);
	}
	const catalog = read("src/lib/market/catalog.ts");
	assert.doesNotMatch(catalog, /id: "(crm-helpdesk|accounting|dashboards)"/);
	assert.equal(Object.values(modules.defaultEnabledModulesMap()).filter(Boolean).length, 1);
});

test("assistant knows the new apps: routes, quick actions, tools, floating panel", () => {
	assert.deepEqual(assistant.assistantContextFromRoute("/sites/site-1"), { app: "sites", itemId: "site-1" });
	assert.deepEqual(assistant.assistantContextFromRoute("/mind/map-1"), { app: "mind", itemId: "map-1" });
	assert.deepEqual(assistant.assistantContextFromRoute("/market"), { app: "market" });
	assert.deepEqual(assistant.assistantContextFromRoute("/guard"), { app: "guard" });
	assert.deepEqual(assistant.assistantContextFromRoute("/vault"), { app: "vault" });
	for (const app of ["sites", "mind", "market", "guard", "vault", "automate"]) {
		assert.ok(assistant.ASSISTANT_APPS.includes(app), app);
		assert.ok(assistant.assistantQuickActions({ app }).length >= 2, app);
		assert.match(assistant.assistantContextNote({ app }), new RegExp(app));
	}
	const en = JSON.parse(read("src/lib/i18n/en.json"));
	const cs = JSON.parse(read("public/locales/cs.json"));
	for (const app of ["sites", "mind", "market", "guard", "vault", "automate"]) {
		for (const action of assistant.assistantQuickActions({ app, itemId: "x" })) {
			assert.ok(en[action.labelKey], `en ${action.labelKey}`);
			assert.ok(cs[action.labelKey], `cs ${action.labelKey}`);
			assert.ok(en[action.detailKey], `en ${action.detailKey}`);
			assert.ok(cs[action.detailKey], `cs ${action.detailKey}`);
		}
	}
	const tools = read("src/lib/tools/module-tools.ts");
	for (const name of [
		"list_sites", "get_site", "create_site", "publish_site",
		"list_mind_maps", "get_mind_map", "list_market_addons",
		"list_automate_flows", "get_automate_flow", "guard_overview", "vault_overview",
	]) {
		assert.match(tools, new RegExp(`name: "${name}"`), name);
	}
	// Guard/Vault tools are admin-only; publish is a chat proposal.
	assert.match(tools, /available: adminOnly/);
	assert.match(tools, /requireAdminModule\(context, "guard"\)/);
	assert.match(tools, /requireAdminModule\(context, "vault"\)/);
	assert.match(tools, /name: "publish_site"[\s\S]*?confirmInChat: true/);
	assert.match(read("src/lib/tools/registry.ts"), /moduleTools\(env\)/);
	const floating = read("src/components/agent/floating-assistant.tsx");
	for (const prefix of ["/sites", "/mind", "/market", "/automate"]) {
		assert.ok(floating.includes(`"${prefix}"`), prefix);
	}
});

test("help covers the new modules in both locales", () => {
	for (const slug of [
		"opensites-websites-and-custom-code",
		"openmind-mind-maps",
		"openmarket-add-ons",
		"openautomate-flows-and-app-script",
		"openguard-and-openvault-admin",
	]) {
		const article = help.getHelpArticle(slug);
		assert.ok(article, slug);
		assert.ok(article.body.cs.length >= 3 && article.body.en.length >= 3, slug);
	}
	assert.ok(help.searchHelpArticles("whiteboard").some((a) => a.slug === "openmarket-add-ons"));
	assert.ok(help.searchHelpArticles("app script").some((a) => a.slug === "openautomate-flows-and-app-script"));
});
