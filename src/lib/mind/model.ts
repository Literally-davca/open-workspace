/**
 * OpenMind document model: a `.openmind` Drive file is JSON of this shape.
 *
 * Pure module (no imports) shared by the editor UI, the API routes and the
 * node:test suite. Realtime collaboration is op-based: every edit is a
 * MindOp, the server sequences ops into one total order per map (see
 * lib/mind/server.ts) and clients apply them in seq order. Concurrent edits
 * to different nodes always merge; concurrent edits to the same node field
 * resolve last-write-wins in server order — the same rule Sheets uses for
 * cells — so no transform is needed and a node can never be half-merged.
 */

export const MIND_EXTENSION = ".openmind";
export const MIND_MIME = "application/vnd.open-workspace.mind+json";

export const MIND_MAX_NODES = 2_000;
export const MIND_MAX_DEPTH = 32;
export const MIND_MAX_TEXT = 500;
export const MIND_MAX_NOTE = 5_000;
export const MIND_MAX_TITLE = 200;

export const MIND_COLORS = ["default", "blue", "green", "amber", "red", "purple", "pink", "teal"] as const;
export type MindColor = (typeof MIND_COLORS)[number];

export type MindNode = {
	id: string;
	text: string;
	note?: string;
	color?: MindColor;
	collapsed?: boolean;
	children: MindNode[];
};

export type MindDoc = {
	version: 1;
	title: string;
	root: MindNode;
};

export type MindNodePatch = {
	text?: string;
	note?: string;
	color?: MindColor;
	collapsed?: boolean;
};

export type MindOp =
	| { type: "add"; parentId: string; node: MindNode; index?: number }
	| { type: "update"; nodeId: string; patch: MindNodePatch }
	| { type: "remove"; nodeId: string }
	| { type: "move"; nodeId: string; parentId: string; index?: number }
	| { type: "setTitle"; title: string }
	/** Whole-document replacement; only the server emits it (external file edit re-import). */
	| { type: "snapshot"; doc: MindDoc };

export function isMindFile(name: string, contentType: string): boolean {
	return (
		name.toLowerCase().endsWith(MIND_EXTENSION) ||
		contentType.toLowerCase().split(";")[0]!.trim() === MIND_MIME
	);
}

/** Stored Drive name for a map: `.openmind` appended unless already present. */
export function mindFileName(title: string): string {
	const trimmed = title.trim().slice(0, MIND_MAX_TITLE) || "Untitled mind map";
	return trimmed.toLowerCase().endsWith(MIND_EXTENSION) ? trimmed : `${trimmed}${MIND_EXTENSION}`;
}

export function mindDisplayName(name: string): string {
	return name.toLowerCase().endsWith(MIND_EXTENSION) ? name.slice(0, -MIND_EXTENSION.length) : name;
}

let fallbackCounter = 0;
export function newMindNodeId(): string {
	const cryptoObj = globalThis.crypto as Crypto | undefined;
	if (cryptoObj && typeof cryptoObj.randomUUID === "function") {
		return `n_${cryptoObj.randomUUID().replaceAll("-", "").slice(0, 20)}`;
	}
	fallbackCounter += 1;
	return `n_${Date.now().toString(36)}${fallbackCounter.toString(36)}`;
}

export function createMindNode(text: string, children: MindNode[] = []): MindNode {
	return { id: newMindNodeId(), text: text.slice(0, MIND_MAX_TEXT), children };
}

export function blankMindDoc(title: string, rootText?: string): MindDoc {
	const cleanTitle = title.trim().slice(0, MIND_MAX_TITLE) || "Untitled mind map";
	return {
		version: 1,
		title: cleanTitle,
		root: createMindNode((rootText ?? cleanTitle).slice(0, MIND_MAX_TEXT)),
	};
}

/* ------------------------------------------------------------ sanitize */

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cleanId(value: unknown): string | null {
	return typeof value === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value) ? value : null;
}

function cleanColor(value: unknown): MindColor | undefined {
	return typeof value === "string" && (MIND_COLORS as readonly string[]).includes(value)
		? (value as MindColor)
		: undefined;
}

/**
 * Validate/normalize an untrusted node tree. Returns null when the shape is
 * unusable; individual bad fields are dropped rather than failing the map.
 * Duplicate ids are re-minted so op addressing stays unambiguous.
 */
export function sanitizeMindNode(value: unknown, seen = new Set<string>(), depth = 0): MindNode | null {
	if (!isRecord(value) || depth > MIND_MAX_DEPTH) return null;
	if (seen.size >= MIND_MAX_NODES) return null;
	let id = cleanId(value.id);
	if (!id || seen.has(id)) id = newMindNodeId();
	seen.add(id);
	const node: MindNode = {
		id,
		text: typeof value.text === "string" ? value.text.slice(0, MIND_MAX_TEXT) : "",
		children: [],
	};
	if (typeof value.note === "string" && value.note) node.note = value.note.slice(0, MIND_MAX_NOTE);
	const color = cleanColor(value.color);
	if (color && color !== "default") node.color = color;
	if (value.collapsed === true) node.collapsed = true;
	if (Array.isArray(value.children)) {
		for (const child of value.children) {
			const clean = sanitizeMindNode(child, seen, depth + 1);
			if (clean) node.children.push(clean);
			if (seen.size >= MIND_MAX_NODES) break;
		}
	}
	return node;
}

export function sanitizeMindDoc(value: unknown): MindDoc | null {
	if (!isRecord(value)) return null;
	const root = sanitizeMindNode(value.root);
	if (!root) return null;
	return {
		version: 1,
		title:
			typeof value.title === "string" && value.title.trim()
				? value.title.trim().slice(0, MIND_MAX_TITLE)
				: root.text.slice(0, MIND_MAX_TITLE) || "Untitled mind map",
		root,
	};
}

export function parseMindDoc(text: string): MindDoc | null {
	try {
		return sanitizeMindDoc(JSON.parse(text));
	} catch {
		return null;
	}
}

export function serializeMindDoc(doc: MindDoc): string {
	return JSON.stringify(doc, null, 2);
}

/** Structural validation for an op arriving over the wire. */
export function validateMindOp(value: unknown): MindOp | null {
	if (!isRecord(value) || typeof value.type !== "string") return null;
	switch (value.type) {
		case "add": {
			const parentId = cleanId(value.parentId);
			const node = sanitizeMindNode(value.node);
			if (!parentId || !node) return null;
			const index =
				Number.isInteger(value.index) && (value.index as number) >= 0
					? (value.index as number)
					: undefined;
			return { type: "add", parentId, node, ...(index !== undefined ? { index } : {}) };
		}
		case "update": {
			const nodeId = cleanId(value.nodeId);
			if (!nodeId || !isRecord(value.patch)) return null;
			const patch: MindNodePatch = {};
			if (typeof value.patch.text === "string") patch.text = value.patch.text.slice(0, MIND_MAX_TEXT);
			if (typeof value.patch.note === "string") patch.note = value.patch.note.slice(0, MIND_MAX_NOTE);
			const color = cleanColor(value.patch.color);
			if (color) patch.color = color;
			if (typeof value.patch.collapsed === "boolean") patch.collapsed = value.patch.collapsed;
			if (Object.keys(patch).length === 0) return null;
			return { type: "update", nodeId, patch };
		}
		case "remove": {
			const nodeId = cleanId(value.nodeId);
			return nodeId ? { type: "remove", nodeId } : null;
		}
		case "move": {
			const nodeId = cleanId(value.nodeId);
			const parentId = cleanId(value.parentId);
			if (!nodeId || !parentId || nodeId === parentId) return null;
			const index =
				Number.isInteger(value.index) && (value.index as number) >= 0
					? (value.index as number)
					: undefined;
			return { type: "move", nodeId, parentId, ...(index !== undefined ? { index } : {}) };
		}
		case "setTitle": {
			if (typeof value.title !== "string" || !value.title.trim()) return null;
			return { type: "setTitle", title: value.title.trim().slice(0, MIND_MAX_TITLE) };
		}
		default:
			// "snapshot" is server-only; clients may not replace the whole doc.
			return null;
	}
}

/* --------------------------------------------------------------- queries */

export function countMindNodes(node: MindNode): number {
	let total = 1;
	for (const child of node.children) total += countMindNodes(child);
	return total;
}

export function findMindNode(root: MindNode, id: string): MindNode | null {
	if (root.id === id) return root;
	for (const child of root.children) {
		const found = findMindNode(child, id);
		if (found) return found;
	}
	return null;
}

export function findMindParent(root: MindNode, id: string): MindNode | null {
	for (const child of root.children) {
		if (child.id === id) return root;
		const found = findMindParent(child, id);
		if (found) return found;
	}
	return null;
}

/** Node ids on the path root -> node (inclusive), or null when absent. */
export function mindNodePath(root: MindNode, id: string): string[] | null {
	if (root.id === id) return [root.id];
	for (const child of root.children) {
		const sub = mindNodePath(child, id);
		if (sub) return [root.id, ...sub];
	}
	return null;
}

function isDescendant(node: MindNode, id: string): boolean {
	return node.children.some((child) => child.id === id || isDescendant(child, id));
}

/* ------------------------------------------------------------------ ops */

export type MindOpResult = { doc: MindDoc; applied: boolean; reason?: string };

function cloneDoc(doc: MindDoc): MindDoc {
	return JSON.parse(JSON.stringify(doc)) as MindDoc;
}

/**
 * Apply one op, returning a new doc. Ops that no longer make sense against
 * the current doc (parent/node deleted by a peer, move into own subtree,
 * node cap reached) are dropped with applied=false instead of corrupting
 * the tree — that is what makes concurrent editing converge.
 */
export function applyMindOp(doc: MindDoc, op: MindOp): MindOpResult {
	if (op.type === "snapshot") {
		const clean = sanitizeMindDoc(op.doc);
		return clean ? { doc: clean, applied: true } : { doc, applied: false, reason: "invalid_snapshot" };
	}
	const next = cloneDoc(doc);
	switch (op.type) {
		case "setTitle": {
			next.title = op.title.slice(0, MIND_MAX_TITLE);
			return { doc: next, applied: true };
		}
		case "add": {
			const parent = findMindNode(next.root, op.parentId);
			if (!parent) return { doc, applied: false, reason: "parent_gone" };
			if (countMindNodes(next.root) + countMindNodes(op.node) > MIND_MAX_NODES) {
				return { doc, applied: false, reason: "node_limit" };
			}
			// A resent/duplicated add (same node id) must not duplicate the branch.
			if (findMindNode(next.root, op.node.id)) return { doc, applied: false, reason: "duplicate" };
			const node = sanitizeMindNode(op.node);
			if (!node) return { doc, applied: false, reason: "invalid_node" };
			const index = Math.min(op.index ?? parent.children.length, parent.children.length);
			parent.children.splice(index, 0, node);
			// Adding under a collapsed branch would hide the new node.
			delete parent.collapsed;
			return { doc: next, applied: true };
		}
		case "update": {
			const node = findMindNode(next.root, op.nodeId);
			if (!node) return { doc, applied: false, reason: "node_gone" };
			if (op.patch.text !== undefined) node.text = op.patch.text.slice(0, MIND_MAX_TEXT);
			if (op.patch.note !== undefined) {
				if (op.patch.note) node.note = op.patch.note.slice(0, MIND_MAX_NOTE);
				else delete node.note;
			}
			if (op.patch.color !== undefined) {
				if (op.patch.color === "default") delete node.color;
				else node.color = op.patch.color;
			}
			if (op.patch.collapsed !== undefined) {
				if (op.patch.collapsed && node.children.length > 0) node.collapsed = true;
				else delete node.collapsed;
			}
			return { doc: next, applied: true };
		}
		case "remove": {
			if (op.nodeId === next.root.id) return { doc, applied: false, reason: "root" };
			const parent = findMindParent(next.root, op.nodeId);
			if (!parent) return { doc, applied: false, reason: "node_gone" };
			parent.children = parent.children.filter((child) => child.id !== op.nodeId);
			return { doc: next, applied: true };
		}
		case "move": {
			if (op.nodeId === next.root.id) return { doc, applied: false, reason: "root" };
			const node = findMindNode(next.root, op.nodeId);
			const oldParent = findMindParent(next.root, op.nodeId);
			const newParent = findMindNode(next.root, op.parentId);
			if (!node || !oldParent || !newParent) return { doc, applied: false, reason: "node_gone" };
			if (isDescendant(node, op.parentId)) return { doc, applied: false, reason: "cycle" };
			oldParent.children = oldParent.children.filter((child) => child.id !== op.nodeId);
			const index = Math.min(op.index ?? newParent.children.length, newParent.children.length);
			newParent.children.splice(index, 0, node);
			delete newParent.collapsed;
			return { doc: next, applied: true };
		}
	}
}

/** Node ids an op writes to (for same-node conflict reporting). */
export function mindOpNodeIds(op: MindOp): string[] {
	switch (op.type) {
		case "add":
			return [op.node.id];
		case "update":
		case "remove":
		case "move":
			return [op.nodeId];
		default:
			return [];
	}
}

/** Fields an update op writes; other op types write the whole node. */
export function mindOpFields(op: MindOp): string[] {
	return op.type === "update" ? Object.keys(op.patch) : ["*"];
}

/**
 * Whether two ops conflict: same node and an overlapping field (or a
 * structural op). The server still applies both in seq order (last write
 * wins per node field); this only drives the "changed by a peer" notice.
 */
export function mindOpsConflict(a: MindOp, b: MindOp): boolean {
	const aIds = mindOpNodeIds(a);
	const bIds = mindOpNodeIds(b);
	if (!aIds.some((id) => bIds.includes(id))) return false;
	const aFields = mindOpFields(a);
	const bFields = mindOpFields(b);
	return aFields.includes("*") || bFields.includes("*") || aFields.some((f) => bFields.includes(f));
}

/* -------------------------------------------------------------- templates */

export type MindTemplateId = "blank" | "swot" | "roadmap" | "brainstorm";
export const MIND_TEMPLATE_IDS: MindTemplateId[] = ["blank", "swot", "roadmap", "brainstorm"];

type TemplateSpec = { title: string; root: string; branches: [string, string[]][] };

const TEMPLATES: Record<Exclude<MindTemplateId, "blank">, { en: TemplateSpec; cs: TemplateSpec }> = {
	swot: {
		en: {
			title: "SWOT analysis",
			root: "SWOT",
			branches: [
				["Strengths", ["What do we do well?", "Unique resources"]],
				["Weaknesses", ["What can we improve?", "Missing resources"]],
				["Opportunities", ["Market trends", "New partnerships"]],
				["Threats", ["Competition", "Regulation"]],
			],
		},
		cs: {
			title: "SWOT analýza",
			root: "SWOT",
			branches: [
				["Silné stránky", ["Co nám jde dobře?", "Jedinečné zdroje"]],
				["Slabé stránky", ["Co můžeme zlepšit?", "Chybějící zdroje"]],
				["Příležitosti", ["Trendy na trhu", "Nová partnerství"]],
				["Hrozby", ["Konkurence", "Regulace"]],
			],
		},
	},
	roadmap: {
		en: {
			title: "Roadmap",
			root: "Roadmap",
			branches: [
				["Now", ["Current focus", "Next milestone"]],
				["Next", ["Planned work", "Dependencies"]],
				["Later", ["Ideas", "Research"]],
				["Risks", ["Blockers", "Unknowns"]],
			],
		},
		cs: {
			title: "Roadmapa",
			root: "Roadmapa",
			branches: [
				["Teď", ["Aktuální zaměření", "Další milník"]],
				["Potom", ["Plánovaná práce", "Závislosti"]],
				["Později", ["Nápady", "Výzkum"]],
				["Rizika", ["Blokátory", "Neznámé"]],
			],
		},
	},
	brainstorm: {
		en: {
			title: "Brainstorming",
			root: "Brainstorming",
			branches: [
				["Ideas", ["Wild idea", "Safe idea"]],
				["Questions", ["What if…?", "Who is it for?"]],
				["Constraints", ["Budget", "Time"]],
				["Next steps", ["Pick a favourite", "Prototype"]],
			],
		},
		cs: {
			title: "Brainstorming",
			root: "Brainstorming",
			branches: [
				["Nápady", ["Odvážný nápad", "Bezpečný nápad"]],
				["Otázky", ["Co kdyby…?", "Pro koho to je?"]],
				["Omezení", ["Rozpočet", "Čas"]],
				["Další kroky", ["Vybrat favorita", "Prototyp"]],
			],
		},
	},
};

const BRANCH_COLORS: MindColor[] = ["blue", "green", "amber", "purple", "pink", "teal", "red"];

export function mindTemplateDoc(template: MindTemplateId, locale: string, title?: string): MindDoc {
	if (template === "blank") return blankMindDoc(title ?? "");
	const spec = TEMPLATES[template][locale.toLowerCase().startsWith("cs") ? "cs" : "en"];
	const doc = blankMindDoc(title?.trim() ? title : spec.title, spec.root);
	doc.root.children = spec.branches.map(([text, children], i) => {
		const node = createMindNode(text, children.map((child) => createMindNode(child)));
		node.color = BRANCH_COLORS[i % BRANCH_COLORS.length];
		return node;
	});
	return doc;
}

/* -------------------------------------------------------------- convert */

export type MindTaskDraft = {
	title: string;
	notes: string;
	subtasks: { id: string; title: string; done: boolean }[];
};

function collectSubtasks(node: MindNode, prefix: string, out: MindTaskDraft["subtasks"]): void {
	for (const child of node.children) {
		const title = prefix ? `${prefix} › ${child.text}` : child.text;
		out.push({ id: child.id, title: title.slice(0, 300), done: false });
		collectSubtasks(child, title, out);
	}
}

/**
 * Branch -> OpenTasks drafts. Direct children of the branch become tasks,
 * deeper descendants become subtasks (path-prefixed so nesting survives the
 * flat subtask list). A leaf branch becomes a single task.
 */
export function mindBranchToTasks(doc: MindDoc, nodeId: string): MindTaskDraft[] | null {
	const branch = findMindNode(doc.root, nodeId);
	if (!branch) return null;
	const toDraft = (node: MindNode): MindTaskDraft => {
		const subtasks: MindTaskDraft["subtasks"] = [];
		collectSubtasks(node, "", subtasks);
		return {
			title: (node.text.trim() || doc.title).slice(0, 300),
			notes: node.note ?? "",
			subtasks: subtasks.slice(0, 200),
		};
	};
	if (branch.children.length === 0) return [toDraft(branch)];
	return branch.children.map(toDraft);
}

function escapeHtml(text: string): string {
	return text
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;");
}

function branchHtml(node: MindNode, depth: number): string {
	const heading = depth === 0 ? "h1" : depth === 1 ? "h2" : "h3";
	let html = `<${heading}>${escapeHtml(node.text)}</${heading}>`;
	if (node.note) html += `<p>${escapeHtml(node.note).replaceAll("\n", "<br>")}</p>`;
	if (node.children.length > 0) {
		if (depth >= 2) {
			const items = node.children
				.map((child) => {
					const nested = child.children.length ? branchListHtml(child) : "";
					const note = child.note ? `<br>${escapeHtml(child.note).replaceAll("\n", "<br>")}` : "";
					return `<li>${escapeHtml(child.text)}${note}${nested}</li>`;
				})
				.join("");
			html += `<ul>${items}</ul>`;
		} else {
			for (const child of node.children) html += branchHtml(child, depth + 1);
		}
	}
	return html;
}

function branchListHtml(node: MindNode): string {
	if (node.children.length === 0) return "";
	const items = node.children
		.map((child) => `<li>${escapeHtml(child.text)}${branchListHtml(child)}</li>`)
		.join("");
	return `<ul>${items}</ul>`;
}

/** Branch -> OpenDocs HTML (h1 branch, h2 children, nested lists below). */
export function mindBranchToDocHtml(doc: MindDoc, nodeId: string): { title: string; html: string } | null {
	const branch = findMindNode(doc.root, nodeId);
	if (!branch) return null;
	return {
		title: (branch.text.trim() || doc.title).slice(0, MIND_MAX_TITLE),
		html: branchHtml(branch, 0),
	};
}

/* --------------------------------------------------------------- layout */

export type MindLayoutEntry = { x: number; y: number; depth: number };

export const MIND_NODE_WIDTH = 220;
export const MIND_NODE_HEIGHT = 44;
export const MIND_COLUMN_GAP = 72;
export const MIND_ROW_GAP = 18;

/**
 * Tidy left-to-right tree layout over visible nodes (collapsed branches
 * hide their subtree). Leaves take sequential rows; parents centre over
 * their visible children. Coordinates are node centres.
 */
export function layoutMind(root: MindNode): Map<string, MindLayoutEntry> {
	const out = new Map<string, MindLayoutEntry>();
	let nextRow = 0;
	const rowHeight = MIND_NODE_HEIGHT + MIND_ROW_GAP;
	const place = (node: MindNode, depth: number): number => {
		const x = depth * (MIND_NODE_WIDTH + MIND_COLUMN_GAP);
		const visibleChildren = node.collapsed ? [] : node.children;
		let y: number;
		if (visibleChildren.length === 0) {
			y = nextRow * rowHeight;
			nextRow += 1;
		} else {
			const childYs = visibleChildren.map((child) => place(child, depth + 1));
			y = (childYs[0]! + childYs[childYs.length - 1]!) / 2;
		}
		out.set(node.id, { x, y, depth });
		return y;
	};
	place(root, 0);
	return out;
}

/** Visible nodes in display order (collapsed subtrees skipped). */
export function visibleMindNodes(root: MindNode): MindNode[] {
	const out: MindNode[] = [];
	const walk = (node: MindNode) => {
		out.push(node);
		if (!node.collapsed) node.children.forEach(walk);
	};
	walk(root);
	return out;
}
