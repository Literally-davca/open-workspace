import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

// Bundled like tests/wave1-forms-admin.test.mjs: lib modules use
// extensionless relative imports that plain Node cannot resolve.
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = mkdtempSync(join(tmpdir(), "open-workspace-wave2-sites-"));
after(() => rmSync(dir, { recursive: true, force: true }));
await build({
	entryPoints: {
		blocks: join(root, "src/lib/sites/blocks.ts"),
		domains: join(root, "src/lib/sites/domains.ts"),
		permissions: join(root, "src/lib/sites/permissions.ts"),
		i18n: join(root, "src/lib/sites/i18n.ts"),
		modules: join(root, "src/lib/workspace/modules.ts"),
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
const domains = await import(pathToFileURL(join(dir, "domains.mjs")).href);
const permissions = await import(pathToFileURL(join(dir, "permissions.mjs")).href);
const i18n = await import(pathToFileURL(join(dir, "i18n.mjs")).href);
const modules = await import(pathToFileURL(join(dir, "modules.mjs")).href);

test("sites module is registered and off by default (only Drive is on)", () => {
	const sites = modules.WORKSPACE_MODULES.find((mod) => mod.id === "sites");
	assert.ok(sites, "sites module exists");
	assert.equal(sites.defaultEnabled, false);
	assert.equal(sites.appId, "app-sites");
	const defaults = modules.defaultEnabledModulesMap();
	assert.equal(defaults.sites, false);
	assert.equal(defaults.drive, true);
	assert.equal(Object.values(defaults).filter(Boolean).length, 1, "only Drive defaults on");
});

test("block normalisation drops raw HTML, scripts and unknown fields", () => {
	const normalized = blocks.normalizeBlocks([
		{ id: "a", type: "heading", level: 2, text: "<script>alert(1)</script>", onclick: "evil()" },
		{ id: "b", type: "html", html: "<script>alert(1)</script>" },
		{ id: "c", type: "text", text: "Hello", style: "color:red" },
		{ id: "d", type: "button", label: "Click", url: "javascript:alert(1)" },
		{ id: "e", type: "button", label: "OK", url: "https://example.com/x" },
		{ id: "f", type: "image", driveItemId: "", alt: "x" },
		{ id: "g", type: "calendar", title: "Events", events: [{ title: "leaked", startsAt: 1 }] },
		"nonsense",
		null,
	]);
	assert.deepEqual(normalized.map((block) => block.id), ["a", "c", "e", "g"]);
	assert.equal(normalized[0].text, "<script>alert(1)</script>", "text is kept as data, escaped at render");
	assert.equal("onclick" in normalized[0], false);
	assert.equal("style" in normalized[1], false);
	assert.equal(normalized[3].events, undefined, "calendar events are publish-time data only");
});

test("block URLs only allow http(s), mailto, tel, fragments and same-site paths", () => {
	for (const bad of [
		"javascript:alert(1)",
		"JaVaScRiPt:alert(1)",
		"data:text/html,<script>1</script>",
		"vbscript:msgbox",
		"//evil.example/phish",
		"https://user:pass@example.com/",
		"java\tscript:alert(1)",
		"/\\evil.example",
		"example.com/no-scheme",
		"",
	]) {
		assert.equal(blocks.safeBlockUrl(bad), null, bad);
	}
	assert.equal(blocks.safeBlockUrl("https://example.com/a?b=1"), "https://example.com/a?b=1");
	assert.equal(blocks.safeBlockUrl("mailto:hi@example.com"), "mailto:hi@example.com");
	assert.equal(blocks.safeBlockUrl("/about"), "/about");
	assert.equal(blocks.safeBlockUrl("#top"), "#top");
});

test("rendered page escapes user content and ships no scripts", () => {
	const snapshot = {
		title: "<img src=x onerror=alert(1)>",
		description: '"><script>alert(2)</script>',
		themeColor: "#2563eb",
		visibility: "public",
		publishedAt: 1,
		pages: [
			{
				path: "",
				title: "Home",
				blocks: blocks.normalizeBlocks([
					{ id: "h", type: "heading", level: 1, text: "<b>Hi</b>" },
					{ id: "t", type: "text", text: "Line <script>alert(3)</script>\n\nSecond" },
					{ id: "b", type: "button", label: "<Click>", url: "https://example.com" },
				]),
			},
		],
	};
	const html = blocks.renderSitePageHtml(snapshot, snapshot.pages[0], {
		basePath: "/s/demo",
		appOrigin: "",
		locale: "en",
		embeddableFormIds: new Set(),
		labels: { formUnavailable: "n/a", documentDownload: "Download", calendarEmpty: "None", poweredBy: "OpenSites" },
	});
	assert.doesNotMatch(html, /<script/);
	assert.doesNotMatch(html, /<img src=x/);
	assert.match(html, /&lt;script&gt;alert\(3\)&lt;\/script&gt;/);
	assert.match(html, /&lt;b&gt;Hi&lt;\/b&gt;/);
	assert.match(html, /href="\/s\/demo\/"/);
	const csp = blocks.siteContentSecurityPolicy("https://workspace.example.com");
	assert.match(csp, /script-src 'none'/);
	assert.match(csp, /frame-src 'self' https:\/\/workspace\.example\.com/);
	assert.match(csp, /default-src 'none'/);
});

test("form blocks only frame embeddable forms, on the app origin", () => {
	const snapshot = {
		title: "Site",
		description: "",
		themeColor: "#2563eb",
		visibility: "public",
		publishedAt: 1,
		pages: [{ path: "", title: "Home", blocks: [{ id: "f", type: "form", formId: "frm_1", title: "Contact" }] }],
	};
	const ctx = {
		basePath: "",
		appOrigin: "https://workspace.example.com",
		locale: "cs",
		labels: { formUnavailable: "nedostupný", documentDownload: "Stáhnout", calendarEmpty: "Žádné", poweredBy: "OpenSites" },
	};
	const embedded = blocks.renderSitePageHtml(snapshot, snapshot.pages[0], { ...ctx, embeddableFormIds: new Set(["frm_1"]) });
	assert.match(embedded, /<iframe src="https:\/\/workspace\.example\.com\/f\/frm_1"/);
	const blocked = blocks.renderSitePageHtml(snapshot, snapshot.pages[0], { ...ctx, embeddableFormIds: new Set() });
	assert.doesNotMatch(blocked, /<iframe/);
	assert.match(blocked, /nedostupný/);
});

test("slugs and page paths are validated, reserved words refused", () => {
	assert.equal(blocks.isValidSiteSlug("my-site"), true);
	assert.equal(blocks.isValidSiteSlug("ab"), false);
	assert.equal(blocks.isValidSiteSlug("Admin"), false);
	assert.equal(blocks.isValidSiteSlug("login"), false);
	assert.equal(blocks.isValidSiteSlug("-leading"), false);
	assert.equal(blocks.slugifySiteTitle("Můj Intranet!"), "muj-intranet");
	assert.equal(blocks.normalizePagePath(""), "");
	assert.equal(blocks.normalizePagePath("/About/Team/"), "about/team");
	assert.equal(blocks.normalizePagePath("../etc"), null);
	assert.equal(blocks.normalizePagePath("asset/logo"), null);
	assert.equal(blocks.normalizePagePath("a b"), null);
	assert.equal(blocks.normalizePagePath("a//b"), null);
});

test("snapshot parsing re-normalises blocks and keeps calendar events", () => {
	const snapshot = blocks.parseSiteSnapshot(JSON.stringify({
		title: "Site",
		description: "",
		themeColor: "not-a-color",
		visibility: "public",
		publishedAt: 5,
		pages: [{
			path: "",
			title: "Home",
			blocks: [
				{ id: "x", type: "html", html: "<script>1</script>" },
				{ id: "cal", type: "calendar", title: "Events", events: [{ title: "Meet", startsAt: 1000, endsAt: 2000, location: "Office" }] },
			],
		}],
	}));
	assert.ok(snapshot);
	assert.equal(snapshot.themeColor, blocks.SITE_DEFAULT_THEME);
	assert.deepEqual(snapshot.pages[0].blocks.map((block) => block.type), ["calendar"]);
	assert.equal(snapshot.pages[0].blocks[0].events[0].title, "Meet");
	assert.equal(blocks.parseSiteSnapshot("not json"), null);
	assert.equal(blocks.parseSiteSnapshot(null), null);
});

test("custom domains are normalised and the app host cannot be claimed", () => {
	assert.equal(domains.normalizeSiteDomain("https://WWW.Example.com/"), "www.example.com");
	assert.equal(domains.normalizeSiteDomain("example.com."), "example.com");
	assert.equal(domains.normalizeSiteDomain("localhost"), null);
	assert.equal(domains.normalizeSiteDomain("127.0.0.1"), null);
	assert.equal(domains.normalizeSiteDomain("intranet"), null);
	assert.equal(domains.normalizeSiteDomain("*.example.com"), null);
	assert.equal(domains.normalizeSiteDomain("mta-sts.example.com"), null);
	assert.equal(domains.normalizeSiteDomain("example.com:8080"), null);
	const appUrl = "https://workspace.example.com";
	assert.equal(domains.canClaimDomain("www.example.com", appUrl), true);
	assert.equal(domains.canClaimDomain("workspace.example.com", appUrl), false, "app host is not takeable");
	assert.equal(domains.isAppHost("workspace.example.com", appUrl), true);
	assert.equal(domains.isAppHost("localhost:3000", appUrl), true);
	assert.equal(domains.isAppHost("192.168.1.10", appUrl), true);
	assert.equal(domains.isAppHost("ep-pi", appUrl), true, "single-label LAN/Tailscale name");
	assert.equal(domains.isForeignHost("www.example.com", appUrl), true);
	assert.equal(domains.isForeignHost("www.example.com", undefined), false, "no APP_URL, cannot tell");
});

test("TXT ownership proof requires the exact token value", () => {
	assert.equal(domains.siteTxtRecordName("www.example.com"), "_openworkspace-verify.www.example.com");
	assert.equal(domains.txtRecordsProveOwnership(["openworkspace-site-verify=abc123"], "abc123"), true);
	assert.equal(domains.txtRecordsProveOwnership(["openworkspace-site-verify=abc1234"], "abc123"), false);
	assert.equal(domains.txtRecordsProveOwnership(["something else"], "abc123"), false);
	assert.equal(domains.txtRecordsProveOwnership([], "abc123"), false);
});

test("roles and published visibility fail closed", () => {
	assert.equal(permissions.canEditSite("owner"), true);
	assert.equal(permissions.canEditSite("editor"), true);
	assert.equal(permissions.canEditSite("viewer"), false);
	assert.equal(permissions.canEditSite(null), false);
	assert.equal(permissions.canPublishSite("viewer"), false);
	assert.equal(permissions.canManageSite("editor"), false);
	assert.equal(permissions.isGrantableSiteRole("owner"), false);
	assert.equal(permissions.canAccessPublishedSite({ visibility: "public", published: true, signedIn: false }), true);
	assert.equal(permissions.canAccessPublishedSite({ visibility: "internal", published: true, signedIn: false }), false);
	assert.equal(permissions.canAccessPublishedSite({ visibility: "internal", published: true, signedIn: true }), true);
	assert.equal(permissions.canAccessPublishedSite({ visibility: "public", published: false, signedIn: true }), false);
});

test("UI strings exist in English and Czech", () => {
	for (const [key, entry] of Object.entries(i18n.SITE_STRINGS)) {
		assert.ok(entry.en, `${key} en`);
		assert.ok(entry.cs, `${key} cs`);
	}
	assert.equal(i18n.siteText("cs", "sites.publish"), "Publikovat");
	assert.equal(i18n.siteText("en", "sites.publish"), "Publish");
	assert.equal(i18n.siteText("de", "sites.publish"), "Publish");
	assert.equal(i18n.siteText("en", "sites.version", { no: 3 }), "Version 3");
});

test("every sites API route goes through the module gate", () => {
	const routes = [
		"src/app/api/sites/route.ts",
		"src/app/api/sites/[id]/route.ts",
		"src/app/api/sites/[id]/pages/route.ts",
		"src/app/api/sites/[id]/pages/[pageId]/route.ts",
		"src/app/api/sites/[id]/publish/route.ts",
		"src/app/api/sites/[id]/versions/[versionId]/route.ts",
		"src/app/api/sites/[id]/members/route.ts",
		"src/app/api/sites/[id]/domains/route.ts",
		"src/app/api/sites/[id]/domains/[domainId]/route.ts",
		"src/app/api/sites/[id]/domains/[domainId]/verify/route.ts",
		"src/app/api/sites/[id]/preview/[[...path]]/route.ts",
		"src/app/api/sites/[id]/preview/asset/[itemId]/route.ts",
		"src/app/api/sites/[id]/pickers/route.ts",
	];
	for (const route of routes) {
		const source = readFileSync(join(root, route), "utf8");
		assert.match(source, /requireSitesUser\(request\)/, `${route} is gated`);
	}
	const server = readFileSync(join(root, "src/lib/sites/server.ts"), "utf8");
	assert.match(server, /isWorkspaceModuleEnabled\(env\.DB, "sites"\)/);
	const proxy = readFileSync(join(root, "src/proxy.ts"), "utf8");
	assert.match(proxy, /resolveSiteSlugForDomain/);
	assert.match(proxy, /x-ow-sites-host/);
});

test("published header wraps long unbroken titles instead of overflowing", () => {
	const snapshot = {
		title: "Supercalifragilisticexpialidocious".repeat(4),
		description: "x".repeat(200),
		themeColor: "#2563eb",
		visibility: "public",
		publishedAt: 1,
		pages: [{ path: "", title: "Home", blocks: [] }],
	};
	const html = blocks.renderSitePageHtml(snapshot, snapshot.pages[0], {
		basePath: "/s/demo",
		appOrigin: "",
		locale: "en",
		embeddableFormIds: new Set(),
		labels: { formUnavailable: "n/a", documentDownload: "Download", calendarEmpty: "None", poweredBy: "OpenSites" },
	});
	assert.match(html, /header h1\{[^}]*overflow-wrap:anywhere/);
	assert.match(html, /nav a\{[^}]*overflow-wrap:anywhere/);
});

test("validation/undo strings exist in EN and CS", () => {
	for (const key of ["sites.titleRequired", "sites.pageTitleRequired", "sites.slugInvalid", "sites.addPageHint", "sites.pageDeleted", "sites.undo", "sites.domainRemoveConfirm"]) {
		assert.ok(i18n.siteText("en", key), key);
		assert.notEqual(i18n.siteText("cs", key), i18n.siteText("en", key), `${key} translated`);
	}
	assert.match(i18n.siteText("en", "sites.deleteSiteConfirm"), /cannot be undone/);
});

test("editor: Advanced/Code toggle, responsive preview, draft vs live bar", () => {
	const read = (path) => readFileSync(join(root, path), "utf8");
	const page = read("src/app/sites/[id]/page.tsx");
	assert.ok(page.includes("sites.advancedCode"), "advanced toggle");
	assert.ok(page.includes('name="customCss"'), "hidden customCss input preserves the value while collapsed");
	assert.ok(page.includes("SitePreview"), "responsive preview component");
	assert.ok(page.includes("draftStatus"), "draft vs live status");
	const preview = read("src/components/sites/site-preview.tsx");
	for (const width of ["768px", "390px"]) assert.ok(preview.includes(width), width);
});
