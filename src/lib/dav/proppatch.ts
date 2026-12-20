import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { davCollections } from "@/db/schema";
import { collectionIdFor, collectionPath, type Area, type DavContext } from "./collections";
import { NS, parseDeadProps, readXmlBody, text, XML_HEADERS, type DeadProps } from "./common";
import type { DavElement } from "./xml";
import { escapeXml, multistatus, type DavPropstat } from "./xml-writer";

/*
 * PROPPATCH on the one calendar / address book collection (RFC 4918 section 9.2):
 * how Thunderbird, iOS and DAVx5 rename a calendar or change its colour. The modelled
 * properties land in the dav_collections columns collectionProperties reads back;
 * anything in a namespace we do not model is kept as a dead property (text only) in
 * dead_props, capped at 16 KiB, and served again by PROPFIND. Live properties we
 * compute (resourcetype, sync-token, supported-*, ...) are protected: 403.
 * The patch is atomic: every property is validated first, and when one fails the
 * rest answer 424 and nothing is written.
 */

const MAX_DEAD_BYTES = 16 * 1024;
const MAX_NAME = 200;
const MAX_DESCRIPTION = 2_000;
const COLOR = /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/;

/** Namespaces whose properties are live here, so an unmodelled one is protected rather than dead. */
const LIVE_NAMESPACES = new Set([NS.dav, NS.caldav, NS.carddav, NS.cs]);

type Column = "displayName" | "description" | "color" | "sortOrder";
type Writable = { column: Column; parse: (value: string) => string | number | null | undefined };

const textValue = (max: number) => (value: string) => {
	const trimmed = value.trim();
	if (!trimmed) return null;
	return trimmed.length <= max ? trimmed : undefined;
};
const colorValue = (value: string) => (!value.trim() ? null : COLOR.test(value.trim()) ? value.trim() : undefined);
const orderValue = (value: string) => (/^\d{1,4}$/.test(value.trim()) ? Number(value.trim()) : undefined);

const WRITABLE: Record<Area, Map<string, Writable>> = {
	calendars: new Map([
		[`${NS.dav} displayname`, { column: "displayName", parse: textValue(MAX_NAME) }],
		[`${NS.caldav} calendar-description`, { column: "description", parse: textValue(MAX_DESCRIPTION) }],
		[`${NS.apple} calendar-color`, { column: "color", parse: colorValue }],
		[`${NS.apple} calendar-order`, { column: "sortOrder", parse: orderValue }],
	]),
	addressbooks: new Map([
		[`${NS.dav} displayname`, { column: "displayName", parse: textValue(MAX_NAME) }],
		[`${NS.carddav} addressbook-description`, { column: "description", parse: textValue(MAX_DESCRIPTION) }],
		[`${NS.apple} calendar-color`, { column: "color", parse: colorValue }],
		[`${NS.apple} calendar-order`, { column: "sortOrder", parse: orderValue }],
	]),
};

const emptyProp = (element: DavElement) => `<${element.name} xmlns="${escapeXml(element.ns)}"/>`;

type Instruction = { element: DavElement; remove: boolean; apply: (columns: Record<string, unknown>, dead: DeadProps) => void; failure?: number };

function instruction(area: Area, element: DavElement, remove: boolean): Instruction {
	const key = `${element.ns} ${element.name}`;
	const writable = WRITABLE[area].get(key);
	if (writable) {
		if (remove) return { element, remove, apply: (columns) => void (columns[writable.column] = null) };
		if (element.children.length) return { element, remove, apply: () => {}, failure: 409 };
		const parsed = writable.parse(element.text);
		if (parsed === undefined) return { element, remove, apply: () => {}, failure: 409 };
		return { element, remove, apply: (columns) => void (columns[writable.column] = parsed) };
	}
	if (LIVE_NAMESPACES.has(element.ns)) return { element, remove, apply: () => {}, failure: 403 };
	// A dead property: text only, so what PROPFIND serves back is what was stored.
	if (!remove && element.children.length) return { element, remove, apply: () => {}, failure: 409 };
	return {
		element,
		remove,
		apply: (_columns, dead) => {
			if (remove) delete dead[key];
			else dead[key] = element.text;
		},
	};
}

/** PROPPATCH on the collection. The caller has authenticated and gated the area. */
export async function handleProppatch(area: Area, ctx: DavContext, request: Request): Promise<Response> {
	const root = await readXmlBody(request);
	if (root instanceof Response) return root;
	if (!root || root.ns !== NS.dav || root.name !== "propertyupdate") return text(400, "Not a PROPPATCH request");
	const instructions: Instruction[] = [];
	for (const action of root.children) {
		if (action.ns !== NS.dav || !["set", "remove"].includes(action.name)) return text(400, "Not a PROPPATCH request");
		const props = action.children.filter((child) => child.ns === NS.dav && child.name === "prop");
		if (props.length !== 1 || action.children.length !== 1) return text(400, "Not a PROPPATCH request");
		for (const element of props[0].children) instructions.push(instruction(area, element, action.name === "remove"));
	}
	if (!instructions.length) return text(400, "Not a PROPPATCH request");

	const cid = collectionIdFor(area, ctx.userId);
	const db = getDb(ctx.env);
	const [existing] = await db.select().from(davCollections).where(eq(davCollections.id, cid)).limit(1);
	const columns: Record<string, unknown> = {};
	const dead = parseDeadProps(existing?.deadProps);
	for (const item of instructions) if (!item.failure) item.apply(columns, dead);
	if (new TextEncoder().encode(JSON.stringify(dead)).byteLength > MAX_DEAD_BYTES) {
		for (const item of instructions) if (!item.failure && !WRITABLE[area].has(`${item.element.ns} ${item.element.name}`) && !item.remove) item.failure = 507;
	}

	const failed = instructions.some((item) => item.failure);
	if (!failed) {
		const values = { ...columns, deadProps: JSON.stringify(dead), updatedAt: new Date() };
		await db
			.insert(davCollections)
			.values({ id: cid, userId: ctx.userId, kind: area === "calendars" ? "calendar" : "addressbook", ...values })
			.onConflictDoUpdate({ target: davCollections.id, set: values });
	}

	const byStatus = new Map<number, string[]>();
	for (const item of instructions) {
		const status = item.failure ?? (failed ? 424 : 200);
		byStatus.set(status, [...(byStatus.get(status) ?? []), emptyProp(item.element)]);
	}
	const propstats: DavPropstat[] = [...byStatus.entries()].sort(([a], [b]) => a - b).map(([status, props]) => ({ status, props }));
	return new Response(multistatus([{ href: collectionPath(area, ctx.userId), propstats }]), { status: 207, headers: XML_HEADERS });
}
