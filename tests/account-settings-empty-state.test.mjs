import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("account details shows the select-an-inbox message only once", async () => {
	const [account, profile, signature] = await Promise.all([
		readFile("src/components/settings/account-settings.tsx", "utf8"),
		readFile("src/components/settings/profile-form.tsx", "utf8"),
		readFile("src/components/settings/mailbox-signature-form.tsx", "utf8"),
	]);
	// The section owns one empty-state message when no inbox is selected…
	assert.match(account, /settings\.account\.noInbox/);
	assert.match(account, /noInbox \?/);
	// …and the profile form no longer repeats the signature form's line.
	assert.ok(!profile.includes("settings.signature.selectInbox"));
	assert.match(signature, /settings\.signature\.selectInbox/);
});
