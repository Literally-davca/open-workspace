import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createWopiToken, sanitizeWopiFileId, verifyWopiToken } from "../src/lib/drive/collabora.ts";
import { parseImapCommand } from "../server/runtime/imap-parser.ts";
import { isFeatureEnabled } from "../src/lib/features/ep-features.ts";
import { resolveWorkspaceAppIcon, WORKSPACE_APP_ICONS } from "../src/lib/apps/workspace-icons.ts";
import { BUILTIN_TEMPLATES, classifyDriveFile, createMinimalPptxBytes, createPptxFromSlides, extractSlidesFromPptx, workspaceFileUrl } from "../src/lib/workspace/files.ts";
import { resolveServiceProxyTarget } from "../server/runtime/service-proxy.ts";
import { flattenMessages } from "../src/lib/i18n/flatten.ts";
import { parseWorkspaceSearchQuery } from "../src/lib/workspace/search-query.ts";
import { blobStorageKey, computeBlobHash } from "../src/lib/drive/versions.ts";
import { createLiveKitToken, deriveLiveKitBrowserUrl, getLiveKitConfig, sanitizeRoomCode } from "../src/lib/workspace/livekit.ts";
import { defaultEnabledModulesMap } from "../src/lib/workspace/modules.ts";
import { responsesToCsv, validateFormSubmission } from "../src/lib/workspace/forms.ts";
import { CRAFT_APP_LIST, isCraftAppId, resolveCraftAppForFilename } from "../src/lib/workspace/craft-apps.ts";
import { parseCollabRoomPath } from "../server/runtime/collab-hub.ts";
import { decryptDriveBytes, encryptDriveBytes, hasEncryptedDriveMagic, isEncryptedDrivePayload, shouldEncryptDriveForUser } from "../src/lib/drive/encryption.ts";

test("Collabora WOPI tokens sign, verify, reject tampering, and sanitize file IDs", () => {
	const env = { WOPI_SECRET: "unit-test-wopi-secret-at-least-32-chars" };
	const { token } = createWopiToken(env, {
		fileId: "doc_123",
		filename: "smlouva.docx",
		userId: "usr_1",
		userName: "David",
		canWrite: true,
	});

	const valid = verifyWopiToken(env, token);
	assert.equal(valid?.fileId, "doc_123");
	assert.equal(valid?.canWrite, true);

	assert.equal(verifyWopiToken(env, `${token}tampered`), null);
	assert.equal(sanitizeWopiFileId("doc_123.docx"), "doc_123.docx");
	assert.throws(() => sanitizeWopiFileId("../../etc/passwd"));
});

test("classic IMAP4rev1 command parser handles quoted arguments and UID commands", () => {
	const login = parseImapCommand('A001 LOGIN "david@emptypockets.eu" "my secret pass"');
	assert.deepEqual(login, {
		tag: "A001",
		command: "LOGIN",
		args: ['"david@emptypockets.eu"', '"my secret pass"'],
	});

	const fetch = parseImapCommand("A002 UID FETCH 1:* (FLAGS RFC822.SIZE)");
	assert.equal(fetch?.tag, "A002");
	assert.equal(fetch?.command, "UID");
	assert.equal(fetch?.args[0], "FETCH");
});

test("registrationLocked and collabora feature toggles work via env", async () => {
	assert.equal(await isFeatureEnabled("registrationLocked", { FEATURE_REGISTRATION_LOCKED: "1" }), true);
	assert.equal(await isFeatureEnabled("registrationLocked", { FEATURE_REGISTRATION_LOCKED: "0" }), false);
	assert.equal(await isFeatureEnabled("collabora", { FEATURE_COLLABORA: "1" }), true);
});

test("all 8 custom Workspace app SVG icons exist in public/icons/apps", () => {
	for (const relPath of Object.values(WORKSPACE_APP_ICONS)) {
		const abs = path.join(process.cwd(), "public", relPath.replace(/^\//, ""));
		assert.ok(fs.existsSync(abs), `Missing icon file: ${abs}`);
	}
});

test("resolveWorkspaceAppIcon maps app IDs and legacy /app-icons paths to custom SVGs", () => {
	assert.equal(resolveWorkspaceAppIcon("app-email"), "/icons/apps/mail.svg");
	assert.equal(resolveWorkspaceAppIcon("/app-icons/app-drive.png"), "/icons/apps/drive.svg");
	assert.equal(resolveWorkspaceAppIcon("/app-icons/app-calendar.png"), "/icons/apps/calendar.svg");
	assert.equal(resolveWorkspaceAppIcon("/icons/apps/custom.svg"), "/icons/apps/custom.svg");
});

test("oidc config defaults allowUnverifiedEmailLink to true and availability-utils exposes Docs, Sheets, Slides", () => {
	const oidcSource = fs.readFileSync(path.join(process.cwd(), "src/lib/auth/oidc.ts"), "utf8");
	assert.match(oidcSource, /allowUnverifiedEmailLink:\s*readEnv\(env,\s*"OIDC_ALLOW_UNVERIFIED_EMAIL_LINK"\)\.toLowerCase\(\)\s*!==\s*"false"/);
	assert.match(oidcSource, /claims\.emailVerified === false && !config\.allowUnverifiedEmailLink/);

	const availSource = fs.readFileSync(path.join(process.cwd(), "src/lib/apps/availability-utils.ts"), "utf8");
	assert.match(availSource, /id:\s*"app-docs"/);
	assert.match(availSource, /id:\s*"app-sheets"/);
	assert.match(availSource, /id:\s*"app-slides"/);
	assert.doesNotMatch(availSource, /id:\s*"app-shared-drives"/);
	assert.match(availSource, /resolveWorkspaceAppIcon/);
});

test("workspace files classifier, URLs, templates, and global Ctrl+K search query parser work", () => {
	assert.equal(classifyDriveFile("Notes.epdoc", "application/octet-stream"), "doc");
	assert.equal(classifyDriveFile("Budget.xlsx", "application/octet-stream"), "sheet");
	assert.equal(classifyDriveFile("Deck.pptx", "application/octet-stream"), "slide");
	assert.equal(workspaceFileUrl("doc", "drv_1"), "/docs/drv_1");
	assert.equal(workspaceFileUrl("sheet", "drv_2"), "/sheets/drv_2");
	assert.equal(workspaceFileUrl("slide", "drv_3"), "/slides/drv_3");
	assert.ok(BUILTIN_TEMPLATES.some((t) => t.kind === "doc"));
	assert.ok(BUILTIN_TEMPLATES.some((t) => t.kind === "sheet"));
	assert.ok(BUILTIN_TEMPLATES.some((t) => t.kind === "slide"));

	const parsed = parseWorkspaceSearchQuery("from:david@emptypockets.eu is:unread type:doc after:2026-01-01 quarterly report");
	assert.equal(parsed.from, "david@emptypockets.eu");
	assert.equal(parsed.unread, true);
	assert.equal(parsed.driveType, "doc");
	assert.equal(parsed.after, "2026-01-01");
	assert.equal(parsed.text, "quarterly report");
});

test("all 12 vendored AGPL-3.0 plugins exist in packages/ with LICENSE files", () => {
	const expected = [
		"app-booking", "app-calendar", "app-contacts", "app-drive", "app-email", "app-launcher",
		"db-postgres", "db-postgres-js", "email-client", "email-notes", "email-smtp", "email-unified-inbox",
	];
	for (const id of expected) {
		const dir = path.join(process.cwd(), "packages", `plugin-${id}`);
		assert.ok(fs.existsSync(path.join(dir, "package.json")), `Missing package.json in plugin-${id}`);
		assert.ok(fs.existsSync(path.join(dir, "LICENSE")), `Missing LICENSE in plugin-${id}`);
	}
});

test("git-style Drive version hashing is deterministic and content-addressed", () => {
	const h1 = computeBlobHash("hello workspace");
	const h2 = computeBlobHash("hello workspace");
	const h3 = computeBlobHash("hello workspace v2");
	assert.equal(h1, h2);
	assert.notEqual(h1, h3);
	assert.equal(h1.length, 64);
	assert.equal(blobStorageKey(h1), `drive-blobs/${h1.slice(0, 2)}/${h1}`);
});

test("LiveKit HS256 JWT token signing and room code sanitization work", () => {
	assert.equal(sanitizeRoomCode("Team-Sync_01"), "team-sync_01");
	assert.throws(() => sanitizeRoomCode("ab"));
	const jwt = createLiveKitToken(
		{ apiKey: "devkey", apiSecret: "devsecret" },
		{ identity: "usr_1", name: "David", room: "team-sync" },
	);
	const parts = jwt.split(".");
	assert.equal(parts.length, 3);
	const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
	assert.equal(payload.iss, "devkey");
	assert.equal(payload.sub, "usr_1");
	assert.equal(payload.video.room, "team-sync");
	assert.equal(payload.video.roomJoin, true);
});

test("default workspace modules enable ONLY drive by default", () => {
	const map = defaultEnabledModulesMap();
	assert.equal(map.drive, true);
	for (const [key, enabled] of Object.entries(map)) {
		if (key !== "drive") assert.equal(enabled, false, `Module ${key} should default to false`);
	}
});

test("Drive AES-256-GCM encryption round-trips, passes through plaintext, and enforces user policy", () => {
	const env = { DRIVE_ENCRYPTION_KEY: "unit-test-drive-key-at-least-32-chars" };
	const plain = new TextEncoder().encode("Top secret workspace document");
	const enc = encryptDriveBytes(plain, env);
	assert.equal(isEncryptedDrivePayload(enc), true);
	assert.equal(isEncryptedDrivePayload(plain), false);
	assert.deepEqual(decryptDriveBytes(enc, env), plain);
	assert.deepEqual(decryptDriveBytes(plain, env), plain);

	assert.equal(shouldEncryptDriveForUser({ mode: "off", userIds: ["u1"], updatedAt: null }, "u1"), false);
	assert.equal(shouldEncryptDriveForUser({ mode: "all", userIds: [], updatedAt: null }, "u2"), true);
	assert.equal(shouldEncryptDriveForUser({ mode: "selected", userIds: ["u1"], updatedAt: null }, "u1"), true);
	assert.equal(shouldEncryptDriveForUser({ mode: "selected", userIds: ["u1"], updatedAt: null }, "u2"), false);
	assert.equal(hasEncryptedDriveMagic(enc.subarray(0, 6)), true);
	assert.equal(hasEncryptedDriveMagic(plain.subarray(0, 6)), false);
});

test("P0 regressions: Drive dialog pointer-events cleanup, upload encryption + Range decryption, and Sheets/Docs autosave", () => {
	const dialogSrc = fs.readFileSync(path.join(process.cwd(), "src/design-system/primitives/dialog.tsx"), "utf8");
	assert.ok(dialogSrc.includes("releaseStaleBodyPointerLock"), "Dialog must release stale body pointer-events: none");

	const drivePageSrc = fs.readFileSync(path.join(process.cwd(), "packages/plugin-app-drive/src/pages/(drive)/drive/page.tsx"), "utf8");
	const driveNavSrc = fs.readFileSync(path.join(process.cwd(), "packages/plugin-app-drive/src/pages/(drive)/drive-nav.tsx"), "utf8");
	assert.ok(drivePageSrc.includes("<DropdownMenu.Root modal={false}>"), "Drive row menu should be non-modal to avoid dialog lock");
	assert.ok(driveNavSrc.includes("<DropdownMenu.Root modal={false}>"), "Drive +New menu should be non-modal to avoid dialog lock");

	const uploadCompleteSrc = fs.readFileSync(path.join(process.cwd(), "packages/plugin-app-drive/src/routes/drive/upload/[id]/route.ts"), "utf8");
	const uploadStartSrc = fs.readFileSync(path.join(process.cwd(), "packages/plugin-app-drive/src/routes/drive/upload/route.ts"), "utf8");
	const contentSrc = fs.readFileSync(path.join(process.cwd(), "packages/plugin-app-drive/src/system/lib/drive/content.ts"), "utf8");
	assert.ok(uploadCompleteSrc.includes("encryptDriveBytes") && uploadCompleteSrc.includes("shouldEncryptDriveForUser"), "Multipart upload completion must encrypt bytes when enabled");
	assert.ok(uploadStartSrc.includes("encryptDriveBytes"), "Zero-byte upload must respect Drive encryption policy");
	assert.ok(contentSrc.includes("hasEncryptedDriveMagic"), "Range download must probe magic header and decrypt encrypted blobs before slicing");

	const sheetsSrc = fs.readFileSync(path.join(process.cwd(), "src/components/workspace/sheets-editor.tsx"), "utf8");
	const docsSrc = fs.readFileSync(path.join(process.cwd(), "src/components/workspace/docs-editor.tsx"), "utf8");
	const editorHeaderSrc = fs.readFileSync(path.join(process.cwd(), "src/components/workspace/editor-header.tsx"), "utf8");
	// Dirty/autosave state lives in the shared EditorSaveSession
	// (markDirty/isDirty); the unsaved label is in the shared editor
	// header (saveStatus prop). keepalive is conditional because
	// keepalive bodies are capped at ~64 KB.
	assert.ok(sheetsSrc.includes("EditorSaveSession") && sheetsSrc.includes("session.markDirty") && sheetsSrc.includes("scheduleAutosave") && sheetsSrc.includes("saveStatus={status}") && sheetsSrc.includes("beforeunload") && sheetsSrc.includes("keepalive: body.length < 60_000") && editorHeaderSrc.includes("workspace.status.unsaved"), "Sheets editor must track dirty state, autosave, and guard unload");
	assert.ok(docsSrc.includes("EditorSaveSession") && docsSrc.includes("saveStatus={status}") && docsSrc.includes("beforeunload") && docsSrc.includes("keepalive: body.length < 60_000") && editorHeaderSrc.includes("workspace.status.unsaved"), "Docs editor must flush pending autosave on exit");
});

test("P1 regressions: valid PPTX zip generator, Czech catalog flattening, PDF JSON convert, module gates, and Chat DM recipient", () => {
	// F-09: Valid non-empty OpenXML .pptx PKZIP
	const pptx = createMinimalPptxBytes("Q4 Review");
	assert.ok(pptx.byteLength > 1000, "Minimal .pptx must be non-empty");
	assert.equal(pptx[0], 0x50); // 'P'
	assert.equal(pptx[1], 0x4b); // 'K'
	const pptxText = Buffer.from(pptx).toString("utf8");
	assert.ok(pptxText.includes("[Content_Types].xml"));
	assert.ok(pptxText.includes("Q4 Review"));

	// F-05: Nested + flat Czech catalog flattening
	const flattened = flattenMessages({ common: { continue: "Pokračovat" }, "drive.new": "Nový" });
	assert.equal(flattened["common.continue"], "Pokračovat");
	assert.equal(flattened["drive.new"], "Nový");
	const csCatalog = JSON.parse(fs.readFileSync(path.join(process.cwd(), "public/locales/cs.json"), "utf8"));
	const csFlat = flattenMessages(csCatalog);
	assert.equal(csFlat["drive.myDrive"], "Můj disk");
	assert.equal(csFlat["common.continue"], "Pokračovat");

	// F-04: Convert route supports JSON HTML export
	const convertSrc = fs.readFileSync(path.join(process.cwd(), "src/app/api/drive/convert/route.ts"), "utf8");
	assert.ok(convertSrc.includes('contentTypeHeader.includes("application/json")'));

	// F-06: Module gates exist for workspace app layouts
	for (const mod of ["keep", "tasks", "chat", "meet", "forms", "docs", "sheets", "slides"]) {
		assert.ok(fs.existsSync(path.join(process.cwd(), "src/app", mod, "layout.tsx")), `Missing module gate layout for /${mod}`);
	}

	// F-10: Chat DM requires recipient + enforces membership on messages
	const chatRoomsSrc = fs.readFileSync(path.join(process.cwd(), "src/app/api/workspace/chat/rooms/route.ts"), "utf8");
	const chatMsgsSrc = fs.readFileSync(path.join(process.cwd(), "src/app/api/workspace/chat/messages/route.ts"), "utf8");
	assert.ok(chatRoomsSrc.includes("recipientUserId"));
	assert.ok(chatMsgsSrc.includes("accessibleChatRoom"));

	// F-11: Forms renders native in-app form builder (no Form Forge redirect or external dependency)
	const formsSrc = fs.readFileSync(path.join(process.cwd(), "src/app/forms/page.tsx"), "utf8");
	assert.ok(!formsSrc.includes("redirect(") && !formsSrc.includes("Form Forge") && formsSrc.includes("Start a new form"));
});

test("P2 & Branding regressions: Open Workspace rebrand, 404 routes, Chat mobile drawer, and Drive star/versions UI", () => {
	const manifestSrc = fs.readFileSync(path.join(process.cwd(), "src/app/manifest.ts"), "utf8");
	const footerSrc = fs.readFileSync(path.join(process.cwd(), "src/components/sidebar-footer.tsx"), "utf8");
	const offlineSrc = fs.readFileSync(path.join(process.cwd(), "public/offline.html"), "utf8");
	const enCatalog = fs.readFileSync(path.join(process.cwd(), "src/lib/i18n/en.json"), "utf8");
	assert.ok(manifestSrc.includes("OpenWorkspace") && !manifestSrc.includes("Mailflare"));
	assert.ok(footerSrc.includes("OpenWorkspace") && !footerSrc.includes("cowork.inc"));
	assert.ok(offlineSrc.includes("OpenWorkspace") && !offlineSrc.includes("Mailflare"));
	assert.ok(!enCatalog.includes("Mailflare"), "en.json should not contain leftover Mailflare brand strings");

	assert.ok(fs.existsSync(path.join(process.cwd(), "src/app/api/calls/status/route.ts")));
	assert.ok(fs.existsSync(path.join(process.cwd(), "src/app/api/email-client/refresh/route.ts")));

	const chatPageSrc = fs.readFileSync(path.join(process.cwd(), "src/app/chat/page.tsx"), "utf8");
	assert.ok(chatPageSrc.includes("mobileMenuOpen") && chatPageSrc.includes("lg:pr-(--ep-right-rail-width)"));

	const drivePageSrc = fs.readFileSync(path.join(process.cwd(), "packages/plugin-app-drive/src/pages/(drive)/drive/page.tsx"), "utf8");
	const driveDrawerSrc = fs.readFileSync(path.join(process.cwd(), "packages/plugin-app-drive/src/pages/(drive)/drive-details-drawer.tsx"), "utf8");
	assert.ok(drivePageSrc.includes("/api/drive/starred") && driveDrawerSrc.includes("/versions"));
});

test("Office Suite Parity: Collabora/LiveKit same-origin proxy, multi-slide PPTX round-trip, and Docs/Sheets/Slides editors", () => {
	const coolTarget = resolveServiceProxyTarget("/browser/dist/cool.html", "?WOPISrc=test");
	assert.ok(coolTarget && coolTarget.host === "open-workspace-collabora" && coolTarget.port === 9980 && coolTarget.targetPath === "/browser/dist/cool.html?WOPISrc=test");
	const coolWs = resolveServiceProxyTarget("/cool/https%3A%2F%2Fexample/ws", "");
	assert.ok(coolWs && coolWs.port === 9980);
	const lkTarget = resolveServiceProxyTarget("/livekit/rtc", "?access_token=abc");
	assert.ok(lkTarget && lkTarget.host === "open-workspace-livekit" && lkTarget.port === 7880 && lkTarget.targetPath === "/rtc?access_token=abc");
	assert.equal(resolveServiceProxyTarget("/api/drive/items", ""), null);

	// Multi-slide PPTX generation & lossless round-trip
	const slides = [
		{ id: "s1", title: "Kickoff", body: "Goal 1\nGoal 2", notes: "Welcome everyone", bg: "blue" },
		{ id: "s2", title: "Roadmap", body: "Q1\nQ2", notes: "Highlight Q2", bg: "emerald", imageUrl: "https://example.com/chart.png" },
	];
	const bytes = createPptxFromSlides(slides, "Deck.pptx");
	const text = Buffer.from(bytes).toString("utf8");
	assert.ok(text.includes("ppt/slides/slide1.xml") && text.includes("ppt/slides/slide2.xml"));
	assert.ok(text.includes("docProps/ep-slides.json"));
	const restored = extractSlidesFromPptx(bytes, "Deck.pptx");
	assert.equal(restored.length, 2);
	assert.equal(restored[0].title, "Kickoff");
	assert.equal(restored[1].bg, "emerald");
	assert.equal(restored[1].imageUrl, "https://example.com/chart.png");

	// Editor & CSS parity checks
	const globalsCss = fs.readFileSync(path.join(process.cwd(), "src/app/globals.css"), "utf8");
	assert.ok(globalsCss.includes(".ep-doc-prose h1"), "globals.css must style Docs prose headings");
	const docsSrc = fs.readFileSync(path.join(process.cwd(), "src/components/workspace/docs-editor.tsx"), "utf8");
	assert.ok(docsSrc.includes("WorkspaceEditorHeader") && docsSrc.includes("docs.toggleOutline") && docsSrc.includes("appliedKeyRef"));
	const sheetsSrc = fs.readFileSync(path.join(process.cwd(), "src/components/workspace/sheets-editor.tsx"), "utf8");
	assert.ok(sheetsSrc.includes("WorkspaceEditorHeader") && sheetsSrc.includes("toggleDarkMode") && sheetsSrc.includes("forms.exportCsv"));
	const slidesSrc = fs.readFileSync(path.join(process.cwd(), "src/components/workspace/slides-editor.tsx"), "utf8");
	assert.ok(slidesSrc.includes("WorkspaceEditorHeader") && slidesSrc.includes("Present") && slidesSrc.includes("Collabora"));
});

test("Re-audit P0/P1 regressions: N-01 fresh setup lock order, F-04 Chromium PDF route, N-02 LiveKit proxy & UI, N-03 Czech coverage", () => {
	// N-01: registrationLocked must only apply after hasAdminAccount
	for (const rel of [
		"src/app/(auth)/setup/page.tsx",
		"src/app/(auth)/register/page.tsx",
		"src/app/api/auth/register/route.ts",
	]) {
		const src = fs.readFileSync(path.join(process.cwd(), rel), "utf8");
		const adminIdx = src.indexOf("hasAdminAccount");
		const lockIdx = src.indexOf('isFeatureEnabled("registrationLocked"');
		assert.ok(adminIdx > 0 && lockIdx > adminIdx, `${rel} must check hasAdminAccount before registrationLocked`);
	}

	// F-04: HTML->PDF uses Gotenberg Chromium route with index.html
	const converterSrc = fs.readFileSync(path.join(process.cwd(), "src/lib/drive/converter.ts"), "utf8");
	assert.ok(converterSrc.includes("/forms/chromium/convert/html") && converterSrc.includes('"index.html"'));

	// N-02: LIVEKIT_INTERNAL_URL derives same-origin /livekit WSS proxy + in-app livekit-client UI
	assert.equal(
		deriveLiveKitBrowserUrl("", "http://open-workspace-livekit:7880", "https://workspace.emptypockets.eu"),
		"wss://workspace.emptypockets.eu/livekit",
	);
	assert.equal(
		deriveLiveKitBrowserUrl("ws://open-workspace-livekit:7880", "", "http://localhost:3000"),
		"ws://localhost:3000/livekit",
	);
	const lkCfg = getLiveKitConfig(
		{ LIVEKIT_INTERNAL_URL: "http://open-workspace-livekit:7880", LIVEKIT_API_KEY: "k", LIVEKIT_API_SECRET: "s" },
		"https://workspace.emptypockets.eu",
	);
	assert.equal(lkCfg.enabled, true);
	assert.equal(lkCfg.url, "wss://workspace.emptypockets.eu/livekit");

	const meetRoomSrc = fs.readFileSync(path.join(process.cwd(), "src/app/meet/[room]/page.tsx"), "utf8");
	assert.ok(meetRoomSrc.includes('import("livekit-client")') && meetRoomSrc.includes("ParticipantTile"));

	// N-03: Czech catalog covers core UI namespaces (> 800 keys)
	const cs = JSON.parse(fs.readFileSync(path.join(process.cwd(), "public/locales/cs.json"), "utf8"));
	assert.ok(Object.keys(cs).length >= 800, `Expected >= 800 Czech keys, got ${Object.keys(cs).length}`);
	assert.equal(cs["calendar.today"], "Dnes");
	assert.equal(cs["compose.send"], "Odeslat");
});

test("Re-audit P2 regressions: mailboxes 200 fallback, mobile dock lift, OIDC English, editable quotas, dedicated Contacts shell", () => {
	// N-04: /api/mailboxes?view=selection returns 200 [] when email module is disabled
	const mailboxesRouteSrc = fs.readFileSync(path.join(process.cwd(), "src/app/api/mailboxes/route.ts"), "utf8");
	assert.ok(mailboxesRouteSrc.includes('view") === "selection"') && mailboxesRouteSrc.includes("mailboxes: []"));

	// N-05: Mobile companion dock lifts above bottom input bars on /chat, /meet, /compose
	const sidePanelSrc = fs.readFileSync(path.join(process.cwd(), "src/components/workspace/workspace-side-panel.tsx"), "utf8");
	assert.ok(sidePanelSrc.includes("hasBottomActionBar") && sidePanelSrc.includes("bottom-20"));

	// N-06: /oidc page uses unified English copy (no leftover Czech labels)
	const oidcSrc = fs.readFileSync(path.join(process.cwd(), "src/app/(admin)/oidc/page.tsx"), "utf8");
	assert.ok(!oidcSrc.includes("Skupina →") && !oidcSrc.includes("Uložit nastavení OIDC") && oidcSrc.includes("Save OIDC settings"));

	// N-07: Editable quotas PUT route + UI & dedicated Contacts shell
	const quotasApiSrc = fs.readFileSync(path.join(process.cwd(), "src/app/api/admin/quotas/route.ts"), "utf8");
	const securityPageSrc = fs.readFileSync(path.join(process.cwd(), "src/app/(admin)/workspace-security/page.tsx"), "utf8");
	assert.ok(quotasApiSrc.includes("export async function PUT") && quotasApiSrc.includes("ep_user_quotas"));
	assert.ok(securityPageSrc.includes("saveQuota") && securityPageSrc.includes("Quota updated."));
	assert.ok(fs.existsSync(path.join(process.cwd(), "src/app/contacts/layout.tsx")));
	assert.ok(!fs.existsSync(path.join(process.cwd(), "src/app/(dashboard)/contacts/page.tsx")));
});

test("Native Forms replacement: validation, CSV export, and zero Form Forge references", () => {
	const fields = [
		{ id: "q1", type: "short_text", label: "Name", required: true },
		{ id: "q2", type: "email", label: "Email", required: true },
		{ id: "q3", type: "rating", label: "Score", required: true },
		{ id: "q4", type: "checkboxes", label: "Tags", required: false, options: ["A", "B"] },
	];
	assert.equal(validateFormSubmission(fields, { q1: "", q2: "a@b.cz", q3: "5" }).ok, false);
	assert.equal(validateFormSubmission(fields, { q1: "David", q2: "invalid", q3: "5" }).ok, false);
	assert.equal(validateFormSubmission(fields, { q1: "David", q2: "a@b.cz", q3: "9" }).ok, false);
	const ok = validateFormSubmission(fields, { q1: "David", q2: "a@b.cz", q3: "5", q4: ["A", "B"] });
	assert.equal(ok.ok, true);

	const csv = responsesToCsv(fields, [
		{ id: "r1", formId: "f1", respondentEmail: "a@b.cz", answers: { q1: "David", q2: "a@b.cz", q3: "5", q4: ["A", "B"] }, submittedAt: 1700000000000 },
	]);
	assert.ok(csv.includes("Name,Email,Score,Tags") && csv.includes("David,a@b.cz,5,A; B"));

	const composeSrc = fs.readFileSync(path.join(process.cwd(), "docker-compose.yml"), "utf8");
	const envExampleSrc = fs.readFileSync(path.join(process.cwd(), ".env.docker.example"), "utf8");
	assert.ok(!composeSrc.includes("FORM_FORGE") && !envExampleSrc.includes("FORM_FORGE"));
	assert.ok(fs.existsSync(path.join(process.cwd(), "src/app/forms/[id]/page.tsx")));
	assert.ok(fs.existsSync(path.join(process.cwd(), "src/app/f/[id]/page.tsx")));
});

test("Craft WASM suite & Live Collab Hub: 8 apps, extension routing, room parsing, and CI workflow", () => {
	assert.equal(CRAFT_APP_LIST.length, 8);
	assert.equal(isCraftAppId("wordcraft"), true);
	assert.equal(isCraftAppId("pdfcraft"), true);
	assert.equal(isCraftAppId("unknown"), false);
	assert.equal(resolveCraftAppForFilename("contract.docx")?.id, "wordcraft");
	assert.equal(resolveCraftAppForFilename("budget.xlsx")?.id, "gridcraft");
	assert.equal(resolveCraftAppForFilename("pitch.pptx")?.id, "deckcraft");
	assert.equal(resolveCraftAppForFilename("invoice.pdf")?.id, "pdfcraft");
	assert.equal(resolveCraftAppForFilename("logo.svg")?.id, "vectorcraft");
	assert.equal(resolveCraftAppForFilename("photo.webp")?.id, "photocraft");

	assert.equal(parseCollabRoomPath("/api/collab/file:drv_123"), "file:drv_123");
	assert.equal(parseCollabRoomPath("/api/collab/craft:wordcraft"), "craft:wordcraft");
	assert.equal(parseCollabRoomPath("/api/collab/../bad"), null);
	assert.equal(parseCollabRoomPath("/api/realtime"), null);

	assert.ok(fs.existsSync(path.join(process.cwd(), ".github/workflows/build-craft-wasm.yml")));
	assert.ok(fs.existsSync(path.join(process.cwd(), "scripts/fetch-craft-wasm.mjs")));
	assert.ok(fs.existsSync(path.join(process.cwd(), "public/craft/bridge.js")));
	const composeSrc = fs.readFileSync(path.join(process.cwd(), "docker-compose.yml"), "utf8");
	assert.ok(composeSrc.includes('profiles: ["collabora"]'), "Collabora should be opt-in profile so default stack saves 1 GB RAM");
});

test("Open Workspace Desktop: browser-link auth, Bearer realtime socket, Rust project, and .dockerignore", () => {
	assert.ok(fs.existsSync(path.join(process.cwd(), "src/app/auth/desktop-link/page.tsx")));
	assert.ok(fs.existsSync(path.join(process.cwd(), "src/app/api/auth/desktop-token/route.ts")));
	const serverSrc = fs.readFileSync(path.join(process.cwd(), "server/index.ts"), "utf8");
	assert.ok(serverSrc.includes("bearerToken") && serverSrc.includes("parseCollabRoomPath"));

	for (const rel of [
		"desktop/Cargo.toml",
		"desktop/src/main.rs",
		"desktop/src/auth.rs",
		"desktop/src/config.rs",
		"desktop/src/sync.rs",
		"desktop/src/notifications.rs",
		"desktop/src/updater.rs",
		".github/workflows/build-desktop.yml",
	]) {
		assert.ok(fs.existsSync(path.join(process.cwd(), rel)), `Missing desktop file: ${rel}`);
	}
	const dockerignore = fs.readFileSync(path.join(process.cwd(), ".dockerignore"), "utf8");
	assert.ok(dockerignore.includes("desktop"), ".dockerignore must exclude desktop/ so Docker builds stay fast");
});
