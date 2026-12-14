import { NextResponse } from "next/server";
import { z } from "zod";
import { hasAdminAccount } from "@/lib/auth/setup";
import { getEnv } from "@/lib/cloudflare";
import { readJsonBody } from "@/lib/http/request";
import { verifySetupToken } from "@/lib/setup/bootstrap-token";
import { verifySetupMailServer } from "@/lib/setup/mail-verify";

const externalSmtpSchema = z.object({
	mode: z.literal("external_smtp"),
	host: z.string().trim().min(1).max(255),
	port: z.coerce.number().int().min(1).max(65535),
	secure: z.boolean().optional(),
	username: z.string().trim().max(255).optional(),
	password: z.string().max(500).optional(),
	rejectUnauthorized: z.boolean().optional(),
	fromDomain: z.string().trim().max(255).optional(),
	testRecipient: z.string().trim().email().optional().or(z.literal("")),
	checkInbound: z.boolean().optional(),
});

const integratedSchema = z.object({
	mode: z.literal("integrated"),
	mailHostname: z.string().trim().max(255).optional(),
	inboundPort: z.coerce.number().int().min(0).max(65535).optional(),
	requireTls: z.boolean().optional(),
});

const apiProviderSchema = z.object({
	mode: z.literal("api_provider"),
	provider: z.enum(["resend", "ses", "cloudflare"]),
	apiKey: z.string().trim().max(500).optional(),
	accountId: z.string().trim().max(255).optional(),
	awsRegion: z.string().trim().max(64).optional(),
	awsSecretKey: z.string().trim().max(500).optional(),
});

const verifyMailSchema = z.discriminatedUnion("mode", [
	externalSmtpSchema,
	integratedSchema,
	apiProviderSchema,
]);

export async function POST(request: Request) {
	const env = getEnv();
	if (await hasAdminAccount(env)) {
		return NextResponse.json({ error: "Initial setup is already complete" }, { status: 403 });
	}

	const tokenCheck = verifySetupToken(env, request);
	if (!tokenCheck.ok) {
		return NextResponse.json({ error: tokenCheck.error }, { status: 401 });
	}

	let rawBody: unknown;
	try {
		rawBody = await readJsonBody(request, 16 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}

	const parsed = verifyMailSchema.safeParse(rawBody);
	if (!parsed.success) {
		return NextResponse.json({ error: "Invalid mail server configuration", details: parsed.error.flatten() }, { status: 400 });
	}

	const payload = parsed.data.mode === "external_smtp" && parsed.data.testRecipient === ""
		? { ...parsed.data, testRecipient: undefined }
		: parsed.data;

	const result = await verifySetupMailServer(env, payload);
	return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
}
