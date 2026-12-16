#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";

const REPO = process.env.CRAFT_WASM_REPO || "Literally-davca/open-workspace";
const TAG = process.env.CRAFT_WASM_TAG || "craft-wasm-latest";
const APPS = [
	"wordcraft",
	"gridcraft",
	"deckcraft",
	"pdfcraft",
	"figcraft",
	"photocraft",
	"vectorcraft",
	"designcraft",
];

const targetRoot = path.join(process.cwd(), "public", "craft-bundles");
fs.mkdirSync(targetRoot, { recursive: true });

/**
 * Precompress the big text/binary assets. A .wasm bundle is 30–115 MB raw and ~3x smaller
 * gzipped; server/runtime/craft-bundles.ts serves the `.gz` sibling when the browser accepts
 * gzip, so editors start in seconds instead of appearing to hang on the loading screen.
 */
function precompress(dir) {
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		const file = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			precompress(file);
			continue;
		}
		if (!/\.(wasm|js|css)$/.test(entry.name) || entry.name.endsWith(".gz")) continue;
		const data = fs.readFileSync(file);
		if (data.length < 100_000) continue;
		fs.writeFileSync(`${file}.gz`, gzipSync(data, { level: 6 }));
	}
}

let downloaded = 0;
const missing = [];
for (const app of APPS) {
	const url = `https://github.com/${REPO}/releases/download/${TAG}/craft-${app}.tar.gz`;
	try {
		const res = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(60_000) });
		if (!res.ok) {
			missing.push(`${app} (HTTP ${res.status})`);
			continue;
		}
		const appDir = path.join(targetRoot, app);
		fs.mkdirSync(appDir, { recursive: true });
		const tgzPath = path.join(targetRoot, `craft-${app}.tar.gz`);
		fs.writeFileSync(tgzPath, Buffer.from(await res.arrayBuffer()));
		execFileSync("tar", ["-xzf", tgzPath, "-C", appDir]);
		fs.rmSync(tgzPath, { force: true });
		if (!fs.existsSync(path.join(appDir, "index.html"))) {
			missing.push(`${app} (no index.html in archive)`);
			fs.rmSync(appDir, { recursive: true, force: true });
			continue;
		}
		precompress(appDir);
		downloaded += 1;
		console.log(`[craft-wasm] installed ${app}`);
	} catch (error) {
		// Optional prebuilt bundle; skip cleanly if release is not published yet.
		missing.push(`${app} (${error instanceof Error ? error.message : "download failed"})`);
	}
}
console.log(`[craft-wasm] ready (${downloaded}/${APPS.length} prebuilt WASM bundles installed)`);
if (missing.length) {
	console.warn(`[craft-wasm] WARNING: missing bundles: ${missing.join(", ")} — those editors will show the "bundle missing" screen. Run the "Build Craft WASM Bundles" workflow to publish them.`);
}
