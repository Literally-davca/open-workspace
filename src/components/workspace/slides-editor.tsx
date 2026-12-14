"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";
import { authFetch } from "@/lib/auth/client";

type SlideMeta = {
	id: string;
	name: string;
	canWrite: boolean;
	collaboraEnabled: boolean;
	collaboraUrl: string | null;
};

export function SlidesEditor({ fileId }: { fileId: string }) {
	const [meta, setMeta] = useState<SlideMeta | null>(null);
	const [title, setTitle] = useState("Untitled presentation");
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		let active = true;
		void authFetch(`/api/workspace/files/${encodeURIComponent(fileId)}`)
			.then(async (res) => {
				if (!res.ok) throw new Error(`HTTP ${res.status}`);
				return (await res.json()) as { file: SlideMeta };
			})
			.then((data) => {
				if (!active) return;
				setMeta(data.file);
				setTitle(data.file.name);
			})
			.catch((err) => {
				if (active) setError(err instanceof Error ? err.message : "Failed to load presentation");
			})
			.finally(() => {
				if (active) setLoading(false);
			});
		return () => {
			active = false;
		};
	}, [fileId]);

	async function renameTitle() {
		if (!meta?.canWrite || !title.trim()) return;
		await authFetch(`/api/workspace/files/${encodeURIComponent(fileId)}`, {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ name: title.trim() }),
		});
	}

	return (
		<div className="flex h-dvh flex-col bg-[#f8f9fa] text-neutral-900">
			<header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-neutral-200 bg-white px-4">
				<div className="flex min-w-0 items-center gap-2.5">
					<Link href="/slides" title="Back to Slides">
						<img src={WORKSPACE_APP_ICONS.slides} alt="" className="h-8 w-8 shrink-0" />
					</Link>
					<input
						value={title}
						onChange={(e) => setTitle(e.target.value)}
						onBlur={() => void renameTitle()}
						disabled={!meta?.canWrite}
						className="min-w-0 rounded px-2 py-1 text-base font-medium text-neutral-800 outline-none hover:bg-neutral-100 focus:bg-white focus:ring-2 focus:ring-amber-500"
					/>
				</div>
				<div className="flex shrink-0 items-center gap-2">
					<Link href="/drive" className="rounded-full border border-neutral-200 px-3 py-1.5 text-xs font-medium text-neutral-700 hover:bg-neutral-100">
						Drive
					</Link>
				</div>
			</header>

			<main className="min-h-0 flex-1">
				{loading ? (
					<div className="p-8 text-sm text-neutral-500">Loading presentation…</div>
				) : error ? (
					<div className="m-6 rounded-xl border border-red-200 bg-red-50 p-6 text-sm text-red-700">{error}</div>
				) : meta?.collaboraUrl ? (
					<iframe
						src={meta.collaboraUrl}
						title={title}
						className="h-full w-full border-0"
						allow="clipboard-read; clipboard-write; fullscreen"
					/>
				) : (
					<div className="mx-auto mt-16 max-w-lg rounded-2xl border border-neutral-200 bg-white p-8 text-center shadow-xs">
						<img src={WORKSPACE_APP_ICONS.slides} alt="" className="mx-auto mb-4 h-12 w-12" />
						<h2 className="text-lg font-semibold text-neutral-900">Collabora Online is not enabled</h2>
						<p className="mt-2 text-sm text-neutral-600">
							Slides (.pptx) editing and real-time multi-user collaboration use Collabora Online (WOPI). Enable the <code>collabora</code> Docker Compose profile and set <code>FEATURE_COLLABORA=1</code> and <code>COLLABORA_PUBLIC_URL</code> to edit presentations right here.
						</p>
						<div className="mt-6 flex justify-center gap-3">
							<Link href="/slides" className="rounded-full border border-neutral-300 px-4 py-2 text-xs font-medium text-neutral-700 hover:bg-neutral-100">
								Back to Slides
							</Link>
							<Link href="/drive" className="rounded-full bg-amber-500 px-4 py-2 text-xs font-semibold text-white hover:bg-amber-600">
								Open in Drive
							</Link>
						</div>
					</div>
				)}
			</main>
		</div>
	);
}
