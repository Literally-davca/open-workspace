"use client";

import { useEffect, useState } from "react";
import { HelpLink } from "@/components/help/help-link";
import { useLanguage } from "@/components/language-provider";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Select } from "@/design-system";
import { Textarea } from "@/components/ui/textarea";
import { authFetch } from "@/lib/auth/client";
import type { ScanLevel, ScanAction, ScanRecord, ScanSettings } from "@/lib/scanning/types";

type Payload = {
	settings: ScanSettings;
	clamav: { configured: boolean; ok: boolean; version?: string; error?: string };
	stats: Record<string, number>;
	results: ScanRecord[];
	rescan?: { scanned: number; malicious: number; suspicious: number; nextOffset: number | null };
};

const LEVELS: ScanLevel[] = ["off", "mild", "medium", "thorough"];
const ACTIONS: ScanAction[] = ["quarantine", "block", "flag"];

/** Admin settings for the antivirus scanning module: level, action on findings, results. */
export default function ScanningSettingsPage() {
	const { t } = useLanguage();
	const [data, setData] = useState<Payload | null>(null);
	const [level, setLevel] = useState<ScanLevel>("mild");
	const [action, setAction] = useState<ScanAction>("quarantine");
	const [malwareBazaar, setMalwareBazaar] = useState(true);
	const [blocklist, setBlocklist] = useState("");
	const [status, setStatus] = useState("");
	const [busy, setBusy] = useState(false);

	function apply(payload: Payload) {
		setData(payload);
		setLevel(payload.settings.level);
		setAction(payload.settings.action);
		setMalwareBazaar(payload.settings.malwareBazaar);
		setBlocklist(payload.settings.hashBlocklist.join("\n"));
	}

	useEffect(() => {
		let active = true;
		void authFetch("/api/admin/scanning")
			.then(async (response) => {
				if (!response.ok) throw new Error(t("scanner.loadFailed"));
				return response.json() as Promise<Payload>;
			})
			.then((payload) => { if (active) apply(payload); })
			.catch((error) => { if (active) setStatus(error instanceof Error ? error.message : t("scanner.loadFailed")); });
		return () => { active = false; };
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	async function call(method: string, body: unknown): Promise<Payload> {
		const response = await authFetch("/api/admin/scanning", {
			method,
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
		});
		const payload = await response.json().catch(() => null) as Payload | { error?: string } | null;
		if (!response.ok) throw new Error((payload as { error?: string })?.error || t("scanner.saveFailed"));
		return payload as Payload;
	}

	async function save(event: React.FormEvent<HTMLFormElement>) {
		event.preventDefault();
		setBusy(true);
		setStatus("");
		try {
			apply(await call("PUT", { level, action, malwareBazaar, hashBlocklist: blocklist }));
			setStatus(t("scanner.saved"));
		} catch (error) {
			setStatus(error instanceof Error ? error.message : t("scanner.saveFailed"));
		} finally {
			setBusy(false);
		}
	}

	async function resultAction(actionName: "release" | "delete-result", id: string) {
		setBusy(true);
		try {
			apply(await call("POST", { action: actionName, id }));
		} catch (error) {
			setStatus(error instanceof Error ? error.message : t("scanner.saveFailed"));
		} finally {
			setBusy(false);
		}
	}

	async function rescan() {
		setBusy(true);
		setStatus(t("scanner.rescanning"));
		try {
			let offset: number | null = 0;
			let scanned = 0;
			let malicious = 0;
			let suspicious = 0;
			while (offset !== null) {
				const payload = await call("POST", { action: "rescan-drive", offset });
				apply(payload);
				scanned += payload.rescan?.scanned ?? 0;
				malicious += payload.rescan?.malicious ?? 0;
				suspicious += payload.rescan?.suspicious ?? 0;
				offset = payload.rescan?.nextOffset ?? null;
			}
			setStatus(t("scanner.rescanDone", { scanned, malicious, suspicious }));
		} catch (error) {
			setStatus(error instanceof Error ? error.message : t("scanner.saveFailed"));
		} finally {
			setBusy(false);
		}
	}

	const selectClass = "h-10 px-1 text-sm";

	return (
		<div className="space-y-6">
			<div>
				<div className="flex items-center gap-2">
					<h1 className="text-2xl font-semibold">{t("scanner.title")}</h1>
					<HelpLink slug="antivirus-scanning-clamav" variant="icon" />
				</div>
				<p className="mt-1 text-sm text-neutral-500 dark:text-neutral-400">{t("scanner.description")}</p>
			</div>

			<Card>
				<CardHeader>
					<CardTitle>{t("scanner.clamav")}</CardTitle>
					<CardDescription>
						{data?.clamav.ok
							? `${t("scanner.clamav.ok")}${data.clamav.version ? ` — ${data.clamav.version}` : ""}`
							: `${t("scanner.clamav.unavailable")}${data?.clamav.error ? ` (${data.clamav.error})` : ""}`}
						{data && !data.clamav.ok && <>{" "}<HelpLink slug="antivirus-scanning-clamav" /></>}
					</CardDescription>
				</CardHeader>
				{data && (
					<CardContent className="text-sm text-neutral-600 dark:text-neutral-300">
						{t("scanner.stats")}: {data.stats.total ?? 0} · {t("scanner.verdict.clean")} {data.stats.clean ?? 0} ·{" "}
						{t("scanner.verdict.suspicious")} {data.stats.suspicious ?? 0} · {t("scanner.verdict.malicious")} {data.stats.malicious ?? 0} ·{" "}
						{t("scanner.quarantined")} {data.stats.quarantined ?? 0}
					</CardContent>
				)}
			</Card>

			<Card>
				<CardContent className="pt-6">
					<form onSubmit={save} className="space-y-5">
						<div className="space-y-2">
							<Label htmlFor="scan-level">{t("scanner.level")}</Label>
							<Select id="scan-level" containerClassName="w-full" className={selectClass} value={level} onChange={(event) => setLevel(event.target.value as ScanLevel)}>
								{LEVELS.map((value) => (
									<option key={value} value={value}>{t(`scanner.level.${value}`)}</option>
								))}
							</Select>
						</div>
						<div className="space-y-2">
							<Label htmlFor="scan-action">{t("scanner.action")}</Label>
							<Select id="scan-action" containerClassName="w-full" className={selectClass} value={action} onChange={(event) => setAction(event.target.value as ScanAction)}>
								{ACTIONS.map((value) => (
									<option key={value} value={value}>{t(`scanner.action.${value}`)}</option>
								))}
							</Select>
						</div>
						<div className="flex items-center gap-3">
							<Switch id="scan-mb" checked={malwareBazaar} onCheckedChange={setMalwareBazaar} />
							<Label htmlFor="scan-mb">{t("scanner.malwareBazaar")}</Label>
						</div>
						<div className="space-y-2">
							<Label htmlFor="scan-blocklist">{t("scanner.hashBlocklist")}</Label>
							<Textarea id="scan-blocklist" value={blocklist} onChange={(event) => setBlocklist(event.target.value)} rows={4} className="font-mono text-xs" />
						</div>
						<div className="flex flex-wrap items-center gap-3">
							<Button type="submit" disabled={busy || !data}>{t("scanner.save")}</Button>
							<Button type="button" variant="outline" disabled={busy || !data} onClick={() => void rescan()}>{t("scanner.rescan")}</Button>
							{status && <span className="text-sm text-neutral-500 dark:text-neutral-400">{status}</span>}
						</div>
					</form>
				</CardContent>
			</Card>

			<Card>
				<CardHeader><CardTitle>{t("scanner.results")}</CardTitle></CardHeader>
				<CardContent>
					{!data?.results.length ? (
						<p className="text-sm text-neutral-500 dark:text-neutral-400">{t("scanner.noResults")}</p>
					) : (
						<ul className="divide-y divide-neutral-200 dark:divide-neutral-800">
							{data.results.map((result) => (
								<li key={result.id} className="flex flex-wrap items-center gap-2 py-3 text-sm">
									<span className={
										result.verdict === "malicious" ? "font-semibold text-red-600 dark:text-red-400"
										: result.verdict === "suspicious" ? "font-semibold text-amber-600 dark:text-amber-400"
										: "text-neutral-500 dark:text-neutral-400"
									}>
										{t(`scanner.verdict.${result.verdict}`)}
									</span>
									<span className="font-medium">{result.filename}</span>
									<span className="text-neutral-500 dark:text-neutral-400">{result.source} · {result.engine} · {new Date(result.createdAt).toLocaleString()}</span>
									{result.quarantineState === "quarantined" && (
										<span className="rounded bg-red-100 px-2 py-0.5 text-xs font-medium text-red-700 dark:bg-red-950 dark:text-red-300">{t("scanner.quarantined")}</span>
									)}
									{result.detail && <span className="w-full text-xs text-neutral-500 dark:text-neutral-400">{result.detail}</span>}
									<span className="ml-auto flex gap-2">
										{result.quarantineState === "quarantined" && (
											<Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void resultAction("release", result.id)}>{t("scanner.release")}</Button>
										)}
										<Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void resultAction("delete-result", result.id)}>{t("scanner.deleteResult")}</Button>
									</span>
								</li>
							))}
						</ul>
					)}
				</CardContent>
			</Card>
		</div>
	);
}
