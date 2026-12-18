import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");

test("Wave 2 Phase 1: inline + linked charts and Word-style media wrapping", () => {
	assert.ok(existsSync(join(root, "src/components/workspace/resizable-media-frame.tsx")));
	assert.ok(existsSync(join(root, "src/components/workspace/inline-chart-node.tsx")));
	const frame = read("src/components/workspace/resizable-media-frame.tsx");
	for (const mode of ["inline", "float-left", "float-right", "break-text", "behind-text", "in-front"]) {
		assert.match(frame, new RegExp(`"${mode}"`), `missing wrap mode ${mode}`);
	}
	const linked = read("src/components/workspace/linked-chart.tsx");
	assert.match(linked, /onInsertInline/, "InsertLinkedChartDialog must support inline chart creation");
	assert.match(linked, /ResizableMediaFrame/, "LinkedChartNodeView must be wrapped in ResizableMediaFrame");
});

test("Wave 2 Phase 2: OpenChat unified @mention picker and 25 MB file attachments", () => {
	assert.ok(existsSync(join(root, "src/app/api/workspace/chat/attachments/route.ts")));
	assert.ok(existsSync(join(root, "src/app/api/workspace/chat/attachments/[id]/route.ts")));
	assert.ok(existsSync(join(root, "src/components/workspace/chat-mention-input.tsx")));
	const upload = read("src/app/api/workspace/chat/attachments/route.ts");
	assert.match(upload, /25 \* 1024 \* 1024/);
	assert.match(upload, /scanAndRecord/);
	const chatPage = read("src/app/chat/page.tsx");
	assert.match(chatPage, /ChatMentionInput/);
	assert.match(chatPage, /\/api\/workspace\/chat\/attachments/);
});

test("Wave 2 Phase 3: AI Memory chat consent fix and save_memory/forget_memory tools", () => {
	const tools = read("src/lib/agent/editor-tools.ts");
	assert.match(tools, /save_memory:/);
	assert.match(tools, /forget_memory:/);
	const settings = read("src/components/settings/ai-memory-settings.tsx");
	assert.match(settings, /memory:\s*\{[^}]*chat:\s*true/);
	const service = read("src/lib/agent/memory/service.ts");
	// Link is built by buildSettingsUrl (Launcher-hosted), not hardcoded on /inbox.
	assert.match(service, /buildSettingsUrl\("ai-memory", "ai-memory"\)/);
});

test("Wave 2 Phase 4: Assistant New Chat button, mandatory UI links, and batch approval card", () => {
	assert.ok(existsSync(join(root, "src/components/agent/batch-approval-card.tsx")));
	const panel = read("src/components/agent/agent-panel.tsx");
	assert.match(panel, /newChat|startNewConversation/i);
	const turn = read("src/components/agent/agent-turn.tsx");
	assert.match(turn, /AgentBatchApprovalCard/);
	assert.match(turn, /AgentMemorySavedBadge/);
	const chat = read("src/lib/agent/chat.ts");
	assert.match(chat, /link_ow_ui_target/);
});

test("Wave 2 Phase 5: Per-app dynamic favicons and icon caching", () => {
	assert.ok(existsSync(join(root, "src/lib/ui/route-favicon.ts")));
	const fav = read("src/lib/ui/route-favicon.ts");
	assert.match(fav, /screenSharingBadge/);
	assert.match(fav, /\/slides/);
	const rt = read("src/components/route-title.tsx");
	assert.match(rt, /applyDocumentFavicon/);
	// Regression: the favicon swap must never remove the metadata <link> nodes
	// React owns — deleting them made the next soft navigation's commit throw
	// on removeChild, leaving the URL changed but the old screen rendered.
	assert.doesNotMatch(fav, /\.remove\(\)/, "route favicon must not remove React-managed head nodes");
	assert.match(fav, /setAttribute\("href", href\)/, "route favicon rewrites href in place");
	const nextCfg = read("next.config.ts");
	assert.match(nextCfg, /\/icons\/:path\*/);
	const sw = read("public/sw.js");
	assert.match(sw, /ICONS_CACHE/);
});

test("Wave 2 Phase 6: Settings grouped into 5 categories, disabled apps hidden, app-calls removed", () => {
	const navUtils = read("src/components/settings/settings-nav-utils.ts");
	assert.match(navUtils, /requiredAppId:\s*"app-email"/);
	const nav = read("src/components/settings/settings-nav.tsx");
	assert.match(nav, /useVisibleApps/);
	const cfg = JSON.parse(read("mailflare.config.json"));
	assert.equal("app-calls" in cfg.plugins, false, "app-calls must be removed from mailflare.config.json");
	const callsPage = read("src/app/calls/(app)/page.tsx");
	assert.match(callsPage, /redirect\("\/meet"\)/);
});

test("Wave 2 Phase 7: OpenMeet TURN, diagnostics, rooms/guests/lobby, stage, chat, devices, scheduling", () => {
	const compose = read("docker-compose.yml");
	assert.match(compose, /LIVEKIT_TURN_UDP_PORT:-3478\}:3478\/udp/);
	assert.match(compose, /turn:/);
	// TURN/TLS without a domain + certificate makes livekit-server refuse to
	// start ("TURN domain required"), which broke fresh-install verification.
	assert.doesNotMatch(compose, /tls_port:/, "no TURN/TLS listener without turn.domain and a certificate");
	assert.ok(existsSync(join(root, "src/app/api/workspace/meet/diagnostics/route.ts")));
	assert.ok(existsSync(join(root, "src/lib/workspace/meet-rooms.ts")));
	assert.ok(existsSync(join(root, "src/app/api/workspace/meet/rooms/route.ts")));
	assert.ok(existsSync(join(root, "src/app/api/workspace/meet/rooms/[code]/route.ts")));
	assert.ok(existsSync(join(root, "src/app/api/workspace/meet/rooms/[code]/lobby/route.ts")));
	assert.ok(existsSync(join(root, "src/app/api/workspace/meet/rooms/[code]/moderate/route.ts")));
	assert.ok(existsSync(join(root, "src/components/meet/device-settings-panel.tsx")));
	assert.ok(existsSync(join(root, "src/components/meet/meet-chat-panel.tsx")));
	// Millisecond timestamps overflow a 32-bit INTEGER on PostgreSQL/MySQL
	// (the Compose default), which made POST /api/workspace/meet/token fail
	// with HTTP 500 in fresh-install verification; SQLite hid it (64-bit).
	const meetRooms = read("src/lib/workspace/meet-rooms.ts");
	assert.doesNotMatch(
		meetRooms,
		/(scheduled_start|scheduled_end|created_at|updated_at|decided_at) INTEGER/,
		"meet timestamp columns must be BIGINT, not INTEGER",
	);
	for (const column of ["scheduled_start", "scheduled_end", "created_at", "updated_at", "decided_at"]) {
		assert.match(meetRooms, new RegExp(`${column} BIGINT`), `${column} must be BIGINT`);
	}
	const roomPage = read("src/app/meet/[room]/page.tsx");
	assert.match(roomPage, /screenSharingBadge:\s*true/);
	assert.match(roomPage, /iceTransportPolicy:\s*"relay"/);
	assert.match(roomPage, /MeetChatPanel/);
	assert.match(roomPage, /DeviceSettingsPanel/);
	assert.match(roomPage, /Kopírovat kód/);
});
