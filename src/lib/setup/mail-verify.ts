import { accessSync, constants } from "node:fs";
import net from "node:net";
import nodemailer from "nodemailer";

export type MailSetupMode = "external_smtp" | "integrated" | "api_provider";

export type MailVerifyCheck = {
	id: string;
	label: string;
	ok: boolean;
	severity: "required" | "warning";
	detail: string;
};

export type MailVerifyResult = {
	ok: boolean;
	mode: MailSetupMode;
	checks: MailVerifyCheck[];
};

export type ExternalSmtpVerifyInput = {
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
};

export type IntegratedMailVerifyInput = {
	mode: "integrated";
	mailHostname?: string;
	inboundPort?: number;
	requireTls?: boolean;
};

export type ApiProviderVerifyInput = {
	mode: "api_provider";
	provider: "resend" | "ses" | "cloudflare";
	apiKey?: string;
	accountId?: string;
	awsRegion?: string;
	awsSecretKey?: string;
};

export type MailVerifyInput = ExternalSmtpVerifyInput | IntegratedMailVerifyInput | ApiProviderVerifyInput;

function probeLocalSmtpBanner(port: number, timeoutMs = 4000): Promise<{ ok: boolean; detail: string }> {
	return new Promise((resolve) => {
		const socket = net.createConnection({ host: "127.0.0.1", port });
		let settled = false;
		let buffer = "";

		const finish = (ok: boolean, detail: string) => {
			if (settled) return;
			settled = true;
			socket.destroy();
			resolve({ ok, detail });
		};

		socket.setTimeout(timeoutMs);
		socket.on("timeout", () => finish(false, `Timed out waiting for SMTP 220 banner on 127.0.0.1:${port}`));
		socket.on("error", (err) => finish(false, `Could not connect to local SMTP listener on port ${port}: ${err.message}`));
		socket.on("data", (chunk) => {
			buffer += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
			if (buffer.includes("\n")) {
				const firstLine = buffer.split(/\r?\n/)[0] ?? "";
				if (firstLine.startsWith("220")) {
					socket.write("QUIT\r\n");
					finish(true, `Inbound SMTP listener responded: ${firstLine}`);
				} else {
					finish(false, `Unexpected SMTP banner on port ${port}: ${firstLine}`);
				}
			}
		});
	});
}

function envString(env: CloudflareEnv, key: string): string {
	const raw = (env as unknown as Record<string, unknown>)[key] ?? process.env[key];
	return typeof raw === "string" ? raw.trim() : "";
}

function summarizeResult(mode: MailSetupMode, checks: MailVerifyCheck[]): MailVerifyResult {
	const ok = checks.filter((c) => c.severity === "required").every((c) => c.ok);
	return { ok, mode, checks };
}

export async function verifySetupMailServer(env: CloudflareEnv, input: MailVerifyInput): Promise<MailVerifyResult> {
	const checks: MailVerifyCheck[] = [];

	if (input.mode === "external_smtp") {
		const secure = input.secure ?? input.port === 465;
		const transporter = nodemailer.createTransport({
			host: input.host,
			port: input.port,
			secure,
			auth: input.username ? { user: input.username, pass: input.password ?? "" } : undefined,
			tls: { rejectUnauthorized: input.rejectUnauthorized ?? true },
			connectionTimeout: 8000,
			greetingTimeout: 8000,
			socketTimeout: 10000,
		});

		let smtpOk = false;
		try {
			await transporter.verify();
			smtpOk = true;
			checks.push({
				id: "smtp_auth",
				label: "SMTP connection, TLS & AUTH",
				ok: true,
				severity: "required",
				detail: `Connected and authenticated to ${input.host}:${input.port} (${secure ? "implicit TLS" : "STARTTLS"}).`,
			});
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			checks.push({
				id: "smtp_auth",
				label: "SMTP connection, TLS & AUTH",
				ok: false,
				severity: "required",
				detail: `SMTP verification failed for ${input.host}:${input.port}: ${message}`,
			});
		}

		if (input.testRecipient) {
			if (!smtpOk) {
				checks.push({
					id: "sender_delivery",
					label: "Test email delivery",
					ok: false,
					severity: "required",
					detail: "Skipped because SMTP connection/AUTH failed.",
				});
			} else {
				const fromAddress = input.username?.includes("@")
					? input.username
					: `setup-check@${input.fromDomain || "localhost"}`;
				try {
					const info = await transporter.sendMail({
						from: fromAddress,
						to: input.testRecipient,
						subject: "EP Workspace — Mail server verification",
						text: "Your outbound SMTP server passed first-run setup verification.",
					});
					checks.push({
						id: "sender_delivery",
						label: "Test email delivery",
						ok: true,
						severity: "required",
						detail: `Test message accepted by MTA (Message-ID: ${info.messageId}).`,
					});
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					checks.push({
						id: "sender_delivery",
						label: "Test email delivery",
						ok: false,
						severity: "required",
						detail: `MTA rejected test message from ${fromAddress}: ${message}`,
					});
				}
			}
		}

		transporter.close();

		const inboundPort = Number(process.env.SMTP_INBOUND_PORT ?? 25);
		if (input.checkInbound !== false && inboundPort > 0) {
			const inbound = await probeLocalSmtpBanner(inboundPort);
			checks.push({
				id: "inbound_listener",
				label: `Internal inbound SMTP listener (port ${inboundPort})`,
				ok: inbound.ok,
				severity: "required",
				detail: inbound.detail,
			});
		}

		return summarizeResult("external_smtp", checks);
	}

	if (input.mode === "integrated") {
		const inboundPort = input.inboundPort ?? Number(process.env.SMTP_INBOUND_PORT ?? 25);
		const inbound = inboundPort > 0
			? await probeLocalSmtpBanner(inboundPort)
			: { ok: false, detail: "SMTP_INBOUND_PORT is disabled (0). Set it to 25 (or 2525) to receive mail." };
		checks.push({
			id: "inbound_listener",
			label: `Integrated SMTP listener (port ${inboundPort})`,
			ok: inbound.ok,
			severity: "required",
			detail: inbound.detail,
		});

		const hostname = (input.mailHostname || process.env.MAIL_HOSTNAME || "").trim();
		const validHost = /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(hostname);
		checks.push({
			id: "mail_hostname",
			label: "MAIL_HOSTNAME configured",
			ok: validHost,
			severity: "required",
			detail: validHost
				? `Using mail hostname ${hostname}.`
				: "Set a valid FQDN in MAIL_HOSTNAME (e.g. mail.emptypockets.eu).",
		});

		const certPath = process.env.SMTP_TLS_CERT?.trim();
		const keyPath = process.env.SMTP_TLS_KEY?.trim();
		let tlsOk = false;
		let tlsDetail = "SMTP_TLS_CERT / SMTP_TLS_KEY not configured (STARTTLS disabled on inbound listener).";
		if (certPath && keyPath) {
			try {
				accessSync(certPath, constants.R_OK);
				accessSync(keyPath, constants.R_OK);
				tlsOk = true;
				tlsDetail = `TLS certificate and key readable (${certPath}).`;
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				tlsDetail = `TLS files configured but unreadable: ${message}`;
			}
		}
		checks.push({
			id: "tls_cert",
			label: "Inbound STARTTLS certificate",
			ok: tlsOk,
			severity: input.requireTls ? "required" : "warning",
			detail: tlsDetail,
		});

		const hasOutbound = Boolean(
			process.env.SMTP_URL?.trim() ||
			envString(env, "RESEND_API_KEY") ||
			envString(env, "AWS_ACCESS_KEY_ID") ||
			envString(env, "CF_TOKEN"),
		);
		checks.push({
			id: "outbound_configured",
			label: "Outbound mail transport",
			ok: hasOutbound,
			severity: "warning",
			detail: hasOutbound
				? "Outbound transport credentials detected in server environment."
				: "No outbound relay configured yet (SMTP_URL / Resend / SES / Cloudflare). Receiving works, sending requires a relay.",
		});

		return summarizeResult("integrated", checks);
	}

	// api_provider
	if (input.provider === "resend") {
		const apiKey = (input.apiKey || envString(env, "RESEND_API_KEY")).trim();
		if (!apiKey) {
			checks.push({
				id: "resend_api",
				label: "Resend API key",
				ok: false,
				severity: "required",
				detail: "Provide a Resend API key or set RESEND_API_KEY in the server environment.",
			});
		} else {
			try {
				const res = await fetch("https://api.resend.com/domains", {
					headers: { Authorization: `Bearer ${apiKey}` },
					signal: AbortSignal.timeout(8000),
				});
				checks.push({
					id: "resend_api",
					label: "Resend API verification",
					ok: res.ok,
					severity: "required",
					detail: res.ok ? "Resend API key verified successfully." : `Resend API rejected key (HTTP ${res.status}).`,
				});
			} catch (error) {
				checks.push({
					id: "resend_api",
					label: "Resend API verification",
					ok: false,
					severity: "required",
					detail: `Could not reach Resend API: ${error instanceof Error ? error.message : String(error)}`,
				});
			}
		}
	} else if (input.provider === "cloudflare") {
		const token = (input.apiKey || envString(env, "CF_TOKEN")).trim();
		if (!token) {
			checks.push({
				id: "cloudflare_api",
				label: "Cloudflare API token",
				ok: false,
				severity: "required",
				detail: "Provide a Cloudflare API token or set CF_TOKEN in the server environment.",
			});
		} else {
			try {
				const res = await fetch("https://api.cloudflare.com/client/v4/user/tokens/verify", {
					headers: { Authorization: `Bearer ${token}` },
					signal: AbortSignal.timeout(8000),
				});
				checks.push({
					id: "cloudflare_api",
					label: "Cloudflare API token verification",
					ok: res.ok,
					severity: "required",
					detail: res.ok ? "Cloudflare token is active." : `Cloudflare token verification failed (HTTP ${res.status}).`,
				});
			} catch (error) {
				checks.push({
					id: "cloudflare_api",
					label: "Cloudflare API token verification",
					ok: false,
					severity: "required",
					detail: `Could not reach Cloudflare API: ${error instanceof Error ? error.message : String(error)}`,
				});
			}
		}
	} else {
		const accessKey = (input.apiKey || envString(env, "AWS_ACCESS_KEY_ID")).trim();
		const secretKey = (input.awsSecretKey || envString(env, "AWS_SECRET_ACCESS_KEY")).trim();
		const region = (input.awsRegion || envString(env, "AWS_REGION")).trim();
		const ok = Boolean(accessKey && secretKey && /^[a-z]{2}-[a-z]+-\d$/.test(region));
		checks.push({
			id: "ses_credentials",
			label: "Amazon SES credentials & region",
			ok,
			severity: "required",
			detail: ok
				? `SES credentials and region (${region}) format validated.`
				: "Provide AWS Access Key ID, Secret Access Key, and a valid AWS region (e.g. eu-central-1).",
		});
	}

	return summarizeResult("api_provider", checks);
}
