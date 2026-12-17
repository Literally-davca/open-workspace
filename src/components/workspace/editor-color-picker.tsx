"use client";

import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import {
	COLOR_PALETTE,
	normalizeHexColor,
	readRecentColors,
	rememberColor,
} from "@/lib/workspace/color-palette";

/**
 * Split colour button (Google Docs style): the main half re-applies the
 * last used colour, the chevron opens a palette popover with a
 * hue × shade grid, recent colours, a custom colour/hex input and an
 * optional clear action. The popover is fixed-positioned so toolbar
 * overflow (horizontal scroll on phones) never clips it.
 */
export function EditorColorPicker({
	label,
	value,
	activeColor,
	onPick,
	onClear,
	clearLabel,
	variant = "text",
	disabled = false,
}: {
	label: string;
	/** Last used colour, re-applied by the main half of the button. */
	value: string;
	/** Colour currently at the selection, ringed in the palette. */
	activeColor?: string | null;
	onPick: (color: string) => void;
	onClear?: () => void;
	clearLabel?: string;
	variant?: "text" | "highlight" | "shape";
	disabled?: boolean;
}) {
	const { t } = useLanguage();
	const [open, setOpen] = useState(false);
	const [recent, setRecent] = useState<string[]>([]);
	const [customHex, setCustomHex] = useState(value);
	const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
	const rootRef = useRef<HTMLSpanElement | null>(null);
	const popoverRef = useRef<HTMLDivElement | null>(null);

	useEffect(() => {
		if (!open) return;
		setRecent(readRecentColors());
		setCustomHex(normalizeHexColor(activeColor ?? "") ?? value);
		const rect = rootRef.current?.getBoundingClientRect();
		if (rect) {
			const width = 272;
			const estimatedHeight = 380;
			const left = Math.min(Math.max(8, rect.left), window.innerWidth - width - 8);
			const top =
				rect.bottom + estimatedHeight > window.innerHeight && rect.top > estimatedHeight
					? rect.top - estimatedHeight - 6
					: rect.bottom + 6;
			setPosition({ left, top: Math.max(8, top) });
		}
		const onDocClick = (e: MouseEvent) => {
			const target = e.target as Node;
			if (!rootRef.current?.contains(target) && !popoverRef.current?.contains(target)) {
				setOpen(false);
			}
		};
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "Escape") setOpen(false);
		};
		// The popover is fixed-positioned; scrolling would detach it from
		// its button, so close instead of tracking.
		const onScroll = () => setOpen(false);
		document.addEventListener("mousedown", onDocClick);
		document.addEventListener("keydown", onKey);
		window.addEventListener("scroll", onScroll, true);
		return () => {
			document.removeEventListener("mousedown", onDocClick);
			document.removeEventListener("keydown", onKey);
			window.removeEventListener("scroll", onScroll, true);
		};
	}, [open, activeColor, value]);

	const pick = (color: string) => {
		const normalized = normalizeHexColor(color);
		if (!normalized) return;
		setRecent(rememberColor(normalized));
		setOpen(false);
		onPick(normalized);
	};

	const customValid = normalizeHexColor(customHex) !== null;
	const active = normalizeHexColor(activeColor ?? "");

	const swatch = (color: string) => (
		<button
			key={color}
			type="button"
			title={color}
			aria-label={`${label} ${color}`}
			aria-pressed={active === color}
			onClick={() => pick(color)}
			className={`flex h-[18px] w-[18px] items-center justify-center rounded-full border border-black/15 transition-transform hover:scale-125 ${
				active === color ? "ring-2 ring-blue-500 ring-offset-1" : ""
			}`}
			style={{ backgroundColor: color }}
		>
			{active === color && (
				<Check size={11} strokeWidth={3} className="text-white mix-blend-difference" />
			)}
		</button>
	);

	return (
		<span ref={rootRef} className="inline-flex items-center">
			<button
				type="button"
				disabled={disabled}
				onClick={() => pick(value)}
				title={`${label} ${value}`}
				aria-label={`${label} ${value}`}
				className="flex h-7 w-7 flex-col items-center justify-center rounded-md text-fg-body transition-colors hover:bg-surface-muted disabled:opacity-40"
			>
				{variant === "shape" ? (
					<span
						className="h-4 w-4 rounded-full border border-black/15"
						style={{ backgroundColor: value }}
					/>
				) : variant === "highlight" ? (
					<span
						className="rounded-[3px] px-1 text-[13px] font-semibold leading-tight text-neutral-900"
						style={{ backgroundColor: value }}
					>
						A
					</span>
				) : (
					<>
						<span className="text-[13px] font-semibold leading-none">A</span>
						<span className="mt-[2px] h-[3px] w-4 rounded-full" style={{ backgroundColor: value }} />
					</>
				)}
			</button>
			<button
				type="button"
				disabled={disabled}
				onClick={() => setOpen((current) => !current)}
				title={t("docs.color.more")}
				aria-label={`${label} — ${t("docs.color.more")}`}
				aria-haspopup="dialog"
				aria-expanded={open}
				className="flex h-7 w-4 items-center justify-center rounded-md text-fg-muted transition-colors hover:bg-surface-muted hover:text-fg disabled:opacity-40"
			>
				<ChevronDown size={12} className={`transition-transform ${open ? "rotate-180" : ""}`} />
			</button>

			{open && position && (
				<div
					ref={popoverRef}
					role="dialog"
					aria-label={label}
					className="ep-popover-in fixed z-[310] w-[272px] max-w-[calc(100vw-1rem)] rounded-2xl border border-line bg-surface p-3 shadow-xl"
					style={{ left: position.left, top: position.top }}
				>
					<p className="mb-2 text-xs font-semibold text-fg">{label}</p>
					<div className="space-y-1">
						{COLOR_PALETTE.map((row, rowIndex) => (
							<div key={rowIndex} className="flex justify-between">
								{row.map(swatch)}
							</div>
						))}
					</div>

					{recent.length > 0 && (
						<>
							<p className="mb-1.5 mt-3 text-[11px] font-semibold uppercase tracking-wide text-fg-muted">
								{t("docs.color.recent")}
							</p>
							<div className="flex flex-wrap gap-1">{recent.map(swatch)}</div>
						</>
					)}

					<div className="mt-3 flex items-center gap-2 border-t border-line pt-3">
						<label className="relative h-7 w-7 shrink-0 cursor-pointer overflow-hidden rounded-full border border-black/15" title={t("docs.color.custom")}>
							<span
								className="absolute inset-0"
								style={{ backgroundColor: normalizeHexColor(customHex) ?? value }}
							/>
							<input
								type="color"
								value={normalizeHexColor(customHex) ?? value}
								onChange={(e) => setCustomHex(e.target.value)}
								aria-label={t("docs.color.custom")}
								className="absolute inset-0 cursor-pointer opacity-0"
							/>
						</label>
						<input
							value={customHex}
							onChange={(e) => setCustomHex(e.target.value)}
							onKeyDown={(e) => {
								if (e.key === "Enter" && customValid) pick(customHex);
							}}
							placeholder="#rrggbb"
							aria-label={t("docs.color.custom")}
							aria-invalid={!customValid}
							spellCheck={false}
							className="min-w-0 flex-1 rounded-lg border border-line bg-surface-subtle px-2 py-1.5 font-mono text-xs text-fg outline-none focus:border-blue-500"
						/>
						<button
							type="button"
							disabled={!customValid}
							onClick={() => pick(customHex)}
							className="whitespace-nowrap rounded-full bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-blue-700 disabled:opacity-40"
						>
							{t("docs.color.apply")}
						</button>
					</div>

					{onClear && (
						<button
							type="button"
							onClick={() => {
								setOpen(false);
								onClear();
							}}
							className="mt-2 w-full rounded-lg px-3 py-1.5 text-left text-xs text-fg-body transition-colors hover:bg-surface-muted"
						>
							{clearLabel ?? t("common.none")}
						</button>
					)}
				</div>
			)}
		</span>
	);
}
