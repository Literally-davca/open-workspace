"use client";

/*
 * OpenGuard in Admin settings (David, 2026-12-20): test scan, rule
 * management and incidents. Admin-only page and API; the plugin toggle in
 * Admin -> Plugins decides whether the module runs at all.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import toast from "react-hot-toast";
import { useLanguage } from "@/components/language-provider";
import { Checkbox } from "@/design-system";
import { authFetch } from "@/lib/auth/client";
import {
	GUARD_ACTIONS,
	GUARD_DETECTOR_KINDS,
	GUARD_SCOPES,
	summarizeGuardScan,
	type GuardAction,
	type GuardDetector,
	type GuardDetectorKind,
	type GuardScope,
	type GuardScanScope,
} from "@/lib/guard/core";
import { guardText, type GuardStringKey } from "@/lib/guard/i18n";

const inputClass =
	"w-full rounded-lg border border-line bg-surface px-3 py-1.5 text-sm text-fg outline-none transition-colors focus:border-accent";
const labelClass = "mb-1 block text-xs font-medium text-fg-secondary";
const primaryButton =
	"inline-flex items-center gap-1.5 rounded-full bg-primary px-4 py-1.5 text-xs font-semibold text-on-fill transition-[transform,background-color] duration-150 hover:bg-primary-hover active:scale-[0.97] disabled:opacity-50";
const ghostButton =
	"inline-flex items-center gap-1.5 rounded-full border border-line px-3 py-1.5 text-xs font-medium text-fg transition-colors hover:bg-surface-muted active:scale-[0.97] disabled:opacity-50";
const cardClass = "rounded-2xl border border-line bg-surface p-4 shadow-sm";

type Rule = {
	id: string;
	name: string;
	enabled: boolean;
	scope: GuardScope;
	action: GuardAction;
	detectors: GuardDetector[];
	minCount: number;
};

type Incident = {
	id: string;
	ruleName: string;
	scope: string;
	action: string;
	status: string;
	actorEmail: string;
	sourceRef: string;
	findingCount: number;
	ocrStatus: string;
	createdAt: number;
	findings: { detector: string; masked: string; excerpt: string }[];
};

type ScanResult = {
	decision: "allow" | "warn" | "block" | "quarantine";
	extractionStatus: string;
	truncated?: boolean;
	matches: {
		ruleId?: string;
		ruleName: string;
		action: string;
		count: number;
		findings: { detector: string; masked: string; excerpt: string }[];
	}[];
};

export default function GuardPage() {
	const { locale } = useLanguage();
	const g = useCallback(
		(key: GuardStringKey, vars?: Record<string, string | number>) => guardText(locale, key, vars),
		[locale],
	);
	const [rules, setRules] = useState<Rule[]>([]);
	const [incidents, setIncidents] = useState<Incident[]>([]);
	const [admin, setAdmin] = useState<boolean | null>(null);
	const [loading, setLoading] = useState(true);
	const [notice, setNotice] = useState("");
	const [scanScope, setScanScope] = useState<GuardScanScope>("mail");
	const [scanText, setScanText] = useState("");
	const [scanning, setScanning] = useState(false);
	const [scanResult, setScanResult] = useState<ScanResult | null>(null);
	const [editing, setEditing] = useState<Rule | "new" | null>(null);
	const scanResultRef = useRef<HTMLDivElement>(null);

	// Errors also toast: the notice banner is at the top of a long page, so
	// a failed delete/resolve far below it used to look like a dead button.
	const showError = useCallback(
		(message: string) => {
			setNotice(message);
			toast.error(message);
		},
		[],
	);

	const load = useCallback(async () => {
		try {
			const [rulesResponse, incidentsResponse] = await Promise.all([
				authFetch("/api/guard/rules"),
				authFetch("/api/guard/incidents"),
			]);
			if (rulesResponse.status === 403 || incidentsResponse.status === 403) {
				setAdmin(false);
				return;
			}
			setAdmin(true);
			if (rulesResponse.ok) setRules(((await rulesResponse.json()) as { rules: Rule[] }).rules);
			if (incidentsResponse.ok) {
				setIncidents(((await incidentsResponse.json()) as { incidents: Incident[] }).incidents);
			}
		} finally {
			setLoading(false);
		}
	}, []);

	useEffect(() => {
		void load();
	}, [load]);

	const runScan = async (file?: File) => {
		setScanning(true);
		setScanResult(null);
		setNotice("");
		try {
			let response: Response;
			if (file) {
				const form = new FormData();
				form.set("file", file);
				form.set("scope", scanScope);
				response = await authFetch("/api/guard/scan-file", { method: "POST", body: form });
			} else {
				response = await authFetch("/api/guard/scan", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ text: scanText, scope: scanScope }),
				});
			}
			if (!response.ok) throw new Error(String(response.status));
			setScanResult(((await response.json()) as { result: ScanResult }).result);
			// The result renders under the form; bring it into view for file
			// scans started from a long page.
			requestAnimationFrame(() =>
				scanResultRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" }),
			);
		} catch {
			showError(g("guard.error"));
		} finally {
			setScanning(false);
		}
	};

	const resolveIncident = async (incident: Incident) => {
		const response = await authFetch(`/api/guard/incidents/${incident.id}`, {
			method: "PATCH",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ status: incident.status === "resolved" ? "open" : "resolved" }),
		});
		if (response.ok) {
			toast.success(g("guard.incidentUpdated"));
			void load();
		} else showError(g("guard.error"));
	};

	const deleteRule = async (rule: Rule) => {
		const response = await authFetch(`/api/guard/rules/${rule.id}`, { method: "DELETE" });
		if (response.ok) {
			toast.success(g("guard.ruleDeleted"));
			void load();
		} else showError(g("guard.error"));
	};

	return (
		<div className="space-y-6">
			<div>
				<h1 className="text-2xl font-medium text-fg md:text-3xl">{g("guard.title")}</h1>
			</div>
				<p className="text-sm text-fg-muted">{g("guard.subtitle")}</p>
				{notice && <p className="rounded-xl bg-amber-100 px-4 py-3 text-sm text-amber-900">{notice}</p>}

				<section className={cardClass}>
					<h2 className="mb-1 text-sm font-semibold uppercase tracking-wide text-fg-muted">{g("guard.testScan")}</h2>
					<p className="mb-3 text-xs text-fg-muted">{g("guard.testScanHint")}</p>
					<div className="mb-3 max-w-xs">
						<label className={labelClass}>{g("guard.scope")}</label>
						<select
							className={inputClass}
							value={scanScope}
							onChange={(event) => { setScanScope(event.target.value as GuardScanScope); setScanResult(null); }}
						>
							{GUARD_SCOPES.filter((scope) => scope !== "all").map((scope) => (
								<option key={scope} value={scope}>
									{g(`guard.scope.${scope}` as GuardStringKey)}
								</option>
							))}
						</select>
					</div>
					<textarea
						className={inputClass}
						rows={5}
						value={scanText}
						onChange={(event) => { setScanText(event.target.value); setScanResult(null); }}
						placeholder={g("guard.scanTextPlaceholder")}
					/>
					<div className="mt-3 flex flex-wrap items-center gap-2">
						<button type="button" className={primaryButton} disabled={scanning || !scanText.trim()} onClick={() => void runScan()}>
							{scanning ? g("guard.scanning") : g("guard.scan")}
						</button>
						<label className={`${ghostButton} cursor-pointer`}>
							{g("guard.scanFile")}
							<input
								type="file"
								className="hidden"
								onChange={(event) => {
									const file = event.target.files?.[0];
									if (file) void runScan(file);
									event.target.value = "";
								}}
							/>
						</label>
					</div>
					{scanResult &&
						(() => {
							const summary = summarizeGuardScan(scanResult);
							const headlineKey =
								summary.kind === "clean"
									? "guard.decision.allow"
									: summary.kind === "monitor"
										? "guard.decision.monitor"
										: summary.kind === "unscanned-allow"
											? "guard.decision.unscannedAllow"
											: summary.kind === "unscanned-warn"
												? "guard.decision.unscannedWarn"
												: summary.kind === "unscanned-block"
													? "guard.decision.unscannedBlock"
													: (`guard.decision.${summary.kind}` as GuardStringKey);
							const extractionKey = `guard.extraction.${scanResult.extractionStatus}` as GuardStringKey;
							const extractionLabel = ["scanned", "text-layer", "office", "skipped-no-ocr", "skipped-unsupported"].includes(
								scanResult.extractionStatus,
							)
								? g(extractionKey)
								: scanResult.extractionStatus;
							return (
								<div ref={scanResultRef} className="mt-4 scroll-mt-24 space-y-2 text-sm" aria-live="polite">
									<p className="font-medium">{g(headlineKey as GuardStringKey, { rules: summary.matchedRules, count: summary.totalFindings })}</p>
									<p className="text-xs text-fg-muted">
										{g("guard.scanSummary", { rules: summary.matchedRules, count: summary.totalFindings })} ·{" "}
										{g("guard.extraction", { status: extractionLabel })}
									</p>
									{scanResult.truncated && <p className="text-xs text-amber-700 dark:text-amber-300">{g("guard.truncated")}</p>}
									{scanResult.matches.map((match, matchIndex) => (
										<div key={match.ruleId ?? `${match.ruleName}-${matchIndex}`} className="rounded-xl bg-surface-muted p-3">
											<p className="font-medium">
												{match.ruleName} · {g(`guard.action.${match.action}` as GuardStringKey)} ·{" "}
												{g("guard.findings", { count: match.count })}
											</p>
											{match.findings.length < match.count && (
												<p className="mt-0.5 text-xs text-fg-muted">
													{g("guard.findingsShown", { shown: match.findings.length, count: match.count })}
												</p>
											)}
											<ul className="mt-1 space-y-1 text-xs text-fg-muted">
												{match.findings.map((finding, index) => (
													<li key={index}>
														{g(`guard.detector.${finding.detector}` as GuardStringKey)}: {finding.masked} — {finding.excerpt}
													</li>
												))}
											</ul>
										</div>
									))}
								</div>
							);
						})()}
				</section>

				{loading ? (
					<p className="text-sm text-fg-muted">{g("guard.loading")}</p>
				) : admin === false ? (
					<p className="rounded-xl bg-surface-muted px-4 py-3 text-sm text-fg-muted">{g("guard.rulesAdminOnly")}</p>
				) : (
					<>
						<section>
							<div className="mb-3 flex items-center justify-between gap-3">
								<h2 className="text-sm font-semibold uppercase tracking-wide text-fg-muted">{g("guard.rules")}</h2>
								<button type="button" className={primaryButton} onClick={() => setEditing("new")}>
									+ {g("guard.newRule")}
								</button>
							</div>
							{editing && (
								<RuleForm
									locale={locale}
									initial={editing === "new" ? null : editing}
									onCancel={() => setEditing(null)}
									onSaved={() => {
										setEditing(null);
										void load();
									}}
								/>
							)}
							{!rules.length && !editing && <p className="text-sm text-fg-muted">{g("guard.noRules")}</p>}
							<div className="space-y-2">
								{rules.map((rule) => (
									<div key={rule.id} className={`${cardClass} flex flex-wrap items-center gap-3`}>
										<div className="min-w-0 flex-1">
											<p className="truncate font-medium">
												{rule.name}
												{!rule.enabled && <span className="ml-2 text-xs text-fg-muted">({g("guard.enabled")}: off)</span>}
											</p>
											<p className="text-xs text-fg-muted">
												{g(`guard.scope.${rule.scope}` as GuardStringKey)} ·{" "}
												{g(`guard.action.${rule.action}` as GuardStringKey)} ·{" "}
												{rule.detectors
													.map((detector) => g(`guard.detector.${detector.kind}` as GuardStringKey))
													.join(", ")}
											</p>
										</div>
										<button type="button" className={ghostButton} onClick={() => setEditing(rule)}>
											{g("guard.edit")}
										</button>
										<button type="button" className={ghostButton} onClick={() => void deleteRule(rule)}>
											{g("guard.delete")}
										</button>
									</div>
								))}
							</div>
						</section>

						<section>
							<h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-fg-muted">{g("guard.incidents")}</h2>
							<p className="mb-3 text-xs text-fg-muted">{g("guard.maskedNote")}</p>
							{!incidents.length && <p className="text-sm text-fg-muted">{g("guard.noIncidents")}</p>}
							<div className="space-y-2">
								{incidents.map((incident) => (
									<div key={incident.id} className={cardClass}>
										<div className="flex flex-wrap items-center gap-3">
											<div className="min-w-0 flex-1">
												<p className="truncate font-medium">
													{incident.ruleName} · {g(`guard.status.${incident.status}` as GuardStringKey)}
												</p>
												<p className="text-xs text-fg-muted">
													{new Date(incident.createdAt).toLocaleString(locale)} · {incident.scope} ·{" "}
													{g(`guard.action.${incident.action}` as GuardStringKey)} ·{" "}
													{g("guard.findings", { count: incident.findingCount })} · {incident.ocrStatus}
													{incident.actorEmail ? ` · ${incident.actorEmail}` : ""}
													{incident.sourceRef ? ` · ${incident.sourceRef}` : ""}
												</p>
											</div>
											<button type="button" className={ghostButton} onClick={() => void resolveIncident(incident)}>
												{incident.status === "resolved" ? g("guard.reopen") : g("guard.resolve")}
											</button>
										</div>
										{!!incident.findings.length && (
											<ul className="mt-2 space-y-1 text-xs text-fg-muted">
												{incident.findings.map((finding, index) => (
													<li key={index}>
														{g(`guard.detector.${finding.detector}` as GuardStringKey)}: {finding.masked} — {finding.excerpt}
													</li>
												))}
											</ul>
										)}
									</div>
								))}
							</div>
						</section>
					</>
				)}
		</div>
	);
}

function RuleForm({
	locale,
	initial,
	onCancel,
	onSaved,
}: {
	locale: string;
	initial: Rule | null;
	onCancel: () => void;
	onSaved: () => void;
}) {
	const g = (key: GuardStringKey, vars?: Record<string, string | number>) => guardText(locale, key, vars);
	const [name, setName] = useState(initial?.name ?? "");
	const [scope, setScope] = useState<GuardScope>(initial?.scope ?? "all");
	const [action, setAction] = useState<GuardAction>(initial?.action ?? "monitor");
	const [enabled, setEnabled] = useState(initial?.enabled ?? true);
	const [minCount, setMinCount] = useState(initial?.minCount ?? 1);
	const [kinds, setKinds] = useState<GuardDetectorKind[]>(
		initial?.detectors.map((detector) => detector.kind) ?? ["payment_card", "iban"],
	);
	const [keyword, setKeyword] = useState(initial?.detectors.find((d) => d.kind === "keyword")?.keyword ?? "");
	const [pattern, setPattern] = useState(initial?.detectors.find((d) => d.kind === "regex")?.pattern ?? "");
	const [error, setError] = useState("");
	const [saving, setSaving] = useState(false);

	const toggleKind = (kind: GuardDetectorKind, on: boolean) =>
		setKinds((current) => (on ? [...current, kind] : current.filter((entry) => entry !== kind)));

	const save = async () => {
		setSaving(true);
		setError("");
		const detectors: GuardDetector[] = kinds.map((kind) =>
			kind === "keyword" ? { kind, keyword } : kind === "regex" ? { kind, pattern } : { kind },
		);
		try {
			const response = await authFetch(initial ? `/api/guard/rules/${initial.id}` : "/api/guard/rules", {
				method: initial ? "PATCH" : "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ name, scope, action, enabled, minCount, detectors }),
			});
			if (!response.ok) {
				const data = (await response.json().catch(() => null)) as { error?: string } | null;
				throw new Error(data?.error ?? g("guard.error"));
			}
			toast.success(g("guard.ruleSaved"));
			onSaved();
		} catch (saveError) {
			const message = saveError instanceof Error ? saveError.message : g("guard.error");
			setError(message);
			toast.error(message);
			setSaving(false);
		}
	};

	return (
		<div className={`${cardClass} mb-3 space-y-3`}>
			<div className="grid gap-3 sm:grid-cols-2">
				<div>
					<label className={labelClass}>{g("guard.ruleName")}</label>
					<input className={inputClass} value={name} maxLength={120} onChange={(event) => setName(event.target.value)} />
				</div>
				<div>
					<label className={labelClass}>{g("guard.scope")}</label>
					<select className={inputClass} value={scope} onChange={(event) => setScope(event.target.value as GuardScope)}>
						{GUARD_SCOPES.map((entry) => (
							<option key={entry} value={entry}>
								{g(`guard.scope.${entry}` as GuardStringKey)}
							</option>
						))}
					</select>
				</div>
				<div>
					<label className={labelClass}>{g("guard.action")}</label>
					<select className={inputClass} value={action} onChange={(event) => setAction(event.target.value as GuardAction)}>
						{GUARD_ACTIONS.map((entry) => (
							<option key={entry} value={entry}>
								{g(`guard.action.${entry}` as GuardStringKey)}
							</option>
						))}
					</select>
				</div>
				<div>
					<label className={labelClass}>{g("guard.minCount")}</label>
					<input
						className={inputClass}
						type="number"
						min={1}
						max={1000}
						value={minCount}
						onChange={(event) => setMinCount(Number(event.target.value) || 1)}
					/>
				</div>
			</div>
			<div>
				<span className={labelClass}>{g("guard.detectors")}</span>
				<div className="grid gap-1.5 sm:grid-cols-2">
					{GUARD_DETECTOR_KINDS.map((kind) => (
						<label key={kind} className="flex items-center gap-2 text-sm text-fg">
							<Checkbox checked={kinds.includes(kind)} onChange={(event) => toggleKind(kind, event.target.checked)} />
							{g(`guard.detector.${kind}` as GuardStringKey)}
						</label>
					))}
				</div>
			</div>
			{kinds.includes("keyword") && (
				<div>
					<label className={labelClass}>{g("guard.keyword")}</label>
					<input className={inputClass} value={keyword} maxLength={100} onChange={(event) => setKeyword(event.target.value)} />
				</div>
			)}
			{kinds.includes("regex") && (
				<div>
					<label className={labelClass}>{g("guard.pattern")}</label>
					<input className={inputClass} value={pattern} maxLength={200} onChange={(event) => setPattern(event.target.value)} />
				</div>
			)}
			<label className="flex items-center gap-2 text-sm text-fg">
				<Checkbox checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />
				{g("guard.enabled")}
			</label>
			{error && <p role="alert" className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-200">{error}</p>}
			<div className="flex gap-2">
				<button type="button" className={primaryButton} disabled={saving || !name.trim() || !kinds.length} onClick={() => void save()}>
					{g("guard.save")}
				</button>
				<button type="button" className={ghostButton} onClick={onCancel}>
					{g("guard.cancel")}
				</button>
			</div>
		</div>
	);
}
