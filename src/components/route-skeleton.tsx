"use client";

import { usePathname } from "next/navigation";
import { Skeleton, SkeletonRows } from "@/components/ui/skeleton";

function HeaderBar({ tabs = 0 }: { tabs?: number }) {
	return (
		<div className="flex h-16 items-center gap-3 px-4">
			<Skeleton className="h-10 w-10 shrink-0 rounded-full" />
			<Skeleton className="hidden h-6 w-28 md:block" />
			{tabs > 0 && <Skeleton className="ml-3 hidden h-10 rounded-full md:block" style={{ width: `${tabs * 5}rem` }} />}
			<div className="flex-1" />
			<Skeleton className="h-9 w-9 rounded-full" />
		</div>
	);
}

/** Calendar: left upcoming panel and a week grid under the toolbar. */
function CalendarSkeleton() {
	return (
		<div className="safe-area flex h-dvh flex-col bg-[#f6f8fc]">
			<div className="flex h-16 items-center gap-3 px-4">
				<Skeleton className="h-10 w-10 shrink-0 rounded-full" />
				<Skeleton className="hidden h-6 w-28 md:block" />
				<Skeleton className="ml-3 hidden h-10 w-48 rounded-full md:block" />
				<Skeleton className="h-5 w-32" />
				<div className="flex-1" />
				<Skeleton className="h-10 w-10 rounded-full" />
				<Skeleton className="h-10 w-10 rounded-full" />
				<Skeleton className="hidden h-10 w-20 rounded-full md:block" />
				<Skeleton className="h-10 w-36 rounded-full" />
			</div>
			<div className="flex min-h-0 flex-1 gap-3 pl-3 max-md:pl-0">
				<div className="hidden w-64 shrink-0 space-y-4 rounded-t-3xl bg-white p-5 lg:block">
					{Array.from({ length: 4 }, (_, group) => (
						<div key={group} className="space-y-2">
							<Skeleton className="h-3 w-24" />
							<Skeleton className="h-12 w-full rounded-lg" />
							<Skeleton className="h-12 w-full rounded-lg" />
						</div>
					))}
				</div>
				<div className="min-w-0 flex-1 overflow-hidden rounded-t-3xl bg-white">
					<div className="grid h-14 border-b border-neutral-200" style={{ gridTemplateColumns: "64px repeat(7, minmax(0, 1fr))" }}>
						<div />
						{Array.from({ length: 7 }, (_, day) => <div key={day} className="flex flex-col gap-1.5 border-l border-neutral-100 px-3 py-2"><Skeleton className="h-3 w-8" /><Skeleton className="h-4 w-6" /></div>)}
					</div>
					<div className="grid" style={{ gridTemplateColumns: "64px repeat(7, minmax(0, 1fr))" }}>
						<div className="space-y-12 p-3">{Array.from({ length: 8 }, (_, hour) => <Skeleton key={hour} className="h-3 w-8" />)}</div>
						{Array.from({ length: 7 }, (_, day) => <div key={day} className="space-y-10 border-l border-neutral-100 p-2">{day % 2 === 0 && <Skeleton className="h-16 w-full rounded-lg" />}{day % 3 === 0 && <Skeleton className="h-10 w-full rounded-lg" />}</div>)}
					</div>
				</div>
			</div>
		</div>
	);
}

/** Mail folders and message pages: folder rail plus a list of rows. */
function MailSkeleton() {
	return (
		<div className="safe-area flex h-dvh flex-col bg-[#f6f8fc]">
			<HeaderBar />
			<div className="flex min-h-0 flex-1 gap-3 pl-3 max-md:pl-0">
				<div className="hidden w-60 shrink-0 space-y-2 md:block">
					<Skeleton className="mb-4 h-12 w-36 rounded-2xl" />
					{Array.from({ length: 7 }, (_, row) => <Skeleton key={row} className="h-9 w-full rounded-full" />)}
				</div>
				<div className="min-w-0 flex-1 overflow-hidden rounded-t-3xl bg-white"><SkeletonRows count={10} /></div>
			</div>
		</div>
	);
}

function GenericSkeleton() {
	return (
		<div className="safe-area flex h-dvh flex-col bg-[#f6f8fc]">
			<HeaderBar />
			<div className="min-h-0 flex-1 overflow-hidden px-4">
				<Skeleton className="mb-4 h-8 w-56" />
				<div className="overflow-hidden rounded-2xl bg-white"><SkeletonRows count={8} /></div>
			</div>
		</div>
	);
}

/**
 * Docs editor (/docs/<id>): title header, ribbon tabs + panel, then the
 * centred 816px paper — the same boxes DocsEditor renders, so the document
 * does not jump in over a home-page-shaped placeholder.
 */
function DocsEditorSkeleton() {
	return (
		<div className="safe-area flex h-dvh flex-col bg-canvas">
			<div className="shrink-0 border-b border-line bg-surface px-3 pb-2 pt-2 sm:px-4">
				<div className="flex items-center gap-2">
					<Skeleton className="h-9 w-9 shrink-0 rounded-lg" />
					<Skeleton className="h-5 w-32 sm:w-60" />
					<div className="flex-1" />
					<Skeleton className="hidden h-8 w-24 rounded-full sm:block" />
					<Skeleton className="h-8 w-20 shrink-0 rounded-full" />
					<Skeleton className="h-9 w-9 shrink-0 rounded-full" />
				</div>
				<div className="mt-2 rounded-2xl border border-line bg-surface">
					<div className="flex items-center gap-2 border-b border-line px-2.5 pt-1">
						{Array.from({ length: 5 }, (_, tab) => (
							<Skeleton key={tab} className="h-6 w-14 rounded-t-lg" />
						))}
					</div>
					<div className="flex min-h-[64px] items-center gap-3 overflow-hidden px-3 py-1 sm:min-h-[92px]">
						{Array.from({ length: 8 }, (_, group) => (
							<Skeleton key={group} className="h-11 w-11 shrink-0 rounded-xl sm:h-14 sm:w-12" />
						))}
					</div>
				</div>
			</div>
			<div className="min-h-0 flex-1 overflow-hidden px-2 py-4 sm:px-4 sm:py-6">
				<div className="mx-auto min-h-[70dvh] w-full max-w-[816px] rounded-sm border border-line bg-surface px-5 py-8 shadow-sm sm:min-h-[1056px] sm:px-14 sm:py-12">
					<Skeleton className="mb-6 h-7 w-2/3" />
					<div className="space-y-3">
						{Array.from({ length: 9 }, (_, line) => (
							<Skeleton key={line} className={`h-4 ${line % 4 === 3 ? "w-3/5" : "w-full"}`} />
						))}
					</div>
				</div>
			</div>
		</div>
	);
}

const MAIL_PREFIXES = ["/inbox", "/promotions", "/sent", "/drafts", "/starred", "/snoozed", "/scheduled", "/archived", "/spam", "/trash", "/folders", "/labels", "/contacts"];

/** Placeholder shown while auth resolves, shaped like the page being opened so the layout does not jump. */
export function RouteSkeleton() {
	const pathname = usePathname() ?? "";
	// The launcher shows nothing until it is ready.
	if (pathname === "/launch") return null;
	if (pathname === "/calendar" || pathname.startsWith("/calendar/")) return <CalendarSkeleton />;
	if (/^\/docs\/[^/]+/.test(pathname)) return <DocsEditorSkeleton />;
	if (MAIL_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`))) return <MailSkeleton />;
	return <GenericSkeleton />;
}
