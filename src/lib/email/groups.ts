import crypto from "node:crypto";

type GroupDb = Pick<D1Database, "prepare">;

export type MailGroupMember = {
	id: string;
	groupId: string;
	targetAddress: string;
	canSendAs: boolean;
	createdAt: number;
};

export type MailGroup = {
	id: string;
	domainId: string;
	localPart: string;
	displayName: string | null;
	allowExternalSenders: boolean;
	enabled: boolean;
	createdAt: number;
	members: MailGroupMember[];
};

export type MailGroupResolution =
	| { matched: false }
	| { matched: true; rejected: true; reason: string; groupId: string }
	| { matched: true; rejected: false; group: MailGroup; targetAddresses: string[] };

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
	},
): Promise<MailGroup> {
	await ensureMailGroupsTables(db);
	const id = `grp_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
	const localPart = normalizeLocal(input.localPart);
	const now = Date.now();
	const allowExternal = input.allowExternalSenders !== false;

	await db
		.prepare(
			`INSERT INTO ep_mail_groups (id, domain_id, local_part, display_name, allow_external_senders, enabled, created_at)
			 VALUES (?, ?, ?, ?, ?, 1, ?)`,
		)
		.bind(id, input.domainId, localPart, input.displayName?.trim() || null, allowExternal ? 1 : 0, now)
		.run();

	return {
		id,
		domainId: input.domainId,
		localPart,
		displayName: input.displayName?.trim() || null,
		allowExternalSenders: allowExternal,
		enabled: true,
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
				.prepare(`SELECT id, domain_id, local_part, display_name, allow_external_senders, enabled, created_at FROM ep_mail_groups WHERE domain_id = ? ORDER BY local_part ASC`)
				.bind(domainId)
		: db.prepare(`SELECT id, domain_id, local_part, display_name, allow_external_senders, enabled, created_at FROM ep_mail_groups ORDER BY local_part ASC`);

	const { results: groupRows } = await groupQuery.all<{
		id: string;
		domain_id: string;
		local_part: string;
		display_name: string | null;
		allow_external_senders: number;
		enabled: number;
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
			`SELECT id, domain_id, local_part, display_name, allow_external_senders, enabled, created_at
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
	const uniqueTargets = Array.from(
		new Set(members.map((m) => m.targetAddress).filter((addr) => addr && addr !== selfAddress)),
	);

	return {
		matched: true,
		rejected: false,
		group,
		targetAddresses: uniqueTargets,
	};
}
