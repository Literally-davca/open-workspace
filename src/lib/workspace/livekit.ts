import crypto from "node:crypto";

export type LiveKitConfig = {
	enabled: boolean;
	url: string;
	apiKey: string;
	apiSecret: string;
};

function readEnv(env: CloudflareEnv | undefined, key: string): string {
	const raw = (env as unknown as Record<string, unknown> | undefined)?.[key] ?? process.env[key];
	return typeof raw === "string" ? raw.trim() : "";
}

export function deriveLiveKitBrowserUrl(publicUrl: string, internalUrl: string, publicOrigin?: string): string {
	const cleanedPublic = publicUrl.trim().replace(/\/+$/, "");
	if (cleanedPublic && !cleanedPublic.includes("open-workspace-livekit")) {
		return cleanedPublic.replace(/^https:/i, "wss:").replace(/^http:/i, "ws:");
	}
	if (publicOrigin) {
		const normalizedOrigin = publicOrigin.trim().replace(/\/+$/, "");
		if (normalizedOrigin) {
			return `${normalizedOrigin.replace(/^https:/i, "wss:").replace(/^http:/i, "ws:")}/livekit`;
		}
	}
	const cleanedInternal = internalUrl.trim().replace(/\/+$/, "");
	return cleanedInternal.replace(/^https:/i, "wss:").replace(/^http:/i, "ws:");
}

export function getLiveKitConfig(env?: CloudflareEnv, publicOrigin?: string): LiveKitConfig {
	const publicUrl = readEnv(env, "LIVEKIT_URL").replace(/\/+$/, "");
	const internalUrl = readEnv(env, "LIVEKIT_INTERNAL_URL").replace(/\/+$/, "");
	const apiKey = readEnv(env, "LIVEKIT_API_KEY");
	const apiSecret = readEnv(env, "LIVEKIT_API_SECRET");
	const hasEndpoint = Boolean(publicUrl || internalUrl);
	const url = hasEndpoint ? deriveLiveKitBrowserUrl(publicUrl, internalUrl, publicOrigin) : "";
	return {
		enabled: Boolean(hasEndpoint && url && apiKey && apiSecret),
		url,
		apiKey,
		apiSecret,
	};
}

function b64url(input: Buffer | string): string {
	const buf = typeof input === "string" ? Buffer.from(input, "utf8") : input;
	return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function sanitizeRoomCode(raw: string): string {
	const clean = raw.trim().toLowerCase().replace(/[^a-z0-9-_]/g, "");
	if (!clean || clean.length < 3 || clean.length > 64) {
		throw new Error("Invalid meeting room code");
	}
	return clean;
}

/** Signs a standard LiveKit HS256 JWT access token without external dependencies. */
export function createLiveKitToken(
	config: Pick<LiveKitConfig, "apiKey" | "apiSecret">,
	input: { identity: string; name: string; room: string; ttlSeconds?: number },
): string {
	const now = Math.floor(Date.now() / 1000);
	const ttl = input.ttlSeconds ?? 4 * 3600;
	const header = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
	const payload = b64url(
		JSON.stringify({
			iss: config.apiKey,
			sub: input.identity,
			name: input.name,
			nbf: now - 5,
			exp: now + ttl,
			video: {
				roomJoin: true,
				room: input.room,
				canPublish: true,
				canSubscribe: true,
				canPublishData: true,
			},
		}),
	);
	const sig = b64url(crypto.createHmac("sha256", config.apiSecret).update(`${header}.${payload}`).digest());
	return `${header}.${payload}.${sig}`;
}
