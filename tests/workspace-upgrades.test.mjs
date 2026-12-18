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
	assert.match(src, /owRibbonSlideLeft/);
	assert.match(src, /prefers-reduced-motion: reduce/);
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
