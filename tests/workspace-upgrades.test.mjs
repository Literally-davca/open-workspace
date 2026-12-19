import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

test("workspace media module exports SVG sanitizer and 10 MB limit", async () => {
	const src = await readFile("src/lib/workspace/media.ts", "utf8");
	assert.match(src, /MAX_WORKSPACE_MEDIA_BYTES = 10 \* 1024 \* 1024/);
	assert.match(src, /export function sanitizeSvgBytes/);
	assert.match(src, /foreignObject/);
	assert.match(src, /fetchRemoteImage/);
});

test("workspace fonts module self-hosts bank fonts without external browser CDN", async () => {
	const src = await readFile("src/lib/workspace/fonts.ts", "utf8");
	const shared = await readFile("src/lib/workspace/fonts-shared.ts", "utf8");
	assert.match(shared, /export const FONT_BANK_CATALOG/);
	assert.match(src, /export function detectFontFormat/);
	assert.match(shared, /export function buildFontFaceCss/);
	assert.match(shared, /export function buildDocumentTypographyCss/);
	// Client components import values from the shared module, so it must stay
	// free of server-only imports or the production build fails.
	assert.doesNotMatch(shared, /next\/headers|@\/db|auth\/cookies|drive\/access|drive\/share-links/);
	assert.doesNotMatch(src + shared, /fonts\.googleapis\.com/);
});

test("editor ribbon supports 4 display modes and reduced-motion tab animations", async () => {
	const src = await readFile("src/components/workspace/editor-ribbon.tsx", "utf8");
	assert.match(src, /"compact" \| "ribbon" \| "tabs-only" \| "hidden"/);
	assert.match(src, /ep-ribbon-slide-/);
	const css = await readFile("src/app/globals.css", "utf8");
	assert.match(css, /@keyframes ep-ribbon-slide-left/);
	assert.match(css, /prefers-reduced-motion: reduce/);
});

test("editor color picker supports 2D HSV picker, EyeDropper, document colors, and gradients", async () => {
	const src = await readFile("src/components/workspace/editor-color-picker.tsx", "utf8");
	assert.match(src, /EyeDropper/);
	assert.match(src, /documentColors/);
	assert.match(src, /allowGradient/);
	assert.match(src, /hexToHsv/);
});

test("suggestions API supports view+suggest share links with anonymous rate limiting", async () => {
	const src = await readFile("src/app/api/drive/items/[id]/suggestions/route.ts", "utf8");
	assert.match(src, /resolveShareEditorSession/);
	assert.match(src, /checkAnonRateLimit/);
	assert.match(src, /export async function DELETE/);
});

test("side panel API blocks javascript: URLs and stores config per user", async () => {
	const src = await readFile("src/app/api/profile/side-panel/route.ts", "utf8");
	assert.match(src, /ep_user_side_panel_preferences/);
	assert.match(src, /isSafeSidePanelUrl/);
	assert.match(src, /parsed\.protocol === "https:" \|\| parsed\.protocol === "http:"/);
});

test("spotlight controller keeps ?highlight= in URL and runs 5s animation", async () => {
	const src = await readFile("src/components/ui/spotlight-highlight.tsx", "utf8");
	assert.match(src, /HIGHLIGHT_DURATION_MS = 5000/);
	assert.match(src, /data-ow-highlight/);
	assert.match(src, /prefers-reduced-motion: reduce/);
	assert.doesNotMatch(src, /replaceState/);
});

test("AI assistant wires plugin awareness, spotlight targets, reference links, and editor bridge", async () => {
	const tools = await readFile("src/lib/agent/editor-tools.ts", "utf8");
	assert.match(tools, /get_workspace_plugins_status/);
	assert.match(tools, /link_ow_ui_target/);
	assert.match(tools, /fetch_reference_link/);
	assert.match(tools, /create_or_update_sheet_chart/);
	assert.match(tools, /insert_document_link/);
	assert.match(tools, /generate_or_insert_image/);
});

test("quick app connect uses single-use 5m pairing tokens and openworkspace:// URI", async () => {
	const pairing = await readFile("src/lib/auth/app-pairing.ts", "utf8");
	assert.match(pairing, /APP_PAIRING_TTL_MS = 5 \* 60 \* 1000/);
	assert.match(pairing, /consumed_at IS NULL/);
	const rustAuth = await readFile("desktop/src/auth.rs", "utf8");
	assert.match(rustAuth, /pub fn parse_connect_deep_link/);
	assert.match(rustAuth, /pub async fn exchange_pairing_code/);
	const iss = await readFile("desktop/installer/windows.iss", "utf8");
	assert.match(iss, /Software\\Classes\\openworkspace/);
});

test("audit: share-editor cookie reaches suggestions/media/fonts APIs", async () => {
	// Path=/api/workspace/files/<id> kept the cookie from ever reaching
	// /api/drive/items/<id>/suggestions, so anonymous view+suggest
	// links could not actually suggest.
	const src = await readFile("src/lib/drive/share-links.ts", "utf8");
	assert.match(src, /Path=\/api; Max-Age=/);
	assert.doesNotMatch(src, /Path=\/api\/workspace\/files\//);
	const suggestions = await readFile("src/app/api/drive/items/[id]/suggestions/route.ts", "utf8");
	// Per-browser anonymous identity, not one shared actor per link.
	assert.match(suggestions, /ow_anon_suggest/);
	assert.match(suggestions, /issueAnonActorCookie/);
});

test("audit: font validation is magic-byte only, side panel rejects backslash URLs", async () => {
	const fonts = await readFile("src/lib/workspace/fonts.ts", "utf8");
	assert.doesNotMatch(fonts, /lower\.endsWith\("\.woff2"\)/);
	const sidePanel = await readFile("src/app/api/profile/side-panel/route.ts", "utf8");
	assert.match(sidePanel, /includes\("\\\\"\)/);
});

test("audit: spotlight registry routes exist and anchors are rendered", async () => {
	const registry = await readFile("src/lib/ui/highlight-registry.ts", "utf8");
	assert.doesNotMatch(registry, /\/inbox\?settings=/);
	assert.doesNotMatch(registry, /\/settings\/devices/);
	assert.doesNotMatch(registry, /route: "\/settings\//, "settings targets go through buildSettingsUrl on the Launcher");
	assert.match(registry, /id: "ai-image-model"/, "image model card exists, so its spotlight target stays");
	for (const [file, id] of [
		["src/app/(settings)/settings/ai-memory/page.tsx", "ai-memory"],
		["src/app/(settings)/settings/security/page.tsx", "security-2fa"],
		["src/app/(settings)/settings/security/page.tsx", "devices"],
		["src/app/(settings)/settings/appearance/page.tsx", "appearance"],
		["src/app/(settings)/settings/app-passwords/page.tsx", "dav-sync"],
		["src/app/(admin)/agent/page.tsx", "ai-provider"],
		["src/components/agent/image-model-settings.tsx", "ai-image-model"],
	]) {
		const src = await readFile(file, "utf8");
		assert.ok(src.includes(`data-ow-highlight="${id}"`), `${file} missing anchor ${id}`);
	}
	// The dedicated image model must be configurable from the admin UI,
	// not only through its API endpoint.
	const adminPage = await readFile("src/app/(admin)/agent/page.tsx", "utf8");
	assert.match(adminPage, /ImageModelSettings/);
});

test("audit: quick connect hand-off, protocol self-registration, code entry", async () => {
	const platform = await readFile("desktop/src/platform.rs", "utf8");
	// Secondary launch forwards the connect URI instead of dropping it.
	assert.match(platform, /send_connect_request/);
	const filetypes = await readFile("desktop/src/filetypes.rs", "utf8");
	// Protocol registered on startup, not only by the installer.
	assert.match(filetypes, /Software\\Classes\\openworkspace/);
	assert.match(filetypes, /URLAssociations/);
	const ui = await readFile("desktop/ui.html", "utf8");
	assert.match(ui, /pairingCode/);
	assert.match(ui, /XXXX-XXXX/);
	const main = await readFile("desktop/src/main.rs", "utf8");
	assert.match(main, /"pairingConnect"/);
	assert.match(main, /process_connect_requests/);
	const pairingRoute = await readFile("src/app/api/auth/app-pairing/route.ts", "utf8");
	assert.match(pairingRoute, /getPublicOrigin/);
	const exchange = await readFile("src/app/api/auth/app-pairing/exchange/route.ts", "utf8");
	assert.match(exchange, /user\.disabled/);
});

test("audit: meet moderation requires a host record, meet attachments need only meet", async () => {
	for (const file of [
		"src/app/api/workspace/meet/rooms/[code]/moderate/route.ts",
		"src/app/api/workspace/meet/rooms/[code]/lobby/route.ts",
	]) {
		const src = await readFile(file, "utf8");
		assert.match(src, /!room \|\| \(room\.hostUserId !== user\.id/);
	}
	const attachments = await readFile("src/app/api/workspace/chat/attachments/route.ts", "utf8");
	assert.match(attachments, /roomId\.startsWith\("meet:"\) \? "meet" : "chat"/);
	const chip = await readFile("src/components/workspace/doc-ow-link-extension.tsx", "utf8");
	assert.match(chip, /escapeHtml\(text\)/);
});
