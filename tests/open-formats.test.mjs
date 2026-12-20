import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(join(tmpdir(), "open-workspace-open-formats-"));
after(() => rmSync(outDir, { recursive: true, force: true }));
const outfile = join(outDir, "open-formats.mjs");

await build({
	stdin: {
		contents: `
			export * from "./src/lib/workspace/files.ts";
			export { contentTypeForName } from "./src/lib/drive/import-utils.ts";
			export { OPEN_FORMAT_ICONS, WORKSPACE_KIND_FORMAT_ICON } from "./src/lib/apps/workspace-icons.ts";
		`,
		resolveDir: root,
		sourcefile: "open-formats-test-entry.ts",
		loader: "ts",
	},
	outfile,
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node22",
	tsconfig: join(root, "tsconfig.json"),
	logLevel: "silent",
});

const {
	OPEN_FORMATS,
	WORKSPACE_EXTENSION,
	WORKSPACE_MIME,
	LEGACY_WORKSPACE_MIME,
	NATIVE_EXPORT_EXTENSION,
	classifyDriveFile,
	nativeWorkspaceKind,
	workspaceDisplayName,
	workspaceFileName,
	defaultFileName,
	legacyFormatMigration,
	openFormatFor,
	stripWorkspaceExtension,
	contentTypeForName,
	OPEN_FORMAT_ICONS,
	WORKSPACE_KIND_FORMAT_ICON,
} = await import(pathToFileURL(outfile).href);

test("the .open* family covers every mini-service with extension, MIME and icon", () => {
	const expected = {
		docs: [".opendocs", "application/vnd.open-workspace.docs+html", true],
		sheets: [".opensheets", "application/vnd.open-workspace.sheets+json", true],
		slides: [".openslides", "application/vnd.open-workspace.slides+zip", true],
		forms: [".openforms", "application/vnd.open-workspace.forms+json", false],
		keep: [".openkeep", "application/vnd.open-workspace.keep+json", false],
		tasks: [".opentasks", "application/vnd.open-workspace.tasks+json", false],
		chat: [".openchat", "application/vnd.open-workspace.chat+json", false],
		automate: [".openautomate", "application/vnd.open-workspace.automate+json", false],
		mind: [".openmind", "application/vnd.open-workspace.mind+json", true],
	};
	assert.deepEqual(Object.keys(OPEN_FORMATS).sort(), Object.keys(expected).sort());
	for (const [kind, [extension, mime, fileBacked]] of Object.entries(expected)) {
		const format = OPEN_FORMATS[kind];
		assert.equal(format.extension, extension, kind);
		assert.equal(format.mime, mime, kind);
		assert.equal(format.fileBacked, fileBacked, kind);
		assert.equal(format.icon, `/icons/formats/${extension.slice(1)}.svg`, kind);
		assert.equal(OPEN_FORMAT_ICONS[kind], format.icon, kind);
		assert.ok(existsSync(join(root, "public", format.icon)), `icon file for ${kind}`);
	}
	assert.equal(WORKSPACE_KIND_FORMAT_ICON.doc, OPEN_FORMATS.docs.icon);
	assert.equal(WORKSPACE_KIND_FORMAT_ICON.sheet, OPEN_FORMATS.sheets.icon);
	assert.equal(WORKSPACE_KIND_FORMAT_ICON.slide, OPEN_FORMATS.slides.icon);
});

test("new files are created with .open* names and MIME types", () => {
	assert.equal(defaultFileName("doc"), "Untitled document.opendocs");
	assert.equal(defaultFileName("sheet"), "Untitled spreadsheet.opensheets");
	assert.equal(defaultFileName("slide"), "Untitled presentation.openslides");
	assert.equal(WORKSPACE_EXTENSION.doc, ".opendocs");
	assert.equal(WORKSPACE_MIME.doc, "application/vnd.open-workspace.docs+html");
	assert.equal(WORKSPACE_MIME.sheet, "application/vnd.open-workspace.sheets+json");
	assert.equal(WORKSPACE_MIME.slide, "application/vnd.open-workspace.slides+zip");
	assert.equal(workspaceFileName("doc", "Zápis"), "Zápis.opendocs");
	assert.equal(workspaceFileName("sheet", "Rozpočet.epsheet"), "Rozpočet.opensheets");
	assert.equal(workspaceFileName("slide", "Pitch.pptx"), "Pitch.openslides");
	assert.equal(workspaceFileName("doc", "Zápis.opendocs"), "Zápis.opendocs");
	assert.equal(workspaceFileName("doc", "smlouva.docx"), "smlouva.docx");
});

test("new and legacy formats classify and display the same", () => {
	assert.equal(classifyDriveFile("a.opendocs", "application/octet-stream"), "doc");
	assert.equal(classifyDriveFile("a.epdoc", "application/octet-stream"), "doc");
	assert.equal(classifyDriveFile("a.opensheets", ""), "sheet");
	assert.equal(classifyDriveFile("a.epsheet", ""), "sheet");
	assert.equal(classifyDriveFile("a.openslides", ""), "slide");
	assert.equal(classifyDriveFile("a.pptx", ""), "slide");
	assert.equal(classifyDriveFile("bez přípony", LEGACY_WORKSPACE_MIME.doc), "doc");
	assert.equal(nativeWorkspaceKind("a.openslides", ""), "slide");
	assert.equal(nativeWorkspaceKind("a.pptx", LEGACY_WORKSPACE_MIME.slide), null);
	assert.equal(workspaceDisplayName("Zápis.opendocs", WORKSPACE_MIME.doc), "Zápis");
	assert.equal(workspaceDisplayName("Zápis.epdoc", LEGACY_WORKSPACE_MIME.doc), "Zápis");
	assert.equal(workspaceDisplayName("Pitch.openslides", WORKSPACE_MIME.slide), "Pitch");
	assert.equal(workspaceDisplayName("Pitch.pptx", LEGACY_WORKSPACE_MIME.slide), "Pitch.pptx");
	assert.equal(stripWorkspaceExtension("a.openforms"), "a");
	assert.equal(openFormatFor("a.openautomate", "")?.kind, "automate");
	assert.equal(openFormatFor("a.docx", "")?.kind, undefined);
	assert.equal(NATIVE_EXPORT_EXTENSION.slide, "pptx");
});

test("migration plan retypes legacy files and is idempotent", () => {
	assert.deepEqual(legacyFormatMigration("Zápis.epdoc", LEGACY_WORKSPACE_MIME.doc), {
		kind: "doc",
		fromExtension: ".epdoc",
		toExtension: ".opendocs",
		newName: "Zápis.opendocs",
		newContentType: WORKSPACE_MIME.doc,
	});
	assert.equal(legacyFormatMigration("Rozpočet.EPSHEET", "application/octet-stream")?.newName, "Rozpočet.opensheets");
	assert.equal(legacyFormatMigration("Pitch.pptx", LEGACY_WORKSPACE_MIME.slide)?.newName, "Pitch.openslides");
	assert.equal(legacyFormatMigration("Pitch.pptx", LEGACY_WORKSPACE_MIME.slide)?.newContentType, WORKSPACE_MIME.slide);
	// Half-migrated rows (new extension, foreign MIME from a WebDAV upload) retype too.
	assert.equal(legacyFormatMigration("Zápis.opendocs", "application/octet-stream")?.newContentType, WORKSPACE_MIME.doc);
	// Already migrated: no plan, so a second open changes nothing.
	assert.equal(legacyFormatMigration("Zápis.opendocs", WORKSPACE_MIME.doc), null);
	assert.equal(legacyFormatMigration("Pitch.openslides", WORKSPACE_MIME.slide), null);
	// Foreign files are never migrated.
	assert.equal(legacyFormatMigration("smlouva.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"), null);
	assert.equal(legacyFormatMigration("tabulka.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"), null);
	assert.equal(legacyFormatMigration("foto.png", "image/png"), null);
});

test("uploads and imports recognise .open* (and legacy) content types", () => {
	assert.equal(contentTypeForName("a.opendocs"), WORKSPACE_MIME.doc);
	assert.equal(contentTypeForName("a.opensheets"), WORKSPACE_MIME.sheet);
	assert.equal(contentTypeForName("a.openforms"), OPEN_FORMATS.forms.mime);
	assert.equal(contentTypeForName("a.epdoc"), LEGACY_WORKSPACE_MIME.doc);
	// A deck must really be a zip to keep the native type.
	assert.equal(contentTypeForName("a.openslides", new Uint8Array([0x50, 0x4b, 0x03, 0x04])), WORKSPACE_MIME.slide);
	assert.equal(contentTypeForName("a.openslides", new Uint8Array([0x3c, 0x68, 0x74, 0x6d])), "application/octet-stream");
});
