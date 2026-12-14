"use client";

import { useMemo, useState } from "react";
import { colIndexToLetter, evaluateCell, gridToCsv, type SheetGrid } from "@/lib/editor/sheets-engine";

type EditorMode = "docs" | "sheets";

export function WorkspaceEditorClient() {
	const [mode, setMode] = useState<EditorMode>("docs");
	const [title, setTitle] = useState("Bez názvu");
	const [docHtml, setDocHtml] = useState("<h1>EP Workspace Dokument</h1><p>Začněte psát. Export do HTML, Markdown nebo PDF přes Gotenberg.</p>");
	const [rows, setRows] = useState(14);
	const [cols, setCols] = useState(8);
	const [grid, setGrid] = useState<SheetGrid>({
		A1: "Položka",
		B1: "Měsíční náklad (Kč)",
		A2: "VPS (Hetzner/Velcord)",
		B2: "450",
		A3: "Storage Box zálohy",
		B3: "120",
		A4: "Celkem",
		B4: "=SUM(B2:B3)",
	});
	const [activeCell, setActiveCell] = useState("B4");
	const [status, setStatus] = useState<"idle" | "converting" | "done" | "error">("idle");
	const [statusMsg, setStatusMsg] = useState<string | null>(null);

	const wordCount = useMemo(() => {
		const text = docHtml.replace(/<[^>]+>/g, " ").trim();
		return text ? text.split(/\s+/).length : 0;
	}, [docHtml]);

	async function exportViaGotenberg() {
		setStatus("converting");
		setStatusMsg("Převádím do PDF přes Gotenberg…");
		try {
			const fileContent =
				mode === "docs"
					? `<!doctype html><html lang="cs"><head><meta charset="utf-8"><title>${title}</title><style>body{font-family:system-ui,sans-serif;max-width:720px;margin:2rem auto;line-height:1.6;}</style></head><body>${docHtml}</body></html>`
					: gridToCsv(grid, rows, cols);
			const filename = mode === "docs" ? `${title || "dokument"}.html` : `${title || "tabulka"}.csv`;
			const mime = mode === "docs" ? "text/html" : "text/csv";
			const form = new FormData();
			form.append("file", new File([fileContent], filename, { type: mime }));

			const res = await fetch("/api/drive/convert", { method: "POST", body: form });
			if (!res.ok) {
				const err = (await res.json().catch(() => ({}))) as { error?: string };
				throw new Error(err.error ?? `HTTP ${res.status}`);
			}
			const blob = await res.blob();
			const url = URL.createObjectURL(blob);
			const a = document.createElement("a");
			a.href = url;
			a.download = `${title || "export"}.pdf`;
			a.click();
			URL.revokeObjectURL(url);
			setStatus("done");
			setStatusMsg("PDF staženo");
		} catch (error) {
			setStatus("error");
			setStatusMsg(error instanceof Error ? error.message : "Převod selhal");
		}
	}

	function downloadSource() {
		const content = mode === "docs" ? docHtml : gridToCsv(grid, rows, cols);
		const ext = mode === "docs" ? "html" : "csv";
		const blob = new Blob([content], { type: mode === "docs" ? "text/html;charset=utf-8" : "text/csv;charset=utf-8" });
		const url = URL.createObjectURL(blob);
		const a = document.createElement("a");
		a.href = url;
		a.download = `${title || "workspace"}.${ext}`;
		a.click();
		URL.revokeObjectURL(url);
	}

	return (
		<div className="min-h-dvh overflow-x-clip bg-[var(--ep-bg-shell)] text-[var(--ep-ink)] p-3 sm:p-5">
			<div className="mx-auto flex max-w-6xl flex-col gap-3">
				<header className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--ep-radius-canvas)] border border-[var(--ep-border-subtle)] bg-[var(--ep-bg-canvas)] px-4 py-3">
					<div className="flex min-w-0 items-center gap-3">
						<div className="inline-flex rounded-[var(--ep-radius-card)] bg-[var(--ep-surface-1)] p-1">
							<button
								type="button"
								onClick={() => setMode("docs")}
								className={`rounded-[var(--ep-radius-ctl)] px-3 py-1.5 text-xs font-semibold whitespace-nowrap transition-colors ${
									mode === "docs" ? "bg-[var(--ep-app-docs)] text-white" : "text-[var(--ep-ink-muted)] hover:text-[var(--ep-ink)]"
								}`}
							>
								Docs
							</button>
							<button
								type="button"
								onClick={() => setMode("sheets")}
								className={`rounded-[var(--ep-radius-ctl)] px-3 py-1.5 text-xs font-semibold whitespace-nowrap transition-colors ${
									mode === "sheets" ? "bg-[var(--ep-app-sheets)] text-white" : "text-[var(--ep-ink-muted)] hover:text-[var(--ep-ink)]"
								}`}
							>
								Sheets
							</button>
						</div>
						<input
							aria-label="Název dokumentu"
							value={title}
							onChange={(e) => setTitle(e.target.value)}
							className="min-w-0 bg-transparent text-base font-semibold tracking-tight outline-none focus-visible:underline"
						/>
					</div>

					<div className="flex flex-wrap items-center gap-2">
						{statusMsg && (
							<span className={`text-xs font-medium ${status === "error" ? "text-red-600" : "text-[var(--ep-ink-muted)]"}`}>
								{statusMsg}
							</span>
						)}
						<button
							type="button"
							onClick={downloadSource}
							className="rounded-[var(--ep-radius-ctl)] border border-[var(--ep-border-strong)] px-3 py-1.5 text-xs font-medium whitespace-nowrap hover:bg-[var(--ep-surface-1)] active:scale-[0.97]"
						>
							Stáhnout {mode === "docs" ? ".html" : ".csv"}
						</button>
						<button
							type="button"
							onClick={() => void exportViaGotenberg()}
							disabled={status === "converting"}
							className="ep-fab px-3.5 py-1.5 text-xs font-semibold disabled:opacity-60"
						>
							{status === "converting" ? "Převádím…" : "Export do PDF"}
						</button>
					</div>
				</header>

				<main className="rounded-[var(--ep-radius-canvas)] border border-[var(--ep-border-subtle)] bg-[var(--ep-bg-canvas)] p-4 sm:p-6">
					{mode === "docs" ? (
						<div className="space-y-3">
							<div className="flex items-center justify-between border-b border-[var(--ep-border-subtle)] pb-2 text-xs text-[var(--ep-ink-muted)]">
								<span>HTML / Rich-Text editor (0 MB serverové RAM)</span>
								<span className="tabular-nums">{wordCount} slov</span>
							</div>
							<div
								contentEditable
								suppressContentEditableWarning
								onInput={(e) => setDocHtml(e.currentTarget.innerHTML)}
								dangerouslySetInnerHTML={{ __html: docHtml }}
								className="prose max-w-none min-h-[60svh] rounded-[var(--ep-radius-card)] bg-[var(--ep-surface-1)]/40 p-5 outline-none focus-visible:ring-2 focus-visible:ring-[var(--ep-accent)]"
							/>
						</div>
					) : (
						<div className="space-y-3">
							<div className="flex flex-wrap items-center gap-2">
								<span className="rounded-[var(--ep-radius-ctl)] bg-[var(--ep-surface-1)] px-2.5 py-1 font-mono text-xs font-semibold">
									{activeCell}
								</span>
								<input
									aria-label="Vzorec nebo hodnota buňky"
									value={grid[activeCell] ?? ""}
									onChange={(e) => setGrid((prev) => ({ ...prev, [activeCell]: e.target.value }))}
									placeholder="Hodnota nebo vzorec (=SUM(B2:B3), =AVG(...))"
									className="flex-1 rounded-[var(--ep-radius-ctl)] border border-[var(--ep-border-strong)] bg-transparent px-3 py-1.5 font-mono text-xs outline-none focus-visible:border-[var(--ep-accent)]"
								/>
								<button
									type="button"
									onClick={() => setRows((r) => r + 5)}
									className="rounded-[var(--ep-radius-ctl)] border border-[var(--ep-border-strong)] px-2.5 py-1.5 text-xs whitespace-nowrap hover:bg-[var(--ep-surface-1)]"
								>
									+5 řádků
								</button>
								<button
									type="button"
									onClick={() => setCols((c) => Math.min(c + 2, 26))}
									className="rounded-[var(--ep-radius-ctl)] border border-[var(--ep-border-strong)] px-2.5 py-1.5 text-xs whitespace-nowrap hover:bg-[var(--ep-surface-1)]"
								>
									+2 sloupce
								</button>
							</div>
							<div className="overflow-x-auto rounded-[var(--ep-radius-card)] border border-[var(--ep-border-subtle)]">
								<table className="w-full border-collapse text-xs">
									<thead>
										<tr className="bg-[var(--ep-surface-1)] text-[var(--ep-ink-muted)]">
											<th className="w-10 border-b border-r border-[var(--ep-border-subtle)] py-1.5 text-center">#</th>
											{Array.from({ length: cols }, (_, c) => (
												<th key={c} className="min-w-28 border-b border-r border-[var(--ep-border-subtle)] px-2 py-1.5 font-semibold">
													{colIndexToLetter(c)}
												</th>
											))}
										</tr>
									</thead>
									<tbody>
										{Array.from({ length: rows }, (_, r) => (
											<tr key={r}>
												<td className="border-b border-r border-[var(--ep-border-subtle)] bg-[var(--ep-surface-1)] text-center font-mono text-[var(--ep-ink-muted)]">
													{r + 1}
												</td>
												{Array.from({ length: cols }, (_, c) => {
													const ref = `${colIndexToLetter(c)}${r + 1}`;
													const selected = activeCell === ref;
													return (
														<td
															key={ref}
															onClick={() => setActiveCell(ref)}
															className={`cursor-cell border-b border-r border-[var(--ep-border-subtle)] px-2 py-1.5 tabular-nums ${
																selected ? "bg-[var(--ep-accent-soft)] ring-1 ring-inset ring-[var(--ep-accent)]" : ""
															}`}
														>
															{selected ? (
																<input
																	value={grid[ref] ?? ""}
																	onChange={(e) => setGrid((prev) => ({ ...prev, [ref]: e.target.value }))}
																	className="w-full bg-transparent outline-none"
																/>
															) : (
																<span>{evaluateCell(grid, ref)}</span>
															)}
														</td>
													);
												})}
											</tr>
										))}
									</tbody>
								</table>
							</div>
						</div>
					)}
				</main>
			</div>
		</div>
	);
}
