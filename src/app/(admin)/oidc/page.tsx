"use client";

import { useEffect, useState } from "react";
import { Check, CheckCircle2, Copy, LoaderCircle, ShieldCheck, XCircle } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { IconSwap, TextStateSwap } from "@/components/ui/micro-interactions";
import { Switch } from "@/components/ui/switch";
import { authFetch } from "@/lib/auth/client";

type OidcSettingsDto = {
	enabled: boolean;
	providerName: string;
	issuer: string;
	clientId: string;
	hasClientSecret: boolean;
	scopes: string;
	adminGroup: string;
	managerGroup: string;
	guestGroup: string;
	autoProvision: boolean;
	disableLocalLogin: boolean;
	allowUnverifiedEmailLink: boolean;
	redirectUri: string;
};

export default function AdminOidcPage() {
	const [loading, setLoading] = useState(true);
	const [saving, setSaving] = useState(false);
	const [testing, setTesting] = useState(false);
	const [copied, setCopied] = useState(false);
	const [message, setMessage] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
	const [testResult, setTestResult] = useState<{ ok: boolean; detail: string } | null>(null);

	const [enabled, setEnabled] = useState(false);
	const [providerName, setProviderName] = useState("Authentik");
	const [issuer, setIssuer] = useState("");
	const [clientId, setClientId] = useState("");
	const [clientSecret, setClientSecret] = useState("");
	const [hasClientSecret, setHasClientSecret] = useState(false);
	const [scopes, setScopes] = useState("openid email profile groups");
	const [adminGroup, setAdminGroup] = useState("ep-admins");
	const [managerGroup, setManagerGroup] = useState("ep-managers");
	const [guestGroup, setGuestGroup] = useState("ep-guests");
	const [autoProvision, setAutoProvision] = useState(true);
	const [disableLocalLogin, setDisableLocalLogin] = useState(false);
	const [allowUnverifiedEmailLink, setAllowUnverifiedEmailLink] = useState(true);
	const [redirectUri, setRedirectUri] = useState("");

	useEffect(() => {
		let active = true;
		void authFetch("/api/admin/oidc")
			.then((res) => res.json())
			.then((raw) => {
				const data = raw as { settings?: OidcSettingsDto; error?: string };
				if (!active) return;
				if (data.settings) {
					const s = data.settings;
					setEnabled(s.enabled);
					setProviderName(s.providerName);
					setIssuer(s.issuer);
					setClientId(s.clientId);
					setHasClientSecret(s.hasClientSecret);
					setScopes(s.scopes);
					setAdminGroup(s.adminGroup);
					setManagerGroup(s.managerGroup);
					setGuestGroup(s.guestGroup);
					setAutoProvision(s.autoProvision);
					setDisableLocalLogin(s.disableLocalLogin);
					setAllowUnverifiedEmailLink(s.allowUnverifiedEmailLink ?? true);
					setRedirectUri(s.redirectUri);
				} else if (data.error) {
					setMessage({ kind: "err", text: data.error });
				}
			})
			.catch(() => {
				if (active) setMessage({ kind: "err", text: "Nepodařilo se načíst nastavení OIDC." });
			})
			.finally(() => {
				if (active) setLoading(false);
			});
		return () => {
			active = false;
		};
	}, []);

	async function onTestDiscovery() {
		if (!issuer.trim()) {
			setTestResult({ ok: false, detail: "Zadejte nejprve Issuer URL." });
			return;
		}
		setTesting(true);
		setTestResult(null);
		try {
			const res = await authFetch("/api/auth/oidc/verify", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ issuer: issuer.trim() }),
			});
			const data = (await res.json()) as { ok?: boolean; authorizationEndpoint?: string; error?: string };
			if (res.ok && data.ok) {
				setTestResult({ ok: true, detail: `Discovery & JWKS OK (${data.authorizationEndpoint})` });
			} else {
				setTestResult({ ok: false, detail: data.error ?? `HTTP ${res.status}` });
			}
		} catch (err) {
			setTestResult({ ok: false, detail: err instanceof Error ? err.message : "Test selhal" });
		} finally {
			setTesting(false);
		}
	}

	async function onSave(e: React.FormEvent<HTMLFormElement>) {
		e.preventDefault();
		if (enabled && (!issuer.trim() || !clientId.trim() || (!clientSecret.trim() && !hasClientSecret))) {
			setMessage({ kind: "err", text: "Fill in Issuer URL, Client ID, and Client Secret before enabling OIDC." });
			return;
		}
		setSaving(true);
		setMessage(null);
		try {
			const res = await authFetch("/api/admin/oidc", {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					enabled,
					providerName,
					issuer,
					clientId,
					clientSecret: clientSecret || undefined,
					scopes,
					adminGroup,
					managerGroup,
					guestGroup,
					autoProvision,
					disableLocalLogin,
					allowUnverifiedEmailLink,
				}),
			});
			const data = (await res.json()) as { settings?: OidcSettingsDto; error?: string };
			if (!res.ok || !data.settings) {
				setMessage({ kind: "err", text: data.error ?? "Uložení selhalo." });
				return;
			}
			setHasClientSecret(data.settings.hasClientSecret);
			setClientSecret("");
			setMessage({ kind: "ok", text: "Nastavení OIDC / Authentik uloženo." });
		} catch {
			setMessage({ kind: "err", text: "Server neodpovídá." });
		} finally {
			setSaving(false);
		}
	}

	if (loading) {
		return (
			<div className="flex items-center gap-2 py-8 text-sm text-fg-muted">
				<LoaderCircle className="h-4 w-4 animate-spin" />
				Načítám OIDC nastavení…
			</div>
		);
	}

	return (
		<form onSubmit={onSave} className="space-y-6">
			<div>
				<h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight text-fg">
					<ShieldCheck className="h-6 w-6 text-blue-600" />
					SSO / OIDC (Authentik)
				</h1>
				<p className="mt-1 text-sm text-fg-muted">
					Configure Single Sign-On (OIDC PKCE) directly from Admin. Overrides default environment variables.
				</p>
			</div>

			{redirectUri && (
				<div className="rounded-2xl border border-[var(--ep-border-subtle)] bg-[var(--ep-surface-1)] p-4">
					<Label className="text-xs uppercase tracking-wide text-fg-muted">Redirect URI for Authentik</Label>
					<div className="mt-1.5 flex items-center gap-2">
						<code className="flex-1 overflow-x-auto rounded-lg bg-[var(--ep-bg-canvas)] px-3 py-2 font-mono text-xs">
							{redirectUri}
						</code>
						<Button
							type="button"
							variant="outline"
							onClick={() => {
								void navigator.clipboard.writeText(redirectUri);
								setCopied(true);
								setTimeout(() => setCopied(false), 1800);
							}}
						>
							<IconSwap swapped={copied} icon={<Copy size={14} />} swappedIcon={<Check size={14} className="text-emerald-600" />} />
							<TextStateSwap activeKey={copied ? "copied" : "idle"} states={{ idle: "Copy", copied: "Copied" }} />
						</Button>
					</div>
				</div>
			)}

			<div className="flex items-center justify-between rounded-2xl border border-[var(--ep-border-subtle)] bg-[var(--ep-bg-canvas)] px-4 py-3.5">
				<div>
					<Label htmlFor="oidc-enabled">Enable OIDC / SSO sign-in</Label>
					<p className="text-xs text-fg-muted">Shows the SSO sign-in button on the login screen.</p>
				</div>
				<Switch id="oidc-enabled" checked={enabled} onCheckedChange={setEnabled} />
			</div>

			<div className="grid gap-4 sm:grid-cols-2">
				<div className="space-y-1.5">
					<Label htmlFor="oidc-provider-name">Provider name</Label>
					<Input id="oidc-provider-name" value={providerName} onChange={(e) => setProviderName(e.target.value)} placeholder="Authentik" />
				</div>
				<div className="space-y-1.5">
					<Label htmlFor="oidc-scopes">Scopes</Label>
					<Input id="oidc-scopes" value={scopes} onChange={(e) => setScopes(e.target.value)} />
				</div>
			</div>

			<div className="space-y-1.5">
				<Label htmlFor="oidc-issuer">Issuer URL</Label>
				<div className="flex gap-2">
					<Input
						id="oidc-issuer"
						value={issuer}
						onChange={(e) => setIssuer(e.target.value)}
						placeholder="https://auth.example.com/application/o/workspace/"
					/>
					<Button type="button" variant="outline" disabled={testing} onClick={() => void onTestDiscovery()}>
						{testing ? "Testing…" : "Test"}
					</Button>
				</div>
				{testResult && (
					<p className={`mt-1.5 flex items-center gap-1.5 text-xs font-medium ${testResult.ok ? "text-green-600" : "text-red-600"}`}>
						{testResult.ok ? <CheckCircle2 className="h-4 w-4" /> : <XCircle className="h-4 w-4" />}
						{testResult.detail}
					</p>
				)}
			</div>

			<div className="grid gap-4 sm:grid-cols-2">
				<div className="space-y-1.5">
					<Label htmlFor="oidc-client-id">Client ID</Label>
					<Input id="oidc-client-id" value={clientId} onChange={(e) => setClientId(e.target.value)} />
				</div>
				<div className="space-y-1.5">
					<Label htmlFor="oidc-client-secret">
						Client Secret {hasClientSecret ? "(uloženo — nechte prázdné pro zachování)" : ""}
					</Label>
					<Input
						id="oidc-client-secret"
						type="password"
						value={clientSecret}
						onChange={(e) => setClientSecret(e.target.value)}
						placeholder={hasClientSecret ? "••••••••••••" : "Zadejte Client Secret"}
					/>
				</div>
			</div>

			<div className="grid gap-4 sm:grid-cols-3">
				<div className="space-y-1.5">
					<Label htmlFor="oidc-admin-group">Skupina → Admin</Label>
					<Input id="oidc-admin-group" value={adminGroup} onChange={(e) => setAdminGroup(e.target.value)} />
				</div>
				<div className="space-y-1.5">
					<Label htmlFor="oidc-manager-group">Skupina → Správce týmu</Label>
					<Input id="oidc-manager-group" value={managerGroup} onChange={(e) => setManagerGroup(e.target.value)} />
				</div>
				<div className="space-y-1.5">
					<Label htmlFor="oidc-guest-group">Skupina → Externista</Label>
					<Input id="oidc-guest-group" value={guestGroup} onChange={(e) => setGuestGroup(e.target.value)} />
				</div>
			</div>

			<div className="space-y-3">
				<div className="flex items-center justify-between rounded-2xl border border-[var(--ep-border-subtle)] bg-[var(--ep-bg-canvas)] px-4 py-3">
					<div>
						<Label htmlFor="oidc-autoprovision">Automaticky zakládat účty (JIT provisioning)</Label>
						<p className="text-xs text-fg-muted">Při prvním přihlášení přes Authentik automaticky založí uživatele.</p>
					</div>
					<Switch id="oidc-autoprovision" checked={autoProvision} onCheckedChange={setAutoProvision} />
				</div>
				<div className="flex items-center justify-between rounded-2xl border border-[var(--ep-border-subtle)] bg-[var(--ep-bg-canvas)] px-4 py-3">
					<div>
						<Label htmlFor="oidc-disable-local">Skrýt lokální přihlášení heslem</Label>
						<p className="text-xs text-fg-muted">Doporučeno nechat vypnuté kvůli záchrannému přihlášení při výpadku Authentiku.</p>
					</div>
					<Switch id="oidc-disable-local" checked={disableLocalLogin} onCheckedChange={setDisableLocalLogin} />
				</div>
				<div className="flex items-center justify-between rounded-2xl border border-[var(--ep-border-subtle)] bg-[var(--ep-bg-canvas)] px-4 py-3">
					<div>
						<Label htmlFor="oidc-allow-unverified-link">Povolit propojení existujícího účtu bez ověřeného e-mailu (Authentik)</Label>
						<p className="text-xs text-fg-muted">Propojí existující Workspace účet podle e-mailu i když Authentik vrací email_verified: false.</p>
					</div>
					<Switch id="oidc-allow-unverified-link" checked={allowUnverifiedEmailLink} onCheckedChange={setAllowUnverifiedEmailLink} />
				</div>
			</div>

			{message && (
				<p
					role="status"
					className={`rounded-2xl px-4 py-3 text-sm font-medium ${
						message.kind === "ok" ? "bg-green-50 text-green-700" : "bg-red-50 text-red-700"
					}`}
				>
					{message.text}
				</p>
			)}

			<Button type="submit" className="h-11 rounded-full px-6" disabled={saving}>
				{saving ? "Ukládám…" : "Uložit nastavení OIDC"}
			</Button>
		</form>
	);
}
