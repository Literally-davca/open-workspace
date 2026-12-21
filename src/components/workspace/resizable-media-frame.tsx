"use client";

import { useState, type ReactNode } from "react";
import { X } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import { Select } from "@/design-system";

export type MediaWrapMode =
	| "inline"
	| "float-left"
	| "float-right"
	| "break-text"
	| "behind-text"
	| "in-front";

export const VALID_WRAP_MODES = new Set<MediaWrapMode>([
	"inline",
	"float-left",
	"float-right",
	"break-text",
	"behind-text",
	"in-front",
]);

export function parseWrapMode(value: unknown): MediaWrapMode {
	return typeof value === "string" && VALID_WRAP_MODES.has(value as MediaWrapMode)
		? (value as MediaWrapMode)
		: "inline";
}

export function mediaWrapContainerStyle(attrs: {
	widthPx?: number | null;
	wrapMode?: MediaWrapMode;
	offsetX?: number;
	offsetY?: number;
}): React.CSSProperties {
	const mode = attrs.wrapMode ?? "inline";
	const width = attrs.widthPx ? `${Math.max(80, Math.min(760, attrs.widthPx))}px` : undefined;
	const base: React.CSSProperties = {
		width,
		maxWidth: "100%",
	};
	if (mode === "float-left") {
		return { ...base, float: "left", marginRight: "16px", marginBottom: "10px", marginTop: "4px" };
	}
	if (mode === "float-right") {
		return { ...base, float: "right", marginLeft: "16px", marginBottom: "10px", marginTop: "4px" };
	}
	if (mode === "break-text") {
		return { ...base, display: "block", clear: "both", margin: "14px auto" };
	}
	if (mode === "behind-text") {
		return {
			...base,
			position: "relative",
			zIndex: 0,
			transform: `translate(${attrs.offsetX ?? 0}px, ${attrs.offsetY ?? 0}px)`,
			opacity: 0.9,
		};
	}
	if (mode === "in-front") {
		return {
			...base,
			position: "relative",
			zIndex: 15,
			transform: `translate(${attrs.offsetX ?? 0}px, ${attrs.offsetY ?? 0}px)`,
			boxShadow: "0 10px 28px rgba(0,0,0,0.16)",
		};
	}
	return { ...base, display: "block", margin: "10px 0" };
}

/**
 * Interactive Word-style frame for images and charts in Docs:
 * - Corner drag resize handles
 * - Quick size presets (25 / 50 / 75 / 100%)
 * - Word-style text wrapping & anchoring modes (Inline, Float Left/Right, Break Text, Behind Text, In Front)
 * - Free X/Y drag when Behind Text or In Front
 */
export function ResizableMediaFrame({
	editable,
	selected,
	widthPx,
	wrapMode,
	offsetX = 0,
	offsetY = 0,
	onChange,
	onDelete,
	extraActions,
	children,
}: {
	editable: boolean;
	selected: boolean;
	widthPx?: number | null;
	wrapMode: MediaWrapMode;
	offsetX?: number;
	offsetY?: number;
	onChange: (patch: { widthPx?: number | null; wrapMode?: MediaWrapMode; offsetX?: number; offsetY?: number }) => void;
	onDelete?: () => void;
	extraActions?: ReactNode;
	children: ReactNode;
}) {
	const { locale } = useLanguage();
	const cs = locale === "cs";
	const [hovered, setHovered] = useState(false);

	const showControls = editable && (selected || hovered);

	const startResize = (e: React.PointerEvent, direction: "left" | "right") => {
		e.preventDefault();
		e.stopPropagation();
		const target = e.currentTarget.parentElement;
		const startWidth = widthPx || target?.getBoundingClientRect().width || 420;
		const startX = e.clientX;
		const onMove = (ev: PointerEvent) => {
			const dx = direction === "right" ? ev.clientX - startX : startX - ev.clientX;
			const next = Math.max(100, Math.min(760, Math.round(startWidth + dx)));
			onChange({ widthPx: next });
		};
		const onUp = () => {
			window.removeEventListener("pointermove", onMove);
			window.removeEventListener("pointerup", onUp);
		};
		window.addEventListener("pointermove", onMove);
		window.addEventListener("pointerup", onUp);
	};

	const startDragPosition = (e: React.PointerEvent) => {
		if (wrapMode !== "behind-text" && wrapMode !== "in-front") return;
		e.preventDefault();
		e.stopPropagation();
		const startX = e.clientX;
		const startY = e.clientY;
		const origX = offsetX;
		const origY = offsetY;
		const onMove = (ev: PointerEvent) => {
			onChange({
				offsetX: Math.round(origX + (ev.clientX - startX)),
				offsetY: Math.round(origY + (ev.clientY - startY)),
			});
		};
		const onUp = () => {
			window.removeEventListener("pointermove", onMove);
			window.removeEventListener("pointerup", onUp);
		};
		window.addEventListener("pointermove", onMove);
		window.addEventListener("pointerup", onUp);
	};

	const wrapOptions: Array<{ mode: MediaWrapMode; label: string }> = [
		{ mode: "inline", label: cs ? "V řádku" : "Inline" },
		{ mode: "float-left", label: cs ? "Těsné vlevo" : "Wrap left" },
		{ mode: "float-right", label: cs ? "Těsné vpravo" : "Wrap right" },
		{ mode: "break-text", label: cs ? "Nahoře/dole" : "Break text" },
		{ mode: "behind-text", label: cs ? "Pod textem" : "Behind text" },
		{ mode: "in-front", label: cs ? "Nad textem" : "In front" },
	];

	return (
		<div
			style={mediaWrapContainerStyle({ widthPx, wrapMode, offsetX, offsetY })}
			onMouseEnter={() => setHovered(true)}
			onMouseLeave={() => setHovered(false)}
			className={`group relative rounded-xl transition-shadow ${
				selected && editable ? "ring-2 ring-blue-500 ring-offset-2" : ""
			}`}
		>
			<div
				onPointerDown={wrapMode === "behind-text" || wrapMode === "in-front" ? startDragPosition : undefined}
				className={wrapMode === "behind-text" || wrapMode === "in-front" ? "cursor-move" : undefined}
			>
				{children}
			</div>

			{/* Corner resize handles */}
			{showControls && (
				<>
					<button
						type="button"
						onPointerDown={(e) => startResize(e, "right")}
						aria-label={cs ? "Změnit velikost vpravo dole" : "Resize bottom right"}
						className="absolute -right-1.5 -bottom-1.5 z-20 h-3.5 w-3.5 cursor-nwse-resize rounded-full border-2 border-white bg-blue-600 shadow"
					/>
					<button
						type="button"
						onPointerDown={(e) => startResize(e, "left")}
						aria-label={cs ? "Změnit velikost vlevo dole" : "Resize bottom left"}
						className="absolute -bottom-1.5 -left-1.5 z-20 h-3.5 w-3.5 cursor-nesw-resize rounded-full border-2 border-white bg-blue-600 shadow"
					/>
				</>
			)}

			{/* Floating mini-toolbar */}
			{showControls && (
				<div
					contentEditable={false}
					className="ep-no-print absolute left-1/2 -bottom-11 z-30 flex -translate-x-1/2 flex-wrap items-center gap-1 whitespace-nowrap rounded-xl border border-line bg-surface/95 px-2 py-1 text-[11px] shadow-xl backdrop-blur-xs"
				>
					{([
						[180, "25%"],
						[340, "50%"],
						[520, "75%"],
						[null, "100%"],
					] as const).map(([px, lbl]) => (
						<button
							key={lbl}
							type="button"
							onClick={() => onChange({ widthPx: px })}
							className={`rounded-md px-1.5 py-0.5 font-medium hover:bg-surface-muted ${
								widthPx === px ? "bg-blue-600/15 text-blue-700 dark:text-blue-300" : "text-fg-muted"
							}`}
						>
							{lbl}
						</button>
					))}
					<span className="mx-0.5 h-3.5 w-px bg-line" />
					<Select
						aria-label={cs ? "Obtékání textu" : "Text wrapping"}
						value={wrapMode}
						onChange={(e) =>
							onChange({
								wrapMode: e.target.value as MediaWrapMode,
								offsetX: 0,
								offsetY: 0,
							})
						}
						containerClassName="rounded-md bg-surface-subtle px-1.5" className="py-0.5 text-[11px]"
					>
						{wrapOptions.map((opt) => (
							<option key={opt.mode} value={opt.mode}>
								{opt.label}
							</option>
						))}
					</Select>
					{extraActions}
					{onDelete && (
						<button
							type="button"
							onClick={onDelete}
							aria-label={cs ? "Smazat" : "Delete"}
							title={cs ? "Smazat" : "Delete"}
							className="flex items-center rounded-md px-1.5 py-0.5 font-medium text-red-600 hover:bg-red-500/10"
						>
							<X size={12} aria-hidden="true" />
						</button>
					)}
				</div>
			)}
		</div>
	);
}
