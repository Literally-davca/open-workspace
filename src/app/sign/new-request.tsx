"use client";

/*
 * New signature request wizard: pick/upload a PDF, list signers (order =
 * signing order in sequential mode), place fields on the rendered pages,
 * send. The server re-validates everything and snapshots the document.
 */

import { useEffect, useRef, useState } from "react";
import toast from "react-hot-toast";
import { Checkbox, Select } from "@/design-system";
import { authFetch } from "@/lib/auth/client";
import type { SignStringKey } from "@/lib/sign/i18n";
import {
	PdfPageView,
	fieldStyle,
	ghostButton,
	inputClass,
	labelClass,
	primaryButton,
	usePdfPages,
	useSignText,
	type SignFieldDto,
} from "./sign-ui";

type DrivePdf = { id: string; name: string; size: number };
type DraftField = Omit<SignFieldDto, "id" | "signerId"> & { key: string; signerIndex: number };

const FIELD_SIZES: Record<SignFieldDto["type"], { w: number; h: number }> = {
	signature: { w: 0.3, h: 0.08 },
	date: { w: 0.18, h: 0.045 },
	text: { w: 0.26, h: 0.045 },
	checkbox: { w: 0.24, h: 0.04 },
};
const SIGNER_COLORS = ["#0e7490", "#7c3aed", "#b45309", "#15803d", "#be185d", "#1d4ed8"];

export function NewSignRequest({
	locale,
	onCreated,
	onCancel,
}: {
	locale: string;
	onCreated: (requestId: string, mailFailed: boolean) => void;
	onCancel: () => void;
}) {
	const s = useSignText(locale);
	const [step, setStep] = useState(1);
	const [drivePdfs, setDrivePdfs] = useState<DrivePdf[]>([]);
	const [driveItemId, setDriveItemId] = useState("");
	const [upload, setUpload] = useState<File | null>(null);
	const [uploadUrl, setUploadUrl] = useState<string | null>(null);
	const [title, setTitle] = useState("");
	const [message, setMessage] = useState("");
	const [mode, setMode] = useState<"sequential" | "parallel">("sequential");
	const [expiresInDays, setExpiresInDays] = useState("30");
	const [reminderDays, setReminderDays] = useState("3");
	const [signers, setSigners] = useState<{ name: string; email: string }[]>([{ name: "", email: "" }]);
	const [fields, setFields] = useState<DraftField[]>([]);
	const [fieldSigner, setFieldSigner] = useState(0);
	const [fieldType, setFieldType] = useState<SignFieldDto["type"]>("signature");
	const [selectedField, setSelectedField] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const drag = useRef<{ key: string; dx: number; dy: number } | null>(null);
	const errorRef = useRef<HTMLParagraphElement>(null);

	useEffect(() => {
		void authFetch("/api/sign/drive-pdfs")
			.then(async (response) => {
				if (response.ok) setDrivePdfs(((await response.json()) as { files: DrivePdf[] }).files);
			})
			.catch(() => undefined);
	}, []);

	useEffect(() => {
		if (!upload) {
			setUploadUrl(null);
			return;
		}
		const url = URL.createObjectURL(upload);
		setUploadUrl(url);
		return () => URL.revokeObjectURL(url);
	}, [upload]);

	const documentUrl = upload
		? uploadUrl
		: driveItemId
			? `/api/drive/items/${encodeURIComponent(driveItemId)}/content`
			: null;
	const { pages } = usePdfPages(step === 3 ? documentUrl : null, !upload);

	const documentName = upload?.name ?? drivePdfs.find((file) => file.id === driveItemId)?.name ?? "";

	const addField = (page: number, at: { x: number; y: number }) => {
		const size = FIELD_SIZES[fieldType];
		const field: DraftField = {
			key: Math.random().toString(36).slice(2),
			signerIndex: fieldSigner,
			type: fieldType,
			page,
			x: Math.min(Math.max(0, at.x - size.w / 2), 1 - size.w),
			y: Math.min(Math.max(0, at.y - size.h / 2), 1 - size.h),
			w: size.w,
			h: size.h,
			required: true,
			label: "",
		};
		setFields((current) => [...current, field]);
		setSelectedField(field.key);
	};

	const moveField = (key: string, page: number, at: { x: number; y: number }) => {
		setFields((current) =>
			current.map((field) =>
				field.key === key && drag.current
					? {
							...field,
							page,
							x: Math.min(Math.max(0, at.x - drag.current.dx), 1 - field.w),
							y: Math.min(Math.max(0, at.y - drag.current.dy), 1 - field.h),
						}
					: field,
			),
		);
	};

	const send = async () => {
		setBusy(true);
		setError("");
		try {
			const form = new FormData();
			form.set(
				"payload",
				JSON.stringify({
					title: title.trim() || documentName.replace(/\.pdf$/i, ""),
					message,
					mode,
					expiresInDays: Number(expiresInDays),
					reminderDays: Number(reminderDays),
					signers,
					fields: fields.map((field) => ({
						signerIndex: field.signerIndex,
						type: field.type,
						page: field.page,
						x: field.x,
						y: field.y,
						w: field.w,
						h: field.h,
						required: field.required,
						label: field.label,
					})),
					sourceDriveItemId: upload ? undefined : driveItemId,
				}),
			);
			if (upload) form.set("file", upload);
			const response = await authFetch("/api/sign", { method: "POST", body: form });
			const data = (await response.json().catch(() => ({}))) as {
				request?: { id: string };
				mailFailed?: boolean;
				error?: string;
			};
			if (!response.ok || !data.request) throw new Error(data.error || s("sign.error"));
			onCreated(data.request.id, !!data.mailFailed);
		} catch (sendError) {
			const message = sendError instanceof Error ? sendError.message : s("sign.error");
			setError(message);
			// Send sits below every rendered page; the inline error at the
			// top of the wizard is off-screen by then.
			toast.error(message);
			errorRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
			setBusy(false);
		}
	};

	const signersValid = signers.every(
		(signer) => signer.name.trim() && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(signer.email.trim()),
	);
	const missingSignature = signers.filter(
		(_, index) => !fields.some((field) => field.signerIndex === index && field.type === "signature"),
	);
	const fieldsValid = missingSignature.length === 0;
	// Same ranges the server enforces (core.ts clampInt); flag them here so
	// a negative value is caught on step 1, not as a Send failure on step 3.
	const expiresValid = /^\d+$/.test(expiresInDays.trim()) && Number(expiresInDays) >= 1 && Number(expiresInDays) <= 90;
	const reminderValid = /^\d+$/.test(reminderDays.trim()) && Number(reminderDays) <= 30;
	const step1Reason = !documentName ? s("sign.needDocument") : !expiresValid ? s("sign.expiresRange") : !reminderValid ? s("sign.reminderRange") : null;
	const nextReason = step === 1 ? step1Reason : step === 2 && !signersValid ? s("sign.needSigners") : null;
	const selected = fields.find((field) => field.key === selectedField) ?? null;

	return (
		<div className="rounded-2xl border border-line bg-surface p-4 shadow-sm sm:p-6">
			<div className="mb-4 flex flex-wrap gap-2 text-xs font-semibold">
				{[s("sign.stepDocument"), s("sign.stepSigners"), s("sign.stepFields")].map((label, index) => (
					<span
						key={label}
						className={`rounded-full px-3 py-1 ${step === index + 1 ? "bg-primary text-on-fill" : "bg-surface-muted text-fg-muted"}`}
					>
						{label}
					</span>
				))}
			</div>
			{error && <p ref={errorRef} role="alert" className="mb-3 text-sm text-red-600">{error}</p>}

			{step === 1 && (
				<div className="space-y-4">
					<div>
						<span className={labelClass}>{s("sign.fromDrive")}</span>
						{drivePdfs.length ? (
							<Select
								className="w-full"
								value={driveItemId}
								onChange={(event) => {
									setDriveItemId(event.target.value);
									setUpload(null);
								}}
							>
								<option value="">—</option>
								{drivePdfs.map((file) => (
									<option key={file.id} value={file.id}>
										{file.name}
									</option>
								))}
							</Select>
						) : (
							<p className="text-sm text-fg-muted">{s("sign.noDrivePdfs")}</p>
						)}
					</div>
					<div>
						<span className={labelClass}>{s("sign.uploadPdf")}</span>
						<input
							type="file"
							accept="application/pdf,.pdf"
							className="block w-full text-sm text-fg"
							onChange={(event) => {
								const file = event.target.files?.[0] ?? null;
								setUpload(file);
								if (file) setDriveItemId("");
							}}
						/>
					</div>
					<div className="grid gap-3 sm:grid-cols-2">
						<label>
							<span className={labelClass}>{s("sign.requestTitle")}</span>
							<input className={inputClass} value={title} onChange={(event) => setTitle(event.target.value)} maxLength={200} placeholder={documentName} />
						</label>
						<label>
							<span className={labelClass}>{s("sign.mode.sequential")} / {s("sign.mode.parallel")}</span>
							<Select className="w-full" value={mode} onChange={(event) => setMode(event.target.value as "sequential" | "parallel")}>
								<option value="sequential">{s("sign.mode.sequential")}</option>
								<option value="parallel">{s("sign.mode.parallel")}</option>
							</Select>
						</label>
						<label>
							<span className={labelClass}>{s("sign.expiresInDays")}</span>
							<input
								type="number"
								min={1}
								max={90}
								step={1}
								inputMode="numeric"
								aria-invalid={!expiresValid || undefined}
								className={`${inputClass} ${expiresValid ? "" : "border-red-500"}`}
								value={expiresInDays}
								onChange={(event) => setExpiresInDays(event.target.value)}
							/>
							{!expiresValid && <span role="alert" className="mt-1 block text-xs text-red-600">{s("sign.expiresRange")}</span>}
						</label>
						<label>
							<span className={labelClass}>{s("sign.reminderDays")}</span>
							<input
								type="number"
								min={0}
								max={30}
								step={1}
								inputMode="numeric"
								aria-invalid={!reminderValid || undefined}
								className={`${inputClass} ${reminderValid ? "" : "border-red-500"}`}
								value={reminderDays}
								onChange={(event) => setReminderDays(event.target.value)}
							/>
							{!reminderValid && <span role="alert" className="mt-1 block text-xs text-red-600">{s("sign.reminderRange")}</span>}
						</label>
					</div>
					<label className="block">
						<span className={labelClass}>{s("sign.message")}</span>
						<textarea className={inputClass} rows={3} value={message} onChange={(event) => setMessage(event.target.value)} maxLength={2000} />
					</label>
				</div>
			)}

			{step === 2 && (
				<div className="space-y-3">
					{signers.map((signer, index) => (
						<div key={index} className="flex flex-wrap items-end gap-2">
							<span className="pb-2 text-sm font-semibold" style={{ color: SIGNER_COLORS[index % SIGNER_COLORS.length] }}>
								{index + 1}.
							</span>
							<label className="min-w-40 flex-1">
								<span className={labelClass}>{s("sign.signerName")}</span>
								<input
									className={inputClass}
									value={signer.name}
									onChange={(event) =>
										setSigners((current) => current.map((entry, i) => (i === index ? { ...entry, name: event.target.value } : entry)))
									}
								/>
							</label>
							<label className="min-w-52 flex-1">
								<span className={labelClass}>{s("sign.signerEmail")}</span>
								<input
									type="email"
									className={inputClass}
									value={signer.email}
									onChange={(event) =>
										setSigners((current) => current.map((entry, i) => (i === index ? { ...entry, email: event.target.value } : entry)))
									}
								/>
							</label>
							{signers.length > 1 && (
								<button
									type="button"
									className={ghostButton}
									onClick={() => {
										setSigners((current) => current.filter((_, i) => i !== index));
										setFields((current) =>
											current
												.filter((field) => field.signerIndex !== index)
												.map((field) => (field.signerIndex > index ? { ...field, signerIndex: field.signerIndex - 1 } : field)),
										);
									}}
								>
									{s("sign.removeSigner")}
								</button>
							)}
						</div>
					))}
					<button
						type="button"
						className={ghostButton}
						disabled={signers.length >= 20}
						onClick={() => setSigners((current) => [...current, { name: "", email: "" }])}
					>
						+ {s("sign.addSigner")}
					</button>
					<p className="text-xs text-fg-muted">
						{s("sign.internalSigner")} / {s("sign.externalSigner")}
					</p>
				</div>
			)}

			{step === 3 && (
				<div className="space-y-3">
					<div className="flex flex-wrap items-end gap-2">
						<label>
							<span className={labelClass}>{s("sign.fieldFor")}</span>
							<Select className="w-full" value={String(fieldSigner)} onChange={(event) => setFieldSigner(Number(event.target.value))}>
								{signers.map((signer, index) => (
									<option key={index} value={index}>
										{index + 1}. {signer.name || signer.email}
									</option>
								))}
							</Select>
						</label>
						<label>
							<span className={labelClass}>{s("sign.fieldType.signature")}</span>
							<Select className="w-full" value={fieldType} onChange={(event) => setFieldType(event.target.value as SignFieldDto["type"])}>
								{(["signature", "date", "text", "checkbox"] as const).map((type) => (
									<option key={type} value={type}>
										{s(`sign.fieldType.${type}` as SignStringKey)}
									</option>
								))}
							</Select>
						</label>
						{selected && (
							<>
								<label className="min-w-40 flex-1">
									<span className={labelClass}>{s("sign.fieldLabel")}</span>
									<input
										className={inputClass}
										value={selected.label}
										maxLength={120}
										onChange={(event) =>
											setFields((current) => current.map((field) => (field.key === selected.key ? { ...field, label: event.target.value } : field)))
										}
									/>
								</label>
								<label className="flex items-center gap-2 pb-2 text-sm text-fg">
									<Checkbox
										checked={selected.required}
										disabled={selected.type === "signature"}
										onChange={(event) =>
											setFields((current) => current.map((field) => (field.key === selected.key ? { ...field, required: event.target.checked } : field)))
										}
									/>
									{s("sign.fieldRequired")}
								</label>
							</>
						)}
					</div>
					<p className="text-sm text-fg-muted">{s("sign.placeFieldsHint")}</p>
					{!pages.length && <p className="text-sm text-fg-muted">{s("sign.loading")}</p>}
					<div className="space-y-4">
						{pages.map((page) => (
							<PdfPageView key={page.pageNumber} page={page} onClick={(at) => addField(page.pageNumber, at)}>
								{fields
									.filter((field) => field.page === page.pageNumber)
									.map((field) => (
										<div
											key={field.key}
											className="absolute flex cursor-move items-center justify-center rounded border-2 border-dashed text-[11px] font-semibold text-white"
											style={{
												...fieldStyle(field),
												borderColor: SIGNER_COLORS[field.signerIndex % SIGNER_COLORS.length],
												backgroundColor: `${SIGNER_COLORS[field.signerIndex % SIGNER_COLORS.length]}55`,
											}}
											onClick={(event) => {
												event.stopPropagation();
												setSelectedField(field.key);
											}}
											onPointerDown={(event) => {
												const parent = (event.currentTarget.parentElement as HTMLElement).getBoundingClientRect();
												drag.current = {
													key: field.key,
													dx: (event.clientX - parent.left) / parent.width - field.x,
													dy: (event.clientY - parent.top) / parent.height - field.y,
												};
												(event.target as HTMLElement).setPointerCapture(event.pointerId);
											}}
											onPointerMove={(event) => {
												if (drag.current?.key !== field.key) return;
												const parent = (event.currentTarget.parentElement as HTMLElement).getBoundingClientRect();
												moveField(field.key, page.pageNumber, {
													x: (event.clientX - parent.left) / parent.width,
													y: (event.clientY - parent.top) / parent.height,
												});
											}}
											onPointerUp={() => {
												drag.current = null;
											}}
										>
											<span className="pointer-events-none px-1 text-center">
												{field.signerIndex + 1}. {s(`sign.fieldType.${field.type}` as SignStringKey)}
											</span>
											<button
												type="button"
												aria-label="×"
												className="absolute -right-2 -top-2 flex h-5 w-5 items-center justify-center rounded-full bg-red-600 text-xs text-white"
												onClick={(event) => {
													event.stopPropagation();
													setFields((current) => current.filter((entry) => entry.key !== field.key));
												}}
											>
												×
											</button>
										</div>
									))}
							</PdfPageView>
						))}
					</div>
				</div>
			)}

			<div className="mt-5 flex flex-wrap items-center gap-2">
				{step > 1 && (
					<button type="button" className={ghostButton} onClick={() => setStep(step - 1)}>
						{s("sign.back")}
					</button>
				)}
				{step < 3 ? (
					<button
						type="button"
						className={primaryButton}
						disabled={nextReason !== null}
						aria-describedby={nextReason ? "sign-next-reason" : undefined}
						onClick={() => setStep(step + 1)}
					>
						{s("sign.next")}
					</button>
				) : (
					<button
						type="button"
						className={primaryButton}
						disabled={!fieldsValid || busy}
						aria-describedby={!fieldsValid ? "sign-next-reason" : undefined}
						onClick={() => void send()}
					>
						{busy ? s("sign.sending") : s("sign.sendRequest")}
					</button>
				)}
				<button type="button" className={ghostButton} onClick={onCancel}>
					{s("sign.cancel")}
				</button>
				{nextReason && (
					<p id="sign-next-reason" className="w-full text-xs text-fg-muted">{nextReason}</p>
				)}
				{step === 3 && !fieldsValid && (
					<p id="sign-next-reason" className="w-full text-xs text-fg-muted">
						{s("sign.needSignatureFields", {
							names: missingSignature.map((signer) => signer.name.trim() || signer.email).join(", "),
						})}
					</p>
				)}
			</div>
		</div>
	);
}
