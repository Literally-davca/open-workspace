import { schemaDialect } from "@/db/dialect";
import { ensureOnce } from "@/lib/ensure-once";
import { newId } from "@/lib/ids";
import {
	normalizeBlocks,
	parseSiteSnapshot,
	sanitizeSiteCss,
	sanitizeSiteHtml,
	SITE_DEFAULT_THEME,
	type SiteBlock,
	type SiteCalendarEvent,
	type SiteSnapshot,
} from "./blocks";
import type { SiteRole, SiteVisibility } from "./permissions";

/**
 * OpenSites storage. Tables are created lazily with the same ensure pattern
 * as ep_forms/ep_keep_notes (idempotent DDL, safe on SQLite/Postgres/MySQL;
 * VARCHAR(191) keys so MySQL can index them). Draft pages live in
 * ep_sites_pages; publishing copies them into an immutable snapshot row in
 * ep_sites_versions and points ep_sites.published_version_id at it, so the
 * public renderer only ever reads snapshots, never drafts.
 */

type Db = CloudflareEnv["DB"];

export type SiteRow = {
	id: string;
	ownerId: string;
	slug: string;
	title: string;
	description: string;
	visibility: SiteVisibility;
	themeColor: string;
	/** Sanitized site-wide custom CSS. */
	customCss: string;
	publishedVersionId: string | null;
	createdAt: number;
	updatedAt: number;
};

export type SitePageRow = {
	id: string;
	siteId: string;
	path: string;
	title: string;
	blocks: SiteBlock[];
	/** Sanitized custom HTML source; non-empty replaces the blocks. */
	html: string;
	/** Sanitized per-page custom CSS. */
	css: string;
	sortOrder: number;
	createdAt: number;
	updatedAt: number;
};

export type SiteMemberRow = { userId: string; email: string; name: string; role: "editor" | "viewer" };

export type SiteDomainRow = {
	id: string;
	siteId: string;
	domain: string;
	txtToken: string;
	verifiedAt: number | null;
	createdAt: number;
};

export type SiteVersionRow = {
	id: string;
	siteId: string;
	versionNo: number;
	publishedBy: string;
	note: string;
	createdAt: number;
};

const SITE_COLUMNS =
	"id, owner_id, slug, title, description, visibility, theme_color, custom_css, published_version_id, created_at, updated_at";

type RawSite = {
	id: string; owner_id: string; slug: string; title: string; description: string;
	visibility: string; theme_color: string; custom_css: string | null; published_version_id: string | null;
	created_at: number; updated_at: number;
};

function toSite(row: RawSite): SiteRow {
	return {
		id: row.id,
		ownerId: row.owner_id,
		slug: row.slug,
		title: row.title,
		description: row.description ?? "",
		visibility: row.visibility === "public" ? "public" : "internal",
		themeColor: row.theme_color || SITE_DEFAULT_THEME,
		customCss: sanitizeSiteCss(row.custom_css ?? ""),
		publishedVersionId: row.published_version_id ?? null,
		createdAt: Number(row.created_at),
		updatedAt: Number(row.updated_at),
	};
}

export async function ensureSitesTables(db: Db): Promise<void> {
	await ensureOnce(db, "ep_sites_tables", async () => {
		const json = schemaDialect() === "mysql" ? "LONGTEXT" : "TEXT";
		// MySQL forbids DEFAULT on TEXT/LONGTEXT, so there the custom-code
		// columns are nullable and reads coalesce NULL to "".
		const textDefault = schemaDialect() === "mysql" ? "" : " NOT NULL DEFAULT ''";
		await db.prepare(
			`CREATE TABLE IF NOT EXISTS ep_sites (
				id VARCHAR(191) PRIMARY KEY,
				owner_id VARCHAR(191) NOT NULL,
				slug VARCHAR(191) NOT NULL UNIQUE,
				title TEXT NOT NULL,
				description TEXT NOT NULL DEFAULT '',
				visibility VARCHAR(191) NOT NULL DEFAULT 'internal',
				theme_color VARCHAR(191) NOT NULL DEFAULT '${SITE_DEFAULT_THEME}',
				custom_css ${json}${textDefault},
				published_version_id VARCHAR(191),
				created_at BIGINT NOT NULL,
				updated_at BIGINT NOT NULL
			)`,
		).run();
		await db.prepare(
			`CREATE TABLE IF NOT EXISTS ep_sites_pages (
				id VARCHAR(191) PRIMARY KEY,
				site_id VARCHAR(191) NOT NULL,
				path VARCHAR(191) NOT NULL DEFAULT '',
				title TEXT NOT NULL DEFAULT '',
				blocks_json ${json} NOT NULL,
				custom_html ${json}${textDefault},
				custom_css ${json}${textDefault}, 
				sort_order INTEGER NOT NULL DEFAULT 0,
				created_at BIGINT NOT NULL,
				updated_at BIGINT NOT NULL,
				UNIQUE (site_id, path)
			)`,
		).run();
		await db.prepare(
			`CREATE TABLE IF NOT EXISTS ep_sites_members (
				site_id VARCHAR(191) NOT NULL,
				user_id VARCHAR(191) NOT NULL,
				role VARCHAR(191) NOT NULL DEFAULT 'viewer',
				created_at BIGINT NOT NULL,
				PRIMARY KEY (site_id, user_id)
			)`,
		).run();
		await db.prepare(
			`CREATE TABLE IF NOT EXISTS ep_sites_versions (
				id VARCHAR(191) PRIMARY KEY,
				site_id VARCHAR(191) NOT NULL,
				version_no INTEGER NOT NULL,
				snapshot_json ${json} NOT NULL,
				published_by VARCHAR(191) NOT NULL,
				note TEXT NOT NULL DEFAULT '',
				created_at BIGINT NOT NULL,
				UNIQUE (site_id, version_no)
			)`,
		).run();
		await db.prepare(
			`CREATE TABLE IF NOT EXISTS ep_sites_domains (
				id VARCHAR(191) PRIMARY KEY,
				site_id VARCHAR(191) NOT NULL,
				domain VARCHAR(191) NOT NULL UNIQUE,
				txt_token VARCHAR(191) NOT NULL,
				verified_at BIGINT,
				created_by VARCHAR(191) NOT NULL,
				created_at BIGINT NOT NULL,
				updated_at BIGINT NOT NULL
			)`,
		).run();
		// Custom HTML/CSS columns on tables created before they existed
		// (migration 0141/0065 adds them too; whichever runs first wins,
		// the loser is swallowed). TEXT on SQLite/Postgres, LONGTEXT on
		// MySQL via ${json}.
		for (const ddl of [
			`ALTER TABLE ep_sites ADD COLUMN custom_css ${json}${textDefault}`,
			`ALTER TABLE ep_sites_pages ADD COLUMN custom_html ${json}${textDefault}`,
			`ALTER TABLE ep_sites_pages ADD COLUMN custom_css ${json}${textDefault}`,
		]) {
			await db.prepare(ddl).run().catch(() => undefined);
		}
		for (const ddl of [
			`CREATE INDEX ep_sites_owner_idx ON ep_sites (owner_id, updated_at)`,
			`CREATE INDEX ep_sites_pages_site_idx ON ep_sites_pages (site_id, sort_order)`,
			`CREATE INDEX ep_sites_members_user_idx ON ep_sites_members (user_id)`,
			`CREATE INDEX ep_sites_versions_site_idx ON ep_sites_versions (site_id, version_no)`,
			`CREATE INDEX ep_sites_domains_site_idx ON ep_sites_domains (site_id)`,
		]) {
			await db.prepare(ddl).run().catch(() => undefined);
		}
	});
}

export async function getSiteById(db: Db, id: string): Promise<SiteRow | null> {
	await ensureSitesTables(db);
	const row = await db.prepare(`SELECT ${SITE_COLUMNS} FROM ep_sites WHERE id = ? LIMIT 1`)
		.bind(id).first<RawSite>();
	return row ? toSite(row) : null;
}

export async function getSiteBySlug(db: Db, slug: string): Promise<SiteRow | null> {
	await ensureSitesTables(db);
	const row = await db.prepare(`SELECT ${SITE_COLUMNS} FROM ep_sites WHERE slug = ? LIMIT 1`)
		.bind(slug).first<RawSite>();
	return row ? toSite(row) : null;
}

export async function slugTaken(db: Db, slug: string, exceptSiteId?: string): Promise<boolean> {
	await ensureSitesTables(db);
	const row = await db.prepare(`SELECT id FROM ep_sites WHERE slug = ? LIMIT 1`)
		.bind(slug).first<{ id: string }>();
	return !!row && row.id !== exceptSiteId;
}

/** The caller's role on a site: owner, a granted member role, or null. */
export async function getSiteRole(db: Db, site: SiteRow, userId: string): Promise<SiteRole | null> {
	if (site.ownerId === userId) return "owner";
	await ensureSitesTables(db);
	const row = await db.prepare(`SELECT role FROM ep_sites_members WHERE site_id = ? AND user_id = ? LIMIT 1`)
		.bind(site.id, userId).first<{ role: string }>();
	return row?.role === "editor" ? "editor" : row?.role === "viewer" ? "viewer" : null;
}

export async function listSitesForUser(db: Db, userId: string): Promise<Array<SiteRow & { role: SiteRole }>> {
	await ensureSitesTables(db);
	const { results } = await db.prepare(
		`SELECT ${SITE_COLUMNS.split(", ").map((c) => `s.${c}`).join(", ")}, m.role AS member_role
		 FROM ep_sites s LEFT JOIN ep_sites_members m ON m.site_id = s.id AND m.user_id = ?
		 WHERE s.owner_id = ? OR m.user_id IS NOT NULL
		 ORDER BY s.updated_at DESC LIMIT 200`,
	).bind(userId, userId).all<RawSite & { member_role: string | null }>();
	return (results ?? []).map((row) => ({
		...toSite(row),
		role: row.owner_id === userId ? "owner" as const : row.member_role === "editor" ? "editor" as const : "viewer" as const,
	}));
}

export async function createSite(db: Db, input: { ownerId: string; slug: string; title: string }): Promise<SiteRow> {
	await ensureSitesTables(db);
	const id = newId("site");
	const now = Date.now();
	await db.prepare(
		`INSERT INTO ep_sites (id, owner_id, slug, title, description, visibility, theme_color, published_version_id, created_at, updated_at)
		 VALUES (?, ?, ?, ?, '', 'internal', ?, NULL, ?, ?)`,
	).bind(id, input.ownerId, input.slug, input.title, SITE_DEFAULT_THEME, now, now).run();
	await db.prepare(
		`INSERT INTO ep_sites_pages (id, site_id, path, title, blocks_json, sort_order, created_at, updated_at)
		 VALUES (?, ?, '', ?, ?, 0, ?, ?)`,
	).bind(
		newId("spg"), id, input.title,
		JSON.stringify(normalizeBlocks([
			{ id: "welcome-heading", type: "heading", level: 1, text: input.title },
			{ id: "welcome-text", type: "text", text: "" },
		])),
		now, now,
	).run();
	return (await getSiteById(db, id))!;
}

export async function listSitePages(db: Db, siteId: string): Promise<SitePageRow[]> {
	await ensureSitesTables(db);
	const { results } = await db.prepare(
		`SELECT id, site_id, path, title, blocks_json, custom_html, custom_css, sort_order, created_at, updated_at
		 FROM ep_sites_pages WHERE site_id = ? ORDER BY sort_order ASC, created_at ASC LIMIT 100`,
	).bind(siteId).all<{
		id: string; site_id: string; path: string; title: string; blocks_json: string;
		custom_html: string | null; custom_css: string | null;
		sort_order: number; created_at: number; updated_at: number;
	}>();
	return (results ?? []).map((row) => ({
		id: row.id,
		siteId: row.site_id,
		path: row.path,
		title: row.title,
		blocks: normalizeBlocks(safeJson(row.blocks_json)),
		html: sanitizeSiteHtml(row.custom_html ?? ""),
		css: sanitizeSiteCss(row.custom_css ?? ""),
		sortOrder: Number(row.sort_order),
		createdAt: Number(row.created_at),
		updatedAt: Number(row.updated_at),
	}));
}

function safeJson(raw: string): unknown {
	try {
		return JSON.parse(raw || "[]");
	} catch {
		return [];
	}
}

export async function listSiteMembers(db: Db, siteId: string): Promise<SiteMemberRow[]> {
	await ensureSitesTables(db);
	const { results } = await db.prepare(
		`SELECT m.user_id, m.role, u.email, u.name FROM ep_sites_members m
		 JOIN users u ON u.id = m.user_id WHERE m.site_id = ? ORDER BY u.email ASC`,
	).bind(siteId).all<{ user_id: string; role: string; email: string; name: string }>();
	return (results ?? []).map((row) => ({
		userId: row.user_id,
		email: row.email,
		name: row.name,
		role: row.role === "editor" ? "editor" as const : "viewer" as const,
	}));
}

export async function listSiteDomains(db: Db, siteId: string): Promise<SiteDomainRow[]> {
	await ensureSitesTables(db);
	const { results } = await db.prepare(
		`SELECT id, site_id, domain, txt_token, verified_at, created_at FROM ep_sites_domains
		 WHERE site_id = ? ORDER BY created_at ASC`,
	).bind(siteId).all<{
		id: string; site_id: string; domain: string; txt_token: string;
		verified_at: number | null; created_at: number;
	}>();
	return (results ?? []).map((row) => ({
		id: row.id,
		siteId: row.site_id,
		domain: row.domain,
		txtToken: row.txt_token,
		verifiedAt: row.verified_at === null || row.verified_at === undefined ? null : Number(row.verified_at),
		createdAt: Number(row.created_at),
	}));
}

export async function listSiteVersions(db: Db, siteId: string): Promise<SiteVersionRow[]> {
	await ensureSitesTables(db);
	const { results } = await db.prepare(
		`SELECT id, site_id, version_no, published_by, note, created_at FROM ep_sites_versions
		 WHERE site_id = ? ORDER BY version_no DESC LIMIT 100`,
	).bind(siteId).all<{
		id: string; site_id: string; version_no: number; published_by: string; note: string; created_at: number;
	}>();
	return (results ?? []).map((row) => ({
		id: row.id,
		siteId: row.site_id,
		versionNo: Number(row.version_no),
		publishedBy: row.published_by,
		note: row.note ?? "",
		createdAt: Number(row.created_at),
	}));
}

export async function getSiteVersionSnapshot(db: Db, siteId: string, versionId: string): Promise<SiteSnapshot | null> {
	await ensureSitesTables(db);
	const row = await db.prepare(
		`SELECT snapshot_json FROM ep_sites_versions WHERE id = ? AND site_id = ? LIMIT 1`,
	).bind(versionId, siteId).first<{ snapshot_json: string }>();
	return row ? parseSiteSnapshot(row.snapshot_json) : null;
}

/** The live snapshot of a site, or null when unpublished/unusable. */
export async function getPublishedSnapshot(db: Db, site: SiteRow): Promise<SiteSnapshot | null> {
	if (!site.publishedVersionId) return null;
	return getSiteVersionSnapshot(db, site.id, site.publishedVersionId);
}

/**
 * Builds the snapshot a publish stores: draft pages with publish-time data
 * folded in — upcoming calendar events (title/time/place only, never
 * description or attendees) and document file names. References are checked
 * against the site owner here as well as at save time, so a block pointing
 * at someone else's file/form is dropped from the snapshot.
 */
export async function buildSiteSnapshot(db: Db, site: SiteRow, now = Date.now()): Promise<SiteSnapshot> {
	const pages = await listSitePages(db, site.id);
	const driveIds = new Set<string>();
	const formIds = new Set<string>();
	let wantsCalendar = false;
	for (const page of pages) {
		for (const block of page.blocks) {
			if (block.type === "image" || block.type === "document") driveIds.add(block.driveItemId);
			if (block.type === "form") formIds.add(block.formId);
			if (block.type === "calendar") wantsCalendar = true;
		}
	}
	const ownedDrive = new Map<string, { name: string; contentType: string }>();
	for (const id of driveIds) {
		const row = await db.prepare(
			`SELECT name, content_type FROM drive_items
			 WHERE id = ? AND owner_id = ? AND kind = 'file' AND trashed_at IS NULL AND upload_id IS NULL LIMIT 1`,
		).bind(id, site.ownerId).first<{ name: string; content_type: string }>().catch(() => null);
		if (row) ownedDrive.set(id, { name: row.name, contentType: row.content_type });
	}
	const ownedForms = new Set<string>();
	for (const id of formIds) {
		const row = await db.prepare(`SELECT id FROM ep_forms WHERE id = ? AND owner_id = ? LIMIT 1`)
			.bind(id, site.ownerId).first<{ id: string }>().catch(() => null);
		if (row) ownedForms.add(id);
	}
	let events: SiteCalendarEvent[] = [];
	if (wantsCalendar) {
		// calendar_events timestamps are whole seconds in every dialect.
		const fromSec = Math.floor(now / 1000);
		const toSec = fromSec + 60 * 24 * 3600;
		const { results } = await db.prepare(
			`SELECT title, location, starts_at, ends_at FROM calendar_events
			 WHERE user_id = ? AND starts_at >= ? AND starts_at < ? AND recurrence_id IS NULL
			 ORDER BY starts_at ASC LIMIT 10`,
		).bind(site.ownerId, fromSec, toSec)
			.all<{ title: string; location: string; starts_at: number; ends_at: number }>()
			.catch(() => ({ results: [] as Array<{ title: string; location: string; starts_at: number; ends_at: number }> }));
		events = (results ?? []).map((row) => ({
			title: row.title,
			location: row.location ?? "",
			startsAt: Number(row.starts_at) * 1000,
			endsAt: Number(row.ends_at) * 1000,
		}));
	}
	return {
		title: site.title,
		description: site.description,
		themeColor: site.themeColor,
		visibility: site.visibility,
		customCss: sanitizeSiteCss(site.customCss),
		publishedAt: now,
		pages: pages.map((page) => ({
			path: page.path,
			title: page.title,
			html: sanitizeSiteHtml(page.html),
			css: sanitizeSiteCss(page.css),
			blocks: page.blocks.flatMap((block): SiteBlock[] => {
				if (block.type === "image" || block.type === "document") {
					const owned = ownedDrive.get(block.driveItemId);
					if (!owned) return [];
					if (block.type === "document" && !block.title) return [{ ...block, title: owned.name }];
					return [block];
				}
				if (block.type === "form") return ownedForms.has(block.formId) ? [block] : [];
				if (block.type === "calendar") return [{ ...block, events }];
				return [block];
			}),
		})),
	};
}

/** Publishes the current draft as a new immutable version and makes it live. */
export async function publishSite(db: Db, site: SiteRow, userId: string, note = ""): Promise<SiteVersionRow> {
	await ensureSitesTables(db);
	const snapshot = await buildSiteSnapshot(db, site);
	const versionId = newId("sver");
	const now = Date.now();
	// version_no via MAX+1; the UNIQUE(site_id, version_no) constraint makes
	// a concurrent double-publish fail instead of silently interleaving.
	const maxRow = await db.prepare(
		`SELECT MAX(version_no) AS max_no FROM ep_sites_versions WHERE site_id = ?`,
	).bind(site.id).first<{ max_no: number | null }>();
	const versionNo = Number(maxRow?.max_no ?? 0) + 1;
	await db.prepare(
		`INSERT INTO ep_sites_versions (id, site_id, version_no, snapshot_json, published_by, note, created_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?)`,
	).bind(versionId, site.id, versionNo, JSON.stringify(snapshot), userId, note.slice(0, 200), now).run();
	await db.prepare(`UPDATE ep_sites SET published_version_id = ?, updated_at = ? WHERE id = ?`)
		.bind(versionId, now, site.id).run();
	invalidateDomainCache();
	return { id: versionId, siteId: site.id, versionNo, publishedBy: userId, note: note.slice(0, 200), createdAt: now };
}

/**
 * Verified custom domain -> site slug, for the host-routing proxy. Cached
 * briefly per process; publish/unpublish/domain changes invalidate it.
 * Returns null for unknown or unverified domains (fail-closed).
 */
const DOMAIN_CACHE_MS = 30_000;
let domainCache: { at: number; map: Map<string, string> } | null = null;

export function invalidateDomainCache(): void {
	domainCache = null;
}

async function verifiedDomainMap(db: Db): Promise<Map<string, string>> {
	if (!domainCache || Date.now() - domainCache.at >= DOMAIN_CACHE_MS) {
		await ensureSitesTables(db);
		const { results } = await db.prepare(
			`SELECT d.domain, s.slug FROM ep_sites_domains d JOIN ep_sites s ON s.id = d.site_id
			 WHERE d.verified_at IS NOT NULL`,
		).all<{ domain: string; slug: string }>();
		domainCache = {
			at: Date.now(),
			map: new Map((results ?? []).map((row) => [row.domain, row.slug])),
		};
	}
	return domainCache.map;
}

export async function resolveSiteSlugForDomain(db: Db, domain: string): Promise<string | null> {
	return (await verifiedDomainMap(db)).get(domain) ?? null;
}

/** Verified site domains, for the public-form frame-ancestors allowlist. */
export async function listVerifiedSiteDomains(db: Db): Promise<string[]> {
	return [...(await verifiedDomainMap(db)).keys()];
}

/**
 * Save-time reference check: image/document blocks must point at the site
 * owner's own Drive files and form blocks at the owner's own forms, so a
 * collaborator cannot embed (and thereby publish) somebody else's content.
 * Returns an error message, or null when every reference is the owner's.
 * The publisher re-checks, because ownership/trash state can change later.
 */
export async function validateBlockReferences(
	db: Db,
	ownerId: string,
	blocks: SiteBlock[],
): Promise<string | null> {
	for (const block of blocks) {
		if (block.type === "image" || block.type === "document") {
			const row = await db.prepare(
				`SELECT content_type FROM drive_items
				 WHERE id = ? AND owner_id = ? AND kind = 'file' AND trashed_at IS NULL AND upload_id IS NULL LIMIT 1`,
			).bind(block.driveItemId, ownerId).first<{ content_type: string }>().catch(() => null);
			if (!row) return "Image/document blocks must reference a Drive file owned by the site owner";
			if (block.type === "image" && !isServableImageType(row.content_type)) {
				return "Image blocks must reference an image file (PNG, JPEG, GIF, WebP or AVIF)";
			}
		}
		if (block.type === "form") {
			const row = await db.prepare(`SELECT id FROM ep_forms WHERE id = ? AND owner_id = ? LIMIT 1`)
				.bind(block.formId, ownerId).first<{ id: string }>().catch(() => null);
			if (!row) return "Form blocks must reference a form owned by the site owner";
		}
	}
	return null;
}

/** Image types the public asset route will serve inline. SVG is excluded: it can carry script. */
export function isServableImageType(contentType: string | null | undefined): boolean {
	return ["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"].includes(
		(contentType ?? "").split(";")[0]!.trim().toLowerCase(),
	);
}
