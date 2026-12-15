#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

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

let downloaded = 0;
for (const app of APPS) {
	const url = `https://github.com/${REPO}/releases/download/${TAG}/craft-${app}.tar.gz`;
	try {
		const res = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(20_000) });
		if (!res.ok) continue;
		const appDir = path.join(targetRoot, app);
		fs.mkdirSync(appDir, { recursive: true });
		const tgzPath = path.join(targetRoot, `craft-${app}.tar.gz`);
		fs.writeFileSync(tgzPath, Buffer.from(await res.arrayBuffer()));
		execFileSync("tar", ["-xzf", tgzPath, "-C", appDir]);
		fs.rmSync(tgzPath, { force: true });
		downloaded += 1;
		console.log(`[craft-wasm] installed ${app}`);
	} catch {
		// Optional prebuilt bundle; skip cleanly if release is not published yet.
	}
}
console.log(`[craft-wasm] ready (${downloaded}/${APPS.length} prebuilt WASM bundles installed)`);
