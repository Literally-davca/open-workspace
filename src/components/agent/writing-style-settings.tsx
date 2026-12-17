"use client";

import { useCallback, useEffect, useState } from "react";
import { useLanguage } from "@/components/language-provider";
import { authFetch } from "@/lib/auth/client";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Select } from "@/components/ui/select";

type Profile = { language: "cs" | "en"; profileText: string; learnConsent: boolean; sampleCount: number; learnedAt: number | null };
type Rule = { id: string; recipient: string; addressForm: string; greeting: string; signOff: string; formalityShift: number; language: string | null; notes: string };

const INPUT = "mt-1 w-full rounded-xl border border-neutral-200 p-2 outline-none focus:border-blue-400";

/**
 * Writing style in the assistant settings: the readable cs/en profiles the
 * user can edit, the consent for learning from sent mail (authored parts
 * only, raw mail is never stored), and per-recipient rules.
 */
export function WritingStyleSettings({ mailboxId }: { mailboxId: string }) {
	const { t } = useLanguage();
	const [profiles, setProfiles] = useState<Profile[]>([]);
	const [rules, setRules] = useState<Rule[]>([]);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [notice, setNotice] = useState<string | null>(null);
	const [draft, setDraft] = useState({ recipient: "", addressForm: "neutral", greeting: "", signOff: "", formalityShift: 0, language: "", notes: "" });

	const load = useCallback(async () => {
		const response = await authFetch("/api/agent/writing-style");
		if (!response.ok) return;
		const data = await response.json() as { profiles: Profile[]; rules: Rule[] };
		setProfiles(data.profiles ?? []);
		setRules(data.rules ?? []);
	}, []);
	useEffect(() => { void load().catch(() => undefined); }, [load]);

	async function post(body: Record<string, unknown>): Promise<Record<string, unknown> | null> {
		setBusy(true);
		setError(null);
		setNotice(null);
		try {
			const response = await authFetch("/api/agent/writing-style", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
			const data = await response.json().catch(() => ({})) as Record<string, unknown>;
			if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : t("agent.style.saveFailed"));
			return data;
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : t("agent.style.saveFailed"));
			return null;
		} finally {
			setBusy(false);
		}
	}

	async function saveProfile(profile: Profile) {
		if (await post({ action: "profile", language: profile.language, profileText: profile.profileText, learnConsent: profile.learnConsent })) {
			setNotice(t("agent.style.saved"));
			await load();
		}
	}

	async function learn() {
		const data = await post({ action: "learn", mailboxId });
		if (!data) return;
		const used = data.used as { cs?: number; en?: number } | undefined;
		setNotice(t("agent.style.learned", { count: (used?.cs ?? 0) + (used?.en ?? 0) }));
		await load();
	}

	async function saveRule() {
		if (!draft.recipient.trim()) return;
		const data = await post({ action: "rule", ...draft, language: draft.language || null });
		if (!data) return;
		setDraft({ recipient: "", addressForm: "neutral", greeting: "", signOff: "", formalityShift: 0, language: "", notes: "" });
		setNotice(t("agent.style.saved"));
		await load();
	}

	return <div className="space-y-4 border-t border-neutral-100 pt-4">
		<div>
			<p className="font-medium">{t("agent.style.title")}</p>
			<p className="text-xs text-neutral-500">{t("agent.style.intro")}</p>
		</div>
		{error && <p role="alert" className="text-xs text-red-600">{error}</p>}
		{notice && <p className="text-xs text-neutral-500">{notice}</p>}
		{profiles.map((profile) => <div key={profile.language} className="space-y-2">
			<label className="block">{t(profile.language === "cs" ? "agent.style.profileCs" : "agent.style.profileEn")}
				<textarea className={`${INPUT} min-h-24`} value={profile.profileText} placeholder={t("agent.style.profilePlaceholder")}
					onChange={(event) => setProfiles((current) => current.map((item) => item.language === profile.language ? { ...item, profileText: event.target.value } : item))} />
			</label>
			<div className="flex items-center justify-between gap-3">
				<span className="text-xs">{t("agent.style.learnConsent")}</span>
				<Switch checked={profile.learnConsent} aria-label={t("agent.style.learnConsent")}
					onCheckedChange={(checked) => setProfiles((current) => current.map((item) => item.language === profile.language ? { ...item, learnConsent: checked } : item))} />
			</div>
			{profile.learnedAt && <p className="text-xs text-neutral-500">{t("agent.style.learnedFrom", { count: profile.sampleCount })}</p>}
			<Button type="button" size="sm" disabled={busy} onClick={() => void saveProfile(profile)}>{t("agent.panel.save")}</Button>
		</div>)}
		<div className="space-y-1">
			<Button type="button" size="sm" variant="outline" disabled={busy || !mailboxId || !profiles.some((profile) => profile.learnConsent)} onClick={() => void learn()}>{t("agent.style.learnNow")}</Button>
			<p className="text-xs text-neutral-500">{t("agent.style.learnNote")}</p>
		</div>
		<div className="space-y-2">
			<p className="font-medium">{t("agent.style.rules")}</p>
			{rules.length === 0 && <p className="text-xs text-neutral-500">{t("agent.style.noRules")}</p>}
			{rules.map((rule) => <div key={rule.id} className="flex items-start justify-between gap-2 rounded-xl bg-neutral-50 p-2 text-xs">
				<span className="min-w-0 break-words"><strong>{rule.recipient}</strong> · {t(`agent.style.address.${rule.addressForm}` as Parameters<typeof t>[0])}
					{rule.greeting && <> · {rule.greeting}</>}{rule.signOff && <> · {rule.signOff}</>}
					{rule.formalityShift !== 0 && <> · {t("agent.style.formality")} {rule.formalityShift > 0 ? "+" : ""}{rule.formalityShift}</>}
					{rule.language && <> · {rule.language}</>}{rule.notes && <> · {rule.notes}</>}</span>
				<button type="button" className="shrink-0 text-red-600 hover:underline" disabled={busy}
					onClick={() => void post({ action: "delete-rule", recipient: rule.recipient }).then((data) => { if (data) void load(); })}>{t("agent.style.deleteRule")}</button>
			</div>)}
			<label className="block text-xs">{t("agent.style.recipient")}
				<input className={INPUT} value={draft.recipient} placeholder="petr@example.cz / *@example.cz / *"
					onChange={(event) => setDraft({ ...draft, recipient: event.target.value })} /></label>
			<div className="grid grid-cols-2 gap-2">
				<label className="block text-xs">{t("agent.style.addressForm")}
					<Select containerClassName="mt-1 flex w-full rounded-xl bg-white" className="p-2" value={draft.addressForm}
						onChange={(event) => setDraft({ ...draft, addressForm: event.target.value })}>
						<option value="neutral">{t("agent.style.address.neutral")}</option>
						<option value="tykani">{t("agent.style.address.tykani")}</option>
						<option value="vykani">{t("agent.style.address.vykani")}</option>
					</Select></label>
				<label className="block text-xs">{t("agent.style.formality")}
					<Select containerClassName="mt-1 flex w-full rounded-xl bg-white" className="p-2" value={String(draft.formalityShift)}
						onChange={(event) => setDraft({ ...draft, formalityShift: Number(event.target.value) })}>
						{[-2, -1, 0, 1, 2].map((value) => <option key={value} value={value}>{value > 0 ? `+${value}` : value}</option>)}
					</Select></label>
				<label className="block text-xs">{t("agent.style.greeting")}
					<input className={INPUT} value={draft.greeting} onChange={(event) => setDraft({ ...draft, greeting: event.target.value })} /></label>
				<label className="block text-xs">{t("agent.style.signOff")}
					<input className={INPUT} value={draft.signOff} onChange={(event) => setDraft({ ...draft, signOff: event.target.value })} /></label>
			</div>
			<label className="block text-xs">{t("agent.style.notes")}
				<input className={INPUT} value={draft.notes} onChange={(event) => setDraft({ ...draft, notes: event.target.value })} /></label>
			<Button type="button" size="sm" disabled={busy || !draft.recipient.trim()} onClick={() => void saveRule()}>{t("agent.style.addRule")}</Button>
		</div>
	</div>;
}
