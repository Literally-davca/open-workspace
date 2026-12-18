import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("keep images upload only through the workspace media pipeline", async () => {
	const [page, route] = await Promise.all([
		readFile("src/app/keep/page.tsx", "utf8"),
		readFile("src/app/api/workspace/keep/image/route.ts", "utf8"),
	]);
	// The picker (media pipeline) is the one upload path; the old hidden
	// file inputs and their dedicated POST endpoint are gone.
	assert.match(page, /WorkspaceImagePicker/);
	assert.ok(!page.includes("uploadKeepImage"));
	assert.ok(!page.includes('authFetch("/api/workspace/keep/image"'));
	assert.ok(!route.includes("export async function POST"));
	// Legacy bucket keys from before the pipeline must still be readable.
	assert.match(route, /export async function GET/);
	assert.match(route, /keep-images\//);
});

test("meet chat images use the media pipeline, files keep the attachment store", async () => {
	const panel = await readFile("src/components/meet/meet-chat-panel.tsx", "utf8");
	assert.match(panel, /uploadImageFileToWorkspaceMedia\(file/);
	assert.match(panel, /contextId: `meet:\$\{roomCode\}`/);
	// The attachment route returns a flat object, not { attachment }.
	assert.ok(!panel.includes("json.attachment"));
});

test("paste/drop image extraction is shared, not copied per editor", async () => {
	const files = [
		"src/components/workspace/docs-editor.tsx",
		"src/components/workspace/slides-editor.tsx",
		"src/components/workspace/sheets-editor.tsx",
		"src/app/chat/page.tsx",
	];
	for (const file of files) {
		const src = await readFile(file, "utf8");
		assert.ok(!src.includes("clipboardData?.items"), `${file} rescans the clipboard itself`);
		assert.match(src, /imageFileFrom(Clipboard|Drop)/, `${file} does not use the shared helper`);
	}
});
