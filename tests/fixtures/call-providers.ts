// Stands in for src/plugins/generated-video.ts in tests: a deterministic
// Jitsi-shaped stub (the real plugin-calls-jitsi package no longer exists)
// and one provider that can be made to fail.
import type { VideoProvider } from "@mailflare/plugin-sdk/video";

export const control = { fail: false, created: 0, cancelled: [] as string[] };

function roomSuffix(requestId: string): string {
	// Deterministic 20-char [a-z0-9] suffix: same request id, same room.
	let hash = 2166136261;
	let out = "";
	for (let i = 0; out.length < 20; i += 1) {
		for (const ch of `${requestId}:${i}`) {
			hash ^= ch.charCodeAt(0);
			hash = Math.imul(hash, 16777619);
		}
		out += (hash >>> 0).toString(36);
	}
	return out.slice(0, 20).padStart(20, "0");
}

const jitsi: VideoProvider = {
	provider: "jitsi",
	name: "Jitsi",
	env: [],
	ensureRoom: async (_host, request) => {
		const suffix = roomSuffix(request.requestId);
		return { providerRoomId: `mailflare-${suffix}`, joinUrl: `https://meet.jit.si/mailflare-${suffix}` };
	},
};

const flaky: VideoProvider = {
	provider: "flaky",
	name: "Flaky",
	env: [],
	ensureRoom: async (_host, request) => {
		if (control.fail) throw new Error("The provider is down");
		control.created += 1;
		return { providerRoomId: `room-${request.requestId}`, joinUrl: `https://video.test/${request.requestId}` };
	},
	cancelRoom: async (_host, room) => {
		control.cancelled.push(room.providerRoomId);
	},
};

export const videoProviders: VideoProvider[] = [jitsi, flaky];
(globalThis as { __videoControl?: typeof control }).__videoControl = control;
