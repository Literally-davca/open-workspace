import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = mkdtempSync(join(tmpdir(), "mailflare-sign-"));
after(() => rmSync(dir, { recursive: true, force: true }));
await build({
	entryPoints: {
		core: join(root, "src/lib/sign/core.ts"),
		pdf: join(root, "src/lib/sign/pdf.ts"),
		i18n: join(root, "src/lib/sign/i18n.ts"),
	},
	outdir: dir,
	outExtension: { ".js": ".mjs" },
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node22",
	alias: { "@": join(root, "src") },
	logLevel: "silent",
});
const core = await import(pathToFileURL(join(dir, "core.mjs")).href);
const pdf = await import(pathToFileURL(join(dir, "pdf.mjs")).href);
const i18n = await import(pathToFileURL(join(dir, "i18n.mjs")).href);
const {
	activeSignerIds,
	canTransitionRequest,
	canTransitionSigner,
	computeEventHash,
	generateAccessCode,
	generateSignToken,
	genesisHash,
	hashAccessCode,
	hashSignToken,
	isAccessCodeFormat,
	isRequestExpired,
	isSignTokenFormat,
	isSignerTurn,
	manualReminderAllowed,
	rateLimitDecision,
	reminderDue,
	requestOutcomeAfter,
	signGrant,
	validateCreateSignRequest,
	validateFieldValues,
	verifyEventChain,
	verifyGrant,
	accessCodeUsable,
} = core;

const validCreate = {
	title: "Contract",
	mode: "sequential",
	signers: [
		{ name: "Alice", email: "Alice@Example.com" },
		{ name: "Bob", email: "bob@example.com" },
	],
	fields: [
		{ signerIndex: 0, type: "signature", page: 1, x: 0.1, y: 0.8, w: 0.3, h: 0.08 },
		{ signerIndex: 1, type: "signature", page: 1, x: 0.55, y: 0.8, w: 0.3, h: 0.08 },
		{ signerIndex: 1, type: "date", page: 1, x: 0.55, y: 0.9, w: 0.18, h: 0.04 },
	],
};

test("validateCreateSignRequest normalizes and defaults", () => {
	const result = validateCreateSignRequest(validCreate, 2);
	assert.equal(result.ok, true);
	assert.equal(result.value.signers[0].email, "alice@example.com");
	assert.equal(result.value.expiresInDays, 30);
	assert.equal(result.value.reminderDays, 3);
	assert.equal(result.value.fields[0].required, true, "signature fields are always required");
});

test("validateCreateSignRequest rejects bad signers, fields and geometry", () => {
	assert.equal(validateCreateSignRequest({ ...validCreate, signers: [] }).ok, false);
	assert.equal(
		validateCreateSignRequest({ ...validCreate, signers: [{ name: "A", email: "not-an-email" }] }).ok,
		false,
	);
	assert.equal(
		validateCreateSignRequest({
			...validCreate,
			signers: [
				{ name: "A", email: "a@example.com" },
				{ name: "B", email: "A@example.com" },
			],
		}).ok,
		false,
		"duplicate e-mails (case-insensitive)",
	);
	assert.equal(
		validateCreateSignRequest({ ...validCreate, fields: [validCreate.fields[0]] }).ok,
		false,
		"every signer needs a signature field",
	);
	assert.equal(
		validateCreateSignRequest(
			{ ...validCreate, fields: validCreate.fields.map((f) => ({ ...f, page: 5 })) },
			2,
		).ok,
		false,
		"field page beyond the document",
	);
	assert.equal(
		validateCreateSignRequest({
			...validCreate,
			fields: validCreate.fields.map((f) => ({ ...f, x: 0.9, w: 0.3 })),
		}).ok,
		false,
		"field outside the page",
	);
	assert.equal(validateCreateSignRequest({ ...validCreate, expiresInDays: 0 }).ok, false);
	assert.equal(validateCreateSignRequest({ ...validCreate, expiresInDays: 91 }).ok, false);
	assert.equal(validateCreateSignRequest({ ...validCreate, mode: "random" }).ok, false);
});

test("request and signer state machines only allow forward moves", () => {
	assert.equal(canTransitionRequest("pending", "completed"), true);
	assert.equal(canTransitionRequest("pending", "declined"), true);
	assert.equal(canTransitionRequest("pending", "cancelled"), true);
	assert.equal(canTransitionRequest("pending", "expired"), true);
	assert.equal(canTransitionRequest("completed", "cancelled"), false);
	assert.equal(canTransitionRequest("declined", "completed"), false);
	assert.equal(canTransitionRequest("expired", "pending"), false);
	assert.equal(canTransitionRequest("nonsense", "completed"), false);
	assert.equal(canTransitionSigner("pending", "signed"), true);
	assert.equal(canTransitionSigner("signed", "declined"), false);
	assert.equal(canTransitionSigner("declined", "signed"), false);
	assert.equal(isRequestExpired("pending", 100, 100), true);
	assert.equal(isRequestExpired("completed", 100, 200), false);
});

const signers = (...statuses) => statuses.map((status, index) => ({ id: `s${index}`, sortOrder: index, status }));

test("sequential ordering: only the first unsigned signer may sign", () => {
	assert.deepEqual(activeSignerIds(signers("pending", "pending", "pending"), "sequential"), ["s0"]);
	assert.deepEqual(activeSignerIds(signers("signed", "pending", "pending"), "sequential"), ["s1"]);
	assert.equal(isSignerTurn(signers("signed", "pending"), "sequential", "s0"), false);
	assert.equal(isSignerTurn(signers("signed", "pending"), "sequential", "s1"), true);
	assert.deepEqual(activeSignerIds(signers("signed", "declined", "pending"), "sequential"), [], "decline blocks the rest");
	assert.deepEqual(activeSignerIds(signers("signed", "signed"), "sequential"), []);
	// Order is by sortOrder, not array position.
	const shuffled = [
		{ id: "b", sortOrder: 1, status: "pending" },
		{ id: "a", sortOrder: 0, status: "signed" },
	];
	assert.deepEqual(activeSignerIds(shuffled, "sequential"), ["b"]);
});

test("parallel ordering: every pending signer may sign", () => {
	assert.deepEqual(activeSignerIds(signers("pending", "signed", "pending"), "parallel"), ["s0", "s2"]);
	assert.deepEqual(activeSignerIds(signers("signed", "signed"), "parallel"), []);
});

test("requestOutcomeAfter completes only when all signed, declines on any decline", () => {
	assert.equal(requestOutcomeAfter(signers("signed", "pending")), null);
	assert.equal(requestOutcomeAfter(signers("signed", "signed")), "completed");
	assert.equal(requestOutcomeAfter(signers("signed", "declined")), "declined");
	assert.equal(requestOutcomeAfter([]), null);
});

test("tokens are unguessable, format-checked and hashed", async () => {
	const token = generateSignToken();
	assert.equal(isSignTokenFormat(token), true);
	assert.notEqual(generateSignToken(), token);
	assert.equal(isSignTokenFormat("short"), false);
	assert.equal(isSignTokenFormat("../../etc/passwd"), false);
	const hash = await hashSignToken(token);
	assert.match(hash, /^[0-9a-f]{64}$/);
	assert.notEqual(hash, token);
	assert.equal(await hashSignToken(token), hash, "hashing is deterministic for lookup");
});

test("access codes are six digits, salted per signer, and expire", async () => {
	for (let i = 0; i < 50; i += 1) assert.equal(isAccessCodeFormat(generateAccessCode()), true);
	const hashA = await hashAccessCode("signer-a", "123456");
	const hashB = await hashAccessCode("signer-b", "123456");
	assert.notEqual(hashA, hashB, "same code, different signer, different hash");
	const now = 1_000_000;
	assert.equal(accessCodeUsable({ codeHash: hashA, codeExpiresAt: now + 1, codeAttempts: 0 }, now), true);
	assert.equal(accessCodeUsable({ codeHash: hashA, codeExpiresAt: now, codeAttempts: 0 }, now), false, "expired");
	assert.equal(accessCodeUsable({ codeHash: hashA, codeExpiresAt: now + 1, codeAttempts: 5 }, now), false, "too many tries");
	assert.equal(accessCodeUsable({ codeHash: null, codeExpiresAt: now + 1, codeAttempts: 0 }, now), false);
});

test("grant cookie proves code verification and dies with the token", async () => {
	const tokenHash = await hashSignToken(generateSignToken());
	const now = Date.now();
	const grant = await signGrant(tokenHash, "signer-1", now + 60_000);
	assert.equal(await verifyGrant(tokenHash, "signer-1", grant, now), true);
	assert.equal(await verifyGrant(tokenHash, "signer-2", grant, now), false, "other signer");
	assert.equal(await verifyGrant(tokenHash, "signer-1", grant, now + 61_000), false, "expired");
	const rotatedHash = await hashSignToken(generateSignToken());
	assert.equal(await verifyGrant(rotatedHash, "signer-1", grant, now), false, "link resend/revoke kills grants");
	assert.equal(await verifyGrant(tokenHash, "signer-1", "garbage", now), false);
	assert.equal(await verifyGrant(tokenHash, "signer-1", null, now), false);
});

async function buildChain(requestId, entries) {
	const events = [];
	let prevHash = await genesisHash(requestId);
	for (const [index, entry] of entries.entries()) {
		const event = { seq: index + 1, createdAt: 1_700_000_000_000 + index * 1000, ...entry };
		const hash = await computeEventHash(prevHash, event);
		events.push({ ...event, prevHash, hash });
		prevHash = hash;
	}
	return events;
}

test("hash-chain verifies intact and detects tampering, gaps and reordering", async () => {
	const events = await buildChain("req-1", [
		{ kind: "created", actor: "owner@example.com", detail: "2 signer(s)" },
		{ kind: "invited", actor: "alice@example.com", detail: "e-mail sent" },
		{ kind: "signed", actor: "alice@example.com", detail: "drawn signature from 203.0.113.7" },
		{ kind: "completed", actor: "system", detail: "all signers signed" },
	]);
	assert.equal(await verifyEventChain("req-1", events), true);
	assert.equal(await verifyEventChain("req-2", events), false, "genesis binds the chain to the request");

	const tampered = events.map((event) => ({ ...event }));
	tampered[2].detail = "drawn signature from 198.51.100.9";
	assert.equal(await verifyEventChain("req-1", tampered), false, "edited detail breaks the chain");

	const gapped = events.filter((event) => event.seq !== 2);
	assert.equal(await verifyEventChain("req-1", gapped), false, "removed event breaks the chain");

	const reordered = [...events];
	[reordered[1], reordered[2]] = [reordered[2], reordered[1]];
	// verifyEventChain sorts by seq, so also renumber to simulate a real reorder attack.
	const renumbered = reordered.map((event, index) => ({ ...event, seq: index + 1 }));
	assert.equal(await verifyEventChain("req-1", renumbered), false);
});

test("field values: signature PNG required, required fields enforced, foreign fields rejected", () => {
	const png =
		"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=";
	const fields = [
		{ id: "f1", signerIndex: 0, type: "signature", page: 1, x: 0, y: 0, w: 0.3, h: 0.1, required: true, label: "" },
		{ id: "f2", signerIndex: 0, type: "text", page: 1, x: 0, y: 0, w: 0.3, h: 0.1, required: true, label: "City" },
		{ id: "f3", signerIndex: 0, type: "checkbox", page: 1, x: 0, y: 0, w: 0.3, h: 0.1, required: true, label: "Agree" },
		{ id: "f4", signerIndex: 0, type: "date", page: 1, x: 0, y: 0, w: 0.3, h: 0.1, required: true, label: "" },
	];
	const ok = validateFieldValues(fields, {
		f1: { kind: "typed", pngBase64: png, typedName: "Alice Nováková" },
		f2: { text: "Praha" },
		f3: { checked: true },
	});
	assert.equal(ok.ok, true);
	assert.equal(validateFieldValues(fields, { f2: { text: "Praha" }, f3: { checked: true } }).ok, false, "no signature");
	assert.equal(
		validateFieldValues(fields, { f1: { kind: "drawn", pngBase64: "not-a-png" }, f2: { text: "x" }, f3: { checked: true } }).ok,
		false,
		"signature must be a PNG",
	);
	assert.equal(
		validateFieldValues(fields, { f1: { kind: "typed", pngBase64: png }, f2: { text: "x" }, f3: { checked: true } }).ok,
		false,
		"typed signature needs the typed name",
	);
	assert.equal(
		validateFieldValues(fields, { f1: { kind: "drawn", pngBase64: png }, f2: { text: " " }, f3: { checked: true } }).ok,
		false,
		"required text",
	);
	assert.equal(
		validateFieldValues(fields, { f1: { kind: "drawn", pngBase64: png }, f2: { text: "x" }, f3: { checked: false } }).ok,
		false,
		"required checkbox",
	);
	assert.equal(
		validateFieldValues(fields, {
			f1: { kind: "drawn", pngBase64: png },
			f2: { text: "x" },
			f3: { checked: true },
			foreign: { text: "injected" },
		}).ok,
		false,
		"another signer's field id is rejected",
	);
});

test("reminders: interval, turn, expiry and the manual floor", () => {
	const day = 86_400_000;
	const base = {
		requestStatus: "pending",
		signerStatus: "pending",
		active: true,
		invitedAt: 0,
		lastRemindedAt: null,
		reminderCount: 0,
		reminderDays: 3,
		expiresAt: 30 * day,
	};
	assert.equal(reminderDue(base, 2 * day), false, "too soon");
	assert.equal(reminderDue(base, 3 * day), true);
	assert.equal(reminderDue({ ...base, lastRemindedAt: 3 * day }, 5 * day), false, "anchored on last reminder");
	assert.equal(reminderDue({ ...base, lastRemindedAt: 3 * day }, 6 * day), true);
	assert.equal(reminderDue({ ...base, active: false }, 10 * day), false, "not their turn yet");
	assert.equal(reminderDue({ ...base, reminderDays: 0 }, 10 * day), false, "reminders off");
	assert.equal(reminderDue({ ...base, reminderCount: 10 }, 10 * day), false, "reminder cap");
	assert.equal(reminderDue({ ...base, signerStatus: "signed" }, 10 * day), false);
	assert.equal(reminderDue(base, 31 * day), false, "past expiry");
	assert.equal(manualReminderAllowed(null, 0), true);
	assert.equal(manualReminderAllowed(0, 60_000), false);
	assert.equal(manualReminderAllowed(0, 16 * 60_000), true);
});

test("rate limit decision uses a sliding window", () => {
	const now = 1_000_000;
	const window = 15 * 60_000;
	assert.equal(rateLimitDecision([], now, window, 5).allowed, true);
	const attempts = [now - 1000, now - 2000, now - 3000, now - 4000, now - 5000];
	const denied = rateLimitDecision(attempts, now, window, 5);
	assert.equal(denied.allowed, false);
	assert.ok(denied.retryAfterMs > 0);
	assert.equal(rateLimitDecision([...attempts.slice(1), now - window - 1], now, window, 5).allowed, true, "old attempts fall out");
});

test("i18n has full EN/CS parity", () => {
	assert.deepEqual(Object.keys(i18n.SIGN_STRINGS.cs).sort(), Object.keys(i18n.SIGN_STRINGS.en).sort());
	assert.equal(i18n.signText("cs", "sign.title"), "OpenSign");
	assert.match(i18n.signText("cs", "sign.page", { page: 2, total: 5 }), /2/);
	assert.match(i18n.signText("de", "sign.newRequest"), /New/);
});

test("finalize stamps fields, appends the certificate and locks the PDF", async () => {
	const { PDFDocument, StandardFonts } = await import("@cantoo/pdf-lib");
	const source = await PDFDocument.create();
	const page = source.addPage([595, 842]);
	const font = await source.embedFont(StandardFonts.Helvetica);
	page.drawText("Contract body", { x: 48, y: 780, size: 14, font });
	const sourceBytes = await source.save();

	assert.deepEqual(await pdf.inspectSignPdf(sourceBytes), { pageCount: 1 });
	await assert.rejects(pdf.inspectSignPdf(new TextEncoder().encode("not a pdf")), /not a PDF/);

	// 1x1 transparent PNG.
	const pngBase64 =
		"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=";
	const cert = {
		requestId: "sgn_test",
		title: "Contract",
		senderName: "Owner",
		senderEmail: "owner@example.com",
		mode: "sequential",
		createdAt: "2026-12-20T10:00:00.000Z",
		completedAt: "2026-12-20T11:00:00.000Z",
		sourceName: "contract.pdf",
		sourceSha256: "a".repeat(64),
		signers: [
			{
				name: "Alice Novakova",
				email: "alice@example.com",
				status: "signed",
				signedAt: "2026-12-20T11:00:00.000Z",
				ip: "203.0.113.7",
				userAgent: "TestBrowser/1.0",
				signatureKind: "typed",
			},
		],
		events: [
			{ seq: 1, kind: "created", actor: "owner@example.com", detail: "", createdAt: "2026-12-20T10:00:00.000Z", hash: "b".repeat(64) },
			{ seq: 2, kind: "completed", actor: "system", detail: "", createdAt: "2026-12-20T11:00:00.000Z", hash: "c".repeat(64) },
		],
		chainTip: "c".repeat(64),
	};
	const { signedPdf, certificatePdf } = await pdf.finalizeSignedPdf(
		sourceBytes,
		[
			{
				type: "signature",
				page: 1,
				x: 0.1,
				y: 0.8,
				w: 0.3,
				h: 0.08,
				label: "",
				value: { kind: "typed", pngBase64, typedName: "Alice Novakova" },
				signerName: "Alice Novakova",
				signedDateLabel: "2026-12-20",
			},
			{
				type: "checkbox",
				page: 1,
				x: 0.1,
				y: 0.7,
				w: 0.3,
				h: 0.04,
				label: "Agree",
				value: { checked: true },
				signerName: "Alice Novakova",
				signedDateLabel: "2026-12-20",
			},
		],
		cert,
	);
	assert.equal(new TextDecoder().decode(signedPdf.slice(0, 5)), "%PDF-");
	// Locked: empty user password opens it, permission flags are present.
	const reopened = await PDFDocument.load(signedPdf, { password: "" });
	assert.equal(reopened.getPageCount(), 2, "source page + certificate page");
	assert.match(Buffer.from(signedPdf).toString("latin1"), /\/Encrypt/);
	const certDoc = await PDFDocument.load(certificatePdf, { password: "" });
	assert.ok(certDoc.getPageCount() >= 1);
});

test("wizard guidance strings exist in EN and CS", () => {
	for (const key of ["sign.cancel", "sign.needDocument", "sign.needSigners", "sign.expiresRange", "sign.reminderRange", "sign.needSignatureFields"]) {
		assert.ok(i18n.signText("en", key), key);
		assert.notEqual(i18n.signText("cs", key), i18n.signText("en", key), `${key} translated`);
	}
	assert.match(i18n.signText("en", "sign.needSignatureFields", { names: "Alice" }), /Alice/);
});

test("negative / fractional day counts are rejected by the server too", () => {
	for (const patch of [
		{ expiresInDays: -5 },
		{ expiresInDays: 0 },
		{ expiresInDays: 1.5 },
		{ expiresInDays: 91 },
		{ reminderDays: -1 },
		{ reminderDays: 31 },
	]) {
		const result = core.validateCreateSignRequest({ ...validCreate, ...patch }, 2);
		assert.equal(result.ok, false, JSON.stringify(patch));
	}
	assert.equal(core.validateCreateSignRequest({ ...validCreate, expiresInDays: 1, reminderDays: 0 }, 2).ok, true);
});
