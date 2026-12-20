"use client";

/**
 * Slides wave-1 dialogs: AI deck edit (prompt + explicitly selected
 * sources only + change overview before applying; undo lives in the
 * editor), presenting directly in Meet, and unlocking a password-encrypted
 * PPTX (password used once, never stored). Strings come from wave1-i18n.
 */

import { useState } from "react";
import { Checkbox } from "@/design-system";
import { useLanguage } from "@/components/language-provider";
import { authFetch } from "@/lib/auth/client";
import type { SlideItem } from "@/lib/workspace/files";
import type { SlideChange } from "@/lib/workspace/slides-wave1";
import { wave1Text, type Wave1StringKey } from "@/lib/workspace/wave1-i18n";

export type SlidesWave1DialogKind = "ai" | "meet" | "unlock";

const inputClass =
	"w-full rounded-lg border border-line bg-surface-subtle px-3 py-2 text-sm text-fg outline-none focus:border-amber-500";
const labelClass = "block space-y-1 text-xs font-medium text-fg-muted";
const cancelClass =
	"whitespace-nowrap rounded-lg px-3.5 py-1.5 text-xs font-medium text-fg-muted hover:bg-surface-muted";
const primaryClass =
	"whitespace-nowrap rounded-lg bg-amber-500 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-amber-600 disabled:opacity-40";

async function callSlidesWave1(fileId: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
	const res = await authFetch(`/api/workspace/files/${encodeURIComponent(fileId)}/slides-wave1`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
	});
	const data = (await res.json().catch(() => null)) as (Record<string, unknown> & { error?: string }) | null;
	if (!res.ok || !data || data.error) throw new Error(data?.error ?? "provider_failed");
	return data;
}

function DialogShell({
	title,
	onClose,
	children,
}: {
	title: string;
	onClose: () => void;
	children: React.ReactNode;
}) {
	return (
		<div
			className="fixed inset-0 z-[300] flex items-center justify-center bg-black/45 p-4 backdrop-blur-[1px]"
			onMouseDown={(e) => {
				if (e.target === e.currentTarget) onClose();
			}}
		>
			<div className="ep-palette-in max-h-full w-full max-w-lg space-y-4 overflow-y-auto rounded-2xl border border-line bg-surface p-5 shadow-2xl">
				<h3 className="text-base font-semibold text-fg">{title}</h3>
				{children}
			</div>
		</div>
	);
}

export function SlidesWave1Dialog({
	kind,
	fileId,
	title,
	slides,
	onApplyDeck,
	onStartPresenting,
	onUnlocked,
	onClose,
}: {
	kind: SlidesWave1DialogKind;
	fileId: string;
	title: string;
	slides: SlideItem[];
	/** Applies a confirmed AI proposal; the editor keeps the undo copy. */
	onApplyDeck: (next: SlideItem[]) => void;
	onStartPresenting: () => void;
	onUnlocked: (next: SlideItem[]) => void;
	onClose: () => void;
}) {
	const { locale } = useLanguage();
	const w = (key: Wave1StringKey, vars?: Record<string, string | number>) => wave1Text(locale, key, vars);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [notice, setNotice] = useState<string | null>(null);
	const fail = (err: unknown) =>
		setError(w("sheets.wave1.failed", { error: err instanceof Error ? err.message : "provider_failed" }));

	/* ------------------------------------------------------------------ ai */
	const [prompt, setPrompt] = useState("");
	const [sourceDeck, setSourceDeck] = useState(true);
	const [sourceNotes, setSourceNotes] = useState(false);
	const [sourceFiles, setSourceFiles] = useState("");
	const [proposal, setProposal] = useState<{ summary: string; slides: SlideItem[]; changes: SlideChange[] } | null>(
		null,
	);

	async function runAi() {
		setBusy(true);
		setError(null);
		setProposal(null);
		try {
			const data = await callSlidesWave1(fileId, {
				kind: "ai-deck",
				prompt: prompt.trim(),
				locale,
				slides,
				sources: {
					deck: sourceDeck,
					notes: sourceNotes,
					fileIds: sourceFiles
						.split(/\s+/)
						.map((entry) => entry.trim())
						.filter(Boolean)
						.slice(0, 5),
				},
			});
			setProposal({
				summary: typeof data.summary === "string" ? data.summary : "",
				slides: data.slides as SlideItem[],
				changes: (data.changes as SlideChange[]) ?? [],
			});
		} catch (err) {
			fail(err);
		} finally {
			setBusy(false);
		}
	}

	function changeLabel(change: SlideChange): string {
		switch (change.kind) {
			case "added":
				return w("slides.wave1.changeAdded", { number: change.index + 1, title: change.title });
			case "removed":
				return w("slides.wave1.changeRemoved", { number: change.index + 1, title: change.title });
			case "edited":
				return w("slides.wave1.changeEdited", {
					number: change.index + 1,
					title: change.title,
					fields: change.fields.join(", "),
				});
			case "moved":
				return w("slides.wave1.changeMoved");
		}
	}

	/* ---------------------------------------------------------------- meet */
	async function presentInMeet() {
		setBusy(true);
		setError(null);
		try {
			const data = await callSlidesWave1(fileId, { kind: "meet-present", title: title || "Presentation" });
			const joinPath = typeof data.joinPath === "string" ? data.joinPath : "";
			const joinUrl = `${window.location.origin}${joinPath}`;
			await navigator.clipboard?.writeText(joinUrl).catch(() => undefined);
			setNotice(w("slides.wave1.meetLinkCopied", { url: joinUrl }));
			window.open(joinUrl, "_blank", "noopener");
			onStartPresenting();
		} catch (err) {
			fail(err);
		} finally {
			setBusy(false);
		}
	}

	/* -------------------------------------------------------------- unlock */
	const [password, setPassword] = useState("");
	async function unlock() {
		setBusy(true);
		setError(null);
		try {
			const data = await callSlidesWave1(fileId, { kind: "unlock-pptx", password });
			setPassword("");
			onUnlocked(data.slides as SlideItem[]);
			onClose();
		} catch (err) {
			setPassword("");
			setError(
				err instanceof Error && err.message === "wrong_password"
					? w("slides.wave1.unlockWrong")
					: w("sheets.wave1.failed", { error: err instanceof Error ? err.message : "provider_failed" }),
			);
		} finally {
			setBusy(false);
		}
	}

	const messages = (
		<>
			{error && <p className="text-xs font-medium text-red-600">{error}</p>}
			{notice && <p className="break-all text-xs font-medium text-emerald-600">{notice}</p>}
		</>
	);

	if (kind === "unlock") {
		return (
			<DialogShell title={w("slides.wave1.unlockPptx")} onClose={onClose}>
				<p className="text-xs text-fg-muted">{w("slides.wave1.unlockHint")}</p>
				<label className={labelClass}>
					{w("slides.wave1.unlockPassword")}
					<input
						type="password"
						autoComplete="off"
						className={inputClass}
						value={password}
						onChange={(e) => setPassword(e.target.value)}
						onKeyDown={(e) => {
							if (e.key === "Enter" && password && !busy) void unlock();
						}}
					/>
				</label>
				{messages}
				<div className="flex justify-end gap-2">
					<button type="button" className={cancelClass} onClick={onClose}>
						{w("common.wave1.cancel")}
					</button>
					<button type="button" className={primaryClass} disabled={busy || !password} onClick={() => void unlock()}>
						{busy ? w("sheets.wave1.busy") : w("slides.wave1.unlockOpen")}
					</button>
				</div>
			</DialogShell>
		);
	}

	if (kind === "meet") {
		return (
			<DialogShell title={w("slides.wave1.presentMeet")} onClose={onClose}>
				<p className="text-xs text-fg-muted">{w("slides.wave1.presentMeetHint")}</p>
				{messages}
				<div className="flex justify-end gap-2">
					<button type="button" className={cancelClass} onClick={onClose}>
						{w("common.wave1.cancel")}
					</button>
					<button type="button" className={primaryClass} disabled={busy} onClick={() => void presentInMeet()}>
						{busy ? w("sheets.wave1.busy") : w("slides.wave1.presentMeetOpen")}
					</button>
				</div>
			</DialogShell>
		);
	}

	return (
		<DialogShell title={w("slides.wave1.aiDeck")} onClose={onClose}>
			<p className="text-xs text-fg-muted">{w("slides.wave1.aiDeckHint")}</p>
			<label className={labelClass}>
				{w("slides.wave1.aiPrompt")}
				<textarea className={inputClass} rows={3} value={prompt} onChange={(e) => setPrompt(e.target.value)} />
			</label>
			<fieldset className="space-y-2">
				<legend className="text-xs font-medium text-fg-muted">{w("slides.wave1.aiSources")}</legend>
				<label className="flex items-center gap-2 text-sm text-fg-body">
					<Checkbox checked={sourceDeck} onChange={(e) => setSourceDeck(e.target.checked)} />
					{w("slides.wave1.aiSourceDeck")}
				</label>
				<label className="flex items-center gap-2 text-sm text-fg-body">
					<Checkbox
						checked={sourceNotes}
						disabled={!sourceDeck}
						onChange={(e) => setSourceNotes(e.target.checked)}
					/>
					{w("slides.wave1.aiSourceNotes")}
				</label>
				<label className={labelClass}>
					{w("slides.wave1.aiSourceFiles")}
					<textarea
						className={`${inputClass} font-mono`}
						rows={2}
						value={sourceFiles}
						onChange={(e) => setSourceFiles(e.target.value)}
					/>
				</label>
			</fieldset>
			{proposal && (
				<div className="space-y-2 rounded-xl border border-line bg-surface-subtle p-3 text-sm">
					{proposal.summary && (
						<>
							<p className="text-xs font-semibold text-fg-muted">{w("slides.wave1.aiSummary")}</p>
							<p className="text-fg">{proposal.summary}</p>
						</>
					)}
					<p className="text-xs font-semibold text-fg-muted">{w("slides.wave1.aiChanges")}</p>
					{proposal.changes.length === 0 ? (
						<p className="text-fg-body">{w("slides.wave1.aiNoChanges")}</p>
					) : (
						<ul className="list-disc space-y-0.5 pl-5 text-xs text-fg-body">
							{proposal.changes.map((change, i) => (
								<li key={i}>{changeLabel(change)}</li>
							))}
						</ul>
					)}
				</div>
			)}
			{messages}
			<div className="flex justify-end gap-2">
				<button type="button" className={cancelClass} onClick={onClose}>
					{w("common.wave1.cancel")}
				</button>
				{proposal ? (
					<button
						type="button"
						className={primaryClass}
						disabled={proposal.changes.length === 0}
						onClick={() => {
							onApplyDeck(proposal.slides);
							onClose();
						}}
					>
						{w("slides.wave1.aiApply")}
					</button>
				) : (
					<button
						type="button"
						className={primaryClass}
						disabled={busy || !prompt.trim() || (!sourceDeck && !sourceFiles.trim())}
						onClick={() => void runAi()}
					>
						{busy ? w("sheets.wave1.busy") : w("slides.wave1.aiAsk")}
					</button>
				)}
			</div>
		</DialogShell>
	);
}
