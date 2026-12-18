"use client";

import { useLanguage } from "@/components/language-provider";

/**
 * Route-transition fallback (loading.tsx). The bar alone left the previous
 * screen's content area looking unchanged, so navigation felt like "URL
 * changed, nothing happened". The skeleton replaces the content area
 * immediately while the target route's payload/chunk loads.
 */
export function RouteLoadingBar() {
	const { t } = useLanguage();
	return (
		<div className="min-h-dvh bg-canvas" role="progressbar" aria-label={t("nav.loadingPage")}>
			<div className="fixed inset-x-0 top-0 z-[120] h-1 overflow-hidden bg-blue-100">
				<div className="route-loading-bar h-full w-2/5 bg-blue-600" />
			</div>
			<div aria-hidden="true" className="mx-auto w-full max-w-6xl animate-pulse px-4 pt-20 motion-reduce:animate-none sm:px-6">
				<div className="h-8 w-56 rounded-lg bg-neutral-200/80" />
				<div className="mt-3 h-4 w-80 max-w-full rounded bg-neutral-200/60" />
				<div className="mt-10 grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-5">
					{[0, 1, 2, 3, 4].map((i) => (
						<div key={i} className="h-36 rounded-xl border border-neutral-200 bg-white p-3">
							<div className="h-6 w-6 rounded bg-neutral-100" />
							<div className="mt-4 h-2 w-3/4 rounded bg-neutral-100" />
							<div className="mt-2 h-2 w-full rounded bg-neutral-100" />
							<div className="mt-2 h-2 w-5/6 rounded bg-neutral-100" />
						</div>
					))}
				</div>
				<div className="mt-10 space-y-3">
					{[0, 1, 2, 3].map((i) => (
						<div key={i} className="flex items-center gap-3 rounded-xl border border-neutral-200 bg-white px-4 py-3">
							<div className="h-8 w-8 rounded-lg bg-neutral-100" />
							<div className="h-3 w-64 max-w-[60%] rounded bg-neutral-200/70" />
							<div className="ml-auto h-3 w-20 rounded bg-neutral-100" />
						</div>
					))}
				</div>
			</div>
		</div>
	);
}
