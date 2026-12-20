/*
 * External storage service: admin policy, mount CRUD with encrypted
 * credentials, endpoint (SSRF) checks and file operations.
 *
 * Permission model:
 * - The feature is off until an admin enables it; user-created mounts need
 *   a second admin opt-in. Admins can always create mounts.
 * - A private mount is visible only to its creator. An admin may publish
 *   a mount to everyone (visibility=all): everyone can browse/download,
 *   and upload/delete too unless the mount is read-only. Only the creator
 *   (or an admin) can edit/delete the mount itself.
 * - Credentials are encrypted fail-closed (crypto.ts) and never returned
 *   by the API; empty credential fields on update keep the stored ones.
 */

import { isAdmin } from "@/lib/auth/admin";
import type { SessionUser } from "@/lib/auth/types";
import { externalClient, mountEndpointHost } from "./clients";
import {
	ExternalStorageError, IMPLEMENTED_MOUNT_KINDS, hostBlockReason, ipBlockReason,
	normalizeExternalPath, validateMountInput,
	type ExternalEntry, type ExternalMountConfig, type ExternalMountKind, type ExternalMountSecrets,
} from "./core";
import { decryptMountSecrets, encryptMountSecrets, externalStorageKeyProblem, hasExternalStorageKey } from "./crypto";
import {
	countExternalMounts, deleteExternalMount, getExternalMount, getExternalStorageSettings,
	insertExternalMount, listExternalMounts, saveExternalStorageSettings, updateExternalMount,
	type ExternalMountDto, type ExternalMountRow, type ExternalStorageSettings,
} from "./store";

export { getExternalStorageSettings, saveExternalStorageSettings, hasExternalStorageKey, externalStorageKeyProblem };
export type { ExternalMountDto, ExternalStorageSettings };

function parseConfig(row: ExternalMountRow): ExternalMountConfig {
	try {
		return JSON.parse(row.config_json) as ExternalMountConfig;
	} catch {
		return {};
	}
}

export function mountDto(row: ExternalMountRow, userId: string): ExternalMountDto {
	const kind = row.kind as ExternalMountKind;
	return {
		id: row.id,
		name: row.name,
		kind,
		visibility: row.visibility === "all" ? "all" : "private",
		readOnly: Boolean(row.read_only),
		enabled: Boolean(row.enabled),
		ownerId: row.owner_id,
		mine: row.owner_id === userId,
		implemented: IMPLEMENTED_MOUNT_KINDS.includes(kind),
		config: parseConfig(row),
		hasCredentials: Boolean(row.secret_encrypted),
		lastError: row.last_error,
		lastCheckedAt: row.last_checked_at ? Number(row.last_checked_at) : null,
		createdAt: Number(row.created_at),
		updatedAt: Number(row.updated_at),
	};
}

async function requireEnabled(env: CloudflareEnv): Promise<ExternalStorageSettings> {
	const settings = await getExternalStorageSettings(env.DB);
	if (!settings.enabled) throw new ExternalStorageError("External storage is turned off by the administrator", 403);
	return settings;
}

/** Mount the user may use, or a 404 that does not reveal other users' mounts. */
async function usableMount(env: CloudflareEnv, user: SessionUser, mountId: string): Promise<{ row: ExternalMountRow; settings: ExternalStorageSettings }> {
	const settings = await requireEnabled(env);
	if (!user.driveEnabled) throw new ExternalStorageError("Drive is disabled for this account", 403);
	const row = await getExternalMount(env.DB, mountId);
	if (!row || (row.owner_id !== user.id && row.visibility !== "all")) {
		throw new ExternalStorageError("External storage not found", 404);
	}
	if (!row.enabled) throw new ExternalStorageError("This external storage is disabled", 403);
	return { row, settings };
}

function manageable(row: ExternalMountRow, user: SessionUser): boolean {
	return row.owner_id === user.id || isAdmin(user);
}

/**
 * Endpoint policy: hostname rules plus, when DNS is available (Node
 * runtime), a resolution check so a public name cannot point at a
 * metadata/private address. On Workers there is no node:dns; the hostname
 * rules still apply and redirects are never followed (clients.ts).
 * Residual risk: DNS rebinding between this check and fetch on Node.
 */
export async function assertEndpointAllowed(kind: ExternalMountKind, config: ExternalMountConfig, settings: ExternalStorageSettings): Promise<void> {
	const host = mountEndpointHost(kind, config);
	if (!host) throw new ExternalStorageError("Invalid external storage endpoint");
	const reason = hostBlockReason(host, settings.allowPrivateEndpoints);
	if (reason) throw new ExternalStorageError(`Endpoint blocked: ${reason}`, 403);
	if (/^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(":")) return;
	try {
		const dns = await import("node:dns/promises");
		const addresses = await dns.lookup(host, { all: true, verbatim: true });
		for (const address of addresses) {
			const blocked = ipBlockReason(address.address, settings.allowPrivateEndpoints);
			if (blocked) throw new ExternalStorageError(`Endpoint blocked: ${host} resolves to ${address.address} (${blocked})`, 403);
		}
	} catch (error) {
		if (error instanceof ExternalStorageError) throw error;
		// No DNS module (Workers) or resolution failure: fetch will surface
		// a real connection error; hostname rules above already ran.
	}
}

function secretsOf(env: CloudflareEnv, row: ExternalMountRow): ExternalMountSecrets {
	if (!row.secret_encrypted) return {};
	return JSON.parse(decryptMountSecrets(row.secret_encrypted, row.id, env)) as ExternalMountSecrets;
}

function hasAnySecret(secrets: ExternalMountSecrets): boolean {
	return Boolean(secrets.accessKeyId || secrets.secretAccessKey || secrets.sessionToken || secrets.password || secrets.privateKey);
}

export async function listMountsForUser(env: CloudflareEnv, user: SessionUser) {
	const settings = await getExternalStorageSettings(env.DB);
	const mounts = settings.enabled
		? (await listExternalMounts(env.DB, user.id)).map((row) => mountDto(row, user.id))
		: [];
	return {
		settings: { enabled: settings.enabled, allowUserMounts: settings.allowUserMounts, maxUploadBytes: settings.maxUploadBytes },
		canCreate: settings.enabled && (isAdmin(user) || settings.allowUserMounts),
		isAdmin: isAdmin(user),
		encryptionReady: hasExternalStorageKey(env),
		mounts,
	};
}

export async function createMount(env: CloudflareEnv, user: SessionUser, rawInput: unknown): Promise<ExternalMountDto> {
	const settings = await requireEnabled(env);
	if (!user.driveEnabled) throw new ExternalStorageError("Drive is disabled for this account", 403);
	if (!isAdmin(user) && !settings.allowUserMounts) {
		throw new ExternalStorageError("Only administrators can add external storage right now", 403);
	}
	const input = validateMountInput(rawInput);
	if (input.visibility === "all" && !isAdmin(user)) {
		throw new ExternalStorageError("Only an administrator can publish external storage to everyone", 403);
	}
	if ((await countExternalMounts(env.DB, user.id)) >= settings.maxMountsPerUser && !isAdmin(user)) {
		throw new ExternalStorageError(`You can connect at most ${settings.maxMountsPerUser} external storages`, 403);
	}
	await assertEndpointAllowed(input.kind, input.config, settings);
	if (hasAnySecret(input.secrets)) {
		const problem = externalStorageKeyProblem(env);
		if (problem) throw new ExternalStorageError(problem, 503);
	}
	// Insert first so the mount id exists as GCM additional data, then store
	// the ciphertext. A failure in between leaves a credential-less mount
	// the user can edit, never a plaintext secret.
	const row = await insertExternalMount(env.DB, {
		owner_id: user.id, created_by: user.id, name: input.name, kind: input.kind,
		visibility: input.visibility, read_only: input.readOnly ? 1 : 0, enabled: input.enabled ? 1 : 0,
		config_json: JSON.stringify(input.config), secret_encrypted: null,
	});
	if (hasAnySecret(input.secrets)) {
		const encrypted = encryptMountSecrets(JSON.stringify(input.secrets), row.id, env);
		await updateExternalMount(env.DB, row.id, { secret_encrypted: encrypted });
		row.secret_encrypted = encrypted;
	}
	return mountDto(row, user.id);
}

export async function updateMount(env: CloudflareEnv, user: SessionUser, mountId: string, rawInput: unknown): Promise<ExternalMountDto> {
	const settings = await requireEnabled(env);
	const row = await getExternalMount(env.DB, mountId);
	if (!row || !manageable(row, user)) throw new ExternalStorageError("External storage not found", 404);
	const input = validateMountInput(rawInput);
	if (input.visibility === "all" && !isAdmin(user)) {
		throw new ExternalStorageError("Only an administrator can publish external storage to everyone", 403);
	}
	await assertEndpointAllowed(input.kind, input.config, settings);
	// Empty credential fields keep the stored secret (the UI never sees it).
	const merged: ExternalMountSecrets = { ...secretsOf(env, row) };
	for (const [key, value] of Object.entries(input.secrets)) {
		if (value) (merged as Record<string, string>)[key] = value;
	}
	let secretEncrypted = row.secret_encrypted;
	if (hasAnySecret(merged)) {
		const problem = externalStorageKeyProblem(env);
		if (problem) throw new ExternalStorageError(problem, 503);
		secretEncrypted = encryptMountSecrets(JSON.stringify(merged), row.id, env);
	}
	await updateExternalMount(env.DB, row.id, {
		name: input.name, kind: input.kind, visibility: input.visibility,
		read_only: input.readOnly ? 1 : 0, enabled: input.enabled ? 1 : 0,
		config_json: JSON.stringify(input.config), secret_encrypted: secretEncrypted,
	});
	const updated = await getExternalMount(env.DB, row.id);
	return mountDto(updated ?? row, user.id);
}

export async function removeMount(env: CloudflareEnv, user: SessionUser, mountId: string): Promise<void> {
	await requireEnabled(env);
	const row = await getExternalMount(env.DB, mountId);
	if (!row || !manageable(row, user)) throw new ExternalStorageError("External storage not found", 404);
	await deleteExternalMount(env.DB, row.id);
}

async function clientFor(env: CloudflareEnv, user: SessionUser, mountId: string, write = false) {
	const { row, settings } = await usableMount(env, user, mountId);
	if (write && row.read_only) throw new ExternalStorageError("This external storage is read-only", 403);
	const config = parseConfig(row);
	await assertEndpointAllowed(row.kind as ExternalMountKind, config, settings);
	return { row, settings, client: externalClient(row.kind as ExternalMountKind, config, secretsOf(env, row)) };
}

export async function testMount(env: CloudflareEnv, user: SessionUser, mountId: string): Promise<{ ok: true; entries: number }> {
	const { row, client } = await clientFor(env, user, mountId);
	try {
		const { entries } = await client.list("");
		await updateExternalMount(env.DB, row.id, { last_error: null, last_checked_at: Date.now() }).catch(() => undefined);
		return { ok: true, entries: entries.length };
	} catch (error) {
		const message = error instanceof Error ? error.message : "Connection failed";
		await updateExternalMount(env.DB, row.id, { last_error: message.slice(0, 500), last_checked_at: Date.now() }).catch(() => undefined);
		throw error;
	}
}

export async function listMountFiles(env: CloudflareEnv, user: SessionUser, mountId: string, path: string): Promise<{ mount: ExternalMountDto; path: string; entries: ExternalEntry[]; truncated: boolean }> {
	const { row, client } = await clientFor(env, user, mountId);
	const cleanPath = normalizeExternalPath(path);
	const { entries, truncated } = await client.list(cleanPath);
	return { mount: mountDto(row, user.id), path: cleanPath, entries, truncated };
}

export async function downloadMountFile(env: CloudflareEnv, user: SessionUser, mountId: string, path: string) {
	const { client } = await clientFor(env, user, mountId);
	const cleanPath = normalizeExternalPath(path);
	if (!cleanPath) throw new ExternalStorageError("Choose a file to download");
	const file = await client.download(cleanPath);
	return { ...file, name: cleanPath.split("/").pop() ?? "download" };
}

export async function uploadMountFile(env: CloudflareEnv, user: SessionUser, mountId: string, path: string, bytes: Uint8Array, contentType: string): Promise<{ path: string; size: number }> {
	const { settings, client } = await clientFor(env, user, mountId, true);
	const cleanPath = normalizeExternalPath(path);
	if (!cleanPath) throw new ExternalStorageError("Choose a file name");
	if (bytes.byteLength > settings.maxUploadBytes) {
		throw new ExternalStorageError(`File is larger than the ${Math.round(settings.maxUploadBytes / 1024 / 1024)} MB external-upload limit`, 413);
	}
	await client.upload(cleanPath, bytes, contentType);
	return { path: cleanPath, size: bytes.byteLength };
}

export async function mkdirMount(env: CloudflareEnv, user: SessionUser, mountId: string, path: string): Promise<{ path: string }> {
	const { client } = await clientFor(env, user, mountId, true);
	const cleanPath = normalizeExternalPath(path);
	if (!cleanPath) throw new ExternalStorageError("Give the folder a name");
	await client.mkdir(cleanPath);
	return { path: cleanPath };
}

export async function removeMountFile(env: CloudflareEnv, user: SessionUser, mountId: string, path: string, kind: "file" | "folder"): Promise<void> {
	const { client } = await clientFor(env, user, mountId, true);
	const cleanPath = normalizeExternalPath(path);
	if (!cleanPath) throw new ExternalStorageError("Refusing to delete the storage root", 400);
	await client.remove(cleanPath, kind);
}
