import { z } from "zod";
import { getEnv } from "@/lib/cloudflare";
import { requireSessionUser } from "@/lib/api/auth";
import { isPrimaryAdmin } from "@/lib/auth/admin";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { clamAvStatus } from "@/lib/scanning/service";
import { RescanInProgressError, rescanDriveBatch } from "@/lib/scanning/rescan";
import {
	deleteScanResult, getScanSettings, listScanResults, parseHashBlocklist,
	releaseScanResult, saveScanSettings, scanStats,
} from "@/lib/scanning/store";

const noStore = { "Cache-Control": "no-store" };

async function authorize(request: Request, mutation: boolean) {
	const env = getEnv();
	const auth = await requireSessionUser(env, request);
	if (auth.error) return { env, user: null, error: auth.error };
	if (!isPrimaryAdmin(auth.user)) return { env, user: null, error: Response.json({ error: "Forbidden" }, { status: 403 }) };
	if (mutation && !hasValidSessionMutationOrigin(request)) {
		return { env, user: null, error: Response.json({ error: "Invalid origin" }, { status: 403 }) };
	}
	return { env, user: auth.user, error: null };
}

async function statusPayload(env: CloudflareEnv) {
	const [settings, clamav, stats, results] = await Promise.all([
		getScanSettings(env),
		clamAvStatus(env),
		scanStats(env),
		listScanResults(env, 100),
	]);
	return { settings, clamav, stats, results };
}

export async function GET(request: Request) {
	const access = await authorize(request, false);
	if (access.error) return access.error;
	return Response.json(await statusPayload(access.env), { headers: noStore });
}

const settingsSchema = z.object({
	level: z.enum(["off", "mild", "medium", "thorough"]),
	action: z.enum(["quarantine", "block", "flag"]),
	malwareBazaar: z.boolean(),
	hashBlocklist: z.string().max(700_000),
});

export async function PUT(request: Request) {
	const access = await authorize(request, true);
	if (access.error) return access.error;
	const parsed = settingsSchema.safeParse(await request.json().catch(() => null));
	if (!parsed.success) return Response.json({ error: "Check the scanning settings you entered" }, { status: 400 });
	await saveScanSettings(access.env, {
		level: parsed.data.level,
		action: parsed.data.action,
		malwareBazaar: parsed.data.malwareBazaar,
		hashBlocklist: parseHashBlocklist(parsed.data.hashBlocklist),
	});
	return Response.json(await statusPayload(access.env), { headers: noStore });
}

const actionSchema = z.discriminatedUnion("action", [
	z.object({ action: z.literal("release"), id: z.string().min(1).max(64) }),
	z.object({ action: z.literal("delete-result"), id: z.string().min(1).max(64) }),
	z.object({ action: z.literal("rescan-drive"), offset: z.number().int().min(0).max(1_000_000).optional() }),
]);

export async function POST(request: Request) {
	const access = await authorize(request, true);
	if (access.error) return access.error;
	const parsed = actionSchema.safeParse(await request.json().catch(() => null));
	if (!parsed.success) return Response.json({ error: "Unknown scanning action" }, { status: 400 });
	if (parsed.data.action === "release") {
		const released = await releaseScanResult(access.env, parsed.data.id, access.user!.id);
		if (!released) return Response.json({ error: "Result is not quarantined" }, { status: 409 });
	} else if (parsed.data.action === "delete-result") {
		// Deleting must not lift quarantine; release (audited) is the only way out.
		const outcome = await deleteScanResult(access.env, parsed.data.id);
		if (outcome === "quarantined") {
			return Response.json({ error: "This result is quarantined and cannot be deleted. Release the quarantine first." }, { status: 409 });
		}
		if (outcome === "not-found") return Response.json({ error: "Result not found" }, { status: 404 });
	} else {
		try {
			const rescan = await rescanDriveBatch(access.env, parsed.data.offset ?? 0);
			return Response.json({ ...(await statusPayload(access.env)), rescan }, { headers: noStore });
		} catch (error) {
			if (error instanceof RescanInProgressError) return Response.json({ error: error.message }, { status: 409 });
			throw error;
		}
	}
	return Response.json(await statusPayload(access.env), { headers: noStore });
}
