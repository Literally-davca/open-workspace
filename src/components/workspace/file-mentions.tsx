"use client";

/**
 * File mentions UI: an `@` picker for plain-text inputs (chat, comments, …)
 * and a renderer that turns `@[file:<id>]` tokens into link chips.
 *
 * The token stores only the Drive item id. Name/link are resolved per viewer
 * via /api/workspace/file-mentions, which enforces Drive access — a viewer
 * without access gets a neutral "no access" chip, never the file name.
 */

import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { File, Folder, LockKeyhole, X } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import { authFetch } from "@/lib/auth/client";
import { WORKSPACE_KIND_FORMAT_ICON } from "@/lib/apps/workspace-icons";
import {
	applyMentionDisplayEdit,
	detectMentionQuery,
	extractFileMentionIds,
	insertFileMention,
	mentionDisplaySegments,
	mentionDisplayText,
	parseFileMentions,
	rawOffsetForDisplayOffset,
	type MentionQuery,
} from "@/lib/workspace/file-mentions";

export type ResolvedFileMention = {
	id: string;
	accessible: boolean;
	name?: string;
	kind?: "file" | "folder";
	docKind?: "doc" | "sheet" | "slide" | null;
	href?: string;
	role?: string;
};

// ---------------------------------------------------------------------------
// Batched, cached resolution (one POST per burst of chips, not per chip)
// ---------------------------------------------------------------------------

const resolveCache = new Map<string, ResolvedFileMention>();
const resolveListeners = new Set<() => void>();
let pendingIds = new Set<string>();
let resolveTimer: ReturnType<typeof setTimeout> | null = null;

function notifyResolveListeners() {
	for (const listener of resolveListeners) listener();
}

function scheduleResolve(ids: string[]) {
	for (const id of ids) if (!resolveCache.has(id)) pendingIds.add(id);
	if (pendingIds.size === 0 || resolveTimer) return;
	resolveTimer = setTimeout(() => {
		resolveTimer = null;
		const batch = [...pendingIds].slice(0, 50);
		pendingIds = new Set([...pendingIds].slice(50));
		void authFetch("/api/workspace/file-mentions", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ ids: batch }),
			redirectOnUnauthorized: false,
		})
			.then(async (res) => {
				if (!res.ok) throw new Error(String(res.status));
				const data = (await res.json()) as { files?: ResolvedFileMention[] };
				for (const file of data.files ?? []) resolveCache.set(file.id, file);
				// Anything the server did not answer for stays inaccessible
				// rather than spinning forever.
				for (const id of batch) if (!resolveCache.has(id)) resolveCache.set(id, { id, accessible: false });
			})
			.catch(() => {
				for (const id of batch) if (!resolveCache.has(id)) resolveCache.set(id, { id, accessible: false });
			})
			.finally(() => {
				notifyResolveListeners();
				if (pendingIds.size > 0) scheduleResolve([]);
			});
	}, 30);
}

export function useResolvedFiles(ids: string[]): Map<string, ResolvedFileMention> {
	const [, setTick] = useState(0);
	const key = ids.join("\n");
	useEffect(() => {
		const listener = () => setTick((tick) => tick + 1);
		resolveListeners.add(listener);
		scheduleResolve(key ? key.split("\n") : []);
		return () => {
			resolveListeners.delete(listener);
		};
	}, [key]);
	const out = new Map<string, ResolvedFileMention>();
	for (const id of ids) {
		const hit = resolveCache.get(id);
		if (hit) out.set(id, hit);
	}
	return out;
}

// ---------------------------------------------------------------------------
// Chip + renderer
// ---------------------------------------------------------------------------

function MentionIcon({ file }: { file: ResolvedFileMention }) {
	if (file.kind === "folder") return <Folder size={13} className="shrink-0" aria-hidden="true" />;
	const icon = file.docKind ? WORKSPACE_KIND_FORMAT_ICON[file.docKind] : null;
	if (icon) return <img src={icon} alt="" className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;
	return <File size={13} className="shrink-0" aria-hidden="true" />;
}

export function FileMentionChip({
	id,
	file,
	onRemove,
}: {
	id: string;
	/** Pre-resolved entry; when omitted the chip resolves itself. */
	file?: ResolvedFileMention;
	onRemove?: () => void;
}) {
	const { t } = useLanguage();
	const resolved = useResolvedFiles(file ? [] : [id]);
	const entry = file ?? resolved.get(id);
	const chipClass =
		"mx-0.5 inline-flex max-w-full items-center gap-1 rounded-full border px-2 py-0.5 align-baseline text-[0.92em] font-medium leading-snug transition-colors motion-reduce:transition-none";

	if (!entry) {
		return (
			<span className={`${chipClass} border-line bg-surface-muted text-fg-muted`} aria-busy="true">
				<File size={13} className="shrink-0" aria-hidden="true" />
				<span className="truncate">{t("workspace.fileMention.loading")}</span>
			</span>
		);
	}
	if (!entry.accessible || !entry.href || !entry.name) {
		return (
			<span
				className={`${chipClass} border-line bg-surface-muted text-fg-muted`}
				title={t("workspace.fileMention.noAccessTitle")}
			>
				<LockKeyhole size={12} className="shrink-0" aria-hidden="true" />
				<span className="truncate">{t("workspace.fileMention.noAccess")}</span>
				{onRemove && (
					<button
						type="button"
						onClick={onRemove}
						aria-label={t("workspace.fileMention.remove", { name: t("workspace.fileMention.noAccess") })}
						className="shrink-0 rounded-full p-0.5 transition-colors hover:bg-surface"
					>
						<X size={11} />
					</button>
				)}
			</span>
		);
	}
	return (
		<span className={`${chipClass} border-blue-200 bg-blue-50 text-blue-800 hover:bg-blue-100 dark:border-blue-900 dark:bg-blue-950/60 dark:text-blue-200 dark:hover:bg-blue-950`}>
			<Link href={entry.href} className="inline-flex min-w-0 items-center gap-1" title={entry.name}>
				<MentionIcon file={entry} />
				<span className="truncate">{entry.name}</span>
			</Link>
			{onRemove && (
				<button
					type="button"
					onClick={onRemove}
					aria-label={t("workspace.fileMention.remove", { name: entry.name })}
					className="shrink-0 rounded-full p-0.5 transition-colors hover:bg-blue-200/70 dark:hover:bg-blue-900"
				>
					<X size={11} />
				</button>
			)}
		</span>
	);
}

/**
 * Renders a plain-text body with file-mention chips. `renderText` lets the
 * caller decorate the remaining text (e.g. person @mentions in comments).
 */
export function FileMentionText({
	text,
	renderText,
}: {
	text: string;
	renderText?: (text: string, key: string) => ReactNode;
}) {
	const segments = useMemo(() => parseFileMentions(text), [text]);
	const ids = useMemo(() => extractFileMentionIds(text), [text]);
	const resolved = useResolvedFiles(ids);
	return (
		<>
			{segments.map((segment, index) =>
				segment.type === "file" ? (
					<FileMentionChip key={index} id={segment.id} file={resolved.get(segment.id)} />
				) : renderText ? (
					renderText(segment.text, `t${index}`)
				) : (
					<span key={index}>{segment.text}</span>
				),
			)}
		</>
	);
}

// ---------------------------------------------------------------------------
// @ picker input
// ---------------------------------------------------------------------------

export function MentionInput({
	value,
	onChange,
	placeholder,
	className,
	wrapperClassName = "relative min-w-0 flex-1",
	disabled,
	autoFocus,
	ariaLabel,
	pickerPlacement = "below",
}: {
	value: string;
	onChange: (next: string) => void;
	placeholder?: string;
	className?: string;
	wrapperClassName?: string;
	disabled?: boolean;
	autoFocus?: boolean;
	ariaLabel?: string;
	/** Chat inputs sit at the bottom of the screen and need the picker above. */
	pickerPlacement?: "above" | "below";
}) {
	const { t } = useLanguage();
	const listboxId = useId();
	const inputRef = useRef<HTMLInputElement | null>(null);
	const [mention, setMention] = useState<(MentionQuery & { rawCaret: number }) | null>(null);
	const [results, setResults] = useState<ResolvedFileMention[]>([]);
	const [loading, setLoading] = useState(false);
	const [active, setActive] = useState(0);
	// After Esc the picker stays closed for this `@` so @person can be typed.
	const dismissedStart = useRef<number | null>(null);
	const searchSeq = useRef(0);

	const mentionedIds = useMemo(() => extractFileMentionIds(value), [value]);
	const resolved = useResolvedFiles(mentionedIds);
	const open = mention !== null;
	// The input shows `@<name>`, never the raw `@[file:<id>]` token.
	const labelForId = (id: string) => {
		const entry = resolved.get(id) ?? resolveCache.get(id);
		if (!entry) return t("workspace.fileMention.loading");
		return entry.accessible && entry.name ? entry.name : t("workspace.fileMention.noAccess");
	};
	const displayValue = mentionDisplayText(value, labelForId);

	useEffect(() => {
		if (!mention) return;
		const seq = ++searchSeq.current;
		setLoading(true);
		const timer = setTimeout(() => {
			void authFetch(`/api/workspace/file-mentions?q=${encodeURIComponent(mention.query)}`, {
				redirectOnUnauthorized: false,
			})
				.then(async (res) => {
					if (!res.ok) throw new Error(String(res.status));
					const data = (await res.json()) as { files?: ResolvedFileMention[] };
					if (searchSeq.current !== seq) return;
					setResults(data.files ?? []);
					setActive(0);
				})
				.catch(() => {
					if (searchSeq.current === seq) setResults([]);
				})
				.finally(() => {
					if (searchSeq.current === seq) setLoading(false);
				});
		}, 150);
		return () => clearTimeout(timer);
	}, [mention]);

	function syncMention(nextRaw: string, rawCaret: number) {
		const detected = detectMentionQuery(nextRaw, rawCaret);
		if (!detected) {
			dismissedStart.current = null;
			setMention(null);
			return;
		}
		if (dismissedStart.current === detected.start) {
			setMention(null);
			return;
		}
		setMention({ ...detected, rawCaret });
	}

	function syncFromDisplayCaret(displayCaret: number) {
		const segments = mentionDisplaySegments(value, labelForId);
		syncMention(value, rawOffsetForDisplayOffset(segments, displayCaret));
	}

	function pick(file: ResolvedFileMention) {
		const input = inputRef.current;
		if (!mention || !input) return;
		const inserted = insertFileMention(value, mention.start, mention.rawCaret, file.id);
		// Seed the cache so the label in the input shows the name at once.
		resolveCache.set(file.id, file);
		onChange(inserted.text);
		setMention(null);
		requestAnimationFrame(() => {
			input.focus();
			const caret = mentionDisplayText(inserted.text.slice(0, inserted.caret), labelForId).length;
			input.setSelectionRange(caret, caret);
		});
	}

	return (
		<div className={wrapperClassName}>
			<input
				ref={inputRef}
				value={displayValue}
				disabled={disabled}
				autoFocus={autoFocus}
				placeholder={placeholder}
				aria-label={ariaLabel ?? placeholder}
				role="combobox"
				aria-expanded={open}
				aria-controls={open ? listboxId : undefined}
				aria-activedescendant={open && results[active] ? `${listboxId}-${results[active]!.id}` : undefined}
				aria-autocomplete="list"
				className={className}
				onChange={(event) => {
					const edited = applyMentionDisplayEdit(value, labelForId, event.target.value);
					onChange(edited.text);
					syncMention(edited.text, edited.rawCaret);
				}}
				onClick={(event) => syncFromDisplayCaret(event.currentTarget.selectionStart ?? displayValue.length)}
				onKeyUp={(event) => {
					if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
						syncFromDisplayCaret(event.currentTarget.selectionStart ?? displayValue.length);
					}
				}}
				onBlur={() => {
					// Delay so a mousedown on an option still registers via pick().
					setTimeout(() => setMention(null), 120);
				}}
				onKeyDown={(event) => {
					if (!open) return;
					if (event.key === "ArrowDown" || event.key === "ArrowUp") {
						event.preventDefault();
						if (results.length > 0) {
							setActive((cur) => (cur + (event.key === "ArrowDown" ? 1 : -1) + results.length) % results.length);
						}
					} else if ((event.key === "Enter" || event.key === "Tab") && results[active]) {
						event.preventDefault();
						pick(results[active]!);
					} else if (event.key === "Escape") {
						event.preventDefault();
						dismissedStart.current = mention.start;
						setMention(null);
					}
				}}
			/>
			{open && (
				<div
					className={`ep-popover-in absolute left-0 z-50 w-[min(22rem,calc(100vw-2rem))] overflow-hidden rounded-2xl border border-line bg-surface p-1.5 shadow-xl ${
						pickerPlacement === "above" ? "bottom-full mb-2" : "top-full mt-2"
					}`}
				>
					<p className="px-2.5 pb-1 pt-1.5 text-[11px] font-medium text-fg-muted">
						{t("workspace.fileMention.pickerLabel")} · {t("workspace.fileMention.hint")}
					</p>
					<ul id={listboxId} role="listbox" aria-label={t("workspace.fileMention.pickerLabel")} className="max-h-64 overflow-y-auto">
						{loading && results.length === 0 ? (
							<li className="px-2.5 py-2 text-xs text-fg-muted" aria-live="polite">
								{t("workspace.fileMention.searching")}
							</li>
						) : results.length === 0 ? (
							<li className="px-2.5 py-2 text-xs text-fg-muted">
								{t("workspace.fileMention.noResults", { query: mention.query })}
							</li>
						) : (
							results.map((file, index) => (
								<li
									key={file.id}
									id={`${listboxId}-${file.id}`}
									role="option"
									aria-selected={index === active}
									className={`flex cursor-pointer items-center gap-2.5 rounded-xl px-2.5 py-2 text-sm transition-colors motion-reduce:transition-none ${
										index === active ? "bg-surface-muted text-fg" : "text-fg-body"
									}`}
									onMouseEnter={() => setActive(index)}
									onMouseDown={(event) => {
										event.preventDefault();
										pick(file);
									}}
								>
									<MentionIcon file={file} />
									<span className="min-w-0 flex-1 truncate">{file.name}</span>
									<span className="shrink-0 text-[11px] uppercase tracking-wide text-fg-muted">
										{file.kind === "folder"
											? t("workspace.fileMention.folder")
											: (file.docKind ?? "")}
									</span>
								</li>
							))
						)}
					</ul>
				</div>
			)}
		</div>
	);
}
