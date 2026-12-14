import Link from "next/link";
import { WorkspaceAppControls } from "@/components/workspace/workspace-app-controls";
import { WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";

export default function FormsPage() {
	const target = process.env.FORM_FORGE_URL?.trim() || "https://formforge.emptypockets.eu";
	const configured = Boolean(process.env.FORM_FORGE_URL?.trim());

	return (
		<div className="min-h-dvh bg-canvas text-fg">
			<header className="sticky top-0 z-20 flex h-16 items-center justify-between gap-4 border-b border-line bg-surface px-4 sm:px-6 lg:pr-14">
				<Link href="/launch" className="flex items-center gap-2.5">
					<img src={WORKSPACE_APP_ICONS.forms} alt="" className="h-9 w-9" />
					<span className="text-xl font-medium tracking-tight">Forms</span>
				</Link>
				<div className="flex items-center gap-2">
					<Link
						href="/drive"
						className="whitespace-nowrap rounded-full border border-line px-3.5 py-1.5 text-xs font-medium text-fg-body hover:bg-surface-muted"
					>
						Drive
					</Link>
					<WorkspaceAppControls />
				</div>
			</header>

			<main className="mx-auto flex max-w-xl flex-col items-center justify-center px-4 py-16 text-center">
				<div className="w-full rounded-2xl border border-line bg-surface p-8 shadow-sm">
					<img src={WORKSPACE_APP_ICONS.forms} alt="" className="mx-auto h-14 w-14" />
					<h1 className="mt-4 text-xl font-semibold text-fg">Forms via Form Forge</h1>
					<p className="mt-2 text-sm text-fg-muted">
						Open Workspace connects to your Form Forge instance for surveys, intake forms, and response exports without running an extra backend inside this container.
					</p>
					<p className="mt-3 rounded-lg bg-surface-muted px-3 py-2 font-mono text-xs text-fg-body break-all">
						{target}
					</p>
					{!configured && (
						<p className="mt-2 text-xs text-fg-muted">
							Tip: set <code className="font-mono">FORM_FORGE_URL</code> in your deployment environment to point to a custom Forms URL.
						</p>
					)}
					<div className="mt-6 flex flex-wrap items-center justify-center gap-3">
						<a
							href={target}
							target="_blank"
							rel="noopener noreferrer"
							className="whitespace-nowrap rounded-full bg-violet-600 px-5 py-2.5 text-sm font-semibold text-white transition-[transform,background-color] duration-150 ease-[var(--ep-ease-out)] hover:bg-violet-700 active:scale-[0.97]"
						>
							Open Form Forge
						</a>
						<Link
							href="/drive"
							className="whitespace-nowrap rounded-full border border-line px-4 py-2.5 text-sm font-medium text-fg-body hover:bg-surface-muted"
						>
							Back to Drive
						</Link>
					</div>
				</div>
			</main>
		</div>
	);
}
