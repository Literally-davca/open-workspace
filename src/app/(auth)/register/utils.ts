import { readResponseJson } from "@/lib/http/response";
import { clearClientSessionToken } from "@/lib/auth/client";
import type {
	DomainSetupResult,
	MailSetupMode,
	MailVerifyResult,
	MxCheckResult,
	RegisterResult,
	SetupPreparationResult,
	SetupStatus,
} from "./types";

function setupHeaders(setupToken?: string, json = false): Record<string, string> {
	const headers: Record<string, string> = {};
	if (json) headers["Content-Type"] = "application/json";
	if (setupToken?.trim()) headers["x-ep-setup-token"] = setupToken.trim();
	return headers;
}

export async function prepareSetup(setupToken?: string): Promise<{ ok: boolean; status: number; data: SetupPreparationResult }> {
	const res = await fetch("/api/setup/prepare", {
		method: "POST",
		headers: setupHeaders(setupToken),
	});
	return {
		ok: res.ok,
		status: res.status,
		data: (await readResponseJson(res)) as SetupPreparationResult,
	};
}

export async function getSetupStatus(): Promise<SetupStatus> {
	const res = await fetch("/api/setup/status");
	const data = (await readResponseJson(res)) as SetupStatus;
	if (!res.ok || typeof data.hasAdminAccount !== "boolean") throw new Error(data.error ?? "Could not load setup status");
	return data;
}

export async function verifySetupMail(
	payload:
		| {
				mode: "external_smtp";
				host: string;
				port: number;
				secure?: boolean;
				username?: string;
				password?: string;
				rejectUnauthorized?: boolean;
				fromDomain?: string;
				testRecipient?: string;
				checkInbound?: boolean;
		  }
		| {
				mode: "integrated";
				mailHostname?: string;
				inboundPort?: number;
				requireTls?: boolean;
		  }
		| {
				mode: "api_provider";
				provider: "resend" | "ses" | "cloudflare";
				apiKey?: string;
				awsRegion?: string;
				awsSecretKey?: string;
		  },
	setupToken?: string,
): Promise<{ ok: boolean; data: MailVerifyResult }> {
	const res = await fetch("/api/setup/mail/verify", {
		method: "POST",
		headers: setupHeaders(setupToken, true),
		body: JSON.stringify(payload),
	});
	const data = (await readResponseJson(res)) as MailVerifyResult;
	return { ok: res.ok && !!data.ok, data };
}

export async function submitPrimaryDomain(
	hostname: string,
	skipDns = false,
	setupToken?: string,
): Promise<{ ok: boolean; data: DomainSetupResult }> {
	const res = await fetch("/api/setup/domain", {
		method: "POST",
		headers: setupHeaders(setupToken, true),
		body: JSON.stringify(skipDns ? { hostname, skipDns: true } : { hostname }),
	});

	return {
		ok: res.ok,
		data: (await readResponseJson(res)) as DomainSetupResult,
	};
}

export async function checkExistingMx(hostname: string): Promise<{ ok: boolean; data: MxCheckResult }> {
	const res = await fetch("/api/setup/domain/mx", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ hostname }),
	});

	return {
		ok: res.ok,
		data: (await readResponseJson(res)) as MxCheckResult,
	};
}

export async function submitRegistration(
	form: FormData,
	payload: {
		firstRun: boolean;
		domain: string;
		enableSending?: boolean;
		replaceMxRecords?: boolean;
		skipDns?: boolean;
		setupToken?: string;
	},
): Promise<{ ok: boolean; data: RegisterResult }> {
	const res = await fetch("/api/auth/register", {
		method: "POST",
		headers: setupHeaders(payload.setupToken, true),
		body: JSON.stringify(
			payload.firstRun
				? {
						name: String(form.get("name") ?? ""),
						domain: payload.domain,
						enableSending: payload.enableSending,
						replaceMxRecords: payload.replaceMxRecords,
						skipDns: payload.skipDns,
						username: form.get("username"),
						password: form.get("usePasskey") === "on" ? undefined : form.get("password"),
						usePasskey: form.get("usePasskey") === "on",
						resetEmail: form.get("resetEmail"),
						turnstileToken: form.get("turnstileToken"),
					}
				: {
						username: form.get("username"),
						password: form.get("usePasskey") === "on" ? undefined : form.get("password"),
						usePasskey: form.get("usePasskey") === "on",
						resetEmail: form.get("resetEmail"),
						turnstileToken: form.get("turnstileToken"),
					},
		),
	});

	const data = (await readResponseJson(res)) as RegisterResult;
	if (res.ok) clearClientSessionToken();
	return { ok: res.ok, data };
}

export type { MailSetupMode };
