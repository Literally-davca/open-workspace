"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { ShieldCheck } from "@/components/icons";
import { WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";
import { authFetch } from "@/lib/auth/client";

function DesktopLinkInner() {
	const searchParams = useSearchParams();
	const portRaw = searchParams.get("port") ?? "";
	const state = searchParams.get("state") ?? "";
	const device = searchParams.get("device") ?? "Desktop computer";
	const port = Number(portRaw);
	const validPort = Number.isInteger(port) && port >= 1024 && port <= 65535;

	const [me, setMe] = useState<{ email: string; name: string } | null>(null);
	const [checking, setChecking] = useState(true);
	const [authorizing, setAuthorizing] = useState(false);
	const [done, setDone] = useState(false);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		let active = true;
		void authFetch("/api/auth/me", { redirectOnUnauthorized: false })
			.then(async (res) => {
				if (!res.ok) return null;
				const data = (await res.json()) as { user?: { email: string; name: string } };
				return data.user ?? null;
			})
			.then((u) => {
				if (active) setMe(u);
			})
			.finally(() => {
				if (active) setChecking(false);
			});
		return () => { active = false; };
	}, []);

	async function authorize() {
		if (!validPort) return;
		setAuthorizing(true);
		setError(null);
		try {
			const res = await authFetch("/api/auth/desktop-token", { method: "POST" });
			const data = (await res.json().catch(() => ({}))) as {
				token?: string;
				user?: { email: string; name: string };
				error?: string;
			};
			if (!res.ok || !data.token || !data.user) {
				setError(data.error || "Could not authorize desktop app");
				return;
			}
			const qs = new URLSearchParams({
				token: data.token,
				state,
				email: data.user.email,
				name: data.user.name,
			});
			setDone(true);
			// Redirect strictly to local loopback listener started by Open Workspace Desktop
			window.location.href = `http://127.0.0.1:${port}/callback?${qs.toString()}`;
		} catch {
			setError("Network error while creating desktop token.");
		} finally {
			setAuthorizing(false);
		}
	}

	const loginHref = `/login?next=${encodeURIComponent(`/auth/desktop-link?port=${encodeURIComponent(portRaw)}&state=${encodeURIComponent(state)}&device=${encodeURIComponent(device)}`)}`;

	return (
		<div className="flex min-h-dvh items-center justify-center bg-canvas px-4 text-fg">
			<div className="w-full max-w-md rounded-2xl border border-line bg-surface p-8 text-center shadow-lg">
				<img src={WORKSPACE_APP_ICONS.drive} alt="" className="mx-auto h-12 w-12" />
				<h1 className="mt-4 flex items-center justify-center gap-2 text-xl font-semibold text-fg">
					<ShieldCheck className="h-5 w-5 text-blue-600" />
					Connect Open Workspace Desktop
				</h1>
				<p className="mt-2 text-xs text-fg-muted">
					Device: <strong className="text-fg">{device}</strong>
				</p>

				{!validPort ? (
					<div className="mt-5 rounded-xl border border-red-200 bg-red-50 p-4 text-xs text-red-700 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-300">
						Invalid local callback port. Start sign-in from the Open Workspace Desktop app.
					</div>
				) : checking ? (
					<p className="mt-6 text-xs text-fg-muted">Checking your session…</p>
				) : !me ? (
					<div className="mt-6 space-y-3">
						<p className="text-xs text-fg-body">Sign in first (Authentik SSO, Passkey, or password), then authorize your desktop app.</p>
						<Link
							href={loginHref}
							className="inline-block w-full rounded-full bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-blue-700"
						>
							Sign in to continue
						</Link>
					</div>
				) : done ? (
					<div className="mt-6 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-xs text-emerald-700 dark:border-emerald-900/50 dark:bg-emerald-950/30 dark:text-emerald-300">
						Authorized! You can close this tab and return to Open Workspace Desktop.
					</div>
				) : (
					<div className="mt-6 space-y-4">
						<div className="rounded-xl border border-line bg-surface-subtle p-3 text-xs text-fg-body">
							Signed in as <strong className="text-fg">{me.name}</strong> ({me.email}).
							<p className="mt-1 text-[11px] text-fg-muted">
								Grants Drive sync and real-time notifications. You can revoke this device anytime in Security Center.
							</p>
						</div>
						{error && (
							<p className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{error}</p>
						)}
						<button
							type="button"
							disabled={authorizing}
							onClick={() => void authorize()}
							className="w-full rounded-full bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-blue-700 disabled:opacity-50"
						>
							{authorizing ? "Authorizing…" : "Authorize Desktop App"}
						</button>
					</div>
				)}
			</div>
		</div>
	);
}

export default function DesktopLinkPage() {
	return (
		<Suspense fallback={<div className="flex min-h-dvh items-center justify-center bg-canvas text-xs text-fg-muted">Loading…</div>}>
			<DesktopLinkInner />
		</Suspense>
	);
}
