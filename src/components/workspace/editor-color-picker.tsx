"use client";

import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Plus, Trash2 } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import {
	COLOR_PALETTE,
	normalizeHexColor,
	readRecentColors,
	rememberColor,
} from "@/lib/workspace/color-palette";

const SAVED_COLORS_KEY = "ep-saved-custom-colors";

const GRADIENT_PRESETS = [
	"linear-gradient(135deg, #2563eb 0%, #7c3aed 100%)",
	"linear-gradient(135deg, #059669 0%, #0ea5e9 100%)",
	"linear-gradient(135deg, #f59e0b 0%, #ef4444 100%)",
	"linear-gradient(135deg, #ec4899 0%, #8b5cf6 100%)",
	"linear-gradient(135deg, #0f172a 0%, #334155 100%)",
	"linear-gradient(135deg, #fef3c7 0%, #fde68a 100%)",
];

function readSavedColors(): string[] {
	try {
		const raw = localStorage.getItem(SAVED_COLORS_KEY);
		if (!raw) return [];
		const parsed = JSON.parse(raw) as unknown;
		return Array.isArray(parsed)
			? parsed.filter((c): c is string => typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c)).slice(0, 16)
			: [];
	} catch {
		return [];
	}
}

function writeSavedColors(colors: string[]) {
	try {
		localStorage.setItem(SAVED_COLORS_KEY, JSON.stringify(colors.slice(0, 16)));
	} catch {
		// ignore
	}
}

export function hexToRgb(hex: string): { r: number; g: number; b: number } {
	const norm = normalizeHexColor(hex) ?? "#000000";
	return {
		r: parseInt(norm.slice(1, 3), 16),
		g: parseInt(norm.slice(3, 5), 16),
		b: parseInt(norm.slice(5, 7), 16),
	};
}

export function rgbToHex(r: number, g: number, b: number): string {
	const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
	return `#${[clamp(r), clamp(g), clamp(b)].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

export function hexToHsv(hex: string): { h: number; s: number; v: number } {
	const { r: r255, g: g255, b: b255 } = hexToRgb(hex);
	const r = r255 / 255, g = g255 / 255, b = b255 / 255;
	const max = Math.max(r, g, b), min = Math.min(r, g, b);
	const d = max - min;
	let h = 0;
	if (d !== 0) {
		if (max === r) h = ((g - b) / d) % 6;
		else if (max === g) h = (b - r) / d + 2;
		else h = (r - g) / d + 4;
		h = Math.round(h * 60);
		if (h < 0) h += 360;
	}
	const s = max === 0 ? 0 : d / max;
	return { h, s, v: max };
}

export function hsvToHex(h: number, s: number, v: number): string {
	const c = v * s;
	const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
	const m = v - c;
	let r = 0, g = 0, b = 0;
	if (h < 60) [r, g, b] = [c, x, 0];
	else if (h < 120) [r, g, b] = [x, c, 0];
	else if (h < 180) [r, g, b] = [0, c, x];
	else if (h < 240) [r, g, b] = [0, x, c];
	else if (h < 300) [r, g, b] = [x, 0, c];
	else [r, g, b] = [c, 0, x];
	return rgbToHex((r + m) * 255, (g + m) * 255, (b + m) * 255);
}

/**
 * Enhanced split colour button:
 * - Palette grid + Document colors + Recent + Saved custom palette
 * - Interactive 2D Saturation/Brightness canvas + Hue slider + HEX / RGB inputs
 * - Optional EyeDropper (Chromium)
 * - Optional Gradient tab for Slides shapes & backgrounds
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
	documentColors = [],
	allowGradient = false,
	onPickGradient,
}: {
	label: string;
	value: string;
	activeColor?: string | null;
	onPick: (color: string) => void;
	onClear?: () => void;
	clearLabel?: string;
	variant?: "text" | "highlight" | "shape";
	disabled?: boolean;
	documentColors?: string[];
	allowGradient?: boolean;
	onPickGradient?: (cssGradient: string) => void;
}) {
	const { t, locale } = useLanguage();
	const cs = locale === "cs";

	const [open, setOpen] = useState(false);
	const [tab, setTab] = useState<"palette" | "custom" | "gradient">("palette");
	const [recent, setRecent] = useState<string[]>([]);
	const [saved, setSaved] = useState<string[]>([]);
	const [customHex, setCustomHex] = useState(value);
	const [hsv, setHsv] = useState(() => hexToHsv(value));
	const [gradFrom, setGradFrom] = useState("#2563eb");
	const [gradTo, setGradTo] = useState("#7c3aed");
	const [gradAngle, setGradAngle] = useState(135);
	const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
	const [hasEyeDropper, setHasEyeDropper] = useState(false);

	const rootRef = useRef<HTMLSpanElement | null>(null);
	const popoverRef = useRef<HTMLDivElement | null>(null);
	const svBoxRef = useRef<HTMLDivElement | null>(null);

	useEffect(() => {
		setHasEyeDropper(typeof window !== "undefined" && "EyeDropper" in window);
	}, []);

	useEffect(() => {
		if (!open) return;
		setRecent(readRecentColors());
		setSaved(readSavedColors());
		const initial = normalizeHexColor(activeColor ?? "") ?? normalizeHexColor(value) ?? "#2563eb";
		setCustomHex(initial);
		setHsv(hexToHsv(initial));
		// Keep the whole popover inside the viewport: on a narrow window the
		// 300px width itself shrinks (see the max-w on the popover) and the
		// left edge clamps to an 8px margin instead of going negative, which
		// used to push the RGB inputs off-screen. Recompute on resize so an
		// open picker never ends up half outside after rotating/resizing.
		const place = () => {
			const rect = rootRef.current?.getBoundingClientRect();
			if (!rect) return;
			const width = Math.min(300, window.innerWidth - 16);
			const estimatedHeight = 470;
			const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
			const below = rect.bottom + 6;
			const top =
				below + estimatedHeight > window.innerHeight && rect.top > estimatedHeight + 14
					? rect.top - estimatedHeight - 6
					: Math.min(below, Math.max(8, window.innerHeight - estimatedHeight - 8));
			setPosition({ left, top: Math.max(8, top) });
		};
		place();
		window.addEventListener("resize", place);
		const onDocClick = (e: MouseEvent) => {
			const target = e.target as Node;
			if (!rootRef.current?.contains(target) && !popoverRef.current?.contains(target)) {
				setOpen(false);
			}
		};
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "Escape") setOpen(false);
		};
		document.addEventListener("mousedown", onDocClick);
		document.addEventListener("keydown", onKey);
		return () => {
			window.removeEventListener("resize", place);
			document.removeEventListener("mousedown", onDocClick);
			document.removeEventListener("keydown", onKey);
		};
	}, [open, activeColor, value]);

	const pick = (color: string) => {
		const normalized = normalizeHexColor(color);
		if (!normalized) return;
		setRecent(rememberColor(normalized));
		setOpen(false);
		onPick(normalized);
	};

	const updateFromSvPointer = (clientX: number, clientY: number) => {
		const rect = svBoxRef.current?.getBoundingClientRect();
		if (!rect) return;
		const s = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
		const v = Math.max(0, Math.min(1, 1 - (clientY - rect.top) / rect.height));
		const next = { h: hsv.h, s, v };
		setHsv(next);
		setCustomHex(hsvToHex(next.h, next.s, next.v));
	};

	const openEyeDropper = async () => {
		const win = window as unknown as { EyeDropper?: new () => { open: () => Promise<{ sRGBHex: string }> } };
		if (!win.EyeDropper) return;
		try {
			const result = await new win.EyeDropper().open();
			if (result?.sRGBHex) {
				const norm = normalizeHexColor(result.sRGBHex);
				if (norm) {
					setCustomHex(norm);
					setHsv(hexToHsv(norm));
					pick(norm);
				}
			}
		} catch {
			// User cancelled
		}
	};

	const saveCurrentColor = () => {
		const norm = normalizeHexColor(customHex);
		if (!norm) return;
		const next = [norm, ...saved.filter((c) => c !== norm)].slice(0, 16);
		setSaved(next);
		writeSavedColors(next);
	};

	const removeSavedColor = (c: string) => {
		const next = saved.filter((x) => x !== c);
		setSaved(next);
		writeSavedColors(next);
	};

	const customValid = normalizeHexColor(customHex) !== null;
	const active = normalizeHexColor(activeColor ?? "");
	const rgb = hexToRgb(customHex);

	const swatch = (color: string, onRemove?: () => void) => (
		<span key={color} className="group relative inline-flex">
			<button
				type="button"
				title={color}
				aria-label={`${label} ${color}`}
				aria-pressed={active === color}
				onClick={() => pick(color)}
				className={`flex h-[19px] w-[19px] items-center justify-center rounded-full border border-black/15 transition-transform hover:scale-125 ${
					active === color ? "ring-2 ring-blue-500 ring-offset-1" : ""
				}`}
				style={{ backgroundColor: color }}
			>
				{active === color && (
					<Check size={11} strokeWidth={3} className="text-white mix-blend-difference" />
				)}
			</button>
			{onRemove && (
				<button
					type="button"
					onClick={(e) => {
						e.stopPropagation();
						onRemove();
					}}
					className="absolute -top-1 -right-1 hidden h-3.5 w-3.5 items-center justify-center rounded-full bg-black/70 text-[9px] text-white focus-visible:flex group-hover:flex group-focus-within:flex [@media(hover:none)]:flex"
					title={cs ? "Odebrat" : "Remove"}
				>
					×
				</button>
			)}
		</span>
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
					<span className="h-4 w-4 rounded-full border border-black/15" style={{ background: value }} />
				) : variant === "highlight" ? (
					<span className="rounded-[3px] px-1 text-[13px] font-semibold leading-tight text-neutral-900" style={{ backgroundColor: value }}>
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
					className="ep-popover-in fixed z-[340] max-h-[calc(100dvh-1rem)] w-[300px] max-w-[calc(100vw-1rem)] overflow-y-auto overscroll-contain rounded-2xl border border-line bg-surface p-3 shadow-2xl"
					style={{ left: position.left, top: position.top }}
				>
					<div className="mb-2.5 flex items-center justify-between gap-2">
						<p className="text-xs font-semibold text-fg">{label}</p>
						{hasEyeDropper && (
							<button
								type="button"
								onClick={() => void openEyeDropper()}
								title={cs ? "Kapátko (nabrat barvu z obrazovky)" : "Eyedropper"}
								className="rounded-lg border border-line px-2 py-0.5 text-[11px] font-medium text-fg-muted hover:bg-surface-muted hover:text-fg"
							>
								{cs ? "Kapátko" : "Pick"}
							</button>
						)}
					</div>

					{/* Mode tabs */}
					<div className="mb-3 flex rounded-xl border border-line bg-surface-subtle p-0.5 text-[11px] font-medium">
						<button
							type="button"
							onClick={() => setTab("palette")}
							className={`flex-1 rounded-lg py-1 transition ${tab === "palette" ? "bg-surface text-fg shadow-2xs" : "text-fg-muted"}`}
						>
							{cs ? "Paleta" : "Palette"}
						</button>
						<button
							type="button"
							onClick={() => setTab("custom")}
							className={`flex-1 rounded-lg py-1 transition ${tab === "custom" ? "bg-surface text-fg shadow-2xs" : "text-fg-muted"}`}
						>
							{cs ? "Vlastní" : "Custom"}
						</button>
						{allowGradient && onPickGradient && (
							<button
								type="button"
								onClick={() => setTab("gradient")}
								className={`flex-1 rounded-lg py-1 transition ${tab === "gradient" ? "bg-surface text-fg shadow-2xs" : "text-fg-muted"}`}
							>
								{cs ? "Přechod" : "Gradient"}
							</button>
						)}
					</div>

					{tab === "palette" && (
						<>
							<div className="space-y-1">
								{COLOR_PALETTE.map((row, rowIndex) => (
									<div key={rowIndex} className="flex justify-between">
										{row.map((c) => swatch(c))}
									</div>
								))}
							</div>

							{documentColors.length > 0 && (
								<>
									<p className="mb-1.5 mt-3 text-[10px] font-semibold uppercase tracking-wide text-fg-muted">
										{cs ? "Barvy dokumentu" : "Document colors"}
									</p>
									<div className="flex flex-wrap gap-1.5">
										{documentColors.slice(0, 12).map((c) => swatch(c))}
									</div>
								</>
							)}

							{recent.length > 0 && (
								<>
									<p className="mb-1.5 mt-3 text-[10px] font-semibold uppercase tracking-wide text-fg-muted">
										{t("docs.color.recent")}
									</p>
									<div className="flex flex-wrap gap-1.5">{recent.map((c) => swatch(c))}</div>
								</>
							)}

							<div className="mt-3">
								<div className="mb-1.5 flex items-center justify-between">
									<p className="text-[10px] font-semibold uppercase tracking-wide text-fg-muted">
										{cs ? "Uložené barvy" : "Saved colors"}
									</p>
									<button
										type="button"
										onClick={saveCurrentColor}
										className="inline-flex items-center gap-0.5 text-[10px] font-medium text-accent hover:underline"
									>
										<Plus size={10} />
										{cs ? "Uložit aktuální" : "Save"}
									</button>
								</div>
								{saved.length > 0 ? (
									<div className="flex flex-wrap gap-1.5">
										{saved.map((c) => swatch(c, () => removeSavedColor(c)))}
									</div>
								) : (
									<p className="text-[10px] text-fg-muted">
										{cs ? "Klikněte na „Uložit aktuální“ pro vlastní paletu." : "Save favorite colors here."}
									</p>
								)}
							</div>
						</>
					)}

					{tab === "custom" && (
						<div className="space-y-3">
							{/* 2D Saturation / Brightness canvas */}
							<div
								ref={svBoxRef}
								onPointerDown={(e) => {
									e.currentTarget.setPointerCapture(e.pointerId);
									updateFromSvPointer(e.clientX, e.clientY);
								}}
								onPointerMove={(e) => {
									if (e.buttons === 1) updateFromSvPointer(e.clientX, e.clientY);
								}}
								style={{
									backgroundColor: `hsl(${hsv.h}, 100%, 50%)`,
									backgroundImage:
										"linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, transparent)",
								}}
								className="relative h-36 w-full cursor-crosshair overflow-hidden rounded-xl border border-black/15"
							>
								<span
									style={{
										left: `${hsv.s * 100}%`,
										top: `${(1 - hsv.v) * 100}%`,
									}}
									className="pointer-events-none absolute h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow"
								/>
							</div>

							{/* Hue slider */}
							<input
								type="range"
								min={0}
								max={359}
								value={hsv.h}
								onChange={(e) => {
									const h = Number(e.target.value);
									const next = { ...hsv, h };
									setHsv(next);
									setCustomHex(hsvToHex(next.h, next.s, next.v));
								}}
								aria-label="Hue"
								style={{
									background:
										"linear-gradient(to right, #ff0000 0%, #ffff00 17%, #00ff00 33%, #00ffff 50%, #0000ff 67%, #ff00ff 83%, #ff0000 100%)",
								}}
								className="h-3 w-full cursor-pointer appearance-none rounded-full"
							/>

							{/* HEX + RGB inputs. The RGB columns are wide enough for a
							    full 0-255 value and the native number spinners are hidden:
							    at 44px with spinners the third digit was clipped
							    ("25x"). min-w-0/w-full keep every input inside the
							    popover even when it shrinks to a narrow viewport. */}
							<div>
								<div
									aria-hidden="true"
									className="mb-1 grid grid-cols-[minmax(0,1fr)_3.25rem_3.25rem_3.25rem] gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-fg-muted"
								>
									<span className="px-1">Hex</span>
									<span className="text-center">R</span>
									<span className="text-center">G</span>
									<span className="text-center">B</span>
								</div>
								<div className="grid grid-cols-[minmax(0,1fr)_3.25rem_3.25rem_3.25rem] gap-1.5">
									<input
										value={customHex}
										onChange={(e) => {
											setCustomHex(e.target.value);
											const norm = normalizeHexColor(e.target.value);
											if (norm) setHsv(hexToHsv(norm));
										}}
										onKeyDown={(e) => {
											if (e.key === "Enter" && customValid) pick(customHex);
										}}
										placeholder="#rrggbb"
										spellCheck={false}
										aria-label="Hex"
										className="w-full min-w-0 rounded-lg border border-line bg-surface-subtle px-2 py-1.5 font-mono text-xs text-fg outline-none transition-colors focus:border-blue-500"
									/>
									{(["r", "g", "b"] as const).map((ch) => (
										<input
											key={ch}
											type="number"
											inputMode="numeric"
											min={0}
											max={255}
											value={rgb[ch]}
											onChange={(e) => {
												const v = Number(e.target.value) || 0;
												const nextHex = rgbToHex(
													ch === "r" ? v : rgb.r,
													ch === "g" ? v : rgb.g,
													ch === "b" ? v : rgb.b,
												);
												setCustomHex(nextHex);
												setHsv(hexToHsv(nextHex));
											}}
											aria-label={ch.toUpperCase()}
											className="w-full min-w-0 rounded-lg border border-line bg-surface-subtle px-1 py-1.5 text-center font-mono text-xs tabular-nums text-fg outline-none transition-colors [appearance:textfield] focus:border-blue-500 [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
										/>
									))}
								</div>
							</div>

							<div className="flex items-center justify-between gap-2">
								<button
									type="button"
									onClick={saveCurrentColor}
									className="inline-flex items-center gap-1 rounded-lg border border-line px-2.5 py-1.5 text-xs text-fg-muted hover:bg-surface-muted hover:text-fg"
								>
									<Plus size={12} />
									{cs ? "Uložit" : "Save"}
								</button>
								<button
									type="button"
									disabled={!customValid}
									onClick={() => pick(customHex)}
									className="rounded-full bg-blue-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-40"
								>
									{t("docs.color.apply")}
								</button>
							</div>
						</div>
					)}

					{tab === "gradient" && allowGradient && onPickGradient && (
						<div className="space-y-3">
							<div className="grid grid-cols-3 gap-2">
								{GRADIENT_PRESETS.map((g) => (
									<button
										key={g}
										type="button"
										onClick={() => {
											setOpen(false);
											onPickGradient(g);
										}}
										style={{ background: g }}
										className="h-9 rounded-xl border border-black/10 transition hover:scale-105"
									/>
								))}
							</div>
							<div className="flex min-w-0 items-center gap-2">
								<input type="color" value={gradFrom} onChange={(e) => setGradFrom(e.target.value)} className="h-8 w-10 shrink-0 rounded border border-line" />
								<input type="color" value={gradTo} onChange={(e) => setGradTo(e.target.value)} className="h-8 w-10 shrink-0 rounded border border-line" />
								<input
									type="range"
									min={0}
									max={360}
									value={gradAngle}
									onChange={(e) => setGradAngle(Number(e.target.value))}
									className="min-w-0 flex-1"
								/>
								<span className="w-8 shrink-0 text-right font-mono text-[10px] tabular-nums text-fg-muted">{gradAngle}°</span>
							</div>
							<div
								style={{ background: `linear-gradient(${gradAngle}deg, ${gradFrom} 0%, ${gradTo} 100%)` }}
								className="h-10 w-full rounded-xl border border-black/10"
							/>
							<div className="flex justify-end">
								<button
									type="button"
									onClick={() => {
										setOpen(false);
										onPickGradient(`linear-gradient(${gradAngle}deg, ${gradFrom} 0%, ${gradTo} 100%)`);
									}}
									className="rounded-full bg-blue-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
								>
									{cs ? "Použít přechod" : "Apply gradient"}
								</button>
							</div>
						</div>
					)}

					{onClear && (
						<button
							type="button"
							onClick={() => {
								setOpen(false);
								onClear();
							}}
							className="mt-2 flex w-full items-center gap-1.5 rounded-lg border-t border-line px-2 py-1.5 text-left text-xs text-fg-body transition-colors hover:bg-surface-muted"
						>
							<Trash2 size={12} />
							{clearLabel ?? t("common.none")}
						</button>
					)}
				</div>
			)}
		</span>
	);
}
