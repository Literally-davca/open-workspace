import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getCraftBundleHeaders, getSecurityHeaders } from "../src/lib/security/headers.ts";
import {
	craftBundleCacheControl,
	isCraftBundlePath,
	resolveCraftBundleFile,
} from "../server/runtime/craft-bundles.ts";

test("Craft bundle CSP allows WebAssembly compilation, the app policy does not", () => {
	const craft = getCraftBundleHeaders().find((h) => h.key === "Content-Security-Policy")?.value ?? "";
	assert.match(craft, /script-src[^;]*'wasm-unsafe-eval'/);
	assert.match(craft, /worker-src 'self' blob:/);
	const app = getSecurityHeaders().find((h) => h.key === "Content-Security-Policy")?.value ?? "";
	assert.doesNotMatch(app, /wasm-unsafe-eval/);
});

test("craft bundle paths resolve inside the bundle root only", () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "craft-bundles-"));
	assert.equal(isCraftBundlePath("/craft-bundles/wordcraft/index.html"), true);
	assert.equal(isCraftBundlePath("/craft/wordcraft"), false);
	assert.equal(
		resolveCraftBundleFile(root, "/craft-bundles/wordcraft/index.html"),
		path.join(root, "wordcraft", "index.html"),
	);
	assert.equal(resolveCraftBundleFile(root, "/craft-bundles/../secret.txt"), null);
	assert.equal(resolveCraftBundleFile(root, "/craft-bundles/%2e%2e%2fsecret.txt"), null);
	assert.equal(resolveCraftBundleFile(root, "/craft-bundles/"), null);
});

test("hashed craft assets are immutable, index.html revalidates", () => {
	assert.match(craftBundleCacheControl("/craft-bundles/wordcraft/wordcraft-web-abc_bg.wasm"), /immutable/);
	assert.equal(craftBundleCacheControl("/craft-bundles/wordcraft/index.html"), "no-cache");
});
