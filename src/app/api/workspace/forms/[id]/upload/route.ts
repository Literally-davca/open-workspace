import { NextResponse } from "next/server";
import { getClientIp } from "@/lib/auth/client-ip";
import { getEnv } from "@/lib/cloudflare";
import { encryptDriveBytes, getDriveEncryptionPolicy, shouldEncryptDriveForUser } from "@/lib/drive/encryption";
import { ensureSharedDrivesTables } from "@/lib/drive/shared-drives";
import { driveObjectKey, normalizeDriveName } from "@/lib/drive/utils";
import { newId } from "@/lib/ids";
import {
	encodeFileAnswer,
	ensureFormsTables,
	normalizeUploadConfig,
	uploadExtensionAllowed,
	type FormField,
} from "@/lib/workspace/forms";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";
import { effectiveSettingsForUser } from "@/lib/admin/org";

type Params = { params: Promise<{ id: string }> };

/**
 * Public file-upload answer: the file lands directly in the shared drive the
 * form owner configured for the question (root or a folder inside it), owned
 * by the form owner like other shared-drive content. The response carries a
 * claim reference the submission must present (ep_form_uploads), so files
 * cannot be attached to a response they were not uploaded for.
 *
 * Unauthenticated like form submission itself, so it shares the per-client
 * rate limiter and only works for a real file_upload question on a form that
 * is accepting responses. Executable/active extensions are always refused.
 */
export async function POST(request: Request, { params }: Params) {
	const env = getEnv();
	if (!(await isWorkspaceModuleEnabled(env.DB, "forms"))) {
		return NextResponse.json({ error: "Forms module is disabled" }, { status: 403 });
	}
	const { id } = await params;
	await ensureFormsTables(env.DB);
	const form = await env.DB
		.prepare(`SELECT id, owner_id, fields_json, accepting_responses FROM ep_forms WHERE id = ? AND trashed_at IS NULL`)
		.bind(id)
		.first<{ id: string; owner_id: string; fields_json: string; accepting_responses: number }>();
	if (!form) return NextResponse.json({ error: "Form not found" }, { status: 404 });
	if (!form.accepting_responses) {
		return NextResponse.json({ error: "This form is no longer accepting responses." }, { status: 403 });
	}
	if (env.LOGIN_RATE_LIMIT) {
		try {
			const allowed = await env.LOGIN_RATE_LIMIT.limit({
				key: `form-upload:${id}:${getClientIp(request) ?? "unknown"}`,
			});
			if (!allowed.success) {
				return NextResponse.json(
					{ error: "Too many uploads. Please try again later." },
					{ status: 429, headers: { "Retry-After": "60" } },
				);
			}
		} catch (error) {
			console.warn("Form upload rate limiter unavailable", error);
		}
	}

	let formData: FormData;
	try {
		formData = await request.formData();
	} catch {
		return NextResponse.json({ error: "Expected a multipart upload" }, { status: 400 });
	}
	const fieldId = String(formData.get("fieldId") ?? "");
	const file = formData.get("file");
	if (!(file instanceof File)) return NextResponse.json({ error: "No file provided" }, { status: 400 });

	const fields = JSON.parse(form.fields_json || "[]") as FormField[];
	const field = fields.find((f) => f.id === fieldId && f.type === "file_upload");
	const config = field ? normalizeUploadConfig(field.upload) : null;
	if (!field || !config) {
		return NextResponse.json({ error: "This question does not accept uploads" }, { status: 400 });
	}
	const name = normalizeDriveName(file.name);
	if (!name || !uploadExtensionAllowed(config, name)) {
		return NextResponse.json({ error: "This file type is not allowed for this question" }, { status: 400 });
	}
	if (file.size === 0) return NextResponse.json({ error: "The file is empty" }, { status: 400 });
	if (file.size > config.maxSizeMb * 1024 * 1024) {
		return NextResponse.json({ error: `Files may be at most ${config.maxSizeMb} MB` }, { status: 413 });
	}

	// Destination must be a real shared drive, and a configured folder must
	// live inside it (walk the parent chain to the drive root).
	await ensureSharedDrivesTables(env.DB);
	const drive = await env.DB
		.prepare(`SELECT id, quota_bytes FROM ep_shared_drives WHERE id = ? LIMIT 1`)
		.bind(config.sharedDriveId)
		.first<{ id: string; quota_bytes: number | null }>()
		.catch(() => null);
	if (!drive) return NextResponse.json({ error: "The destination shared drive no longer exists" }, { status: 400 });
	let parentId = config.sharedDriveId;
	if (config.folderId) {
		let cursor: string | null = config.folderId;
		let inside = false;
		for (let hops = 0; cursor && hops < 50; hops += 1) {
			if (cursor === config.sharedDriveId) {
				inside = true;
				break;
			}
			const row: { parent_id: string | null; kind: string } | null = await env.DB
				.prepare(`SELECT parent_id, kind FROM drive_items WHERE id = ? AND trashed_at IS NULL LIMIT 1`)
				.bind(cursor)
				.first<{ parent_id: string | null; kind: string }>()
				.catch(() => null);
			if (!row || (hops === 0 && row.kind !== "folder")) break;
			cursor = row.parent_id;
		}
		if (!inside) return NextResponse.json({ error: "The destination folder is not in the shared drive" }, { status: 400 });
		parentId = config.folderId;
	}

	// Quotas: the shared drive's own cap and the owner's OU/user cap both
	// apply. Usage is summed over items whose parent chain root is this
	// drive's root folder for the drive cap (direct + nested via a bounded
	// recursive walk is dialect-specific, so direct children plus this file
	// is the conservative approximation the quotas page also uses), and over
	// everything the owner owns for the owner cap.
	if (drive.quota_bytes !== null) {
		const used = await env.DB
			.prepare(`SELECT COALESCE(SUM(size), 0) AS total FROM drive_items WHERE parent_id = ? AND trashed_at IS NULL`)
			.bind(config.sharedDriveId)
			.first<{ total: number }>()
			.catch(() => null);
		if (Number(used?.total ?? 0) + file.size > Number(drive.quota_bytes)) {
			return NextResponse.json({ error: "The destination shared drive is full" }, { status: 413 });
		}
	}
	const ownerSettings = await effectiveSettingsForUser(env.DB, form.owner_id).catch(() => null);
	if (ownerSettings?.quotaBytes !== null && ownerSettings?.quotaBytes !== undefined) {
		const used = await env.DB
			.prepare(`SELECT COALESCE(SUM(size), 0) AS total FROM drive_items WHERE owner_id = ? AND trashed_at IS NULL`)
			.bind(form.owner_id)
			.first<{ total: number }>()
			.catch(() => null);
		if (Number(used?.total ?? 0) + file.size > ownerSettings.quotaBytes) {
			return NextResponse.json({ error: "The form owner's storage quota is full" }, { status: 413 });
		}
	}

	const itemId = newId("drv");
	const key = driveObjectKey(form.owner_id, itemId);
	const bytes = new Uint8Array(await file.arrayBuffer());
	const contentType = file.type || "application/octet-stream";
	const policy = await getDriveEncryptionPolicy(env.DB, { forWrite: true });
	const stored = shouldEncryptDriveForUser(policy, form.owner_id) ? encryptDriveBytes(bytes, env) : bytes;
	await env.BUCKET.put(key, stored, { httpMetadata: { contentType } });
	const nowSeconds = Math.floor(Date.now() / 1000);
	try {
		await env.DB
			.prepare(
				`INSERT INTO drive_items (id, owner_id, parent_id, kind, name, r2_key, size, content_type, revision, created_at, updated_at)
				 VALUES (?, ?, ?, 'file', ?, ?, ?, ?, 0, ?, ?)`,
			)
			.bind(itemId, form.owner_id, parentId, name, key, file.size, contentType, nowSeconds, nowSeconds)
			.run();
	} catch (error) {
		await env.BUCKET.delete(key).catch(() => undefined);
		throw error;
	}
	const uploadId = newId("fupl");
	await env.DB
		.prepare(
			`INSERT INTO ep_form_uploads (id, form_id, field_id, drive_item_id, file_name, size_bytes, claimed_response_id, created_at)
			 VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`,
		)
		.bind(uploadId, id, field.id, itemId, name, file.size, Date.now())
		.run();

	return NextResponse.json(
		{ file: { uploadId, driveItemId: itemId, name, size: file.size }, ref: encodeFileAnswer({ uploadId, driveItemId: itemId, name, size: file.size }) },
		{ status: 201 },
	);
}
