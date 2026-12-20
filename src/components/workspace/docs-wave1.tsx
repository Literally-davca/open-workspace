"use client";

/**
 * Wave-1 Docs surfaces: document tabs (karty), voice typing and
 * "Help me create". Kept out of docs-editor.tsx; the editor wires state.
 * Tab storage model lives in @/lib/workspace/doc-tabs.
 */

import { useEffect, useRef, useState } from "react";
import { Node as TiptapNode } from "@tiptap/react";
import { Mic, MicOff, Plus, Sparkles, Trash2, X } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import { Checkbox } from "@/design-system";
import { authFetch } from "@/lib/auth/client";
import type { DocTab } from "@/lib/workspace/doc-tabs";

/** i18n fallback for wave-1 keys not yet in the catalogs: t() returns the key itself when missing. */
export function tf(
	t: (key: never, vars?: Record<string, string | number>) => string,
	key: string,
	fallback: string,
	vars?: Record<string, string | number>,
): string {
	const value = t(key as never, vars);
	return value === key
		? fallback.replace(/\{(\w+)\}/g, (whole, name: string) => String(vars?.[name] ?? whole))
		: value;
}

/**
 * A document tab: a section wrapper in the stored HTML. Older clients
 * unwrap unknown sections and keep the blocks, so grouping degrades
 * gracefully instead of losing content.
 */
export const DocTabNode = TiptapNode.create({
	name: "docTab",
	group: "block",
	content: "block+",
	defining: true,
	addAttributes() {
		return {
			tabId: {
				default: null,
				parseHTML: (el: HTMLElement) => el.getAttribute("data-ow-tab"),
				renderHTML: (attrs: { tabId?: string | null }) => (attrs.tabId ? { "data-ow-tab": attrs.tabId } : {}),
			},
			title: {
				default: "",
				parseHTML: (el: HTMLElement) => el.getAttribute("data-ow-tab-title") ?? "",
				renderHTML: (attrs: { title?: string }) => ({ "data-ow-tab-title": attrs.title ?? "" }),
			},
		};
	},
	parseHTML() {
		return [{ tag: "section[data-ow-tab]" }];
	},
	renderHTML({ HTMLAttributes }: { HTMLAttributes: Record<string, unknown> }) {
		return ["section", HTMLAttributes, 0];
	},
});

export function DocsTabsBar({
	tabs,
	activeTabId,
	canWrite,
	onSelect,
	onAdd,
	onRename,
	onRemove,
}: {
	tabs: DocTab[];
	activeTabId: string | null;
	canWrite: boolean;
	onSelect: (tabId: string) => void;
	onAdd: () => void;
	onRename: (tabId: string, title: string) => void;
	onRemove: (tabId: string) => void;
}) {
	const { t } = useLanguage();
	const [renamingId, setRenamingId] = useState<string | null>(null);
	const [draft, setDraft] = useState("");
	if (!tabs.length && !canWrite) return null;
	return (
		<div className="ep-no-print flex items-center gap-1 overflow-x-auto border-b border-line bg-surface px-3 py-1.5" role="tablist" aria-label={tf(t, "docs.tabs.label", "Document tabs")}>
			{tabs.length === 0 && (
				<span className="rounded-full bg-surface-muted px-3 py-1 text-xs font-medium text-fg" role="tab" aria-selected="true">
					{tf(t, "docs.tabs.document", "Document")}
				</span>
			)}
			{tabs.map((tab) => {
				const active = tab.id === activeTabId;
				if (renamingId === tab.id) {
					return (
						<form
							key={tab.id}
							className="flex items-center gap-1"
							onSubmit={(event) => {
								event.preventDefault();
								onRename(tab.id, draft);
								setRenamingId(null);
							}}
						>
							<input
								autoFocus
								value={draft}
								maxLength={80}
								onChange={(event) => setDraft(event.target.value)}
								onBlur={() => setRenamingId(null)}
								aria-label={tf(t, "docs.tabs.rename", "Rename tab")}
								className="w-36 rounded-full border border-line bg-surface px-3 py-1 text-xs text-fg outline-none focus:border-blue-500"
							/>
						</form>
					);
				}
				return (
					<span key={tab.id || "implicit"} className={`group flex shrink-0 items-center rounded-full text-xs font-medium transition-colors ${active ? "bg-blue-600 text-white" : "text-fg-body hover:bg-surface-muted"}`}>
						<button
							type="button"
							role="tab"
							aria-selected={active}
							onClick={() => onSelect(tab.id)}
							onDoubleClick={() => {
								if (!canWrite || !tab.id) return;
								setDraft(tab.title);
								setRenamingId(tab.id);
							}}
							title={canWrite && tab.id ? tf(t, "docs.tabs.renameHint", "Double-click to rename") : tab.title}
							className="max-w-44 truncate rounded-full px-3 py-1"
						>
							{tab.title || tf(t, "docs.tabs.document", "Document")}
						</button>
						{canWrite && tab.id && tabs.filter((entry) => entry.id).length > 1 && (
							<button
								type="button"
								aria-label={tf(t, "docs.tabs.delete", "Delete tab “{title}”", { title: tab.title })}
								title={tf(t, "docs.tabs.delete", "Delete tab “{title}”", { title: tab.title })}
								onClick={() => onRemove(tab.id)}
								className={`mr-1 rounded-full p-0.5 ${active ? "hover:bg-white/20" : "opacity-0 hover:bg-surface-muted group-hover:opacity-100"}`}
							>
								<Trash2 size={12} />
							</button>
						)}
					</span>
				);
			})}
			{canWrite && (
				<button
					type="button"
					onClick={onAdd}
					className="flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium text-fg-muted transition-colors hover:bg-surface-muted hover:text-fg"
				>
					<Plus size={13} />{tf(t, "docs.tabs.add", "Add tab")}
				</button>
			)}
		</div>
	);
}

// ---------------------------------------------------------------------------
// Voice typing (Web Speech API)
// ---------------------------------------------------------------------------

type SpeechRecognitionLike = {
	lang: string;
	continuous: boolean;
	interimResults: boolean;
	start: () => void;
	stop: () => void;
	onresult: ((event: SpeechResultEventLike) => void) | null;
	onerror: ((event: { error?: string }) => void) | null;
	onend: (() => void) | null;
};
type SpeechResultEventLike = {
	resultIndex: number;
	results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>;
};

function speechRecognitionCtor(): (new () => SpeechRecognitionLike) | null {
	if (typeof window === "undefined") return null;
	const w = window as unknown as Record<string, unknown>;
	return (w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null) as (new () => SpeechRecognitionLike) | null;
}

/**
 * Voice typing in Czech via the browser's Web Speech API. Recognition is
 * done by the browser vendor (in Chrome the audio goes to Google's
 * servers), never by this app's server — the user sees that warning and
 * confirms before the microphone opens.
 */
export function VoiceTypingButton({ disabled, onTranscript }: { disabled: boolean; onTranscript: (text: string) => void }) {
	const { t, locale } = useLanguage();
	const [open, setOpen] = useState(false);
	const [listening, setListening] = useState(false);
	const [interim, setInterim] = useState("");
	const [error, setError] = useState<string | null>(null);
	const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
	const supported = speechRecognitionCtor() !== null;
	const lang = locale.startsWith("cs") ? "cs-CZ" : locale;

	useEffect(() => () => {
		recognitionRef.current?.stop();
		recognitionRef.current = null;
	}, []);

	function stop() {
		recognitionRef.current?.stop();
		recognitionRef.current = null;
		setListening(false);
		setInterim("");
	}

	function start() {
		const Ctor = speechRecognitionCtor();
		if (!Ctor) return;
		setError(null);
		const recognition = new Ctor();
		recognition.lang = lang;
		recognition.continuous = true;
		recognition.interimResults = true;
		recognition.onresult = (event) => {
			let interimText = "";
			for (let index = event.resultIndex; index < event.results.length; index += 1) {
				const result = event.results[index];
				const transcript = result[0]?.transcript ?? "";
				if (result.isFinal) {
					if (transcript.trim()) onTranscript(transcript.trim());
				} else {
					interimText += transcript;
				}
			}
			setInterim(interimText);
		};
		recognition.onerror = (event) => {
			setError(event.error === "not-allowed" || event.error === "service-not-allowed"
				? tf(t, "docs.voice.micDenied", "Microphone access was denied. Allow it in the browser to use voice typing.")
				: tf(t, "docs.voice.failed", "Voice recognition stopped with an error."));
			stop();
		};
		recognition.onend = () => {
			setListening(false);
			setInterim("");
			recognitionRef.current = null;
		};
		recognitionRef.current = recognition;
		try {
			recognition.start();
			setListening(true);
		} catch {
			setError(tf(t, "docs.voice.failed", "Voice recognition stopped with an error."));
		}
	}

	return (
		<span className="relative inline-flex">
			<button
				type="button"
				disabled={disabled}
				onClick={() => setOpen((value) => !value)}
				aria-pressed={listening}
				title={tf(t, "docs.voice.title", "Voice typing")}
				aria-label={tf(t, "docs.voice.title", "Voice typing")}
				className={`inline-flex whitespace-nowrap rounded-full border border-line p-1.5 transition-colors hover:bg-surface-muted disabled:opacity-40 ${listening ? "bg-red-50 text-red-600 dark:bg-red-950/40" : "text-fg-body"}`}
			>
				{listening ? <MicOff size={14} /> : <Mic size={14} />}
			</button>
			{open && (
				<div className="absolute right-0 top-full z-[300] mt-2 w-80 rounded-2xl border border-line bg-surface p-4 shadow-2xl" role="dialog" aria-label={tf(t, "docs.voice.title", "Voice typing")}>
					<div className="mb-2 flex items-center justify-between">
						<h3 className="text-sm font-semibold text-fg">{tf(t, "docs.voice.title", "Voice typing")} ({lang})</h3>
						<button type="button" aria-label={t("navigation.close")} onClick={() => { stop(); setOpen(false); }} className="rounded-full p-1 text-fg-muted hover:bg-surface-muted">
							<X size={14} />
						</button>
					</div>
					{!supported ? (
						<p className="text-sm text-fg-body">
							{tf(t, "docs.voice.unsupported", "This browser does not support the Web Speech API. Voice typing works in Chrome and Edge.")}
						</p>
					) : (
						<>
							<p role="note" className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-xs leading-relaxed text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
								{tf(t, "docs.voice.warning", "Recognition runs through your browser vendor, not this server: in Chrome your voice is sent to Google for transcription. Only continue if that is acceptable for this document.")}
							</p>
							{error && <p role="alert" className="mb-2 text-xs text-red-600">{error}</p>}
							{listening && (
								<p className="mb-2 min-h-5 text-sm text-fg-muted" aria-live="polite">
									{interim || tf(t, "docs.voice.listening", "Listening… speak now.")}
								</p>
							)}
							<button
								type="button"
								onClick={() => (listening ? stop() : start())}
								className={`w-full rounded-lg px-3.5 py-2 text-sm font-semibold text-white ${listening ? "bg-red-600 hover:bg-red-700" : "bg-blue-600 hover:bg-blue-700"}`}
							>
								{listening
									? tf(t, "docs.voice.stop", "Stop dictation")
									: tf(t, "docs.voice.start", "I understand, start dictation")}
							</button>
						</>
					)}
				</div>
			)}
		</span>
	);
}

// ---------------------------------------------------------------------------
// Help me create
// ---------------------------------------------------------------------------

type SourcePick = { id: string; name: string };
type HelpResult = {
	html: string;
	text: string;
	citations: { index: number; sourceId: string; name: string }[];
};

export function HelpMeCreateDialog({
	fileId,
	open,
	onClose,
	onInsert,
}: {
	fileId: string;
	open: boolean;
	onClose: () => void;
	onInsert: (html: string) => void;
}) {
	const { t, locale } = useLanguage();
	const [prompt, setPrompt] = useState("");
	const [query, setQuery] = useState("");
	const [results, setResults] = useState<SourcePick[]>([]);
	const [selected, setSelected] = useState<SourcePick[]>([]);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [result, setResult] = useState<HelpResult | null>(null);

	useEffect(() => {
		if (!open) return;
		const needle = query.trim();
		const timer = setTimeout(() => {
			void authFetch(`/api/workspace/file-mentions?q=${encodeURIComponent(needle)}`, { redirectOnUnauthorized: false })
				.then(async (response) => {
					if (!response.ok) return;
					const data = await response.json().catch(() => ({})) as {
						items?: { id: string; name?: string; kind?: string; accessible?: boolean }[];
						files?: { id: string; name?: string; kind?: string; accessible?: boolean }[];
					};
					const rows = data.items ?? data.files ?? [];
					setResults(rows
						.filter((row) => row.accessible !== false && row.kind !== "folder" && row.id !== fileId && row.name)
						.map((row) => ({ id: row.id, name: row.name as string })));
				})
				.catch(() => undefined);
		}, 250);
		return () => clearTimeout(timer);
	}, [open, query, fileId]);

	if (!open) return null;

	async function generate() {
		setBusy(true);
		setError(null);
		setResult(null);
		try {
			const response = await authFetch(`/api/workspace/files/${encodeURIComponent(fileId)}/help-me-create`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ prompt: prompt.trim(), sourceIds: selected.map((source) => source.id), locale }),
			});
			const data = await response.json().catch(() => ({})) as Partial<HelpResult> & { error?: string };
			if (!response.ok || !data.html) throw new Error(data.error ?? "provider_failed");
			setResult({ html: data.html, text: data.text ?? "", citations: data.citations ?? [] });
		} catch (caught) {
			const code = caught instanceof Error ? caught.message : "";
			setError(code === "disabled" || code === "not_configured"
				? tf(t, "docs.helpMeCreate.notConfigured", "AI is not configured on this server.")
				: code === "no_readable_sources"
					? tf(t, "docs.helpMeCreate.noReadable", "None of the selected sources has readable text.")
					: code === "rate_limited"
						? tf(t, "docs.helpMeCreate.rateLimited", "Too many AI requests. Try again in a moment.")
						: tf(t, "docs.helpMeCreate.failed", "AI could not create a draft. Try again."));
		} finally {
			setBusy(false);
		}
	}

	return (
		<div className="fixed inset-0 z-[300] flex items-center justify-center bg-black/45 p-4 backdrop-blur-[1px]" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
			<div className="ep-palette-in flex max-h-[90dvh] w-full max-w-xl flex-col gap-3 overflow-y-auto rounded-2xl border border-line bg-surface p-5 shadow-2xl" role="dialog" aria-label={tf(t, "docs.helpMeCreate.title", "Help me create")}>
				<div className="flex items-center justify-between">
					<h3 className="flex items-center gap-2 text-base font-semibold text-fg">
						<Sparkles size={16} />{tf(t, "docs.helpMeCreate.title", "Help me create")}
					</h3>
					<button type="button" aria-label={t("navigation.close")} onClick={onClose} className="rounded-full p-1 text-fg-muted hover:bg-surface-muted">
						<X size={15} />
					</button>
				</div>
				<p className="text-sm text-fg-body">
					{tf(t, "docs.helpMeCreate.onlySelected", "The AI uses only the sources you select below and cites them as [S1], [S2], … Nothing is inserted until you confirm the draft.")}
				</p>
				<label className="text-sm font-medium text-fg">
					{tf(t, "docs.helpMeCreate.prompt", "What should it draft?")}
					<textarea
						value={prompt}
						onChange={(event) => setPrompt(event.target.value)}
						maxLength={2000}
						rows={3}
						className="mt-1 w-full rounded-lg border border-line bg-surface-subtle px-3 py-2 text-sm font-normal text-fg outline-none focus:border-blue-500"
					/>
				</label>
				<div>
					<p className="mb-1 text-sm font-medium text-fg">
						{tf(t, "docs.helpMeCreate.sources", "Sources ({count}/8)", { count: selected.length })}
					</p>
					{selected.length > 0 && (
						<div className="mb-2 flex flex-wrap gap-1.5">
							{selected.map((source, index) => (
								<span key={source.id} className="flex items-center gap-1 rounded-full bg-blue-600/10 px-2.5 py-1 text-xs font-medium text-blue-700 dark:text-blue-300">
									[S{index + 1}] {source.name}
									<button
										type="button"
										aria-label={tf(t, "docs.helpMeCreate.removeSource", "Remove source {name}", { name: source.name })}
										onClick={() => setSelected(selected.filter((entry) => entry.id !== source.id))}
									>
										<X size={12} />
									</button>
								</span>
							))}
						</div>
					)}
					<input
						value={query}
						onChange={(event) => setQuery(event.target.value)}
						placeholder={tf(t, "docs.helpMeCreate.searchSources", "Search your files to add a source…")}
						aria-label={tf(t, "docs.helpMeCreate.searchSources", "Search your files to add a source…")}
						className="w-full rounded-lg border border-line bg-surface-subtle px-3 py-2 text-sm text-fg outline-none focus:border-blue-500"
					/>
					<ul className="mt-1 max-h-40 overflow-y-auto">
						{results.filter((row) => !selected.some((entry) => entry.id === row.id)).slice(0, 10).map((row) => (
							<li key={row.id}>
								<button
									type="button"
									disabled={selected.length >= 8}
									onClick={() => setSelected([...selected, row])}
									className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm text-fg-body hover:bg-surface-muted disabled:opacity-40"
								>
									<Plus size={13} /><span className="truncate">{row.name}</span>
								</button>
							</li>
						))}
					</ul>
				</div>
				{error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950/40 dark:text-red-300">{error}</p>}
				{result && (
					<div className="rounded-xl bg-surface-muted p-3">
						<p className="mb-1 text-xs font-semibold uppercase tracking-wide text-fg-muted">
							{tf(t, "docs.helpMeCreate.draft", "Draft")}
						</p>
						<div className="max-h-56 overflow-y-auto whitespace-pre-wrap text-sm text-fg-body">{result.text}</div>
						{result.citations.length > 0 && (
							<ul className="mt-2 space-y-0.5 border-t border-line pt-2 text-xs text-fg-muted">
								{result.citations.map((citation) => (
									<li key={citation.index}>[S{citation.index}] {citation.name}</li>
								))}
							</ul>
						)}
						<label className="mt-2 flex items-center gap-2 text-xs text-fg-muted">
							<Checkbox checked readOnly /> {tf(t, "docs.helpMeCreate.citationsChecked", "Citations were checked against your selected sources.")}
						</label>
					</div>
				)}
				<div className="flex justify-end gap-2">
					<button type="button" onClick={onClose} className="rounded-lg px-3.5 py-1.5 text-sm font-medium text-fg-muted hover:bg-surface-muted">
						{t("common.cancel")}
					</button>
					{result ? (
						<button
							type="button"
							onClick={() => { onInsert(result.html); onClose(); }}
							className="rounded-lg bg-blue-600 px-3.5 py-1.5 text-sm font-semibold text-white hover:bg-blue-700"
						>
							{tf(t, "docs.helpMeCreate.insert", "Insert draft")}
						</button>
					) : (
						<button
							type="button"
							disabled={busy || !prompt.trim() || selected.length === 0}
							onClick={() => void generate()}
							className="rounded-lg bg-blue-600 px-3.5 py-1.5 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-40"
						>
							{busy ? tf(t, "docs.helpMeCreate.generating", "Drafting…") : tf(t, "docs.helpMeCreate.generate", "Create draft")}
						</button>
					)}
				</div>
			</div>
		</div>
	);
}
