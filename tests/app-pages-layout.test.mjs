import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

// Regression (patch34): AppLayout's dynamic loading fallback rendered the
// children bare while the frame chunk loaded. Mail screens require the
// MailboxProvider the mail layout installs, so prerendering /drafts threw
// "useSelectedMailbox must be used within MailboxProvider" and the
// production build (Docker, Fresh install, E2E, Checks) failed. The
// fallback must be a skeleton, never the children themselves.
test("AppLayout loading fallback never renders children without the frame", async () => {
	const source = await readFile("src/plugins/app-pages.tsx", "utf8");
	assert.ok(
		!source.includes("childrenRef"),
		"AppLayout must not stash children for a bare loading render",
	);
	const layout = source.slice(source.indexOf("export function AppLayout"));
	assert.ok(
		/loading: \(\) => \(\s*<div aria-busy="true"/.test(layout),
		"AppLayout loading fallback must be a skeleton",
	);
	assert.ok(
		!layout.includes("loading: () => <>{children"),
		"AppLayout loading fallback must not render children bare",
	);
});
