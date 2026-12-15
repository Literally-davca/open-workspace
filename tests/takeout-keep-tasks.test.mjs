import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { crc32, deflateRawSync } from "node:zlib";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = mkdtempSync(join(tmpdir(), "mailflare-takeout-keep-tasks-"));
after(() => rmSync(dir, { recursive: true, force: true }));
await build({
	entryPoints: {
		data: join(root, "src/lib/import/takeout-data-utils.ts"),
		keep: join(root, "src/lib/import/takeout-keep-utils.ts"),
		tasks: join(root, "src/lib/import/takeout-tasks-utils.ts"),
	},
	outdir: dir, outExtension: { ".js": ".mjs" }, bundle: true, platform: "node", format: "esm", logLevel: "silent",
	alias: { "@": join(root, "src") },
});
const { scanTakeoutData, readTakeoutSource, MAX_TEXT_SOURCE_BYTES } = await import(pathToFileURL(join(dir, "data.mjs")).href);
const { parseKeepNote } = await import(pathToFileURL(join(dir, "keep.mjs")).href);
const { parseTasksExport } = await import(pathToFileURL(join(dir, "tasks.mjs")).href);

function buildZip(entries) {
	const locals = [];
	const centrals = [];
	let offset = 0;
	for (const { name, data, method = 8, declared, mode } of entries) {
		const crc = crc32(data);
		const nameBytes = Buffer.from(name);
		const payload = method === 8 ? deflateRawSync(data) : data;
		const size = declared ?? data.length;
		const local = Buffer.alloc(30);
		local.writeUInt32LE(0x04034b50, 0);
		local.writeUInt16LE(method, 8);
		local.writeUInt32LE(crc, 14);
		local.writeUInt32LE(payload.length, 18);
		local.writeUInt32LE(size, 22);
		local.writeUInt16LE(nameBytes.length, 26);
		locals.push(local, nameBytes, payload);
		const central = Buffer.alloc(46);
		central.writeUInt32LE(0x02014b50, 0);
		if (mode !== undefined) { central.writeUInt16LE(0x0314, 4); central.writeUInt32LE((mode << 16) >>> 0, 38); }
		central.writeUInt16LE(method, 10);
		central.writeUInt32LE(crc, 16);
		central.writeUInt32LE(payload.length, 20);
		central.writeUInt32LE(size, 24);
		central.writeUInt16LE(nameBytes.length, 28);
		central.writeUInt32LE(offset, 42);
		centrals.push(central, nameBytes);
		offset += 30 + nameBytes.length + payload.length;
	}
	const directory = Buffer.concat(centrals);
	const end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50, 0);
	end.writeUInt16LE(entries.length, 8);
	end.writeUInt16LE(entries.length, 10);
	end.writeUInt32LE(directory.length, 12);
	end.writeUInt32LE(offset, 16);
	return Buffer.concat([...locals, directory, end]);
}

const file = (name, data) => new File([data], name);
const json = (value) => JSON.stringify(value);

// --- Keep parser ---

test("a text note carries title, color, flags, labels and timestamps", () => {
	const note = parseKeepNote(json({
		title: "Nákup",
		textContent: "mléko\nchléb",
		color: "YELLOW",
		isPinned: true,
		isArchived: false,
		isTrashed: false,
		labels: [{ name: "domov" }, { name: " domov " }, { name: "práce" }],
		createdTimestampUsec: 1735689600000000,
		userEditedTimestampUsec: 1735776000123456,
		attachments: [{ filePath: "x.jpg", mimetype: "image/jpeg" }],
	}));
	assert.deepEqual(note, {
		title: "Nákup",
		content: "mléko\nchléb",
		color: "yellow",
		pinned: true,
		archived: false,
		trashed: false,
		labels: ["domov", "práce"],
		createdAt: 1735689600000,
		updatedAt: 1735776000123,
	});
});

test("a checklist becomes markdown lines, after any text", () => {
	const note = parseKeepNote(json({
		title: "Seznam",
		textContent: "úvod",
		listContent: [
			{ text: "hotovo", isChecked: true },
			{ text: "čeká", isChecked: false },
			{ text: "více\nřádků", isChecked: false },
			{ text: "  ", isChecked: false },
		],
		isArchived: true,
		isTrashed: true,
	}));
	assert.equal(note.content, "úvod\n- [x] hotovo\n- [ ] čeká\n- [ ] více řádků");
	assert.deepEqual([note.archived, note.trashed, note.pinned], [true, true, false]);
	assert.deepEqual([note.createdAt, note.updatedAt], [null, null]);
});

test("colors map onto the enum, nearest first, unknown is default", () => {
	const colorOf = (color) => parseKeepNote(json({ textContent: "x", color })).color;
	assert.equal(colorOf("BLUE"), "blue");
	assert.equal(colorOf("cerulean"), "blue");
	assert.equal(colorOf("TEAL"), "green");
	assert.equal(colorOf("RED"), "pink");
	assert.equal(colorOf("PURPLE"), "purple");
	assert.equal(colorOf("DEFAULT"), "default");
	assert.equal(colorOf("CHARTREUSE"), "default");
	assert.equal(parseKeepNote(json({ textContent: "x" })).color, "default");
});

test("overlong values are cut to the Keep API limits, not refused", () => {
	const note = parseKeepNote(json({
		title: "t".repeat(250),
		textContent: "c".repeat(21000),
		labels: Array.from({ length: 25 }, (_, index) => ({ name: `label-${index}-${"x".repeat(50)}` })),
	}));
	assert.equal(note.title.length, 200);
	assert.equal(note.content.length, 20000);
	assert.equal(note.labels.length, 20);
	assert.ok(note.labels.every((label) => label.length <= 40));
});

test("invalid JSON and foreign shapes are not notes", () => {
	for (const text of ["nope", "", "{}", "[]", "null", json({ title: "jen titulek" }), json({ items: [{ title: "úkol", status: "needsAction" }] })]) {
		assert.equal(parseKeepNote(text), null, text);
	}
	// An attachment-only note has no text or checklist but still reads as a note.
	assert.equal(parseKeepNote(json({ title: "foto", attachments: [{ filePath: "x.jpg" }], isPinned: false, createdTimestampUsec: 1735689600000000 })).title, "foto");
});

// --- Tasks parser ---

test("lists with tasks, completion, notes and due dates", () => {
	const lists = parseTasksExport(json({
		kind: "tasks#taskLists",
		items: [
			{
				kind: "tasks#taskList",
				id: "list-1",
				title: "Práce",
				items: [
					{ id: "a", title: "Report", notes: "do pátku", status: "needsAction", due: "2026-12-20T00:00:00.000Z" },
					{ id: "b", title: "Hotovo", status: "completed", completed: "2026-12-14T10:00:00.000Z" },
					{ id: "c", title: "  ", status: "needsAction" },
				],
			},
			{ id: "list-2", title: "Prázdný", items: [] },
		],
	}));
	assert.deepEqual(lists, [
		{
			name: "Práce",
			tasks: [
				{ title: "Report", notes: "do pátku", completed: false, dueDate: "2026-12-20", subtasks: [] },
				{ title: "Hotovo", notes: "", completed: true, dueDate: null, subtasks: [] },
			],
		},
		{ name: "Prázdný", tasks: [] },
	]);
});

test("subtasks fold into their parent by parent id, one level deep", () => {
	const [list] = parseTasksExport(json({
		items: [{
			title: "Projekt",
			items: [
				{ id: "child", title: "Podúkol", status: "completed", parent: "root" },
				{ id: "root", title: "Hlavní", status: "needsAction" },
				{ id: "grandchild", title: "Vnuk", status: "needsAction", parent: "child" },
				{ id: "orphan", title: "Sirotek", status: "needsAction", parent: "missing" },
				{ id: "of-empty", title: "Dítě prázdného", status: "needsAction", parent: "empty" },
				{ id: "empty", title: "", status: "needsAction" },
			],
		}],
	}));
	assert.deepEqual(list.tasks.map((task) => task.title), ["Hlavní", "Sirotek", "Dítě prázdného"]);
	assert.deepEqual(list.tasks[0].subtasks, [
		{ title: "Podúkol", done: true },
		{ title: "Vnuk", done: false },
	]);
});

test("flat task shapes gather into one default list", () => {
	const expected = [{ name: "Tasks", tasks: [{ title: "Jeden", notes: "", completed: false, dueDate: null, subtasks: [] }] }];
	assert.deepEqual(parseTasksExport(json([{ title: "Jeden", status: "needsAction" }])), expected);
	assert.deepEqual(parseTasksExport(json({ items: [{ title: "Jeden", status: "needsAction" }] })), expected);
	assert.deepEqual(parseTasksExport(json({ tasks: [{ title: "Jeden" }] })), expected);
});

test("overlong values are cut to the Tasks API limits and bad dates drop", () => {
	const [list] = parseTasksExport(json({
		items: [{
			title: "l".repeat(100),
			items: [{
				id: "root",
				title: "t".repeat(350),
				notes: "n".repeat(4500),
				status: "needsAction",
				due: "2026-02-30T00:00:00.000Z",
			}, ...Array.from({ length: 120 }, (_, index) => ({ title: `pod ${index}`, status: "needsAction", parent: "root" }))],
		}],
	}));
	assert.equal(list.name.length, 80);
	assert.equal(list.tasks[0].title.length, 300);
	assert.equal(list.tasks[0].notes.length, 4000);
	assert.equal(list.tasks[0].dueDate, null);
	assert.equal(list.tasks[0].subtasks.length, 100);
});

test("invalid JSON and foreign shapes are no lists", () => {
	for (const text of ["nope", "", "{}", "null", json({ textContent: "poznámka" }), json({ items: [] })]) {
		assert.deepEqual(parseTasksExport(text), [], text);
	}
});

// --- Scan detection ---

const noteJson = json({ title: "Poznámka", textContent: "text", createdTimestampUsec: 1735689600000000 });
const tasksJson = json({ kind: "tasks#taskLists", items: [{ title: "Seznam", items: [{ title: "Úkol", status: "needsAction" }] }] });

test("Keep and Tasks are found by folder in a zip and never become Drive files", async () => {
	const zip = buildZip([
		{ name: "Takeout/Keep/Poznámka.json", data: Buffer.from(noteJson) },
		{ name: "Takeout/Keep/foto.jpg", data: Buffer.from("jpg") },
		{ name: "Takeout/Tasks/Tasks.json", data: Buffer.from(tasksJson) },
		{ name: "Takeout/Tasks/extra.json", data: Buffer.from("{}") },
		{ name: "Takeout/Drive/Keep/moje.json", data: Buffer.from(noteJson) },
		{ name: "Takeout/Drive/Tasks/Tasks.json", data: Buffer.from(tasksJson) },
		{ name: "Takeout/Photos/meta.json", data: Buffer.from(noteJson) },
		{ name: "Takeout/Archive/Keep/vnorena.json", data: Buffer.from(noteJson) },
		{ name: "Takeout/Calendar/a.ics", data: Buffer.from("BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n") },
	]);
	const scan = await scanTakeoutData([file("t.zip", zip)]);
	assert.deepEqual(scan.keep.map((source) => source.label).sort(), ["Poznámka", "vnorena"]);
	assert.deepEqual(scan.tasks.map((source) => source.label), ["Tasks"]);
	assert.deepEqual(scan.calendars.map((source) => source.label), ["a"]);
	// The Drive folder keeps its own Keep/Tasks-named files; no Keep/Tasks root is offered for Drive.
	assert.deepEqual(scan.drive.files.map((entry) => entry.segments.join("/")).sort(), ["Keep/moje.json", "Tasks/Tasks.json"]);
	assert.deepEqual(scan.drive.roots.map((root) => root.key), ["Takeout/Drive"]);
	assert.equal(Buffer.from(await readTakeoutSource(scan.keep[0])).toString(), noteJson);
	assert.equal(Buffer.from(await readTakeoutSource(scan.tasks[0])).toString(), tasksJson);
});

test("a re-zipped export without the Takeout folder still finds Keep and Tasks", async () => {
	const zip = buildZip([
		{ name: "Keep/note.json", data: Buffer.from(noteJson) },
		{ name: "Tasks/Tasks.json", data: Buffer.from(tasksJson) },
		{ name: "Tasks.json", data: Buffer.from(tasksJson) },
	]);
	const scan = await scanTakeoutData([file("t.zip", zip)]);
	assert.deepEqual(scan.keep.map((source) => source.label), ["note"]);
	assert.deepEqual(scan.tasks.map((source) => source.label), ["Tasks"]);
	assert.deepEqual(scan.drive.roots, []);
});

test("traversing entry names never become Keep or Tasks sources", async () => {
	const zip = buildZip([
		{ name: "Takeout/Keep/../../evil.json", data: Buffer.from(noteJson) },
		{ name: "../Keep/evil.json", data: Buffer.from(noteJson) },
		{ name: "Takeout/Tasks/../Tasks/Tasks.json", data: Buffer.from(tasksJson) },
		{ name: "/Takeout/Keep/abs.json", data: Buffer.from(noteJson) },
		{ name: "Takeout/Keep/ok.json", data: Buffer.from(noteJson) },
	]);
	const scan = await scanTakeoutData([file("t.zip", zip)]);
	assert.deepEqual(scan.keep.map((source) => source.label), ["ok"]);
	assert.deepEqual(scan.tasks, []);
	assert.deepEqual(scan.drive.files, []);
});

test("an oversized Keep note is reported and not offered", async () => {
	const zip = buildZip([{ name: "Takeout/Keep/big.json", data: Buffer.from(noteJson), declared: MAX_TEXT_SOURCE_BYTES + 1 }]);
	const scan = await scanTakeoutData([file("t.zip", zip)]);
	assert.deepEqual(scan.keep, []);
	assert.deepEqual(scan.tooLarge, ["big.json"]);
});

test("plain .json files are classified by content", async () => {
	const scan = await scanTakeoutData([
		file("note.json", noteJson),
		file("Tasks.json", tasksJson),
		file("flat.json", json([{ title: "Úkol", status: "needsAction" }])),
		file("config.json", json({ theme: "dark" })),
		file("broken.json", "{nope"),
	]);
	assert.deepEqual(scan.keep.map((source) => source.label), ["note"]);
	assert.deepEqual(scan.tasks.map((source) => source.label).sort(), ["Tasks", "flat"]);
	assert.deepEqual(scan.ignored.sort(), ["broken.json", "config.json"]);
});

test("a plain .json larger than the peek is classified by its opening keys", async () => {
	const bigNote = json({ title: "Velká", textContent: "x".repeat(100_000), createdTimestampUsec: 1735689600000000 });
	const bigTasks = json({ items: [{ title: "Seznam", items: [{ title: "Úkol", notes: "y".repeat(100_000), status: "needsAction" }] }] });
	const bigForeign = json({ payload: "z".repeat(100_000) });
	const scan = await scanTakeoutData([file("big-note.json", bigNote), file("big-tasks.json", bigTasks), file("big-foreign.json", bigForeign)]);
	assert.deepEqual(scan.keep.map((source) => source.label), ["big-note"]);
	assert.deepEqual(scan.tasks.map((source) => source.label), ["big-tasks"]);
	assert.deepEqual(scan.ignored, ["big-foreign.json"]);
});
