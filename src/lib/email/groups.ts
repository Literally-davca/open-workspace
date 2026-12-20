import crypto from "node:crypto";

type GroupDb = Pick<D1Database, "prepare">;

export type MailGroupMember = {
	id: string;
	groupId: string;
	targetAddress: string;
	canSendAs: boolean;
	createdAt: number;
};

export type MailGroupReplyToMode = "group" | "sender";

export type MailGroup = {
	id: string;
	domainId: string;
	localPart: string;
	displayName: string | null;
	allowExternalSenders: boolean;
	enabled: boolean;
	/** User allowed to manage members (internal only) without being an admin. */
	managerUserId: string | null;
	/** Where replies to group mail go. Default: back to the group. */
	replyToMode: MailGroupReplyToMode;
	createdAt: number;
	members: MailGroupMember[];
};

export type MailGroupResolution =
	| { matched: false }
	| { matched: true; rejected: true; reason: string; groupId: string }
	| { matched: true; rejected: false; group: MailGroup; targetAddresses: string[]; groupAddress: string; replyTo: string };

export async function ensureMailGroupsTables(db: GroupDb): Promise<void> {
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS ep_mail_groups (
				id TEXT PRIMARY KEY,
				domain_id TEXT NOT NULL,
				local_part TEXT NOT NULL,
				display_name TEXT,
				allow_external_senders INTEGER NOT NULL DEFAULT 1,
				enabled INTEGER NOT NULL DEFAULT 1,
				created_at BIGINT NOT NULL,
				UNIQUE(domain_id, local_part)
			)`,
		)
		.run();
	// Wave-1 columns on pre-existing tables (lazy ensure, same pattern as OIDC settings).
	for (const ddl of [
		`ALTER TABLE ep_mail_groups ADD COLUMN manager_user_id TEXT`,
		`ALTER TABLE ep_mail_groups ADD COLUMN reply_to_mode TEXT NOT NULL DEFAULT 'group'`,
	]) {
		try {
			await db.prepare(ddl).run();
		} catch {
			// Column already exists.
		}
	}
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS ep_mail_group_members (
				id TEXT PRIMARY KEY,
				group_id TEXT NOT NULL,
				target_address TEXT NOT NULL,
				can_send_as INTEGER NOT NULL DEFAULT 0,
				created_at BIGINT NOT NULL,
				UNIQUE(group_id, target_address)
			)`,
		)
		.run();
}

function normalizeLocal(localPart: string): string {
	return localPart.trim().toLowerCase();
}

function normalizeEmail(address: string): string {
	return address.trim().toLowerCase();
}

export async function createMailGroup(
	db: GroupDb,
	input: {
		domainId: string;
		localPart: string;
		displayName?: string | null;
		allowExternalSenders?: boolean;
		managerUserId?: string | null;
		replyToMode?: MailGroupReplyToMode;
	},
): Promise<MailGroup> {
	await ensureMailGroupsTables(db);
	const id = `grp_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
	const localPart = normalizeLocal(input.localPart);
	const now = Date.now();
	const allowExternal = input.allowExternalSenders !== false;

	await db
		.prepare(
			`INSERT INTO ep_mail_groups (id, domain_id, local_part, display_name, allow_external_senders, enabled, manager_user_id, reply_to_mode, created_at)
			 VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)`,
		)
		.bind(id, input.domainId, localPart, input.displayName?.trim() || null, allowExternal ? 1 : 0, input.managerUserId ?? null, input.replyToMode === "sender" ? "sender" : "group", now)
		.run();

	return {
		id,
		domainId: input.domainId,
		localPart,
		displayName: input.displayName?.trim() || null,
		allowExternalSenders: allowExternal,
		enabled: true,
		managerUserId: input.managerUserId ?? null,
		replyToMode: input.replyToMode === "sender" ? "sender" : "group",
		createdAt: now,
		members: [],
	};
}

export async function addMailGroupMember(
	db: GroupDb,
	input: { groupId: string; targetAddress: string; canSendAs?: boolean },
): Promise<MailGroupMember> {
	await ensureMailGroupsTables(db);
	const id = `gmb_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
	const targetAddress = normalizeEmail(input.targetAddress);
	const now = Date.now();
	const canSendAs = Boolean(input.canSendAs);

	await db
		.prepare(
			`INSERT INTO ep_mail_group_members (id, group_id, target_address, can_send_as, created_at)
			 VALUES (?, ?, ?, ?, ?)`,
		)
		.bind(id, input.groupId, targetAddress, canSendAs ? 1 : 0, now)
		.run();

	return { id, groupId: input.groupId, targetAddress, canSendAs, createdAt: now };
}

export async function removeMailGroupMember(db: GroupDb, groupId: string, targetAddress: string): Promise<void> {
	await ensureMailGroupsTables(db);
	await db
		.prepare(`DELETE FROM ep_mail_group_members WHERE group_id = ? AND target_address = ?`)
		.bind(groupId, normalizeEmail(targetAddress))
		.run();
}

export async function deleteMailGroup(db: GroupDb, groupId: string): Promise<void> {
	await ensureMailGroupsTables(db);
	await db.prepare(`DELETE FROM ep_mail_group_members WHERE group_id = ?`).bind(groupId).run();
	await db.prepare(`DELETE FROM ep_mail_groups WHERE id = ?`).bind(groupId).run();
}

export async function listMailGroups(db: GroupDb, domainId?: string): Promise<MailGroup[]> {
	await ensureMailGroupsTables(db);
	const groupQuery = domainId
		? db
				.prepare(`SELECT id, domain_id, local_part, display_name, allow_external_senders, enabled, manager_user_id, reply_to_mode, created_at FROM ep_mail_groups WHERE domain_id = ? ORDER BY local_part ASC`)
				.bind(domainId)
		: db.prepare(`SELECT id, domain_id, local_part, display_name, allow_external_senders, enabled, manager_user_id, reply_to_mode, created_at FROM ep_mail_groups ORDER BY local_part ASC`);

	const { results: groupRows } = await groupQuery.all<{
		id: string;
		domain_id: string;
		local_part: string;
		display_name: string | null;
		allow_external_senders: number;
		enabled: number;
		manager_user_id: string | null;
		reply_to_mode: string | null;
		created_at: number;
	}>();

	const { results: memberRows } = await db
		.prepare(`SELECT id, group_id, target_address, can_send_as, created_at FROM ep_mail_group_members ORDER BY target_address ASC`)
		.all<{
			id: string;
			group_id: string;
			target_address: string;
			can_send_as: number;
			created_at: number;
		}>();

	const membersByGroup = new Map<string, MailGroupMember[]>();
	for (const row of memberRows ?? []) {
		const list = membersByGroup.get(row.group_id) ?? [];
		list.push({
			id: row.id,
			groupId: row.group_id,
			targetAddress: row.target_address,
			canSendAs: Boolean(row.can_send_as),
			createdAt: Number(row.created_at),
		});
		membersByGroup.set(row.group_id, list);
	}

	return (groupRows ?? []).map((row) => ({
		id: row.id,
		domainId: row.domain_id,
		localPart: row.local_part,
		displayName: row.display_name,
		allowExternalSenders: Boolean(row.allow_external_senders),
		enabled: Boolean(row.enabled),
		managerUserId: row.manager_user_id ?? null,
		replyToMode: row.reply_to_mode === "sender" ? "sender" : "group",
		createdAt: Number(row.created_at),
		members: membersByGroup.get(row.id) ?? [],
	}));
}

/**
 * Resolves a 1-to-N distribution group for an inbound recipient `(domainId, localPart)`.
 * Enforces `allow_external_senders` and deduplicates target addresses while preventing self-loops.
 */
export async function resolveMailGroup(
	db: GroupDb,
	domainId: string,
	domainHostname: string,
	localPart: string,
	senderEmail?: string | null,
): Promise<MailGroupResolution> {
	await ensureMailGroupsTables(db);
	const normalizedLocal = normalizeLocal(localPart);
	const row = await db
		.prepare(
			`SELECT id, domain_id, local_part, display_name, allow_external_senders, enabled, manager_user_id, reply_to_mode, created_at
			 FROM ep_mail_groups
			 WHERE domain_id = ? AND local_part = ?
			 LIMIT 1`,
		)
		.bind(domainId, normalizedLocal)
		.first<{
			id: string;
			domain_id: string;
			local_part: string;
			display_name: string | null;
			allow_external_senders: number;
			enabled: number;
			manager_user_id: string | null;
			reply_to_mode: string | null;
			created_at: number;
		}>();

	if (!row || !row.enabled) return { matched: false };

	const { results: memberRows } = await db
		.prepare(`SELECT id, group_id, target_address, can_send_as, created_at FROM ep_mail_group_members WHERE group_id = ? ORDER BY target_address ASC`)
		.bind(row.id)
		.all<{
			id: string;
			group_id: string;
			target_address: string;
			can_send_as: number;
			created_at: number;
		}>();

	const members: MailGroupMember[] = (memberRows ?? []).map((m) => ({
		id: m.id,
		groupId: m.group_id,
		targetAddress: m.target_address,
		canSendAs: Boolean(m.can_send_as),
		createdAt: Number(m.created_at),
	}));

	const group: MailGroup = {
		id: row.id,
		domainId: row.domain_id,
		localPart: row.local_part,
		displayName: row.display_name,
		allowExternalSenders: Boolean(row.allow_external_senders),
		enabled: Boolean(row.enabled),
		managerUserId: row.manager_user_id ?? null,
		replyToMode: row.reply_to_mode === "sender" ? "sender" : "group",
		createdAt: Number(row.created_at),
		members,
	};

	const normalizedSender = senderEmail ? normalizeEmail(senderEmail) : "";
	if (!group.allowExternalSenders) {
		const isMember = members.some((m) => m.targetAddress === normalizedSender);
		if (!isMember) {
			return {
				matched: true,
				rejected: true,
				reason: "Only group members are allowed to send to this distribution group",
				groupId: group.id,
			};
		}
	}

	const selfAddress = `${normalizedLocal}@${domainHostname.trim().toLowerCase()}`;
	const uniqueTargets = await expandGroupTargets(db, members.map((m) => m.targetAddress), new Set([selfAddress]));

	return {
		matched: true,
		rejected: false,
		group,
		targetAddresses: uniqueTargets,
		groupAddress: selfAddress,
		replyTo: groupReplyTo(group.replyToMode, selfAddress, normalizedSender),
	};
}

/** Reply-To for group mail: the group by default, the original sender when configured. */
export function groupReplyTo(mode: MailGroupReplyToMode, groupAddress: string, senderEmail?: string | null): string {
	return mode === "sender" && senderEmail ? normalizeEmail(senderEmail) : normalizeEmail(groupAddress);
}

/** A member is external when its domain is not the group's domain. Only admins may add those. */
export function isExternalGroupMember(targetAddress: string, domainHostname: string): boolean {
	const address = normalizeEmail(targetAddress);
	const at = address.lastIndexOf("@");
	if (at < 0) return true;
	return address.slice(at + 1) !== domainHostname.trim().toLowerCase();
}

/** Admins manage every group; a group's manager manages its (internal) members. */
export function canManageMailGroup(
	user: { id: string; isAdmin: boolean },
	group: Pick<MailGroup, "managerUserId">,
): boolean {
	return user.isAdmin || (!!group.managerUserId && group.managerUserId === user.id);
}

/**
 * Flattens nested groups (a member address that is itself a group on a known
 * domain) with a visited set, so group loops terminate instead of bouncing.
 * Depth is capped; anything deeper is dropped rather than delivered twice.
 */
export async function expandGroupTargets(
	db: GroupDb,
	targets: string[],
	visited: Set<string> = new Set(),
	depth = 0,
): Promise<string[]> {
	const result: string[] = [];
	for (const raw of targets) {
		const address = normalizeEmail(raw);
		if (!address || visited.has(address)) continue;
		visited.add(address);
		if (depth < 3) {
			const nested = await lookupGroupMembersByAddress(db, address).catch(() => null);
			if (nested) {
				result.push(...(await expandGroupTargets(db, nested, visited, depth + 1)));
				continue;
			}
		}
		result.push(address);
	}
	return Array.from(new Set(result));
}

async function lookupGroupMembersByAddress(db: GroupDb, address: string): Promise<string[] | null> {
	const at = address.lastIndexOf("@");
	if (at < 0) return null;
	const localPart = address.slice(0, at);
	const hostname = address.slice(at + 1);
	const domain = await db
		.prepare(`SELECT id FROM domains WHERE lower(hostname) = ? LIMIT 1`)
		.bind(hostname)
		.first<{ id: string }>()
		.catch(() => null);
	if (!domain) return null;
	const group = await db
		.prepare(`SELECT id FROM ep_mail_groups WHERE domain_id = ? AND local_part = ? AND enabled = 1 LIMIT 1`)
		.bind(domain.id, localPart)
		.first<{ id: string }>();
	if (!group) return null;
	const { results } = await db
		.prepare(`SELECT target_address FROM ep_mail_group_members WHERE group_id = ?`)
		.bind(group.id)
		.all<{ target_address: string }>();
	return (results ?? []).map((row) => row.target_address);
}

export async function getMailGroupById(db: GroupDb, groupId: string): Promise<MailGroup | null> {
	const groups = await listMailGroups(db);
	return groups.find((group) => group.id === groupId) ?? null;
}

export async function updateMailGroup(
	db: GroupDb,
	groupId: string,
	input: {
		displayName?: string | null;
		allowExternalSenders?: boolean;
		enabled?: boolean;
		managerUserId?: string | null;
		replyToMode?: MailGroupReplyToMode;
	},
): Promise<MailGroup | null> {
	await ensureMailGroupsTables(db);
	const current = await getMailGroupById(db, groupId);
	if (!current) return null;
	await db
		.prepare(
			`UPDATE ep_mail_groups SET display_name = ?, allow_external_senders = ?, enabled = ?, manager_user_id = ?, reply_to_mode = ? WHERE id = ?`,
		)
		.bind(
			input.displayName === undefined ? current.displayName : input.displayName?.trim() || null,
			(input.allowExternalSenders ?? current.allowExternalSenders) ? 1 : 0,
			(input.enabled ?? current.enabled) ? 1 : 0,
			input.managerUserId === undefined ? current.managerUserId : input.managerUserId,
			input.replyToMode ?? current.replyToMode,
			groupId,
		)
		.run();
	return getMailGroupById(db, groupId);
}

/**
 * The group `userEmail` may send as `fromAddress`, or null. This is the
 * enforcement point for the member `can_send_as` flag: membership alone is
 * not enough, and a member without the flag gets null (send is refused).
 */
export async function findSendAsGroup(
	db: GroupDb,
	userEmail: string,
	fromAddress: string,
): Promise<{ groupId: string; groupAddress: string; displayName: string | null; replyToMode: MailGroupReplyToMode } | null> {
	await ensureMailGroupsTables(db);
	const from = normalizeEmail(fromAddress);
	const at = from.lastIndexOf("@");
	if (at < 0) return null;
	const domain = await db
		.prepare(`SELECT id FROM domains WHERE lower(hostname) = ? LIMIT 1`)
		.bind(from.slice(at + 1))
		.first<{ id: string }>()
		.catch(() => null);
	if (!domain) return null;
	const row = await db
		.prepare(
			`SELECT g.id AS id, g.display_name AS display_name, g.reply_to_mode AS reply_to_mode
			 FROM ep_mail_groups g
			 JOIN ep_mail_group_members m ON m.group_id = g.id
			 WHERE g.domain_id = ? AND g.local_part = ? AND g.enabled = 1
			   AND m.target_address = ? AND m.can_send_as = 1
			 LIMIT 1`,
		)
		.bind(domain.id, from.slice(0, at), normalizeEmail(userEmail))
		.first<{ id: string; display_name: string | null; reply_to_mode: string | null }>();
	if (!row) return null;
	return {
		groupId: row.id,
		groupAddress: from,
		displayName: row.display_name,
		replyToMode: row.reply_to_mode === "sender" ? "sender" : "group",
	};
}

/** Group addresses the user may send as (member with can_send_as), for the composer From picker. */
export async function listSendAsGroupAddresses(db: GroupDb, userEmail: string): Promise<string[]> {
	await ensureMailGroupsTables(db);
	const { results } = await db
		.prepare(
			`SELECT g.local_part AS local_part, d.hostname AS hostname
			 FROM ep_mail_groups g
			 JOIN ep_mail_group_members m ON m.group_id = g.id
			 JOIN domains d ON d.id = g.domain_id
			 WHERE g.enabled = 1 AND m.target_address = ? AND m.can_send_as = 1
			 ORDER BY g.local_part ASC`,
		)
		.bind(normalizeEmail(userEmail))
		.all<{ local_part: string; hostname: string }>()
		.catch(() => ({ results: [] as { local_part: string; hostname: string }[] }));
	return (results ?? []).map((row) => `${row.local_part}@${row.hostname.toLowerCase()}`);
}
