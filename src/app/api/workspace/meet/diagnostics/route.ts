import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth/cookies";
import { getPublicOrigin } from "@/lib/auth/oidc";
import { getEnv } from "@/lib/cloudflare";
import { getLiveKitConfig, getLiveKitInternalUrl } from "@/lib/workspace/livekit";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";

export const REQUIRED_LIVEKIT_PORTS = [
	{ port: "7881/TCP", purpose: "WebRTC media fallback (TCP)" },
	{ port: "7882/UDP", purpose: "WebRTC primary media (UDP)" },
	{ port: "3478/UDP", purpose: "Built-in TURN relay (UDP)" },
	{ port: "5349/TCP", purpose: "Built-in TURN relay (TLS)" },
] as const;

export async function GET(request: Request) {
	const env = getEnv();
	try {
		await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}

	const moduleEnabled = await isWorkspaceModuleEnabled(env.DB, "meet");
	const publicOrigin = getPublicOrigin(env, request);
	const cfg = getLiveKitConfig(env, publicOrigin);
	const internalUrl = getLiveKitInternalUrl(env);

	let internalReachable = false;
	let internalStatus: number | null = null;
	let internalError: string | null = null;
	let latencyMs: number | null = null;

	if (internalUrl) {
		const started = Date.now();
		try {
			const res = await fetch(internalUrl, {
				method: "GET",
				signal: AbortSignal.timeout(3500),
			});
			latencyMs = Date.now() - started;
			internalStatus = res.status;
			// LiveKit responds 200 OK ("OK") on "/" or 404 on unknown paths — any HTTP response proves the SFU is up.
			internalReachable = res.status >= 200 && res.status < 500;
		} catch (err) {
			latencyMs = Date.now() - started;
			internalError = err instanceof Error ? err.message : String(err);
		}
	}

	const ok = moduleEnabled && cfg.enabled && internalReachable;
	const hints: string[] = [];
	if (!moduleEnabled) hints.push("Modul OpenMeet je vypnutý v Admin → Moduly.");
	if (!cfg.enabled) hints.push("Chybí LIVEKIT_INTERNAL_URL / LIVEKIT_URL nebo LIVEKIT_API_KEY / LIVEKIT_API_SECRET.");
	if (cfg.enabled && !internalReachable) {
		hints.push(`LiveKit server (${internalUrl}) neodpovídá: ${internalError ?? "connection failed"}. Zkontrolujte, že kontejner open-workspace-livekit běží.`);
	}
	if (ok) {
		hints.push("Signaling funguje. Pokud se nemohou připojit ostatní uživatelé (chyba 'could not establish pc connection'), ověřte na VPS/firewallu otevřené porty 7881/TCP, 7882/UDP, 3478/UDP a 5349/TCP nebo zapněte 'Vynutit TCP/TURN relay'.");
	}

	return NextResponse.json(
		{
			ok,
			moduleEnabled,
			configured: cfg.enabled,
			browserUrl: cfg.url || null,
			internalUrl: internalUrl || null,
			internalReachable,
			internalStatus,
			internalError,
			latencyMs,
			requiredPorts: REQUIRED_LIVEKIT_PORTS,
			hints,
		},
		{ headers: { "Cache-Control": "no-store" } },
	);
}
