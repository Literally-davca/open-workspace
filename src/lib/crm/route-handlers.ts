/* Shared CRUD handlers for the OpenCRM session API and API-key API. */

import { NextResponse } from "next/server";
import type { CrmEntity } from "./core";
import { checkMutationOrigin, crmErrorResponse, NO_STORE, readJsonBody, requireCrmAdmin } from "./http";
import { requireCrmApiKey } from "./api-auth";
import {
	createEntity,
	deleteEntity,
	getEntity,
	listEntities,
	updateEntity,
	type CrmActor,
	type ListOptions,
} from "./service";

export function listOptionsFromUrl(request: Request): ListOptions {
	const params = new URL(request.url).searchParams;
	const get = (key: string) => params.get(key) ?? undefined;
	const limit = Number(params.get("limit"));
	const offset = Number(params.get("offset"));
	return {
		q: get("q"),
		tag: get("tag"),
		companyId: get("companyId"),
		contactId: get("contactId"),
		stage: get("stage"),
		status: get("status"),
		priority: get("priority"),
		assigneeId: get("assigneeId"),
		ownerId: get("ownerId"),
		limit: Number.isFinite(limit) && limit > 0 ? limit : undefined,
		offset: Number.isFinite(offset) && offset > 0 ? offset : undefined,
	};
}

type Gate = { env: CloudflareEnv; actor: CrmActor | null; error: NextResponse | null };

async function collection(
	entity: CrmEntity,
	request: Request,
	gate: (write: boolean) => Promise<Gate>,
) {
	if (request.method === "POST") {
		const { env, actor, error } = await gate(true);
		if (error) return error;
		try {
			const item = await createEntity(env.DB, actor as CrmActor, entity, await readJsonBody(request));
			return NextResponse.json({ item }, { status: 201, ...NO_STORE });
		} catch (e) {
			return crmErrorResponse(e);
		}
	}
	const { env, actor, error } = await gate(false);
	if (error) return error;
	try {
		const { items, total } = await listEntities(env.DB, actor as CrmActor, entity, listOptionsFromUrl(request));
		return NextResponse.json({ items, total }, NO_STORE);
	} catch (e) {
		return crmErrorResponse(e);
	}
}

async function item(
	entity: CrmEntity,
	request: Request,
	id: string,
	gate: (write: boolean) => Promise<Gate>,
) {
	const write = request.method !== "GET";
	const { env, actor, error } = await gate(write);
	if (error) return error;
	try {
		if (request.method === "GET") {
			return NextResponse.json({ item: await getEntity(env.DB, actor as CrmActor, entity, id) }, NO_STORE);
		}
		if (request.method === "DELETE") {
			await deleteEntity(env.DB, actor as CrmActor, entity, id);
			return NextResponse.json({ ok: true }, NO_STORE);
		}
		const updated = await updateEntity(env.DB, actor as CrmActor, entity, id, await readJsonBody(request));
		return NextResponse.json({ item: updated }, NO_STORE);
	} catch (e) {
		return crmErrorResponse(e);
	}
}

/** Session API collection (GET list / POST create), admin + origin checked. */
export function sessionCollection(entity: CrmEntity) {
	return {
		GET: (request: Request) => collection(entity, request, () => requireCrmAdmin(request)),
		POST: (request: Request) => {
			const origin = checkMutationOrigin(request);
			return origin ?? collection(entity, request, (write) => requireCrmAdmin(request, write ? "write" : "read"));
		},
	};
}

/** Session API item (GET / PATCH / DELETE). */
export function sessionItem(entity: CrmEntity) {
	const handle = async (request: Request, context: { params: Promise<{ id: string }> }) => {
		if (request.method !== "GET") {
			const origin = checkMutationOrigin(request);
			if (origin) return origin;
		}
		return item(entity, request, (await context.params).id, (write) => requireCrmAdmin(request, write ? "write" : "read"));
	};
	return { GET: handle, PATCH: handle, DELETE: handle };
}

/** API-key API collection; `entity` comes from the URL segment. */
export function keyCollection(entity: CrmEntity, request: Request) {
	return collection(entity, request, (write) => requireCrmApiKey(request, write));
}

/** API-key API item. */
export function keyItem(entity: CrmEntity, request: Request, id: string) {
	return item(entity, request, id, (write) => requireCrmApiKey(request, write));
}
