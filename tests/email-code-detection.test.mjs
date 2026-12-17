import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const directory = mkdtempSync(join(root, "node_modules", "mailflare-code-detection-test-"));
after(() => rmSync(directory, { recursive: true, force: true }));
await build({
	entryPoints: [join(root, "src/lib/email/code-detection.ts")],
	outfile: join(directory, "entry.mjs"),
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node24",
	logLevel: "silent",
});
const { detectMessageCodes } = await import(pathToFileURL(join(directory, "entry.mjs")).href);

const codes = (subject, body) => detectMessageCodes({ subject, body });

test("verification codes: plain, grouped, alphanumeric, Czech, reversed", () => {
	assert.deepEqual(codes("Your verification code", "Your verification code is 483920. It expires soon."),
		[{ kind: "verification", code: "483920" }]);
	assert.deepEqual(codes(null, "Use this one-time code: 123 456"),
		[{ kind: "verification", code: "123456" }]);
	assert.deepEqual(codes(null, "Security code: 1234-5678"),
		[{ kind: "verification", code: "12345678" }]);
	assert.deepEqual(codes(null, "Your login code is A1B2C3."),
		[{ kind: "verification", code: "A1B2C3" }]);
	assert.deepEqual(codes("Ověřovací kód", "Váš ověřovací kód je 90210."),
		[{ kind: "verification", code: "90210" }]);
	assert.deepEqual(codes(null, "Jednorázový kód: 7788"),
		[{ kind: "verification", code: "7788" }]);
	assert.deepEqual(codes("483920 is your verification code", null),
		[{ kind: "verification", code: "483920" }]);
	assert.deepEqual(codes(null, "OTP: 445566"),
		[{ kind: "verification", code: "445566" }]);
});

test("discount codes need a keyword and a code-shaped token", () => {
	assert.deepEqual(codes("Sleva", "Použijte slevový kód LETO20 a ušetřete."),
		[{ kind: "discount", code: "LETO20" }]);
	assert.deepEqual(codes(null, "Use code SAVE-15 at checkout."),
		[{ kind: "discount", code: "SAVE-15" }]);
	assert.deepEqual(codes(null, 'Your promo code: "WELCOME10"'),
		[{ kind: "discount", code: "WELCOME10" }]);
	// Plain words after the keyword are not codes.
	assert.deepEqual(codes(null, "No discount code required for this offer."), []);
	assert.deepEqual(codes(null, "Use code word to enter."), []);
	// Case is preserved: a case-sensitive code must copy as printed.
	assert.deepEqual(codes(null, "Use code Save-15x at checkout."),
		[{ kind: "discount", code: "Save-15x" }]);
});

test("tracking numbers: keyword-anchored and S10 postal format", () => {
	assert.deepEqual(codes(null, "Tracking number: 1Z999AA10123456784"),
		[{ kind: "tracking", code: "1Z999AA10123456784" }]);
	assert.deepEqual(codes("Zásilka", "Číslo zásilky je 12345678901, doručení zítra."),
		[{ kind: "tracking", code: "12345678901" }]);
	assert.deepEqual(codes(null, "Vaše zásilka RR123456789CZ je na cestě."),
		[{ kind: "tracking", code: "RR123456789CZ" }]);
	// Following words are not swallowed into the number.
	assert.deepEqual(codes(null, "Tracking number 12345678 delivery tomorrow"),
		[{ kind: "tracking", code: "12345678" }]);
});

test("false positives: years, amounts, dates, phone numbers, bare numbers", () => {
	assert.deepEqual(codes("Invoice 2026", "Total 1 299 Kč, due 12. 5. 2026. Call 777 123 456."), []);
	assert.deepEqual(codes("Meeting", "See you on 2026-12-20 at 14:30, room 1234."), []);
	assert.deepEqual(codes("Order 483920 confirmed", "Your order 483920 ships in 2026."), []);
	assert.deepEqual(codes(null, "Discount 20 % on everything, prices from 499 Kč."), []);
	assert.deepEqual(codes(null, "Your codependent friend called 123456 times."), []);
	assert.deepEqual(codes(null, "Reset link: https://example.com/reset/4839201234"), []);
});

test("subject beats body, verification beats discount, duplicates collapse", () => {
	assert.deepEqual(
		codes("Your verification code is 111222", "Your verification code is 111222. Use code SAVE20."),
		[{ kind: "verification", code: "111222" }, { kind: "discount", code: "SAVE20" }],
	);
	assert.deepEqual(codes(null, null), []);
	assert.deepEqual(codes("", ""), []);
});
