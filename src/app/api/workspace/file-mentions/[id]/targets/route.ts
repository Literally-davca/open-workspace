import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { requireUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";
import { getDriveItem, getDriveRole } from "@/lib/drive/access";
import { decryptDriveBytes } from "@/lib/drive/encryption";
import { classifyDriveFile, stripNativeFileMetadata, type SlideItem } from "@/lib/workspace/files";
import { isWorkspaceModuleEnabled, WORKSPACE_KIND_MODULE } from "@/lib/workspace/modules";

type Params = { params: Promise<{ id: string }> };

export type DocumentLinkTarget =
	| { kind: "heading"; slug: string; label: string; level: number }
	| { kind: "sheet"; name: string; label: string }
	| { kind: "slide"; slideId: string; index: number; label: string };

function slugifyHeading(text: string): string {
	return text
		.toLowerCase()
		.normalize("NFD")
		.replace(/[\u0300-\u036f]/g, "")
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 64) || "section";
}

export async function GET(request: Request, { params }: Params) {
	const env = getEnv();
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}

	const { id } = await params;
	const db = getDb(env);
	const item = await getDriveItem(db, id);
	if (!item || item.kind !== "file" || !item.r2Key) {
		return NextResponse.json({ targets: [] });
	}
	const role = await getDriveRole(db, user.id, item);
	if (!role) {
		return NextResponse.json({ error: "Forbidden" }, { status: 403 });
	}

	const docKind = classifyDriveFile(item.name, item.contentType);
	if (!docKind) {
		return NextResponse.json({ targets: [] });
	}
	// Same editor-module gate as opening the file, and never pull a file
	// larger than the editor itself would load (32 MB) into memory just
	// to list its headings/sheets/slides.
	if (!(await isWorkspaceModuleEnabled(env.DB, WORKSPACE_KIND_MODULE[docKind]))) {
		return NextResponse.json({ error: "This module is disabled" }, { status: 403 });
	}
	if (item.size > 32 * 1024 * 1024) {
		return NextResponse.json({ error: "File is too large" }, { status: 413 });
	}

	const obj = await env.BUCKET.get(item.r2Key);
	if (!obj) return NextResponse.json({ targets: [] });
	if (obj.size > 32 * 1024 * 1024 + 1024) {
		return NextResponse.json({ error: "File is too large" }, { status: 413 });
	}

	const plain = decryptDriveBytes(new Uint8Array(await obj.arrayBuffer()), env);
	const strippedBytes = stripNativeFileMetadata(item.name, item.contentType, plain);
	const rawText = new TextDecoder("utf-8", { fatal: false }).decode(strippedBytes);
	const targets: DocumentLinkTarget[] = [];

	if (docKind === "doc") {
		const headingRegex = /<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi;
		let match: RegExpExecArray | null;
		const seen = new Map<string, number>();
		while ((match = headingRegex.exec(rawText)) !== null && targets.length < 60) {
			const level = Number(match[1]);
			const text = match[2].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
			if (!text) continue;
			const baseSlug = slugifyHeading(text);
			const count = seen.get(baseSlug) ?? 0;
			seen.set(baseSlug, count + 1);
			const slug = count === 0 ? baseSlug : `${baseSlug}-${count + 1}`;
			targets.push({ kind: "heading", slug, label: text.slice(0, 120), level });
		}
	} else if (docKind === "sheet") {
		try {
			const parsed = JSON.parse(rawText) as {
				sheetOrder?: string[];
				sheets?: Record<string, { name?: string }>;
			};
			const order = parsed.sheetOrder ?? Object.keys(parsed.sheets ?? {});
			for (const sheetId of order.slice(0, 40)) {
				const name = parsed.sheets?.[sheetId]?.name || sheetId;
				targets.push({ kind: "sheet", name, label: name });
			}
		} catch {
			// ignore malformed sheet
		}
	} else if (docKind === "slide") {
		try {
			const parsed = JSON.parse(rawText) as { slides?: SlideItem[] } | SlideItem[];
			const slides = Array.isArray(parsed) ? parsed : parsed.slides ?? [];
			slides.slice(0, 100).forEach((s, idx) => {
				targets.push({
					kind: "slide",
					slideId: s.id || String(idx + 1),
					index: idx,
					label: s.title?.trim() || `Slide ${idx + 1}`,
				});
			});
		} catch {
			// ignore
		}
	}

	return NextResponse.json({ docKind, targets }, { headers: { "Cache-Control": "private, max-age=15" } });
}
