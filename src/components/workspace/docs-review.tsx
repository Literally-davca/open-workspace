"use client";

/**
 * Docs review UI: find & replace bar (with in-document highlighting),
 * suggesting-mode composer and the suggestions panel. Kept out of
 * docs-editor.tsx so the editor file only wires state; all matching/diff
 * logic lives in @/lib/workspace/doc-review.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Extension, type Editor } from "@tiptap/react";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { ChevronDown, ChevronLeft, ChevronRight, X } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import { Checkbox } from "@/design-system";
import { authFetch } from "@/lib/auth/client";
import {
	anchorLabel,
	findMatches,
	type CommentAnchor,
	type FindOptions,
	type Suggestion,
	type TextRange,
} from "@/lib/workspace/doc-review";

// ---------------------------------------------------------------------------
// Searching inside the TipTap document
// ---------------------------------------------------------------------------

type SearchState = { ranges: TextRange[]; active: number };

const searchPluginKey = new PluginKey<SearchState>("ep-doc-search");

/** Decorations for find matches; driven by setSearchHighlights(). */
export const SearchHighlight = Extension.create({
	name: "epDocSearch",
	addProseMirrorPlugins() {
		return [
			new Plugin<SearchState>({
				key: searchPluginKey,
				state: {
					init: () => ({ ranges: [], active: -1 }),
					apply(tr, value) {
						const meta = tr.getMeta(searchPluginKey) as SearchState | undefined;
						if (meta) return meta;
						if (!tr.docChanged) return value;
						return {
							active: value.active,
							ranges: value.ranges
								.map((range) => ({ from: tr.mapping.map(range.from), to: tr.mapping.map(range.to) }))
								.filter((range) => range.to > range.from),
						};
					},
				},
				props: {
					decorations(state) {
						const search = searchPluginKey.getState(state);
						if (!search || search.ranges.length === 0) return null;
						return DecorationSet.create(
							state.doc,
							search.ranges.map((range, index) =>
								Decoration.inline(range.from, range.to, {
									class: index === search.active ? "ep-search-match-active" : "ep-search-match",
									style:
										index === search.active
											? "background:#f59e0b;color:#111827;border-radius:2px"
											: "background:#fde68a;color:#111827;border-radius:2px",
								}),
							),
						);
					},
				},
			}),
		];
	},
});

export function setSearchHighlights(editor: Editor, ranges: TextRange[], active: number) {
	editor.view.dispatch(editor.state.tr.setMeta(searchPluginKey, { ranges, active } satisfies SearchState));
}

/**
 * Document text plus a char -> ProseMirror position map, so matches that
 * span differently-formatted runs are still found. Block boundaries become
 * "\n" (unmapped), which also stops matches leaking across paragraphs.
 */
export function editorTextMap(editor: Editor): { text: string; positions: (number | null)[] } {
	let text = "";
	const positions: (number | null)[] = [];
	let lastEnd: number | null = null;
	editor.state.doc.descendants((node, pos) => {
		if (!node.isText || !node.text) return;
		if (lastEnd !== null && pos > lastEnd) {
			text += "\n";
			positions.push(null);
		}
		for (let i = 0; i < node.text.length; i++) positions.push(pos + i);
		text += node.text;
		lastEnd = pos + node.text.length;
	});
	return { text, positions };
}

/** Match ranges in ProseMirror positions. */
export function findInEditor(editor: Editor, query: string, options: FindOptions = {}): TextRange[] {
	const { text, positions } = editorTextMap(editor);
	return findMatches(text, query, options)
		.map((range) => {
			const from = positions[range.from];
			const last = positions[range.to - 1];
			if (from === null || from === undefined || last === null || last === undefined) return null;
			return { from, to: last + 1 };
		})
		.filter((range): range is TextRange => range !== null);
}

export function selectEditorRange(editor: Editor, range: TextRange) {
	editor.chain().focus().setTextSelection(range).scrollIntoView().run();
}

/** Replaces a range with plain text, keeping the formatting at its start. */
export function replaceEditorRange(editor: Editor, range: TextRange, replacement: string) {
	editor.view.dispatch(editor.state.tr.insertText(replacement, range.from, range.to).scrollIntoView());
	editor.commands.focus();
}

/** Finds the passage a suggestion/anchor refers to, preferring anchor context. */
export function locateInEditor(
	editor: Editor,
	original: string,
	anchor?: CommentAnchor | null,
): TextRange | null {
	if (!original) return null;
	const ranges = findInEditor(editor, original, { caseSensitive: true });
	if (ranges.length === 0) return null;
	const prefix = anchor?.kind === "text" ? anchor.prefix : undefined;
	if (prefix && ranges.length > 1) {
		const { text, positions } = editorTextMap(editor);
		const withContext = ranges.find((range) => {
			const charIndex = positions.indexOf(range.from);
			return charIndex > 0 && text.slice(Math.max(0, charIndex - prefix.length - 1), charIndex).includes(prefix);
		});
		if (withContext) return withContext;
	}
	return ranges[0]!;
}

/**
 * Applies an accepted suggestion to the open document. Returns false when
 * the original passage is gone (stale suggestion) — nothing is changed then.
 */
export function applySuggestionInEditor(
	editor: Editor,
	suggestion: { original: string; replacement: string; anchor?: CommentAnchor | null },
): boolean {
	if (suggestion.original) {
		const range = locateInEditor(editor, suggestion.original, suggestion.anchor);
		if (!range) return false;
		replaceEditorRange(editor, range, suggestion.replacement);
		return true;
	}
	const quote = suggestion.anchor?.kind === "text" ? suggestion.anchor.quote : undefined;
	if (!quote) return false;
	const range = locateInEditor(editor, quote, suggestion.anchor);
	if (!range) return false;
	replaceEditorRange(editor, { from: range.to, to: range.to }, suggestion.replacement);
	return true;
}

/** Whether applySuggestionInEditor would succeed, without changing anything. */
export function canApplySuggestion(
	editor: Editor,
	suggestion: { original: string; replacement: string; anchor?: CommentAnchor | null },
): boolean {
	if (suggestion.original) return locateInEditor(editor, suggestion.original, suggestion.anchor) !== null;
	const quote = suggestion.anchor?.kind === "text" ? suggestion.anchor.quote : undefined;
	return quote ? locateInEditor(editor, quote, suggestion.anchor) !== null : false;
}

// ---------------------------------------------------------------------------
// Find & replace bar
// ---------------------------------------------------------------------------

export function FindReplaceBar({
	editor,
	canWrite,
	initialQuery,
	onClose,
}: {
	editor: Editor;
	canWrite: boolean;
	initialQuery: string;
	onClose: () => void;
}) {
	const { t } = useLanguage();
	const [query, setQuery] = useState(initialQuery);
	const [replacement, setReplacement] = useState("");
	const [caseSensitive, setCaseSensitive] = useState(false);
	const [wholeWord, setWholeWord] = useState(false);
	const [active, setActive] = useState(0);
	const [docVersion, setDocVersion] = useState(0);
	const [message, setMessage] = useState<string | null>(null);
	const queryRef = useRef<HTMLInputElement | null>(null);

	useEffect(() => {
		queryRef.current?.focus();
		queryRef.current?.select();
	}, []);

	useEffect(() => {
		const onUpdate = () => setDocVersion((v) => v + 1);
		editor.on("update", onUpdate);
		return () => {
			editor.off("update", onUpdate);
		};
	}, [editor]);

	const matches = useMemo(
		() => (query ? findInEditor(editor, query, { caseSensitive, wholeWord }) : []),
		// docVersion re-runs the search after every edit.
		// eslint-disable-next-line react-hooks/exhaustive-deps
		[editor, query, caseSensitive, wholeWord, docVersion],
	);
	const activeIndex = matches.length === 0 ? -1 : Math.min(active, matches.length - 1);

	useEffect(() => {
		setSearchHighlights(editor, matches, activeIndex);
	}, [editor, matches, activeIndex]);

	useEffect(
		() => () => {
			setSearchHighlights(editor, [], -1);
		},
		[editor],
	);

	const goTo = useCallback(
		(index: number) => {
			if (matches.length === 0) return;
			const next = ((index % matches.length) + matches.length) % matches.length;
			setActive(next);
			selectEditorRange(editor, matches[next]!);
			// Keep typing in the find box while the match scrolls into view.
			queryRef.current?.focus();
		},
		[editor, matches],
	);

	const replaceActive = useCallback(() => {
		if (!canWrite || activeIndex < 0) return;
		replaceEditorRange(editor, matches[activeIndex]!, replacement);
		setMessage(null);
		queryRef.current?.focus();
	}, [activeIndex, canWrite, editor, matches, replacement]);

	const replaceAll = useCallback(() => {
		if (!canWrite || matches.length === 0) return;
		const tr = editor.state.tr;
		for (const range of [...matches].reverse()) {
			tr.insertText(replacement, range.from, range.to);
		}
		editor.view.dispatch(tr);
		setMessage(t("docs.replacedCount", { count: matches.length }));
		setActive(0);
		queryRef.current?.focus();
	}, [canWrite, editor, matches, replacement, t]);

	const inputClass =
		"min-w-0 flex-1 rounded-lg border border-line bg-surface-subtle px-2.5 py-1.5 text-xs text-fg outline-none transition-colors focus:border-blue-500";
	const buttonClass =
		"whitespace-nowrap rounded-lg px-2.5 py-1.5 text-xs font-medium text-fg-body transition-colors hover:bg-surface-muted active:scale-[0.97] motion-reduce:transition-none disabled:opacity-40";

	return (
		<div
			role="search"
			aria-label={t("docs.findReplace")}
			className="ep-popover-in ep-no-print absolute right-4 top-3 z-40 w-[min(24rem,calc(100%-2rem))] space-y-2 rounded-2xl border border-line bg-surface p-3 shadow-xl"
			onKeyDown={(e) => {
				if (e.key === "Escape") onClose();
			}}
		>
			<div className="flex items-center gap-1.5">
				<input
					ref={queryRef}
					value={query}
					onChange={(e) => {
						setQuery(e.target.value);
						setActive(0);
						setMessage(null);
					}}
					onKeyDown={(e) => {
						if (e.key === "Enter") {
							e.preventDefault();
							goTo(activeIndex + (e.shiftKey ? -1 : 1));
						}
					}}
					placeholder={t("docs.find")}
					aria-label={t("docs.find")}
					className={inputClass}
				/>
				<span className="min-w-14 text-center text-[11px] tabular-nums text-fg-muted" aria-live="polite">
					{query
						? matches.length === 0
							? t("docs.noMatches")
							: t("docs.matches", { current: activeIndex + 1, total: matches.length })
						: ""}
				</span>
				<button type="button" onClick={() => goTo(activeIndex - 1)} disabled={matches.length === 0} title={t("docs.previousMatch")} aria-label={t("docs.previousMatch")} className={buttonClass}>
					<ChevronLeft size={14} />
				</button>
				<button type="button" onClick={() => goTo(activeIndex + 1)} disabled={matches.length === 0} title={t("docs.nextMatch")} aria-label={t("docs.nextMatch")} className={buttonClass}>
					<ChevronRight size={14} />
				</button>
				<button type="button" onClick={onClose} title={t("navigation.close")} aria-label={t("navigation.close")} className={buttonClass}>
					<X size={14} />
				</button>
			</div>
			{canWrite && (
				<div className="flex items-center gap-1.5">
					<input
						value={replacement}
						onChange={(e) => setReplacement(e.target.value)}
						onKeyDown={(e) => {
							if (e.key === "Enter") {
								e.preventDefault();
								replaceActive();
							}
						}}
						placeholder={t("docs.replaceWith")}
						aria-label={t("docs.replaceWith")}
						className={inputClass}
					/>
					<button type="button" onClick={replaceActive} disabled={matches.length === 0} className={buttonClass}>
						{t("docs.replace")}
					</button>
					<button type="button" onClick={replaceAll} disabled={matches.length === 0} className={buttonClass}>
						{t("docs.replaceAll")}
					</button>
				</div>
			)}
			<div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-fg-muted">
				<label className="flex items-center gap-1.5">
					<Checkbox checked={caseSensitive} onChange={(e) => { setCaseSensitive(e.target.checked); setActive(0); }} />
					{t("docs.matchCase")}
				</label>
				<label className="flex items-center gap-1.5">
					<Checkbox checked={wholeWord} onChange={(e) => { setWholeWord(e.target.checked); setActive(0); }} />
					{t("docs.wholeWord")}
				</label>
				{message && <span className="font-medium text-emerald-600 dark:text-emerald-400">{message}</span>}
			</div>
		</div>
	);
}

// ---------------------------------------------------------------------------
// Suggesting mode: composer + panel
// ---------------------------------------------------------------------------

export function SuggestionComposer({
	initialOriginal,
	anchor,
	requireAuthorName = false,
	onSubmit,
	onClose,
}: {
	initialOriginal: string;
	anchor: CommentAnchor | null;
	requireAuthorName?: boolean;
	onSubmit: (original: string, replacement: string, authorName?: string) => Promise<boolean>;
	onClose: () => void;
}) {
	const { t, locale } = useLanguage();
	const [original, setOriginal] = useState(initialOriginal);
	const [replacement, setReplacement] = useState(initialOriginal);
	const [authorName, setAuthorName] = useState(() => {
		try {
			return localStorage.getItem("ow-anon-suggest-name") ?? "";
		} catch {
			return "";
		}
	});
	const [busy, setBusy] = useState(false);
	const label = anchorLabel(anchor);
	const canSubmit = !busy && original !== replacement && (!requireAuthorName || authorName.trim().length >= 2);

	return (
		<div
			className="fixed inset-0 z-[300] flex items-center justify-center bg-black/45 p-4 backdrop-blur-[1px]"
			onMouseDown={(e) => {
				if (e.target === e.currentTarget) onClose();
			}}
		>
			<form
				className="ep-palette-in w-full max-w-md space-y-3 rounded-2xl border border-line bg-surface p-5 shadow-2xl"
				onSubmit={(e) => {
					e.preventDefault();
					if (!canSubmit) return;
					if (requireAuthorName) {
						try {
							localStorage.setItem("ow-anon-suggest-name", authorName.trim());
						} catch {
							// ignore
						}
					}
					setBusy(true);
					void onSubmit(original, replacement, requireAuthorName ? authorName.trim() : undefined).then((ok) => {
						setBusy(false);
						if (ok) onClose();
					});
				}}
			>
				<h3 className="text-base font-semibold text-fg">{t("docs.suggestChange")}</h3>
				{label && (
					<p className="truncate rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-950/50 dark:text-amber-200">
						„{label}“
					</p>
				)}
				{requireAuthorName && (
					<label className="block text-xs font-medium text-fg-muted">
						{locale === "cs" ? "Vaše jméno" : "Your name"}
						<input
							type="text"
							required
							minLength={2}
							maxLength={60}
							value={authorName}
							onChange={(e) => setAuthorName(e.target.value)}
							placeholder={locale === "cs" ? "Např. Jana Nováková" : "e.g. Jane Doe"}
							className="mt-1 w-full rounded-lg border border-line bg-surface-subtle px-3 py-2 text-sm text-fg outline-none transition-colors focus:border-blue-500"
						/>
					</label>
				)}
				<label className="block text-xs font-medium text-fg-muted">
					{t("docs.suggestionOriginal")}
					<textarea
						value={original}
						onChange={(e) => setOriginal(e.target.value)}
						rows={2}
						className="mt-1 w-full rounded-lg border border-line bg-surface-subtle px-3 py-2 text-sm text-fg outline-none transition-colors focus:border-blue-500"
					/>
				</label>
				<label className="block text-xs font-medium text-fg-muted">
					{t("docs.suggestionReplacement")}
					<textarea
						value={replacement}
						onChange={(e) => setReplacement(e.target.value)}
						rows={2}
						autoFocus
						className="mt-1 w-full rounded-lg border border-line bg-surface-subtle px-3 py-2 text-sm text-fg outline-none transition-colors focus:border-blue-500"
					/>
				</label>
				<p className="text-[11px] leading-relaxed text-fg-muted">{t("docs.suggestionInsertHint")}</p>
				<div className="flex justify-end gap-2">
					<button type="button" onClick={onClose} className="whitespace-nowrap rounded-lg px-3.5 py-1.5 text-xs font-medium text-fg-muted transition-colors hover:bg-surface-muted">
						{t("common.cancel")}
					</button>
					<button
						type="submit"
						disabled={!canSubmit}
						className="whitespace-nowrap rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-blue-700 active:scale-[0.97] motion-reduce:transition-none disabled:opacity-50"
					>
						{t("docs.suggestChange")}
					</button>
				</div>
			</form>
		</div>
	);
}

export function SuggestionsPanel({
	fileId,
	editor,
	canWrite,
	reloadNonce,
	onClose,
}: {
	fileId: string;
	editor: Editor;
	canWrite: boolean;
	reloadNonce: number;
	onClose: () => void;
}) {
	const { t, locale } = useLanguage();
	const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [deciding, setDeciding] = useState<string | null>(null);

	const load = useCallback(async () => {
		setLoading(true);
		try {
			const res = await authFetch(`/api/drive/items/${encodeURIComponent(fileId)}/suggestions`, {
				redirectOnUnauthorized: false,
			});
			if (!res.ok) throw new Error(String(res.status));
			const data = (await res.json()) as { suggestions?: Suggestion[] };
			setSuggestions(data.suggestions ?? []);
			setError(null);
		} catch {
			setError(t("workspace.editor.commentFailed"));
		} finally {
			setLoading(false);
		}
	}, [fileId, t]);

	useEffect(() => {
		void load();
	}, [load, reloadNonce]);

	const decide = useCallback(
		async (suggestion: Suggestion, decision: "accepted" | "rejected") => {
			if (deciding) return;
			setError(null);
			if (decision === "accepted" && !canApplySuggestion(editor, suggestion)) {
				setError(t("docs.suggestionStale"));
				return;
			}
			setDeciding(suggestion.id);
			try {
				const res = await authFetch(`/api/drive/items/${encodeURIComponent(fileId)}/suggestions`, {
					method: "PATCH",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ suggestionId: suggestion.id, decision }),
				});
				if (!res.ok) throw new Error(String(res.status));
				// The change lands in the open document and saves through the
				// normal editor save pipeline (versioning included).
				if (decision === "accepted" && !applySuggestionInEditor(editor, suggestion)) {
					setError(t("docs.suggestionStale"));
				}
				await load();
			} catch {
				setError(t("workspace.editor.commentFailed"));
			} finally {
				setDeciding(null);
			}
		},
		[deciding, editor, fileId, load, t],
	);

	const removeOwn = useCallback(
		async (suggestionId: string) => {
			if (deciding) return;
			setDeciding(suggestionId);
			try {
				const res = await authFetch(`/api/drive/items/${encodeURIComponent(fileId)}/suggestions?suggestionId=${encodeURIComponent(suggestionId)}`, {
					method: "DELETE",
				});
				if (res.ok) await load();
			} finally {
				setDeciding(null);
			}
		},
		[deciding, fileId, load],
	);

	const sorted = useMemo(
		() => [...suggestions].sort((a, b) => Number(a.status !== "pending") - Number(b.status !== "pending") || b.createdAt - a.createdAt),
		[suggestions],
	);
	const statusLabel = (status: Suggestion["status"]) =>
		status === "accepted" ? t("docs.suggestionAccepted") : status === "rejected" ? t("docs.suggestionRejected") : t("docs.suggestionPending");

	return (
		<aside className="ep-drawer-in ep-no-print absolute inset-y-0 right-0 z-30 flex w-[min(20rem,100vw)] shrink-0 flex-col border-l border-line bg-canvas shadow-xl sm:relative sm:w-[min(20rem,85vw)] sm:shadow-none" aria-label={t("docs.suggestions")}>
			<div className="flex items-center justify-between border-b border-line px-4 py-3">
				<h3 className="text-sm font-semibold text-fg">{t("docs.suggestions")}</h3>
				<button type="button" onClick={onClose} aria-label={t("navigation.close")} className="rounded-full p-1 text-fg-muted transition-colors hover:bg-surface-muted hover:text-fg">
					<X size={15} />
				</button>
			</div>
			<div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-3">
				{error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700 dark:bg-red-950/60 dark:text-red-300">{error}</p>}
				{loading ? (
					<p className="text-xs text-fg-muted">{t("workspace.status.loading")}</p>
				) : sorted.length === 0 ? (
					<p className="text-xs leading-relaxed text-fg-muted">{t("docs.noSuggestions")}</p>
				) : (
					sorted.map((suggestion) => (
						<article
							key={suggestion.id}
							className={`rounded-xl border border-line bg-surface p-3 text-xs shadow-2xs transition-opacity ${suggestion.status !== "pending" ? "opacity-60" : ""}`}
						>
							<p className="flex items-baseline justify-between gap-2">
								<span className="font-semibold text-fg">{t("docs.suggestionBy", { name: suggestion.authorName })}</span>
								<span className="shrink-0 text-[11px] text-fg-muted">{new Date(suggestion.createdAt).toLocaleString(locale)}</span>
							</p>
							{suggestion.original && (
								<p className="mt-1.5 whitespace-pre-wrap rounded-lg bg-red-50 px-2 py-1 text-red-800 line-through decoration-red-400 dark:bg-red-950/50 dark:text-red-200">
									{suggestion.original}
								</p>
							)}
							{suggestion.replacement && (
								<p className="mt-1 whitespace-pre-wrap rounded-lg bg-emerald-50 px-2 py-1 text-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-200">
									{suggestion.replacement}
								</p>
							)}
							<p className="mt-1.5 flex items-center justify-between gap-2">
								<span className="text-[11px] font-medium text-fg-muted">{statusLabel(suggestion.status)}</span>
								{suggestion.status === "pending" && canWrite && suggestion.canDecide !== false && (
									<span className="flex gap-1.5">
										<button
											type="button"
											disabled={deciding !== null}
											onClick={() => void decide(suggestion, "rejected")}
											className="whitespace-nowrap rounded-full border border-line px-2.5 py-0.5 text-[11px] font-medium transition-colors hover:bg-surface-muted active:scale-[0.97] motion-reduce:transition-none disabled:opacity-50"
										>
											{t("docs.rejectSuggestion")}
										</button>
										<button
											type="button"
											disabled={deciding !== null}
											onClick={() => void decide(suggestion, "accepted")}
											className="whitespace-nowrap rounded-full bg-blue-600 px-2.5 py-0.5 text-[11px] font-semibold text-white transition-colors hover:bg-blue-700 active:scale-[0.97] motion-reduce:transition-none disabled:opacity-50"
										>
											{t("docs.acceptSuggestion")}
										</button>
									</span>
								)}
								{suggestion.status === "pending" && !canWrite && suggestion.canEditOwn && (
									<button
										type="button"
										disabled={deciding !== null}
										onClick={() => void removeOwn(suggestion.id)}
										className="whitespace-nowrap rounded-full border border-line px-2.5 py-0.5 text-[11px] font-medium text-red-600 hover:bg-red-500/10 disabled:opacity-50"
									>
										{locale === "cs" ? "Stáhnout návrh" : "Withdraw"}
									</button>
								)}
							</p>
						</article>
					))
				)}
			</div>
			<p className="flex items-center gap-1 border-t border-line px-4 py-2 text-[11px] text-fg-muted">
				<ChevronDown size={12} className="rotate-180" /> {t("docs.suggestingHint")}
			</p>
		</aside>
	);
}
