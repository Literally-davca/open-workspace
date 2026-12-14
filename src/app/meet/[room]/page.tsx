"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { Check, Copy } from "@/components/icons";
import { IconSwap, TextStateSwap } from "@/components/ui/micro-interactions";
import { WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";
import { authFetch } from "@/lib/auth/client";

type TokenResponse = {
	enabled: boolean;
	url?: string;
	room?: string;
	token?: string;
	participant?: { id: string; name: string };
	error?: string;
};

export default function MeetRoomPage() {
	const params = useParams<{ room: string }>();
	const room = params?.room ?? "meeting";
	const [data, setData] = useState<TokenResponse | null>(null);
	const [copied, setCopied] = useState(false);

	useEffect(() => {
		let active = true;
		void authFetch("/api/workspace/meet/token", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ room }),
		})
			.then(async (res) => (await res.json()) as TokenResponse)
			.then((json) => {
				if (active) setData(json);
			})
			.catch(() => {
				if (active) setData({ enabled: false, error: "Could not reach Meet token server" });
			});
		return () => {
			active = false;
		};
	}, [room]);

	const shareUrl = typeof window !== "undefined" ? `${window.location.origin}/meet/${room}` : `/meet/${room}`;
	const meetEmbedUrl =
		data?.enabled && data.url && data.token
			? `${data.url.replace(/^wss:/, "https:").replace(/^ws:/, "http:")}/?token=${encodeURIComponent(data.token)}`
			: null;

	return (
		<div className="flex h-dvh flex-col bg-[#202124] text-white">
			<header className="flex h-14 shrink-0 items-center justify-between border-b border-white/10 px-4">
				<div className="flex items-center gap-2.5">
					<Link href="/meet">
						<img src={WORKSPACE_APP_ICONS.meet} alt="" className="h-7 w-7" />
					</Link>
					<span className="text-sm font-medium">{room}</span>
				</div>
				<div className="flex items-center gap-2">
					<button
						type="button"
						onClick={() => {
							void navigator.clipboard.writeText(shareUrl);
							setCopied(true);
							setTimeout(() => setCopied(false), 1800);
						}}
						className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-white/10 px-3.5 py-1.5 text-xs font-medium transition-[transform,background-color] duration-150 ease-[var(--ep-ease-out)] hover:bg-white/20 active:scale-[0.97]"
					>
						<IconSwap swapped={copied} icon={<Copy size={13} />} swappedIcon={<Check size={13} className="text-emerald-400" />} />
						<TextStateSwap activeKey={copied ? "copied" : "idle"} states={{ idle: "Copy invite link", copied: "Link copied" }} />
					</button>
					<Link href="/meet" className="rounded-full bg-red-600 px-3.5 py-1.5 text-xs font-semibold hover:bg-red-700">
						Leave
					</Link>
				</div>
			</header>

			<main className="flex min-h-0 flex-1 items-center justify-center p-6">
				{!data ? (
					<p className="text-sm text-neutral-400">Connecting to room {room}…</p>
				) : meetEmbedUrl ? (
					<div className="flex h-full w-full flex-col items-center justify-center gap-4">
						<div className="rounded-2xl border border-white/10 bg-white/5 p-6 text-center max-w-md">
							<p className="text-sm font-semibold">LiveKit token ready for {data.participant?.name}</p>
							<p className="mt-1 text-xs text-neutral-400">Server: {data.url}</p>
							<a
								href={meetEmbedUrl}
								target="_blank"
								rel="noopener noreferrer"
								className="mt-4 inline-block rounded-full bg-emerald-600 px-5 py-2 text-xs font-semibold text-white hover:bg-emerald-700"
							>
								Join LiveKit Room
							</a>
						</div>
					</div>
				) : (
					<div className="max-w-md rounded-2xl border border-white/10 bg-white/5 p-8 text-center">
						<img src={WORKSPACE_APP_ICONS.meet} alt="" className="mx-auto mb-4 h-12 w-12" />
						<h2 className="text-base font-semibold">LiveKit is not configured yet</h2>
						<p className="mt-2 text-xs text-neutral-300">
							{data.error ?? "Set LIVEKIT_URL, LIVEKIT_API_KEY, and LIVEKIT_API_SECRET in your deployment environment to enable video calls (~80 MB RAM Go server)."}
						</p>
					</div>
				)}
			</main>
		</div>
	);
}
