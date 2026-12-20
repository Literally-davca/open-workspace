"use client";

/*
 * Shared OpenSign UI: PDF page rendering with field overlays, the signature
 * pad (drawn or typed, both exported as a transparent PNG), and the signing
 * panel used by internal signers (/sign/[id]) and external signers
 * (/sign-doc/[token]) alike.
 */

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Checkbox } from "@/design-system";
import { authFetch } from "@/lib/auth/client";
import { renderPdfPages } from "@/lib/pdf-tools/pdf-render";
import { signText, type SignStringKey } from "@/lib/sign/i18n";

export const inputClass =
	"w-full rounded-lg border border-line bg-surface px-3 py-1.5 text-sm text-fg outline-none transition-colors focus:border-accent";
export const labelClass = "mb-1 block text-xs font-medium text-fg-secondary";
export const primaryButton =
	"inline-flex items-center gap-1.5 rounded-full bg-primary px-4 py-1.5 text-xs font-semibold text-on-fill transition-[transform,background-color] duration-150 hover:bg-primary-hover active:scale-[0.97] disabled:opacity-50";
export const ghostButton =
	"inline-flex items-center gap-1.5 rounded-full border border-line px-3 py-1.5 text-xs font-medium text-fg transition-colors hover:bg-surface-muted active:scale-[0.97] disabled:opacity-50";

export type SignFieldDto = {
	id: string;
	signerId: string;
	type: "signature" | "date" | "text" | "checkbox";
	page: number;
	x: number;
	y: number;
	w: number;
	h: number;
	required: boolean;
	label: string;
};

export type SignFieldValueDto = {
	kind?: string;
	pngBase64?: string;
	typedName?: string;
	text?: string;
	checked?: boolean;
};

export function useSignText(locale: string) {
	return useCallback(
		(key: SignStringKey, vars?: Record<string, string | number>) => signText(locale, key, vars),
		[locale],
	);
}

/* ---------------------------------------------------------------- PDF pages */

export type RenderedSignPage = { pageNumber: number; url: string; width: number; height: number };

/** Fetches a PDF (session or grant cookie) and renders its pages to images. */
export function usePdfPages(documentUrl: string | null, authenticated: boolean) {
	const [pages, setPages] = useState<RenderedSignPage[]>([]);
	const [error, setError] = useState("");
	useEffect(() => {
		if (!documentUrl) return;
		let cancelled = false;
		const urls: string[] = [];
		(async () => {
			try {
				const response = authenticated ? await authFetch(documentUrl) : await fetch(documentUrl);
				if (!response.ok) throw new Error(`HTTP ${response.status}`);
				const bytes = new Uint8Array(await response.arrayBuffer());
				const rendered = await renderPdfPages(bytes, { scale: 1.6, format: "jpeg", quality: 0.85 });
				if (cancelled) return;
				const mapped = rendered.map((page) => {
					const url = URL.createObjectURL(page.blob);
					urls.push(url);
					return { pageNumber: page.pageNumber, url, width: page.width, height: page.height };
				});
				setPages(mapped);
			} catch {
				if (!cancelled) setError("document");
			}
		})();
		return () => {
			cancelled = true;
			for (const url of urls) URL.revokeObjectURL(url);
		};
	}, [documentUrl, authenticated]);
	return { pages, error };
}

export function PdfPageView({
	page,
	children,
	onClick,
}: {
	page: RenderedSignPage;
	children?: ReactNode;
	onClick?: (fraction: { x: number; y: number }) => void;
}) {
	const ref = useRef<HTMLDivElement>(null);
	return (
		<div
			ref={ref}
			className="relative mx-auto w-full max-w-3xl overflow-hidden rounded-lg border border-line bg-white shadow-sm"
			onClick={
				onClick
					? (event) => {
							const rect = ref.current?.getBoundingClientRect();
							if (!rect) return;
							onClick({ x: (event.clientX - rect.left) / rect.width, y: (event.clientY - rect.top) / rect.height });
						}
					: undefined
			}
		>
			{/* eslint-disable-next-line @next/next/no-img-element -- rendered PDF page blob */}
			<img src={page.url} alt="" className="block w-full select-none" draggable={false} />
			{children}
		</div>
	);
}

export function fieldStyle(field: { x: number; y: number; w: number; h: number }) {
	return {
		left: `${field.x * 100}%`,
		top: `${field.y * 100}%`,
		width: `${field.w * 100}%`,
		height: `${field.h * 100}%`,
	};
}

/* ------------------------------------------------------------- signature pad */

function canvasPngBase64(canvas: HTMLCanvasElement): string {
	return canvas.toDataURL("image/png").split(",")[1] ?? "";
}

export function SignaturePad({
	locale,
	initialName,
	onApply,
}: {
	locale: string;
	initialName: string;
	onApply: (value: SignFieldValueDto) => void;
}) {
	const s = useSignText(locale);
	const [tab, setTab] = useState<"drawn" | "typed">("drawn");
	const [typedName, setTypedName] = useState(initialName);
	const [hasInk, setHasInk] = useState(false);
	const canvasRef = useRef<HTMLCanvasElement>(null);
	const drawing = useRef(false);
	const last = useRef<{ x: number; y: number } | null>(null);

	const point = (event: React.PointerEvent) => {
		const canvas = canvasRef.current!;
		const rect = canvas.getBoundingClientRect();
		return {
			x: ((event.clientX - rect.left) / rect.width) * canvas.width,
			y: ((event.clientY - rect.top) / rect.height) * canvas.height,
		};
	};

	const clear = () => {
		const canvas = canvasRef.current;
		canvas?.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
		setHasInk(false);
	};

	const apply = () => {
		if (tab === "drawn") {
			const canvas = canvasRef.current;
			if (!canvas || !hasInk) return;
			onApply({ kind: "drawn", pngBase64: canvasPngBase64(canvas) });
			return;
		}
		const name = typedName.trim();
		if (!name) return;
		const canvas = document.createElement("canvas");
		canvas.width = 720;
		canvas.height = 200;
		const context = canvas.getContext("2d")!;
		context.fillStyle = "#0d1a59";
		context.textBaseline = "middle";
		let size = 92;
		const font = () => `italic ${size}px "Segoe Script", "Brush Script MT", "Apple Chancery", cursive`;
		context.font = font();
		while (context.measureText(name).width > canvas.width - 32 && size > 28) {
			size -= 6;
			context.font = font();
		}
		context.fillText(name, 16, canvas.height / 2);
		onApply({ kind: "typed", pngBase64: canvasPngBase64(canvas), typedName: name });
	};

	return (
		<div className="rounded-2xl border border-line bg-surface p-4">
			<div className="mb-3 flex gap-2">
				<button type="button" className={tab === "drawn" ? primaryButton : ghostButton} onClick={() => setTab("drawn")}>
					{s("sign.drawSignature")}
				</button>
				<button type="button" className={tab === "typed" ? primaryButton : ghostButton} onClick={() => setTab("typed")}>
					{s("sign.typeSignature")}
				</button>
			</div>
			{tab === "drawn" ? (
				<>
					<canvas
						ref={canvasRef}
						width={720}
						height={220}
						className="w-full touch-none rounded-lg border border-dashed border-line bg-white"
						onPointerDown={(event) => {
							drawing.current = true;
							last.current = point(event);
							(event.target as HTMLElement).setPointerCapture(event.pointerId);
						}}
						onPointerMove={(event) => {
							if (!drawing.current || !last.current) return;
							const canvas = canvasRef.current!;
							const context = canvas.getContext("2d")!;
							const next = point(event);
							context.strokeStyle = "#0d1a59";
							context.lineWidth = 3.2;
							context.lineCap = "round";
							context.lineJoin = "round";
							context.beginPath();
							context.moveTo(last.current.x, last.current.y);
							context.lineTo(next.x, next.y);
							context.stroke();
							last.current = next;
							setHasInk(true);
						}}
						onPointerUp={() => {
							drawing.current = false;
							last.current = null;
						}}
					/>
					<p className="mt-1 text-xs text-fg-muted">{s("sign.signatureHint")}</p>
				</>
			) : (
				<>
					<input
						className={inputClass}
						value={typedName}
						onChange={(event) => setTypedName(event.target.value)}
						placeholder={s("sign.typeYourName")}
						maxLength={120}
					/>
					<p
						className="mt-3 flex h-24 items-center justify-center rounded-lg border border-dashed border-line bg-white px-4 text-4xl text-[#0d1a59]"
						style={{ fontFamily: '"Segoe Script", "Brush Script MT", "Apple Chancery", cursive' }}
					>
						{typedName.trim() || " "}
					</p>
				</>
			)}
			<div className="mt-3 flex gap-2">
				<button type="button" className={primaryButton} disabled={tab === "drawn" ? !hasInk : !typedName.trim()} onClick={apply}>
					{s("sign.applySignature")}
				</button>
				{tab === "drawn" && (
					<button type="button" className={ghostButton} onClick={clear}>
						{s("sign.clearSignature")}
					</button>
				)}
			</div>
		</div>
	);
}

/* -------------------------------------------------------------- signing panel */

export function SigningPanel({
	locale,
	signerName,
	fields,
	documentUrl,
	authenticated,
	onSubmit,
	onDecline,
}: {
	locale: string;
	signerName: string;
	fields: SignFieldDto[];
	documentUrl: string;
	authenticated: boolean;
	onSubmit: (values: Record<string, SignFieldValueDto>) => Promise<void>;
	onDecline: (reason: string) => Promise<void>;
}) {
	const s = useSignText(locale);
	const { pages, error } = usePdfPages(documentUrl, authenticated);
	const [values, setValues] = useState<Record<string, SignFieldValueDto>>({});
	const [consent, setConsent] = useState(false);
	const [busy, setBusy] = useState(false);
	const [message, setMessage] = useState("");
	const today = new Date().toISOString().slice(0, 10);

	const setValue = (fieldId: string, value: SignFieldValueDto) =>
		setValues((current) => ({ ...current, [fieldId]: value }));

	const complete = fields.every((field) => {
		const value = values[field.id];
		if (field.type === "signature") return !!value?.pngBase64;
		if (field.type === "text") return !field.required || !!value?.text?.trim();
		if (field.type === "checkbox") return !field.required || value?.checked === true;
		return true;
	});

	const submit = async () => {
		setBusy(true);
		setMessage("");
		try {
			await onSubmit(values);
		} catch (submitError) {
			setMessage(submitError instanceof Error ? submitError.message : s("sign.error"));
			setBusy(false);
		}
	};

	const decline = async () => {
		const reason = window.prompt(s("sign.declinePrompt")) ?? "";
		setBusy(true);
		try {
			await onDecline(reason);
		} catch (declineError) {
			setMessage(declineError instanceof Error ? declineError.message : s("sign.error"));
			setBusy(false);
		}
	};

	return (
		<div className="space-y-4">
			<p className="text-sm text-fg-muted">{s("sign.fieldClickHint")}</p>
			{error && <p className="text-sm text-red-600">{s("sign.error")}</p>}
			{!pages.length && !error && <p className="text-sm text-fg-muted">{s("sign.loading")}</p>}
			{pages.map((page) => (
				<PdfPageView key={page.pageNumber} page={page}>
					{fields
						.filter((field) => field.page === page.pageNumber)
						.map((field) => {
							const value = values[field.id];
							return (
								<div
									key={field.id}
									className="absolute flex items-center justify-center overflow-hidden rounded border-2 border-dashed border-cyan-700 bg-cyan-100/50 text-[11px] font-medium text-cyan-900"
									style={fieldStyle(field)}
								>
									{field.type === "signature" && value?.pngBase64 ? (
										// eslint-disable-next-line @next/next/no-img-element -- signature preview data URL
										<img src={`data:image/png;base64,${value.pngBase64}`} alt="" className="max-h-full max-w-full object-contain" />
									) : field.type === "date" ? (
										today
									) : field.type === "text" && value?.text ? (
										value.text
									) : field.type === "checkbox" ? (
										value?.checked ? "☑" : "☐"
									) : (
										s(`sign.fieldType.${field.type}` as SignStringKey)
									)}
								</div>
							);
						})}
				</PdfPageView>
			))}

			<div className="space-y-3 rounded-2xl border border-line bg-surface p-4">
				{fields.map((field) => (
					<div key={field.id}>
						<span className={labelClass}>
							{s(`sign.fieldType.${field.type}` as SignStringKey)}
							{field.label ? ` — ${field.label}` : ""} · {s("sign.page", { page: field.page, total: pages.length || field.page })}
							{field.required ? " *" : ""}
						</span>
						{field.type === "signature" &&
							(values[field.id]?.pngBase64 ? (
								<div className="flex items-center gap-3">
									{/* eslint-disable-next-line @next/next/no-img-element -- signature preview data URL */}
									<img
										src={`data:image/png;base64,${values[field.id].pngBase64}`}
										alt=""
										className="h-14 rounded border border-line bg-white object-contain px-2"
									/>
									<button
										type="button"
										className={ghostButton}
										onClick={() => setValues((current) => ({ ...current, [field.id]: {} }))}
									>
										{s("sign.clearSignature")}
									</button>
								</div>
							) : (
								<SignaturePad locale={locale} initialName={signerName} onApply={(value) => setValue(field.id, value)} />
							))}
						{field.type === "text" && (
							<input
								className={inputClass}
								value={values[field.id]?.text ?? ""}
								onChange={(event) => setValue(field.id, { text: event.target.value })}
								maxLength={500}
							/>
						)}
						{field.type === "checkbox" && (
							<label className="flex items-center gap-2 text-sm text-fg">
								<Checkbox
									checked={values[field.id]?.checked === true}
									onChange={(event) => setValue(field.id, { checked: event.target.checked })}
								/>
								{field.label || s("sign.fieldType.checkbox")}
							</label>
						)}
						{field.type === "date" && <p className="text-sm text-fg">{today}</p>}
					</div>
				))}
				<label className="flex items-start gap-2 text-sm text-fg">
					<Checkbox checked={consent} onChange={(event) => setConsent(event.target.checked)} />
					<span>{s("sign.consent")}</span>
				</label>
				<p className="text-xs text-fg-muted">{s("sign.legalNote")}</p>
				{message && <p className="text-sm text-red-600">{message}</p>}
				<div className="flex flex-wrap gap-2">
					<button type="button" className={primaryButton} disabled={!consent || !complete || busy} onClick={() => void submit()}>
						{s("sign.finishSigning")}
					</button>
					<button type="button" className={ghostButton} disabled={busy} onClick={() => void decline()}>
						{s("sign.decline")}
					</button>
				</div>
			</div>
		</div>
	);
}
