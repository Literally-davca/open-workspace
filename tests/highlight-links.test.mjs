import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import {
	buildHighlightUrl,
	buildPluginHighlightUrl,
	buildSettingsUrl,
	HIGHLIGHT_TARGETS,
} from "../src/lib/ui/highlight-registry.ts";
import { getLegacySettingsHref } from "../src/components/settings/settings-modal-utils.ts";

async function readTree(dir) {
	const entries = await readdir(dir, { withFileTypes: true });
	const chunks = [];
	for (const entry of entries) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) chunks.push(await readTree(path));
		else if (/\.(ts|tsx)$/.test(entry.name)) chunks.push(await readFile(path, "utf8"));
	}
	return chunks.join("\n");
}

test("assistant settings links open on the Launcher, never the mail inbox", () => {
	assert.equal(buildSettingsUrl("security", "security-2fa"), "/launch?settings=security&highlight=security-2fa");
	assert.equal(buildSettingsUrl("ai-memory", "ai-memory"), "/launch?settings=ai-memory&highlight=ai-memory");
	for (const target of HIGHLIGHT_TARGETS) {
		const url = buildHighlightUrl(target.route, target.id);
		assert.ok(!url.startsWith("/inbox"), `${target.id} links into the mail module: ${url}`);
		assert.ok(!url.startsWith("/settings/"), `${target.id} uses a legacy settings URL: ${url}`);
		// Module-bound screens must declare their module so the assistant can
		// withhold the link while that module is disabled.
		if (/^\/(drive|docs|sheets|slides|meet|chat|tasks|keep|forms|contacts|calendar)\b/.test(target.route)) {
			assert.ok(target.moduleId, `${target.id} route ${target.route} has no moduleId`);
		}
	}
});

test("plugin highlight links stay reachable without mail", () => {
	assert.equal(buildPluginHighlightUrl("mail", "admin"), "/plugins?highlight=plugin-mail");
	assert.equal(
		buildPluginHighlightUrl("mail", "user"),
		"/launch?settings=plugins%2Fmail&highlight=plugin-mail",
	);
});

test("legacy /settings URLs redirect to the Launcher-hosted modal", () => {
	assert.equal(
		getLegacySettingsHref("/settings/security", "?highlight=security-2fa", ""),
		"/launch?highlight=security-2fa&settings=security",
	);
	assert.equal(getLegacySettingsHref("/settings", "", ""), "/launch?settings=appearance");
});

test("no source file hardcodes an inbox-hosted settings link", async () => {
	const src = await readTree("src");
	assert.ok(!src.includes("/inbox?settings="), "found a hardcoded /inbox?settings= link");
});

test("every highlight target has a matching anchor in the UI", async () => {
	const ui = `${await readTree("src")}\n${await readTree("packages")}`;
	for (const target of HIGHLIGHT_TARGETS) {
		const anchored =
			ui.includes(`data-ow-highlight="${target.id}"`) ||
			// Ribbon groups render data-ow-highlight={`editor-ribbon-${group.id}`}.
			(target.id.startsWith("editor-ribbon-") &&
				ui.includes("data-ow-highlight={`editor-ribbon-${group.id}`}") &&
				ui.includes(`id: "${target.id.replace("editor-ribbon-", "")}"`));
		assert.ok(anchored, `no data-ow-highlight anchor for ${target.id}`);
	}
});
