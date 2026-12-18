import { getAgentEnabled, getAgentProviderConfig } from "@/lib/agent/provider";
import { publicFetch } from "@/lib/security/public-fetch";

export type ImageGenerationCapability = {
	available: boolean;
	provider: "cloudflare" | "openai" | "compatible" | "none";
	model: string;
	mode: "auto" | "custom" | "disabled";
};

let ensuredImageSettingsTable = false;

export async function ensureAgentImageSettingsTable(db: D1Database): Promise<void> {
	if (ensuredImageSettingsTable) return;
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS ep_agent_image_settings (
				id TEXT PRIMARY KEY,
				mode TEXT NOT NULL DEFAULT 'auto',
				model_id TEXT NOT NULL DEFAULT '',
				updated_at BIGINT NOT NULL DEFAULT 0
			)`,
		)
		.run();
	ensuredImageSettingsTable = true;
}

export async function getAgentImageSettings(db: D1Database): Promise<{ mode: "auto" | "custom" | "disabled"; modelId: string }> {
	await ensureAgentImageSettingsTable(db);
	const row = await db
		.prepare(`SELECT mode, model_id FROM ep_agent_image_settings WHERE id = 'default'`)
		.first<{ mode?: string; model_id?: string }>();
	const mode = row?.mode === "custom" || row?.mode === "disabled" ? row.mode : "auto";
	return { mode, modelId: String(row?.model_id ?? "").trim() };
}

export async function saveAgentImageSettings(
	db: D1Database,
	input: { mode: "auto" | "custom" | "disabled"; modelId: string },
): Promise<void> {
	await ensureAgentImageSettingsTable(db);
	await db
		.prepare(
			`INSERT INTO ep_agent_image_settings (id, mode, model_id, updated_at)
			 VALUES ('default', ?, ?, ?)
			 ON CONFLICT(id) DO UPDATE SET
			   mode = excluded.mode,
			   model_id = excluded.model_id,
			   updated_at = excluded.updated_at`,
		)
		.bind(input.mode, input.modelId.trim().slice(0, 160), Date.now())
		.run();
}

const IMAGE_MODEL_PATTERN = /(gpt-image|dall-e|imagen|flux|stable-diffusion|sdxl|recraft|ideogram|nano-banana|gemini-.*image)/i;

export async function resolveImageGenerationCapability(env: CloudflareEnv): Promise<ImageGenerationCapability> {
	const enabled = await getAgentEnabled(env).catch(() => false);
	if (!enabled) {
		return { available: false, provider: "none", model: "", mode: "disabled" };
	}
	const settings = await getAgentImageSettings(env.DB).catch(() => ({ mode: "auto" as const, modelId: "" }));
	if (settings.mode === "disabled") {
		return { available: false, provider: "none", model: "", mode: "disabled" };
	}

	const config = await getAgentProviderConfig(env);
	if (config.provider === "cloudflare" && env.AI) {
		const model =
			settings.mode === "custom" && settings.modelId
				? settings.modelId
				: "@cf/black-forest-labs/flux-1-schnell";
		return { available: true, provider: "cloudflare", model, mode: settings.mode };
	}

	if (config.provider === "compatible" && config.apiKey && config.baseUrl) {
		if (settings.mode === "custom" && settings.modelId) {
			return {
				available: true,
				provider: config.preset === "openai" ? "openai" : "compatible",
				model: settings.modelId,
				mode: "custom",
			};
		}
		if (config.preset === "openai") {
			return { available: true, provider: "openai", model: "gpt-image-1", mode: "auto" };
		}
		const matchingModel = config.models.find((m) => IMAGE_MODEL_PATTERN.test(m));
		if (matchingModel) {
			return { available: true, provider: "compatible", model: matchingModel, mode: "auto" };
		}
	}

	return { available: false, provider: "none", model: "", mode: settings.mode };
}

function decodeBase64Bytes(b64: string): Uint8Array {
	const clean = b64.replace(/^data:image\/[a-z+.-]+;base64,/i, "").trim();
	return new Uint8Array(Buffer.from(clean, "base64"));
}

export async function generateAiImageBytes(
	env: CloudflareEnv,
	prompt: string,
	size: "1024x1024" | "1536x1024" | "1024x1536" = "1024x1024",
): Promise<{ bytes: Uint8Array; mimeType: string; model: string }> {
	const cap = await resolveImageGenerationCapability(env);
	if (!cap.available) {
		throw new Error("Image generation is not configured for the active AI provider");
	}
	const cleanPrompt = prompt.trim().slice(0, 2000);
	if (!cleanPrompt) {
		throw new Error("Prompt is required");
	}

	if (cap.provider === "cloudflare" && env.AI) {
		const ai = env.AI as { run: (model: string, input: Record<string, unknown>) => Promise<unknown> };
		const result = await ai.run(cap.model, { prompt: cleanPrompt });
		if (result instanceof Uint8Array) {
			return { bytes: result, mimeType: "image/png", model: cap.model };
		}
		if (result && typeof result === "object" && "image" in result && typeof (result as { image?: unknown }).image === "string") {
			return {
				bytes: decodeBase64Bytes((result as { image: string }).image),
				mimeType: "image/jpeg",
				model: cap.model,
			};
		}
		if (result instanceof ReadableStream) {
			const buf = await new Response(result).arrayBuffer();
			return { bytes: new Uint8Array(buf), mimeType: "image/png", model: cap.model };
		}
		throw new Error("Unexpected Cloudflare AI image response");
	}

	const config = await getAgentProviderConfig(env);
	const endpoint = `${config.baseUrl.replace(/\/$/, "")}/images/generations`;
	const body: Record<string, unknown> = {
		model: cap.model,
		prompt: cleanPrompt,
		n: 1,
		size,
	};
	if (!cap.model.startsWith("gpt-image")) {
		body.response_format = "b64_json";
	}

	const res = await publicFetch(endpoint, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Authorization: `Bearer ${config.apiKey}`,
		},
		body: JSON.stringify(body),
		signal: AbortSignal.timeout(60_000),
	});
	if (!res.ok) {
		const errText = await res.text().catch(() => "");
		throw new Error(`Image generation failed (${res.status}): ${errText.slice(0, 200)}`);
	}
	const payload = (await res.json()) as {
		data?: Array<{ b64_json?: string; url?: string }>;
	};
	const item = payload.data?.[0];
	if (item?.b64_json) {
		return {
			bytes: decodeBase64Bytes(item.b64_json),
			mimeType: "image/png",
			model: cap.model,
		};
	}
	if (item?.url) {
		const imgRes = await publicFetch(item.url, { signal: AbortSignal.timeout(20_000) });
		if (!imgRes.ok) throw new Error("Failed to download generated image");
		const mimeType = (imgRes.headers.get("content-type") ?? "image/png").split(";", 1)[0].trim();
		return {
			bytes: new Uint8Array(await imgRes.arrayBuffer()),
			mimeType,
			model: cap.model,
		};
	}
	throw new Error("Image provider returned no image data");
}
