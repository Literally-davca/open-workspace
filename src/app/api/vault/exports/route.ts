import { NextResponse } from "next/server";
import { readJsonBody } from "@/lib/http/request";
import { normalizeSearchCriteria } from "@/lib/vault/core";
import { NO_STORE, checkMutationOrigin, requireVaultAdmin } from "@/lib/vault/http";
import { VaultError, createVaultExport } from "@/lib/vault/service";
import { listExports } from "@/lib/vault/store";

export async function GET(request: Request) {
	const auth = await requireVaultAdmin(request);
	if (auth.error) return auth.error;
	const exportsList = await listExports(auth.env.DB);
	return NextResponse.json(
		{
			exports: exportsList.map((row) => ({
				id: row.id,
				createdBy: row.created_by,
				createdAt: Number(row.created_at),
				itemCount: Number(row.item_count),
				manifestHash: row.manifest_hash,
				downloadCount: Number(row.download_count),
			})),
		},
		NO_STORE,
	);
}

/**
 * Creates an export (JSON manifest + item content, hash-chained) from
 * search criteria or explicit vault item ids. Audited in the service.
 */
export async function POST(request: Request) {
	const auth = await requireVaultAdmin(request);
	if (auth.error) return auth.error;
	const originError = checkMutationOrigin(request);
	if (originError) return originError;
	let body: Record<string, unknown>;
	try {
		body = await readJsonBody<Record<string, unknown>>(request, 64 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
	}
	const itemIds = Array.isArray(body.itemIds)
		? body.itemIds.filter((id): id is string => typeof id === "string")
		: undefined;
	const criteriaRaw = (body.criteria ?? {}) as Record<string, unknown>;
	const criteria = normalizeSearchCriteria({
		query: typeof criteriaRaw.query === "string" ? criteriaRaw.query : null,
		source: typeof criteriaRaw.source === "string" ? criteriaRaw.source : null,
		ownerId: typeof criteriaRaw.ownerId === "string" ? criteriaRaw.ownerId : null,
		from: criteriaRaw.from != null ? String(criteriaRaw.from) : null,
		to: criteriaRaw.to != null ? String(criteriaRaw.to) : null,
		limit: criteriaRaw.limit != null ? String(criteriaRaw.limit) : null,
	});
	try {
		const created = await createVaultExport(auth.env, auth.user!.id, {
			itemIds: itemIds?.length ? itemIds : undefined,
			criteria: itemIds?.length ? undefined : criteria,
		});
		return NextResponse.json(created, { status: 201, ...NO_STORE });
	} catch (error) {
		if (error instanceof VaultError) {
			return NextResponse.json({ error: error.message }, { status: error.status });
		}
		throw error;
	}
}
