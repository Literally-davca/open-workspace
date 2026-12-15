"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useLanguage } from "@/components/language-provider";
import { WorkspaceAppControls } from "@/components/workspace/workspace-app-controls";
import { WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";

function generateRoomCode(): string {
	const part = () => Math.random().toString(36).slice(2, 6);
	return `${part()}-${part()}-${part()}`;
}

export default function MeetLobbyPage() {
	const router = useRouter();
	const { t } = useLanguage();
	const [code, setCode] = useState("");

	function startInstant() {
		router.push(`/meet/${generateRoomCode()}`);
	}

	function joinRoom(e: React.FormEvent) {
		e.preventDefault();
		const clean = code.trim().toLowerCase().replace(/[^a-z0-9-_]/g, "");
		if (clean.length >= 3) router.push(`/meet/${clean}`);
	}

	return (
		<div className="min-h-dvh bg-canvas text-fg">
			<header className="flex h-16 items-center justify-between border-b border-line bg-surface px-4 sm:px-6 lg:pr-14">
				<Link href="/launch" className="flex items-center gap-2.5">
					<img src={WORKSPACE_APP_ICONS.meet} alt="" className="h-9 w-9" />
					<span className="text-xl font-medium tracking-tight">OpenMeet</span>
				</Link>
				<WorkspaceAppControls />
			</header>

			<main className="mx-auto flex max-w-4xl flex-col items-center justify-center px-4 py-20 text-center">
				<img src={WORKSPACE_APP_ICONS.meet} alt="" className="mb-6 h-16 w-16" />
				<h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">{t("meet.lobby.title")}</h1>
				<p className="mt-3 max-w-xl text-sm text-fg-secondary">{t("meet.lobby.subtitle")}</p>

				<div className="mt-8 flex flex-wrap items-center justify-center gap-3">
					<button
						type="button"
						onClick={startInstant}
						className="rounded-full bg-emerald-600 px-6 py-3 text-sm font-semibold text-white shadow-sm hover:bg-emerald-700"
					>
						{t("meet.lobby.newMeeting")}
					</button>
					<form onSubmit={joinRoom} className="flex items-center gap-2">
						<input
							value={code}
							onChange={(e) => setCode(e.target.value)}
							placeholder={t("meet.lobby.codePlaceholder")}
							className="h-11 w-56 rounded-full border border-line bg-surface px-4 text-sm outline-none focus:border-emerald-600"
						/>
						<button
							type="submit"
							disabled={code.trim().length < 3}
							className="h-11 rounded-full px-4 text-sm font-semibold text-emerald-700 hover:bg-emerald-50 disabled:opacity-40 dark:text-emerald-300 dark:hover:bg-emerald-950"
						>
							{t("meet.lobby.join")}
						</button>
					</form>
				</div>
			</main>
		</div>
	);
}
