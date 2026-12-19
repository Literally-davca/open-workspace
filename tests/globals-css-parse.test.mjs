import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import postcss from "postcss";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

test("globals.css parses as CSS (a stray */ in a comment breaks the production build only)", () => {
	const css = readFileSync(join(root, "src/app/globals.css"), "utf8");
	assert.doesNotThrow(() => postcss.parse(css, { from: "src/app/globals.css" }));
});
