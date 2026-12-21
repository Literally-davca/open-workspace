"use client";

import { useEffect, useState } from "react";
import { File, Folder, Globe2, Link2, Search, X } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import { Select } from "@/design-system";
import { authFetch } from "@/lib/auth/client";
import type { ResolvedFileMention } from "@/components/workspace/file-mentions";
import type { DocumentLinkTarget } from "@/app/api/workspace/file-mentions/[id]/targets/route";

export type PickedWorkspaceLink =
	| { kind: "web"; url: string; label: string }
	| {
			kind: "ow-doc";
			fileId: string;
			name: string;
			docKind?: "doc" | "sheet" | "slide" | null;
			href: string;
			targetFragment?: string;
			targetLabel?: string;
			displayMode: "chip" | "text";
	  };

export function WorkspaceLinkDialog({
	open,
	onClose,
	onInsert,
	initialUrl = "",
	initialText = "",
}: {
	open: boolean;
	onClose: () => void;
	onInsert: (link: PickedWorkspaceLink) => void;
	initialUrl?: string;
	initialText?: string;
}) {
	const { locale } = useLanguage();
	const cs = locale === "cs";

	const [tab, setTab] = useState<"ow" | "web">("ow");
	const [webUrl, setWebUrl] = useState(initialUrl);
	const [webLabel, setWebLabel] = useState(initialText);

	const [query, setQuery] = useState("");
	const [files, setFiles] = useState<ResolvedFileMention[]>([]);
	const [searching, setSearching] = useState(false);
	const [selectedFile, setSelectedFile] = useState<ResolvedFileMention | null>(null);
	const [targets, setTargets] = useState<DocumentLinkTarget[]>([]);
	const [selectedTarget, setSelectedTarget] = useState<DocumentLinkTarget | null>(null);
	const [sheetRange, setSheetRange] = useState("");
	const [displayMode, setDisplayMode] = useState<"chip" | "text">("chip");

	useEffect(() => {
		if (!open) return;
		setWebUrl(initialUrl);
		setWebLabel(initialText);
		setSelectedFile(null);
		setTargets([]);
		setSelectedTarget(null);
		setSheetRange("");
		if (initialUrl && /^https?:\/\//i.test(initialUrl)) {
			setTab("web");
		}
	}, [open, initialUrl, initialText]);

	useEffect(() => {
		if (!open || tab !== "ow") return;
		let active = true;
		const timer = setTimeout(async () => {
			setSearching(true);
			try {
				const res = await authFetch(`/api/workspace/file-mentions?q=${encodeURIComponent(query.trim())}`);
				if (res.ok && active) {
					const data = (await res.json()) as { files?: ResolvedFileMention[] };
					setFiles(data.files ?? []);
				}
			} finally {
				if (active) setSearching(false);
			}
		}, 140);
		return () => {
			active = false;
			clearTimeout(timer);
		};
	}, [open, tab, query]);

	useEffect(() => {
		if (!selectedFile || selectedFile.kind !== "file") {
			setTargets([]);
			setSelectedTarget(null);
			return;
		}
		let active = true;
		void authFetch(`/api/workspace/file-mentions/${encodeURIComponent(selectedFile.id)}/targets`)
			.then((r) => (r.ok ? r.json() : { targets: [] }))
			.then((raw) => {
				const data = raw as { targets?: DocumentLinkTarget[] };
				if (active) setTargets(data.targets ?? []);
			})
			.catch(() => {
				if (active) setTargets([]);
			});
		return () => {
			active = false;
		};
	}, [selectedFile]);

	if (!open) return null;

	const submitWeb = () => {
		const raw = webUrl.trim();
		if (!raw) return;
		const normalized = /^(https?:\/\/|mailto:|\/)/i.test(raw) ? raw : `https://${raw}`;
		onInsert({ kind: "web", url: normalized, label: webLabel.trim() || normalized });
		onClose();
	};

	const submitOwDoc = () => {
		if (!selectedFile || !selectedFile.href) return;
		let fragment = "";
		let targetLabel = "";
		if (selectedTarget?.kind === "heading") {
			fragment = `heading=${encodeURIComponent(selectedTarget.slug)}`;
			targetLabel = selectedTarget.label;
		} else if (selectedTarget?.kind === "sheet") {
			const cleanRange = sheetRange.trim().toUpperCase();
			fragment = `sheet=${encodeURIComponent(selectedTarget.name)}${cleanRange ? `&range=${encodeURIComponent(cleanRange)}` : ""}`;
			targetLabel = cleanRange ? `${selectedTarget.name}!${cleanRange}` : selectedTarget.name;
		} else if (selectedTarget?.kind === "slide") {
			fragment = `slide=${encodeURIComponent(selectedTarget.slideId)}`;
			targetLabel = selectedTarget.label;
		}
		const fullHref = fragment ? `${selectedFile.href}#${fragment}` : selectedFile.href;
		onInsert({
			kind: "ow-doc",
			fileId: selectedFile.id,
			name: selectedFile.name || selectedFile.id,
			docKind: selectedFile.docKind,
			href: fullHref,
			targetFragment: fragment || undefined,
			targetLabel: targetLabel || undefined,
			displayMode,
		});
		onClose();
	};

	return (
		<div
			className="fixed inset-0 z-[365] flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
			onMouseDown={(e) => {
				if (e.target === e.currentTarget) onClose();
			}}
		>
			<div className="flex max-h-[85vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-2xl" role="dialog" aria-modal="true">
				<div className="flex items-center justify-between border-b border-line px-5 py-3.5">
					<h2 className="flex items-center gap-2 text-base font-semibold text-fg">
						<Link2 className="h-4 w-4 text-accent" />
						{cs ? "Vložit odkaz" : "Insert link"}
					</h2>
					<button type="button" onClick={onClose} aria-label={cs ? "Zavřít" : "Close"} title={cs ? "Zavřít" : "Close"} className="rounded-lg p-1.5 text-fg-muted hover:bg-surface-muted">
						<X className="h-4 w-4" />
					</button>
				</div>

				<div className="flex gap-1 border-b border-line bg-surface-subtle px-4 py-2">
					<button
						type="button"
						onClick={() => setTab("ow")}
						className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium ${
							tab === "ow" ? "bg-accent text-white" : "text-fg-muted hover:bg-surface hover:text-fg"
						}`}
					>
						<File className="h-3.5 w-3.5" />
						{cs ? "Dokument v OW" : "OW Document"}
					</button>
					<button
						type="button"
						onClick={() => setTab("web")}
						className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium ${
							tab === "web" ? "bg-accent text-white" : "text-fg-muted hover:bg-surface hover:text-fg"
						}`}
					>
						<Globe2 className="h-3.5 w-3.5" />
						{cs ? "Webová URL" : "Web URL"}
					</button>
				</div>

				<div className="flex-1 space-y-4 overflow-y-auto p-5">
					{tab === "ow" ? (
						<>
							<div className="flex items-center gap-2 rounded-xl border border-line bg-surface-subtle px-3 py-2">
								<Search className="h-4 w-4 text-fg-muted" />
								<input
									type="text"
									value={query}
									onChange={(e) => setQuery(e.target.value)}
									placeholder={cs ? "Hledat dokument, tabulku, prezentaci nebo složku…" : "Search docs, sheets, slides, or folders…"}
									className="w-full bg-transparent text-sm text-fg outline-none"
									autoFocus
								/>
							</div>

							<div className="max-h-48 divide-y divide-line overflow-y-auto rounded-xl border border-line">
								{searching ? (
									<p className="p-3 text-center text-xs text-fg-muted">{cs ? "Hledám…" : "Searching…"}</p>
								) : files.length === 0 ? (
									<p className="p-3 text-center text-xs text-fg-muted">{cs ? "Žádné dokumenty nenalezeny." : "No documents found."}</p>
								) : (
									files.map((f) => {
										const isSelected = selectedFile?.id === f.id;
										return (
											<button
												key={f.id}
												type="button"
												onClick={() => {
													setSelectedFile(f);
													setSelectedTarget(null);
												}}
												className={`flex w-full items-center gap-2.5 px-3 py-2 text-left text-xs transition ${
													isSelected ? "bg-accent/10 font-semibold text-accent" : "text-fg hover:bg-surface-subtle"
												}`}
											>
												{f.kind === "folder" ? <Folder className="h-4 w-4 shrink-0" /> : <File className="h-4 w-4 shrink-0" />}
												<span className="min-w-0 flex-1 truncate">{f.name}</span>
												{f.docKind && (
													<span className="rounded bg-surface-subtle px-1.5 py-0.5 text-[10px] uppercase text-fg-muted">
														{f.docKind}
													</span>
												)}
											</button>
										);
									})
								)}
							</div>

							{selectedFile && targets.length > 0 && (
								<div className="space-y-2 rounded-xl border border-line bg-surface-subtle p-3">
									<label className="block text-xs font-medium text-fg-muted">
										{cs ? "Konkrétní cíl uvnitř dokumentu (volitelné)" : "Specific target inside document (optional)"}
									</label>
									<Select
										value={
											selectedTarget
												? selectedTarget.kind === "heading"
													? `h:${selectedTarget.slug}`
													: selectedTarget.kind === "sheet"
														? `s:${selectedTarget.name}`
														: `sl:${selectedTarget.slideId}`
												: ""
										}
										onChange={(e) => {
											const v = e.target.value;
											if (!v) {
												setSelectedTarget(null);
												return;
											}
											const found = targets.find((t) =>
												t.kind === "heading"
													? `h:${t.slug}` === v
													: t.kind === "sheet"
														? `s:${t.name}` === v
														: `sl:${t.slideId}` === v,
											);
											setSelectedTarget(found ?? null);
										}}
										containerClassName="flex w-full px-2.5"
									className="py-1.5 text-xs"
									>
										<option value="">{cs ? "Celý dokument" : "Whole document"}</option>
										{targets.map((t, i) => (
											<option
												key={i}
												value={t.kind === "heading" ? `h:${t.slug}` : t.kind === "sheet" ? `s:${t.name}` : `sl:${t.slideId}`}
											>
												{t.kind === "heading"
													? `${"#".repeat(t.level)} ${t.label}`
													: t.kind === "slide"
														? `${t.index + 1}. ${t.label}`
														: t.label}
											</option>
										))}
									</Select>
									{selectedTarget?.kind === "sheet" && (
										<input
											type="text"
											value={sheetRange}
											onChange={(e) => setSheetRange(e.target.value)}
											placeholder={cs ? "Volitelný rozsah buněk (např. A1:D10)" : "Optional cell range (e.g. A1:D10)"}
											className="w-full rounded-lg border border-line bg-surface px-2.5 py-1.5 text-xs text-fg"
										/>
									)}
								</div>
							)}

							<div className="flex items-center justify-between">
								<div className="inline-flex rounded-lg border border-line bg-surface-subtle p-0.5 text-xs">
									<button
										type="button"
										onClick={() => setDisplayMode("chip")}
										className={`rounded-md px-2.5 py-1 font-medium ${displayMode === "chip" ? "bg-surface text-fg shadow-2xs" : "text-fg-muted"}`}
									>
										{cs ? "Smart chip" : "Smart chip"}
									</button>
									<button
										type="button"
										onClick={() => setDisplayMode("text")}
										className={`rounded-md px-2.5 py-1 font-medium ${displayMode === "text" ? "bg-surface text-fg shadow-2xs" : "text-fg-muted"}`}
									>
										{cs ? "Textový odkaz" : "Text link"}
									</button>
								</div>
								<button
									type="button"
									disabled={!selectedFile}
									onClick={submitOwDoc}
									className="rounded-xl bg-accent px-4 py-2 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-40"
								>
									{cs ? "Vložit odkaz" : "Insert link"}
								</button>
							</div>
						</>
					) : (
						<div className="space-y-3">
							<div>
								<label className="mb-1 block text-xs font-medium text-fg-muted">URL</label>
								<input
									type="url"
									value={webUrl}
									onChange={(e) => setWebUrl(e.target.value)}
									onKeyDown={(e) => {
										if (e.key === "Enter") submitWeb();
									}}
									placeholder="https://…"
									autoFocus
									className="w-full rounded-xl border border-line bg-surface px-3 py-2 text-sm text-fg outline-none focus:border-accent"
								/>
							</div>
							<div>
								<label className="mb-1 block text-xs font-medium text-fg-muted">
									{cs ? "Text odkazu (volitelné)" : "Link text (optional)"}
								</label>
								<input
									type="text"
									value={webLabel}
									onChange={(e) => setWebLabel(e.target.value)}
									onKeyDown={(e) => {
										if (e.key === "Enter") submitWeb();
									}}
									className="w-full rounded-xl border border-line bg-surface px-3 py-2 text-sm text-fg outline-none focus:border-accent"
								/>
							</div>
							<div className="flex justify-end">
								<button
									type="button"
									disabled={!webUrl.trim()}
									onClick={submitWeb}
									className="rounded-xl bg-accent px-4 py-2 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-40"
								>
									{cs ? "Vložit odkaz" : "Insert link"}
								</button>
							</div>
						</div>
					)}
				</div>
			</div>
		</div>
	);
}
