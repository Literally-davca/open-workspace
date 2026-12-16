import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(join(tmpdir(), "mailflare-pwa-manifest-"));
after(() => rmSync(outDir, { recursive: true, force: true }));

async function loadManifest() {
	const outfile = join(outDir, "manifest.mjs");
	await build({
		entryPoints: [join(root, "src/app/manifest.ts")],
		bundle: true,
		format: "esm",
		platform: "node",
		outfile,
		logLevel: "silent",
	});
	return (await import(pathToFileURL(outfile).href)).default();
}

test("manifest has a maskable icon entry that exists in public/", async () => {
	const manifest = await loadManifest();
	const maskable = manifest.icons.filter((icon) => icon.purpose === "maskable");
	assert.equal(maskable.length, 1);
	assert.equal(maskable[0].sizes, "512x512");
	assert.equal(maskable[0].type, "image/png");
	// Icon URLs carry a cache-busting `?v=` query; the file on disk does not.
	const bytes = readFileSync(join(root, "public", maskable[0].src.split("?")[0]));
	assert.equal(bytes.readUInt32BE(16), 512, "PNG width");
	assert.equal(bytes.readUInt32BE(20), 512, "PNG height");
});

test("manifest keeps the existing any-purpose icons", async () => {
	const manifest = await loadManifest();
	const anyIcons = manifest.icons.filter((icon) => !icon.purpose || icon.purpose === "any");
	assert.deepEqual(anyIcons.map((icon) => icon.src), ["/icon-192.png?v=ow2", "/icon-512.png?v=ow2"]);
});

test("manifest theme_color matches the light viewport theme colour", async () => {
	const manifest = await loadManifest();
	const layout = readFileSync(join(root, "src/app/layout.tsx"), "utf8");
	const light = layout.match(/prefers-color-scheme: light\)", color: "(#[0-9a-f]{6})"/i)?.[1];
	assert.ok(light);
	assert.equal(manifest.theme_color, light);
});

// Android masks the icon to a circle of 40% of the width; the artwork must sit inside the 80% safe zone (radius 205 of 512).
test("maskable icon artwork fits inside the safe-zone circle", async () => {
	const { default: sharp } = await import("sharp");
	const iconPath = join(root, "public/icon-maskable-512.png");
	const { data, info } = await sharp(iconPath).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
	const svg = readFileSync(join(root, "public/icon.svg"), "utf8");
	// The artwork is the four white squares; what remains is the gradient background.
	const backgroundSvg = svg.replace(/<rect[^>]*fill="#fff"[^>]*\/>\s*/g, "");
	const background = await sharp(Buffer.from(backgroundSvg)).resize(info.width, info.height).ensureAlpha().raw().toBuffer();
	let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
	for (let y = 0; y < info.height; y++) {
		for (let x = 0; x < info.width; x++) {
			const i = (y * info.width + x) * 4;
			const differsFromBackground = [0, 1, 2, 3].some((channel) => Math.abs(data[i + channel] - background[i + channel]) > 16);
			if (data[i + 3] > 16 && differsFromBackground) {
				x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
			}
		}
	}
	assert.ok(x1 >= 0, "artwork differs from the background");
	const centre = info.width / 2;
	for (const [x, y] of [[x0, y0], [x1, y0], [x0, y1], [x1, y1]]) {
		assert.ok(Math.hypot(x - centre, y - centre) <= 205, `corner ${x},${y} outside the safe zone`);
	}
	assert.ok(x1 - x0 > 250, "logo should still fill about 60% of the width");
});

async function loadIcons() {
	const outfile = join(outDir, "icons.mjs");
	await build({
		entryPoints: [join(root, "src/lib/branding/icons.ts")],
		bundle: true,
		format: "esm",
		platform: "node",
		outfile,
		logLevel: "silent",
	});
	return import(pathToFileURL(outfile).href);
}

// Browsers cache favicons per URL, so every icon URL must be versioned: replacing
// the artwork at an unchanged URL is what left tabs showing the old Mailflare icon.
test("every manifest icon URL is cache-busted and exists in public/", async () => {
	const manifest = await loadManifest();
	for (const icon of manifest.icons) {
		assert.match(icon.src, /\?v=[^&]+$/, icon.src);
		const bytes = readFileSync(join(root, "public", icon.src.split("?")[0]));
		assert.ok(bytes.length > 0, icon.src);
	}
});

test("default metadata icons are the versioned packaged OW set, not the branding endpoint", async () => {
	const { metadataIcons } = await loadIcons();
	const icons = metadataIcons(false);
	const urls = icons.icon.map((icon) => icon.url);
	assert.deepEqual(urls, ["/favicon.ico?v=ow2", "/icon.svg?v=ow2", "/icon-96.png?v=ow2", "/icon-192.png?v=ow2"]);
	assert.equal(icons.shortcut, "/favicon.ico?v=ow2");
	assert.deepEqual(icons.apple, [{ url: "/apple-touch-icon.png?v=ow2", sizes: "180x180", type: "image/png" }]);
	for (const icon of icons.icon) {
		assert.ok(icon.sizes && icon.type, JSON.stringify(icon));
		assert.ok(readFileSync(join(root, "public", icon.url.split("?")[0])).length > 0, icon.url);
	}
});

test("custom metadata icon is the versioned branding endpoint only", async () => {
	const { metadataIcons, brandingIconUrl, DEFAULT_ICON_URL } = await loadIcons();
	assert.deepEqual(metadataIcons(true, "123").icon, [{ url: "/api/branding/icon?v=123" }]);
	assert.equal(brandingIconUrl(true), "/api/branding/icon?v=ow2");
	assert.equal(brandingIconUrl(false, "123"), DEFAULT_ICON_URL);
});

test("root layout has no unversioned or hand-written favicon link", () => {
	const layout = readFileSync(join(root, "src/app/layout.tsx"), "utf8");
	assert.ok(!layout.includes('rel="icon"'), "metadata icons are the single source");
	assert.ok(!layout.includes('"/api/branding/icon"'), "no unversioned branding icon URL");
	assert.ok(layout.includes("metadataIcons(hasCustomIcon, iconVersion)"));
});
