interface RelayEnvironment {
	MAILFLARE_URL: string;
	INBOUND_WEBHOOK_SECRET: string;
}

interface RelayMessage {
	from: string;
	to: string;
	raw: ReadableStream<Uint8Array>;
	headers: Headers;
	forward(destination: string, headers?: Headers): Promise<void>;
	setReject(reason: string): void;
}

function hex(bytes: ArrayBuffer): string {
	return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function sign(secret: string, body: ArrayBuffer, from: string, to: string, headers: string, timestamp: string): Promise<string> {
	const key = await crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	const prefix = new TextEncoder().encode(`v2\n${timestamp}\n${from}\n${to}\n${headers}\n`);
	const signed = new Uint8Array(prefix.byteLength + body.byteLength);
	signed.set(prefix);
	signed.set(new Uint8Array(body), prefix.byteLength);
	return hex(await crypto.subtle.sign("HMAC", key, signed));
}

async function receive(message: RelayMessage, env: RelayEnvironment): Promise<void> {
	const baseUrl = env.MAILFLARE_URL?.trim().replace(/\/+$/, "");
	const secret = env.INBOUND_WEBHOOK_SECRET?.trim();
	if (!baseUrl || !secret) throw new Error("MAILFLARE_URL and INBOUND_WEBHOOK_SECRET must be configured");

	const body = await new Response(message.raw).arrayBuffer();
	const from = message.from;
	const to = message.to;
	// Header values arrive decoded and may hold non-ASCII; HTTP headers cannot. Escape to
	// pure ASCII JSON (JSON.parse on the server restores the exact values).
	const headerMap = JSON.stringify(Object.fromEntries(message.headers.entries())).replace(
		/[^ -~]/g,
		(char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
	);
	const timestamp = String(Math.floor(Date.now() / 1000));
	const signature = await sign(secret, body, from, to, headerMap, timestamp);
	const response = await fetch(`${baseUrl}/api/inbound`, {
		method: "POST",
		headers: {
			"content-type": "message/rfc822",
			"x-mailflare-from": from,
			"x-mailflare-to": to,
			"x-mailflare-headers": headerMap,
			"x-mailflare-timestamp": timestamp,
			"x-mailflare-signature": signature,
		},
		body,
	});
	if (response.status === 413) {
		// Oversized mail will never fit, however often it retries: bounce it instead of
		// leaving it in the sender's retry queue.
		message.setReject("Message too large");
		return;
	}
	if (!response.ok) throw new Error(`Mailflare returned HTTP ${response.status}`);

	const decision = await response.json() as {
		action?: string;
		reason?: string;
		forwardTo?: string | null;
		forwardToAll?: string[];
		forwardHeaders?: Record<string, string>;
	};
	if (decision.action === "reject") {
		message.setReject(decision.reason || "Message rejected by the mail server");
		return;
	}

	const destinations = Array.isArray(decision.forwardToAll)
		? decision.forwardToAll
		: decision.forwardTo ? [decision.forwardTo] : [];
	const headers = new Headers(decision.forwardHeaders ?? {});
	for (const destination of destinations) {
		try {
			await message.forward(destination, headers);
		} catch (error) {
			console.error(`Could not forward message to ${destination}:`, error);
		}
	}
}

const relay = {
	email: receive,
};

export default relay;
