/*
 * OpenSign PDF work, on @cantoo/pdf-lib (the same engine as the PDF tools):
 * inspect an uploaded/Drive PDF, stamp the filled fields onto the pages,
 * append the certificate (audit trail) pages, embed the machine-readable
 * certificate as a PDF attachment, and lock the result with an empty user
 * password + a random, discarded owner password and modifying/annotating
 * permissions off. Readers open it without a prompt; compliant editors
 * refuse changes. This is tamper-evidence for a simple signature, not a
 * PAdES signature.
 *
 * Text is drawn with the standard Helvetica font (WinAnsi), so Czech
 * diacritics in drawn text degrade via toWinAnsiText; signature images and
 * the embedded JSON certificate carry the full Unicode values.
 */

import { PDFDocument, StandardFonts, rgb } from "@cantoo/pdf-lib";
import { toWinAnsiText } from "@/lib/pdf-tools/pdf-tools";
import type { SignFieldType, SignFieldValue } from "./core";

export type PdfInspection = { pageCount: number };

/** Throws with a user-facing message when the bytes are not a usable PDF. */
export async function inspectSignPdf(bytes: Uint8Array): Promise<PdfInspection> {
	if (bytes.length < 5 || new TextDecoder().decode(bytes.slice(0, 5)) !== "%PDF-") {
		throw new Error("The document is not a PDF file");
	}
	let doc: PDFDocument;
	try {
		doc = await PDFDocument.load(bytes);
	} catch {
		// Encrypted-with-password and corrupt files land here alike; neither
		// can be stamped reliably, so both fail closed.
		throw new Error("The PDF could not be opened (it may be password-protected or damaged)");
	}
	if (doc.isEncrypted) throw new Error("Password-protected PDFs cannot be sent for signature");
	const pageCount = doc.getPageCount();
	if (pageCount < 1) throw new Error("The PDF has no pages");
	return { pageCount };
}

export type StampField = {
	type: SignFieldType;
	page: number;
	x: number;
	y: number;
	w: number;
	h: number;
	label: string;
	value: SignFieldValue;
	signerName: string;
	signedDateLabel: string;
};

export type CertificateSigner = {
	name: string;
	email: string;
	status: string;
	signedAt: string | null;
	ip: string | null;
	userAgent: string | null;
	signatureKind: string | null;
};

export type CertificateEvent = {
	seq: number;
	kind: string;
	actor: string;
	detail: string;
	createdAt: string;
	hash: string;
};

export type CertificateData = {
	requestId: string;
	title: string;
	senderName: string;
	senderEmail: string;
	mode: string;
	createdAt: string;
	completedAt: string;
	sourceName: string;
	sourceSha256: string;
	signers: CertificateSigner[];
	events: CertificateEvent[];
	chainTip: string;
};

function base64ToBytes(value: string): Uint8Array {
	const binary = atob(value);
	const bytes = new Uint8Array(binary.length);
	for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
	return bytes;
}

const INK = rgb(0.05, 0.1, 0.35);

/** Stamps every filled field onto its page (fractions, top-left origin). */
async function stampFields(doc: PDFDocument, fields: StampField[]): Promise<void> {
	const font = await doc.embedFont(StandardFonts.Helvetica);
	for (const field of fields) {
		const page = doc.getPage(field.page - 1);
		const { width, height } = page.getSize();
		const x = field.x * width;
		const w = field.w * width;
		const h = field.h * height;
		const yTop = height - field.y * height;
		const y = yTop - h;
		if (field.type === "signature" && field.value.pngBase64) {
			const image = await doc.embedPng(base64ToBytes(field.value.pngBase64));
			const scale = Math.min(w / image.width, h / image.height);
			const drawW = image.width * scale;
			const drawH = image.height * scale;
			page.drawImage(image, { x: x + (w - drawW) / 2, y: y + (h - drawH) / 2, width: drawW, height: drawH });
			// A thin rule + caption under the mark, like paper signing blocks.
			page.drawLine({ start: { x, y: y - 2 }, end: { x: x + w, y: y - 2 }, thickness: 0.5, color: rgb(0.55, 0.55, 0.55) });
			const caption = toWinAnsiText(`${field.signerName} · ${field.signedDateLabel}`);
			if (caption) page.drawText(caption, { x, y: y - 10, size: 6.5, font, color: rgb(0.35, 0.35, 0.35), maxWidth: w });
		} else if (field.type === "date") {
			const text = toWinAnsiText(field.signedDateLabel);
			const size = Math.min(12, Math.max(7, h * 0.7));
			page.drawText(text, { x: x + 2, y: y + (h - size) / 2, size, font, color: INK, maxWidth: w - 4 });
		} else if (field.type === "text" && field.value.text) {
			const text = toWinAnsiText(field.value.text);
			const size = Math.min(12, Math.max(7, h * 0.7));
			page.drawText(text, { x: x + 2, y: y + (h - size) / 2, size, font, color: INK, maxWidth: w - 4 });
		} else if (field.type === "checkbox") {
			const box = Math.min(w, h, 16);
			page.drawRectangle({ x, y: y + (h - box) / 2, width: box, height: box, borderWidth: 1, borderColor: INK });
			if (field.value.checked) {
				const by = y + (h - box) / 2;
				page.drawLine({ start: { x: x + box * 0.18, y: by + box * 0.5 }, end: { x: x + box * 0.42, y: by + box * 0.22 }, thickness: 1.6, color: INK });
				page.drawLine({ start: { x: x + box * 0.42, y: by + box * 0.22 }, end: { x: x + box * 0.85, y: by + box * 0.82 }, thickness: 1.6, color: INK });
			}
			if (field.label) {
				const size = Math.min(11, Math.max(7, h * 0.6));
				page.drawText(toWinAnsiText(field.label), { x: x + box + 4, y: y + (h - size) / 2, size, font, color: INK, maxWidth: Math.max(10, w - box - 6) });
			}
		}
	}
}

function wrapLine(text: string, maxChars: number): string[] {
	const words = text.split(/\s+/).filter(Boolean);
	const lines: string[] = [];
	let current = "";
	for (const word of words) {
		if (current && current.length + 1 + word.length > maxChars) {
			lines.push(current);
			current = word;
		} else {
			current = current ? `${current} ${word}` : word;
		}
		while (current.length > maxChars) {
			lines.push(current.slice(0, maxChars));
			current = current.slice(maxChars);
		}
	}
	if (current) lines.push(current);
	return lines.length ? lines : [""];
}

/** Certificate pages: who signed, when, from where, hashes, event chain. */
async function appendCertificate(doc: PDFDocument, cert: CertificateData): Promise<void> {
	const font = await doc.embedFont(StandardFonts.Helvetica);
	const bold = await doc.embedFont(StandardFonts.HelveticaBold);
	const pageWidth = 595.28; // A4
	const pageHeight = 841.89;
	const margin = 48;
	let page = doc.addPage([pageWidth, pageHeight]);
	let y = pageHeight - margin;
	const line = (text: string, options: { size?: number; bold?: boolean; gap?: number; color?: ReturnType<typeof rgb> } = {}) => {
		const size = options.size ?? 10;
		for (const part of wrapLine(toWinAnsiText(text), Math.floor((pageWidth - margin * 2) / (size * 0.52)))) {
			if (y < margin + size) {
				page = doc.addPage([pageWidth, pageHeight]);
				y = pageHeight - margin;
			}
			page.drawText(part, { x: margin, y, size, font: options.bold ? bold : font, color: options.color ?? rgb(0.1, 0.1, 0.1) });
			y -= size * 1.45;
		}
		y -= options.gap ?? 2;
	};

	line("OpenSign certificate / audit trail", { size: 16, bold: true, gap: 8 });
	line("Simple electronic signature. This certificate records the signing process; it is not a qualified signature under eIDAS.", { size: 9, color: rgb(0.35, 0.35, 0.35), gap: 10 });
	line(`Document: ${cert.title}`, { bold: true });
	line(`Source file: ${cert.sourceName}`);
	line(`Source SHA-256: ${cert.sourceSha256}`, { size: 8.5 });
	line(`Request ID: ${cert.requestId}`, { size: 8.5 });
	line(`Sent by: ${cert.senderName} <${cert.senderEmail}>`);
	line(`Signing order: ${cert.mode}`);
	line(`Created: ${cert.createdAt}`);
	line(`Completed: ${cert.completedAt}`, { gap: 10 });

	line("Signers", { size: 12, bold: true, gap: 4 });
	for (const signer of cert.signers) {
		line(`${signer.name} <${signer.email}> — ${signer.status}`, { bold: true });
		if (signer.signedAt) line(`  Signed: ${signer.signedAt}${signer.signatureKind ? ` (${signer.signatureKind} signature)` : ""}`);
		if (signer.ip) line(`  IP: ${signer.ip}`);
		if (signer.userAgent) line(`  User agent: ${signer.userAgent}`, { size: 8.5 });
		y -= 4;
	}

	line("Events (hash-chained)", { size: 12, bold: true, gap: 4 });
	for (const event of cert.events) {
		line(`#${event.seq} ${event.createdAt} ${event.kind} ${event.actor}${event.detail ? ` — ${event.detail}` : ""}`, { size: 9 });
		line(`  hash: ${event.hash}`, { size: 7.5, color: rgb(0.4, 0.4, 0.4) });
	}
	line(`Chain tip: ${cert.chainTip}`, { size: 8.5, gap: 8 });
	line("The full certificate (Unicode) is embedded in this PDF as opensign-certificate.json. The signed file is locked against modification; any change invalidates the hashes above.", { size: 9, color: rgb(0.35, 0.35, 0.35) });
}

export type FinalizeResult = { signedPdf: Uint8Array; certificatePdf: Uint8Array };

/**
 * Produces the locked signed PDF (source + stamps + certificate pages +
 * embedded JSON) and a standalone certificate PDF (same certificate pages
 * on their own, also locked) for filing next to it in Drive.
 */
export async function finalizeSignedPdf(
	sourceBytes: Uint8Array,
	fields: StampField[],
	cert: CertificateData,
): Promise<FinalizeResult> {
	const doc = await PDFDocument.load(sourceBytes);
	await stampFields(doc, fields);
	await appendCertificate(doc, cert);
	await doc.attach(new TextEncoder().encode(JSON.stringify(cert, null, 2)), "opensign-certificate.json", {
		mimeType: "application/json",
		description: "OpenSign certificate / audit trail",
	});
	doc.setTitle(cert.title);
	doc.setSubject(`Signed with OpenSign. Source SHA-256: ${cert.sourceSha256}. Chain tip: ${cert.chainTip}`);
	doc.setProducer("OpenSign");
	doc.setModificationDate(new Date(cert.completedAt));
	lock(doc);
	const signedPdf = await doc.save();

	const certDoc = await PDFDocument.create();
	await appendCertificate(certDoc, cert);
	await certDoc.attach(new TextEncoder().encode(JSON.stringify(cert, null, 2)), "opensign-certificate.json", {
		mimeType: "application/json",
		description: "OpenSign certificate / audit trail",
	});
	certDoc.setTitle(`${cert.title} — certificate`);
	certDoc.setProducer("OpenSign");
	lock(certDoc);
	const certificatePdf = await certDoc.save();
	return { signedPdf, certificatePdf };
}

function lock(doc: PDFDocument): void {
	// Empty user password: opens everywhere without a prompt. Random owner
	// password, discarded: nobody can lift the permissions through the UI.
	const owner = [...crypto.getRandomValues(new Uint8Array(24))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
	doc.encrypt({
		userPassword: "",
		ownerPassword: owner,
		permissions: {
			printing: "highResolution",
			copying: true,
			modifying: false,
			annotating: false,
			fillingForms: false,
			contentAccessibility: true,
			documentAssembly: false,
		},
	});
}
