"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import toast from "react-hot-toast";
import { Button, Select } from "@/design-system";
import { useLanguage } from "@/components/language-provider";
import { authFetch } from "@/lib/auth/client";
import type { CrmEntity } from "@/lib/crm/core";
import { CrmShell } from "@/components/crm/crm-shell";

const ENTITIES: CrmEntity[] = ["companies", "contacts", "deals", "tickets"];

export default function CrmSettingsPage() {
	const { locale } = useLanguage();
	const isCs = locale.startsWith("cs");
	const [entity, setEntity] = useState<CrmEntity>("companies");
	const [importing, setImporting] = useState(false);
	const fileRef = useRef<HTMLInputElement>(null);

	async function handleImport(file: File) {
		setImporting(true);
		try {
			const csv = await file.text();
			const res = await authFetch("/api/crm/import", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ entity, csv }),
			});
			const data = (await res.json().catch(() => ({}))) as { imported?: number; skipped?: number; error?: string };
			if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
			toast.success(isCs ? `Importováno: ${data.imported ?? 0}, přeskočeno: ${data.skipped ?? 0}` : `Imported: ${data.imported ?? 0}, skipped: ${data.skipped ?? 0}`);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : "Import failed");
		} finally {
			setImporting(false);
			if (fileRef.current) fileRef.current.value = "";
		}
	}

	return (
		<CrmShell>
			<h1 className="text-xl font-semibold text-fg">{isCs ? "Nastavení OpenCRM & CSV" : "OpenCRM Settings & CSV"}</h1>
			<p className="mt-1 text-xs text-fg-muted">
				{isCs ? "Import/export dat a centrální správa oprávnění." : "CSV import/export and central access management."}
			</p>

			<section className="mt-5 rounded-2xl border border-line bg-surface p-5 shadow-sm">
				<h2 className="text-sm font-semibold text-fg">CSV Import / Export</h2>
				<div className="mt-3 flex flex-wrap items-center gap-3">
					<Select value={entity} onChange={(e) => setEntity(e.target.value as CrmEntity)} aria-label="Entity">
						{ENTITIES.map((e) => (
							<option key={e} value={e}>{e}</option>
						))}
					</Select>
					<a
						href={`/api/crm/export?entity=${entity}`}
						className="inline-flex items-center rounded-full border border-line px-4 py-2 text-xs font-medium text-fg hover:bg-surface-muted"
					>
						{isCs ? "Exportovat CSV" : "Export CSV"}
					</a>
					<input
						ref={fileRef}
						type="file"
						accept=".csv,text/csv"
						className="hidden"
						onChange={(e) => {
							const f = e.target.files?.[0];
							if (f) void handleImport(f);
						}}
					/>
					<Button onClick={() => fileRef.current?.click()} disabled={importing}>
						{isCs ? "Importovat CSV" : "Import CSV"}
					</Button>
				</div>
			</section>

			<section className="mt-5 rounded-2xl border border-line bg-surface p-5 shadow-sm">
				<h2 className="text-sm font-semibold text-fg">{isCs ? "Přístupy a role" : "Access & Roles"}</h2>
				<p className="mt-1 text-xs text-fg-muted">
					{isCs
						? "Oprávnění pro OpenCRM (čtení / zápis / správce) se řídí centrální maticí v Admin → Plugins."
						: "OpenCRM permissions (Read / Write / Manager) are managed in the central Module Access Matrix under Admin → Plugins."}
				</p>
				<Link href="/plugins" className="mt-3 inline-block text-xs font-semibold text-teal-600 hover:underline">
					{isCs ? "Otevřít matici oprávnění →" : "Open Module Access Matrix →"}
				</Link>
			</section>
		</CrmShell>
	);
}
