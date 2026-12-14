"use client";

import { useState } from "react";
import { AlertTriangle, CheckCircle2, LoaderCircle, XCircle } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { verifySetupMail } from "./utils";
import type { MailSetupMode, MailVerifyResult } from "./types";

type MailServerStepProps = {
	setupToken?: string;
	onVerified: () => void;
};

export function MailServerStep({ setupToken, onVerified }: MailServerStepProps) {
	const [mode, setMode] = useState<MailSetupMode>("external_smtp");
	const [host, setHost] = useState("mail.emptypockets.eu");
	const [port, setPort] = useState("465");
	const [username, setUsername] = useState("");
	const [password, setPassword] = useState("");
	const [fromDomain, setFromDomain] = useState("emptypockets.eu");
	const [testRecipient, setTestRecipient] = useState("");
	const [checkInbound, setCheckInbound] = useState(true);

	const [mailHostname, setMailHostname] = useState("mail.emptypockets.eu");
	const [inboundPort, setInboundPort] = useState("2525");
	const [requireTls, setRequireTls] = useState(false);

	const [apiProvider, setApiProvider] = useState<"resend" | "ses" | "cloudflare">("resend");
	const [apiKey, setApiKey] = useState("");
	const [awsSecretKey, setAwsSecretKey] = useState("");
	const [awsRegion, setAwsRegion] = useState("eu-central-1");

	const [verifying, setVerifying] = useState(false);
	const [result, setResult] = useState<MailVerifyResult | null>(null);
	const [error, setError] = useState<string | null>(null);

	function resetResult() {
		setResult(null);
		setError(null);
	}

	async function onVerify(e: React.FormEvent<HTMLFormElement>) {
		e.preventDefault();
		setVerifying(true);
		setError(null);
		setResult(null);

		try {
			const payload =
				mode === "external_smtp"
					? {
							mode: "external_smtp" as const,
							host: host.trim(),
							port: Number(port) || 465,
							username: username.trim() || undefined,
							password: password || undefined,
							fromDomain: fromDomain.trim() || undefined,
							testRecipient: testRecipient.trim() || undefined,
							checkInbound,
						}
					: mode === "integrated"
						? {
								mode: "integrated" as const,
								mailHostname: mailHostname.trim() || undefined,
								inboundPort: Number(inboundPort),
								requireTls,
							}
						: {
								mode: "api_provider" as const,
								provider: apiProvider,
								apiKey: apiKey.trim() || undefined,
								awsSecretKey: awsSecretKey.trim() || undefined,
								awsRegion: awsRegion.trim() || undefined,
							};

			const { data } = await verifySetupMail(payload, setupToken);
			if (data.error && !Array.isArray(data.checks)) {
				setError(data.error);
				return;
			}
			setResult(data);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Mail server verification failed");
		} finally {
			setVerifying(false);
		}
	}

	return (
		<form onSubmit={onVerify} className="space-y-5">
			<p className="text-sm leading-6 text-neutral-600">
				Choose how this workspace connects to email and run live verification. Setup will only continue once all required mail checks pass.
			</p>

			<div className="grid grid-cols-3 gap-2">
				{(
					[
						{ id: "external_smtp", label: "Stalwart / SMTP" },
						{ id: "integrated", label: "Integrated" },
						{ id: "api_provider", label: "API Provider" },
					] as const
				).map((option) => (
					<button
						key={option.id}
						type="button"
						onClick={() => {
							setMode(option.id);
							resetResult();
						}}
						className={`rounded-xl border px-3 py-2.5 text-xs font-semibold transition-colors whitespace-nowrap ${
							mode === option.id
								? "border-blue-600 bg-blue-50 text-blue-700"
								: "border-neutral-200 bg-neutral-50 text-neutral-600 hover:bg-neutral-100"
						}`}
					>
						{option.label}
					</button>
				))}
			</div>

			{mode === "external_smtp" && (
				<div className="space-y-3">
					<div className="grid grid-cols-[minmax(0,1fr)_96px] gap-3">
						<div className="space-y-1.5">
							<Label htmlFor="smtp-host">SMTP Host (Stalwart / MTA)</Label>
							<Input id="smtp-host" value={host} onChange={(e) => { setHost(e.target.value); resetResult(); }} required />
						</div>
						<div className="space-y-1.5">
							<Label htmlFor="smtp-port">Port</Label>
							<Input id="smtp-port" type="number" value={port} onChange={(e) => { setPort(e.target.value); resetResult(); }} required />
						</div>
					</div>
					<div className="grid grid-cols-2 gap-3">
						<div className="space-y-1.5">
							<Label htmlFor="smtp-user">SMTP Username</Label>
							<Input id="smtp-user" placeholder="mailflare-relay@..." value={username} onChange={(e) => { setUsername(e.target.value); resetResult(); }} />
						</div>
						<div className="space-y-1.5">
							<Label htmlFor="smtp-pass">SMTP Password</Label>
							<Input id="smtp-pass" type="password" value={password} onChange={(e) => { setPassword(e.target.value); resetResult(); }} />
						</div>
					</div>
					<div className="grid grid-cols-2 gap-3">
						<div className="space-y-1.5">
							<Label htmlFor="smtp-domain">Sender domain</Label>
							<Input id="smtp-domain" placeholder="emptypockets.eu" value={fromDomain} onChange={(e) => { setFromDomain(e.target.value); resetResult(); }} />
						</div>
						<div className="space-y-1.5">
							<Label htmlFor="smtp-test-rcpt">Test recipient (optional)</Label>
							<Input id="smtp-test-rcpt" type="email" placeholder="you@example.com" value={testRecipient} onChange={(e) => { setTestRecipient(e.target.value); resetResult(); }} />
						</div>
					</div>
					<div className="flex items-center justify-between gap-4 rounded-2xl bg-neutral-50 px-4 py-3">
						<div>
							<Label htmlFor="check-inbound">Verify internal inbound SMTP listener</Label>
							<p className="mt-0.5 text-xs text-neutral-500">Checks that this container accepts forwarded mail from Stalwart.</p>
						</div>
						<Switch id="check-inbound" checked={checkInbound} onCheckedChange={(v) => { setCheckInbound(v); resetResult(); }} />
					</div>
				</div>
			)}

			{mode === "integrated" && (
				<div className="space-y-3">
					<div className="grid grid-cols-[minmax(0,1fr)_110px] gap-3">
						<div className="space-y-1.5">
							<Label htmlFor="int-hostname">MAIL_HOSTNAME</Label>
							<Input id="int-hostname" value={mailHostname} onChange={(e) => { setMailHostname(e.target.value); resetResult(); }} required />
						</div>
						<div className="space-y-1.5">
							<Label htmlFor="int-port">Inbound port</Label>
							<Input id="int-port" type="number" value={inboundPort} onChange={(e) => { setInboundPort(e.target.value); resetResult(); }} required />
						</div>
					</div>
					<div className="flex items-center justify-between gap-4 rounded-2xl bg-neutral-50 px-4 py-3">
						<div>
							<Label htmlFor="int-tls">Require STARTTLS certificate</Label>
							<p className="mt-0.5 text-xs text-neutral-500">Blocks setup if SMTP_TLS_CERT / SMTP_TLS_KEY are missing.</p>
						</div>
						<Switch id="int-tls" checked={requireTls} onCheckedChange={(v) => { setRequireTls(v); resetResult(); }} />
					</div>
				</div>
			)}

			{mode === "api_provider" && (
				<div className="space-y-3">
					<div className="grid grid-cols-3 gap-2">
						{(["resend", "ses", "cloudflare"] as const).map((p) => (
							<button
								key={p}
								type="button"
								onClick={() => { setApiProvider(p); resetResult(); }}
								className={`rounded-xl border px-3 py-2 text-xs font-medium uppercase ${
									apiProvider === p
										? "border-blue-600 bg-blue-50 text-blue-700"
										: "border-neutral-200 bg-white text-neutral-600"
								}`}
							>
								{p}
							</button>
						))}
					</div>
					<div className="space-y-1.5">
						<Label htmlFor="api-key">{apiProvider === "ses" ? "AWS Access Key ID" : "API Key / Token (or leave blank to use server env)"}</Label>
						<Input id="api-key" type="password" value={apiKey} onChange={(e) => { setApiKey(e.target.value); resetResult(); }} />
					</div>
					{apiProvider === "ses" && (
						<div className="grid grid-cols-2 gap-3">
							<div className="space-y-1.5">
								<Label htmlFor="aws-secret">AWS Secret Access Key</Label>
								<Input id="aws-secret" type="password" value={awsSecretKey} onChange={(e) => { setAwsSecretKey(e.target.value); resetResult(); }} />
							</div>
							<div className="space-y-1.5">
								<Label htmlFor="aws-region">AWS Region</Label>
								<Input id="aws-region" value={awsRegion} onChange={(e) => { setAwsRegion(e.target.value); resetResult(); }} />
							</div>
						</div>
					)}
				</div>
			)}

			{result && (
				<div className="space-y-2">
					{result.checks.map((check) => (
						<div key={check.id} className="flex items-start gap-3 rounded-2xl bg-neutral-50 px-4 py-3">
							{check.ok ? (
								<CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-green-600" />
							) : check.severity === "warning" ? (
								<AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
							) : (
								<XCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
							)}
							<div>
								<p className="text-sm font-medium text-neutral-800">{check.label}</p>
								<p className="mt-0.5 text-xs leading-5 text-neutral-600">{check.detail}</p>
							</div>
						</div>
					))}
				</div>
			)}

			{error && (
				<p role="alert" className="rounded-2xl border border-red-100 bg-red-50 px-4 py-3 text-sm font-medium text-red-700">
					{error}
				</p>
			)}

			<div className="flex flex-col gap-2.5 pt-1">
				<Button type="submit" variant={result?.ok ? "outline" : "default"} className="h-11 w-full rounded-full px-6 active:scale-[0.98]" disabled={verifying}>
					{verifying ? (
						<span className="inline-flex items-center gap-2">
							<LoaderCircle className="h-4 w-4 animate-spin" />
							Verifying mail server...
						</span>
					) : (
						"Verify mail server"
					)}
				</Button>
				<Button
					type="button"
					className="h-11 w-full rounded-full px-6 active:scale-[0.98]"
					disabled={!result?.ok || verifying}
					onClick={onVerified}
				>
					Continue
				</Button>
				<Button
					type="button"
					variant="ghost"
					className="h-10 w-full rounded-full px-6 text-xs text-neutral-500 hover:text-neutral-800"
					disabled={verifying}
					onClick={onVerified}
				>
					Skip mail server (Drive-only / configure later)
				</Button>
			</div>
		</form>
	);
}
