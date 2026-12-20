import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

// Bundled like tests/templates-forms-tasks.test.mjs: lib modules use
// extensionless relative imports that plain Node cannot resolve.
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = mkdtempSync(join(tmpdir(), "open-workspace-wave1-forms-admin-"));
after(() => rmSync(dir, { recursive: true, force: true }));
await build({
	entryPoints: {
		forms: join(root, "src/lib/workspace/forms.ts"),
		formsAi: join(root, "src/lib/workspace/forms-ai.ts"),
		location: join(root, "src/lib/workspace/location-reminders.ts"),
		org: join(root, "src/lib/admin/org.ts"),
		i18n: join(root, "src/lib/workspace/forms-admin-i18n.ts"),
	},
	outdir: dir,
	outExtension: { ".js": ".mjs" },
	bundle: true,
	platform: "node",
	format: "esm",
	logLevel: "silent",
	alias: { "@": join(root, "src") },
});
const forms = await import(pathToFileURL(join(dir, "forms.mjs")).href);
const formsAi = await import(pathToFileURL(join(dir, "formsAi.mjs")).href);
const location = await import(pathToFileURL(join(dir, "location.mjs")).href);
const org = await import(pathToFileURL(join(dir, "org.mjs")).href);
const i18n = await import(pathToFileURL(join(dir, "i18n.mjs")).href);

const quizFields = [
	{
		id: "q1",
		type: "multiple_choice",
		label: "Capital?",
		required: true,
		options: ["Praha", "Brno"],
		points: 2,
		correctAnswers: ["Praha"],
		feedbackCorrect: "Yes",
		feedbackIncorrect: "No",
	},
	{
		id: "q2",
		type: "checkboxes",
		label: "Pick primes",
		required: false,
		options: ["2", "3", "4"],
		points: 4,
		correctAnswers: ["2", "3"],
	},
	{ id: "q3", type: "short_text", label: "River", required: false, points: 1, correctAnswers: ["Vltava"] },
	{ id: "q4", type: "paragraph", label: "Essay", required: false, points: 5, manualReview: true },
	{ id: "q5", type: "rating", label: "Fun", required: false },
];

test("quiz grading: auto, partial checkboxes, diacritic-insensitive text, pending manual", () => {
	const grade = forms.gradeFormResponse(quizFields, {
		q1: "Praha",
		q2: ["2", "4"],
		q3: "  vltava ",
		q4: "long text",
		q5: "5",
	});
	assert.equal(grade.max, 12);
	// q1 2 + q2 (1 right - 1 wrong)/2 * 4 = 0 + q3 1 + q4 pending 0
	assert.equal(grade.earned, 3);
	assert.equal(grade.pendingManual, true);
	assert.equal(grade.fields.find((f) => f.fieldId === "q1").feedback, "Yes");
	assert.equal(grade.fields.find((f) => f.fieldId === "q4").status, "pending");
	assert.equal(grade.fields.some((f) => f.fieldId === "q5"), false);
});

test("quiz grading: manual scores merge and clamp, release visibility", () => {
	const grade = forms.gradeFormResponse(
		quizFields,
		{ q1: "Brno", q2: ["2", "3"], q3: "Labe", q4: "essay" },
		{ q4: { earned: 99, feedback: "Great" } },
	);
	assert.equal(grade.fields.find((f) => f.fieldId === "q4").earned, 5);
	assert.equal(grade.pendingManual, false);
	assert.equal(grade.earned, 9);
	assert.equal(forms.gradeVisibleToRespondent({ quizEnabled: true, releaseResults: "immediately" }, grade), true);
	assert.equal(forms.gradeVisibleToRespondent({ quizEnabled: true, releaseResults: "after_review" }, grade), false);
	grade.releasedAt = Date.now();
	assert.equal(forms.gradeVisibleToRespondent({ quizEnabled: true, releaseResults: "after_review" }, grade), true);
	assert.equal(forms.gradeVisibleToRespondent({ quizEnabled: true, releaseResults: "never" }, grade), false);
	assert.equal(forms.gradeVisibleToRespondent({ quizEnabled: false, releaseResults: "immediately" }, grade), false);
});

test("public field view strips answer keys, feedback and upload destination", () => {
	const field = {
		...quizFields[0],
		upload: { sharedDriveId: "shd_secret", folderId: "fld", maxFiles: 2, maxSizeMb: 5, allowedExtensions: ["pdf"] },
	};
	const pub = forms.publicFormField(field);
	assert.equal(pub.correctAnswers, undefined);
	assert.equal(pub.feedbackCorrect, undefined);
	assert.equal(pub.upload.sharedDriveId, "");
	assert.equal(pub.upload.folderId, undefined);
	assert.equal(pub.upload.maxFiles, 2);
	assert.equal(pub.points, 2);
});

test("upload config: blocked extensions never allowed, limits clamped", () => {
	const config = forms.normalizeUploadConfig({
		sharedDriveId: "shd_1",
		maxFiles: 99,
		maxSizeMb: 999,
		allowedExtensions: ["PDF", ".exe", "html", "docx"],
	});
	assert.equal(config.maxFiles, forms.FORM_UPLOAD_MAX_FILES);
	assert.equal(config.maxSizeMb, forms.FORM_UPLOAD_MAX_SIZE_MB);
	assert.deepEqual(config.allowedExtensions, ["pdf", "docx"]);
	assert.equal(forms.uploadExtensionAllowed(config, "a.pdf"), true);
	assert.equal(forms.uploadExtensionAllowed(config, "a.exe"), false);
	assert.equal(forms.uploadExtensionAllowed(config, "noext"), false);
	assert.equal(forms.normalizeUploadConfig({}), null);
	const defaults = forms.normalizeUploadConfig({ sharedDriveId: "shd_1" });
	assert.equal(forms.uploadExtensionAllowed(defaults, "photo.JPG"), true);
	assert.equal(forms.uploadExtensionAllowed(defaults, "script.sh"), false);
});

test("file_upload submission validation requires claim references within maxFiles", () => {
	const fields = [
		{
			id: "f1",
			type: "file_upload",
			label: "CV",
			required: true,
			upload: { sharedDriveId: "shd_1", maxFiles: 1, maxSizeMb: 10, allowedExtensions: [] },
		},
	];
	const ref = forms.encodeFileAnswer({ uploadId: "fupl_1", driveItemId: "drv_1", name: "cv.pdf", size: 10 });
	assert.equal(forms.validateFormSubmission(fields, { f1: [ref] }).ok, true);
	assert.equal(forms.validateFormSubmission(fields, { f1: [] }).ok, false);
	assert.equal(forms.validateFormSubmission(fields, { f1: [ref, ref] }).ok, false);
	assert.equal(forms.validateFormSubmission(fields, { f1: ["not-json"] }).ok, false);
});

test("AI question parsing drops malformed items and keeps only matching keys", () => {
	const raw = `Here you go: [{"label":"Q1","type":"multiple_choice","options":["A","B"],"correctAnswers":["A","Z"],"points":2},
	{"label":"","type":"short_text"},{"label":"Q2","type":"paragraph","points":3},
	{"label":"Q3","type":"multiple_choice","options":["only"]}]`;
	const fields = formsAi.parseGeneratedQuestions(raw);
	assert.equal(fields.length, 2);
	assert.deepEqual(fields[0].correctAnswers, ["A"]);
	assert.equal(fields[1].manualReview, true);
	assert.deepEqual(formsAi.parseGeneratedQuestions("no json"), []);
});

test("AI summary citations are filtered to real responses", () => {
	const known = new Set(["r1", "r2"]);
	const summary = "Most liked it [response:r1]. One hated it [response:fake] and [response:r2].";
	assert.deepEqual(formsAi.citedResponseIds(summary, known), ["r1", "r2"]);
	assert.equal(formsAi.stripUnknownCitations(summary, known).includes("fake"), false);
	const digest = formsAi.responsesDigest(
		[{ id: "q1", type: "short_text", label: "Why", required: false }],
		[{ id: "r1", formId: "f", respondentEmail: null, answers: { q1: "great" }, submittedAt: 1 }],
	);
	assert.match(digest, /\[response:r1\] Why: great/);
});

test("OCR chain: paddleocr-rapidocr-onnx -> tesseract -> text layer, profile off by default", () => {
	assert.deepEqual(formsAi.ocrChain(formsAi.parseOcrConfig({})), ["text-layer"]);
	assert.deepEqual(formsAi.ocrChain(formsAi.parseOcrConfig({ OCR_PROFILE: "auto" })), [
		"paddleocr-rapidocr-onnx",
		"tesseract",
		"text-layer",
	]);
	assert.deepEqual(formsAi.ocrChain(formsAi.parseOcrConfig({ OCR_PROFILE: "paddle" })), [
		"paddleocr-rapidocr-onnx",
		"text-layer",
	]);
	assert.deepEqual(
		formsAi.ocrChain(formsAi.parseOcrConfig({ OCR_PROFILE: "auto", OCR_PREFER_TEXT_LAYER: "1" })),
		["text-layer", "paddleocr-rapidocr-onnx", "tesseract"],
	);
	const config = formsAi.parseOcrConfig({
		OCR_PROFILE: "auto",
		OCR_ENDPOINT: "http://ocr:8080/",
		OCR_TESSERACT_ENDPOINT: "not a url",
		OCR_LANGUAGES: "cs+en",
		OCR_TIMEOUT_MS: "5000",
	});
	assert.equal(config.endpoint, "http://ocr:8080");
	assert.equal(config.tesseractEndpoint, null);
	assert.equal(config.timeoutMs, 5000);
	// Only the deployed paddle sidecar resolves; tesseract without endpoint is skipped.
	const providers = formsAi.resolveOcrProviders(config);
	assert.deepEqual(providers.map((p) => p.kind), ["paddleocr-rapidocr-onnx"]);
	// Registered in-process provider wins over the endpoint.
	formsAi.registerOcrProvider("tesseract", {
		kind: "tesseract",
		name: "tesseract",
		extractText: async () => ({ text: "x", pages: 1 }),
	});
	assert.deepEqual(formsAi.resolveOcrProviders(config).map((p) => p.kind), [
		"paddleocr-rapidocr-onnx",
		"tesseract",
	]);
	formsAi.registerOcrProvider("tesseract", null);
	assert.equal(formsAi.getOcrProvider("tesseract"), null);
});

test("OCR sidecar client posts bytes and parses {text, pages}", async () => {
	let seenUrl = "";
	const provider = formsAi.createHttpOcrProvider("paddleocr-rapidocr-onnx", "http://ocr:8080", async (url) => {
		seenUrl = String(url);
		return new Response(JSON.stringify({ text: "hello", pages: 2 }), {
			headers: { "Content-Type": "application/json" },
		});
	});
	const result = await provider.extractText(new Uint8Array([1]), formsAi.parseOcrConfig({ OCR_PROFILE: "auto" }));
	assert.deepEqual(result, { text: "hello", pages: 2 });
	assert.match(seenUrl, /\/ocr\?languages=cs%2Ben/);
});

test("location places: validation, haversine, transition-only triggers", () => {
	assert.equal(location.validatePlaceInput({ name: "Home", latitude: 50.08, longitude: 14.42, radiusM: 200 }).ok, true);
	assert.equal(location.validatePlaceInput({ name: "", latitude: 0, longitude: 0, radiusM: 200 }).ok, false);
	assert.equal(location.validatePlaceInput({ name: "X", latitude: 91, longitude: 0, radiusM: 200 }).ok, false);
	assert.equal(location.validatePlaceInput({ name: "X", latitude: 0, longitude: 0, radiusM: 1 }).ok, false);
	const prague = { latitude: 50.0755, longitude: 14.4378 };
	const brno = { latitude: 49.1951, longitude: 16.6068 };
	const distance = location.haversineMeters(prague, brno);
	assert.ok(distance > 180_000 && distance < 200_000, `distance ${distance}`);
	assert.equal(location.isInsidePlace({ ...prague, radiusM: 500 }, prague), true);
	assert.equal(location.shouldTrigger({ trigger: "arrive", enabled: true, lastInside: null }, true), false);
	assert.equal(location.shouldTrigger({ trigger: "arrive", enabled: true, lastInside: false }, true), true);
	assert.equal(location.shouldTrigger({ trigger: "arrive", enabled: true, lastInside: true }, true), false);
	assert.equal(location.shouldTrigger({ trigger: "leave", enabled: true, lastInside: true }, false), true);
	assert.equal(location.shouldTrigger({ trigger: "leave", enabled: false, lastInside: true }, false), false);
});

test("org settings: OU chain overrides, groups restrict, user cap wins, switch-off sticks", () => {
	const effective = org.resolveOrgSettings({
		ouChain: [
			{ modules: { forms: true, keep: true }, quotaBytes: 1000, aiMonthlyTokenLimit: 5000 },
			{ modules: { keep: false }, quotaBytes: 500 },
		],
		groups: [{ modules: { forms: false }, aiEnabled: false, aiMonthlyTokenLimit: 100 }],
		userOverride: { modules: { forms: true }, quotaBytes: 42 },
	});
	assert.equal(effective.modules.forms, false);
	assert.equal(effective.modules.keep, false);
	assert.equal(effective.aiEnabled, false);
	assert.equal(effective.quotaBytes, 42);
	assert.equal(effective.aiMonthlyTokenLimit, 100);
	const inherited = org.resolveOrgSettings({ ouChain: [{ quotaBytes: 1000 }], groups: [{ quotaBytes: 300 }] });
	assert.equal(inherited.quotaBytes, 300);
	assert.equal(inherited.aiEnabled, true);
});

test("temp admin window and activity", () => {
	const now = 1_700_000_000_000;
	assert.equal(org.validateTempAdminWindow(now, now + 3600_000, now), null);
	assert.match(org.validateTempAdminWindow(now, now - 1, now), /past|after/);
	assert.match(org.validateTempAdminWindow(now, now + org.TEMP_ADMIN_MAX_MS + 1, now), /30 days/);
	assert.equal(org.grantIsActive({ startsAt: now - 1, expiresAt: now + 1, revokedAt: null }, now), true);
	assert.equal(org.grantIsActive({ startsAt: now - 10, expiresAt: now - 1, revokedAt: null }, now), false);
	assert.equal(org.grantIsActive({ startsAt: now - 1, expiresAt: now + 1, revokedAt: now }, now), false);
	assert.deepEqual(org.scopeFlags("users"), { users: true, domains: false, mailboxes: false });
	assert.deepEqual(org.scopeFlags("admin"), { users: true, domains: true, mailboxes: true });
});

test("AI usage aggregation, CSV and limits carry no prompt content", () => {
	const rows = [
		{ id: "1", userId: "u1", module: "forms", provider: "openai", model: "m1", inputTokens: 10, outputTokens: 5, costUsdMicros: 100, createdAt: 1 },
		{ id: "2", userId: "u1", module: "forms", provider: "openai", model: "m2", inputTokens: 20, outputTokens: null, costUsdMicros: null, createdAt: 2 },
		{ id: "3", userId: null, module: "chat", provider: "groq", model: "m1", inputTokens: 1, outputTokens: 1, costUsdMicros: 10, createdAt: 3 },
	];
	const byUser = org.aggregateAiUsage(rows, "user");
	assert.equal(byUser[0].key, "u1");
	assert.equal(byUser[0].totalTokens, 35);
	assert.equal(byUser[0].unpricedRequests, 1);
	assert.equal(org.aggregateAiUsage(rows, "module")[0].key, "forms");
	const csv = org.aiUsageToCsv(rows, (id) => (id ? `user-${id}` : ""));
	assert.match(csv, /created_at,user,module,provider,model/);
	assert.match(csv, /user-u1,forms,openai,m1,10,5,15,0\.000100/);
	assert.equal(org.aiLimitExceeded({ totalTokens: 100, costUsdMicros: 0 }, { aiMonthlyTokenLimit: 100, aiMonthlyCostLimitUsdMicros: null }), true);
	assert.equal(org.aiLimitExceeded({ totalTokens: 99, costUsdMicros: 5 }, { aiMonthlyTokenLimit: 100, aiMonthlyCostLimitUsdMicros: 10 }), false);
});

test("wave1 i18n fallback: cs and en, variables substituted", () => {
	assert.equal(i18n.w1("cs", "forms.quiz.title"), "Kvíz");
	assert.equal(i18n.w1("en", "forms.quiz.title"), "Quiz");
	assert.equal(i18n.w1("de", "forms.quiz.title"), "Quiz");
	assert.match(i18n.w1("cs", "forms.quiz.score", { earned: 3, max: 5, percent: 60 }), /3 \/ 5/);
	for (const [key, entry] of Object.entries(i18n.WAVE1_STRINGS)) {
		assert.ok(entry.en && entry.cs, key);
	}
});

test("routes exist and enforce the documented guards", () => {
	const read = (path) => readFileSync(join(root, path), "utf8");
	const upload = read("src/app/api/workspace/forms/[id]/upload/route.ts");
	assert.match(upload, /ep_shared_drives/);
	assert.match(upload, /uploadExtensionAllowed/);
	assert.match(upload, /ep_form_uploads/);
	const submit = read("src/app/api/workspace/forms/[id]/submit/route.ts");
	assert.match(submit, /claimed_response_id IS NULL/);
	assert.match(submit, /gradeFormResponse/);
	const ai = read("src/app/api/workspace/forms/[id]/ai/route.ts");
	assert.match(ai, /PaddleOCR\/RapidOCR profile/);
	const tempAdmin = read("src/lib/admin/temp-admin.ts");
	assert.match(tempAdmin, /admin\.temp_role_granted/);
	assert.match(tempAdmin, /admin\.temp_role_expired/);
	assert.match(tempAdmin, /sweepExpiredTempAdmins/);
	const locationRoute = read("src/app/api/workspace/location-reminders/route.ts");
	assert.match(locationRoute, /backgroundTracking: false/);
});
