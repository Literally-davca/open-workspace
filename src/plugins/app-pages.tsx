"use client";

import dynamic from "next/dynamic";
import { useMemo, type ComponentType, type ReactNode } from "react";
import { AppUnavailable } from "./app-page-gate";
import { appPageLoaders, appScreenNames } from "./generated-app-pages";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Screen = ComponentType<any>;

/**
 * App screens load lazily, one chunk per app package. The generated
 * registry used to import every app's pages statically, so anything that
 * touched this module — the account menu's inbox-sync slot sits in the
 * editor header, for example — bundled Mail, Drive, Calendar, Booking and
 * Contacts screens into Docs/Sheets/Slides and every other route
 * (~1.2 MB minified / ~340 kB gzip measured on the editor entries).
 * A route downloads only its own app's chunk; other apps' chunks never
 * download. The dynamic component is created per screen at render time,
 * so the server emits the loading skeleton and the screen itself renders
 * once its chunk arrives on the client.
 */
const screenCache = new Map<string, Screen>();

function lazyScreen(app: string, page: string, kind: "page" | "slot"): Screen | null {
	const loader = appPageLoaders[app];
	if (!loader) return null;
	const names = appScreenNames[app];
	if (names && !names.includes(page)) return null;
	const key = `${kind}:${app}:${page}`;
	let component = screenCache.get(key);
	if (!component) {
		component = dynamic(
			async () => {
				const screens = (await loader()).default;
				return { default: screens[page] ?? (kind === "page" ? AppUnavailable : () => null) };
			},
			{
				loading: () =>
					kind === "page" ? (
						<div aria-busy="true" className="min-h-40 animate-pulse rounded-2xl bg-surface-subtle" />
					) : null,
			},
		) as Screen;
		screenCache.set(key, component);
	}
	return component;
}

/** The screen an app's package provides for a page file in src/app, or the "not available" notice when the build has no such app. */
export function AppPage({ app, page, ...props }: { app: string; page: string } & Record<string, unknown>) {
	const Component = lazyScreen(app, page, "page");
	if (!Component) return <AppUnavailable />;
	return <Component {...props} />;
}

/** Whether the build has this screen of this app, so a link to it is only offered when it leads somewhere. */
export function hasAppScreen(app: string, page: string): boolean {
	if (!appPageLoaders[app]) return false;
	const names = appScreenNames[app];
	// Null names = the generator could not read the screen list; offering
	// the link and letting AppPage show the notice beats hiding a screen
	// that exists.
	return names ? names.includes(page) : true;
}

/** The frame an app's package provides around its screens; a build without the app shows the screens bare. */
export function AppLayout({ app, layout, children }: { app: string; layout: string; children: ReactNode }) {
	const Component = useMemo<Screen | null>(() => {
		const loader = appPageLoaders[app];
		if (!loader) return null;
		const names = appScreenNames[app];
		if (names && !names.includes(layout)) return null;
		return dynamic(
			async () => {
				const screens = (await loader()).default;
				return {
					default: screens[layout] ?? (({ children: inner }: { children: ReactNode }) => <>{inner}</>),
				};
			},
			// Never render the children bare while the frame chunk loads:
			// screens may require providers the frame installs (the mail
			// layout's MailboxProvider), so a bare render throws — during
			// prerendering that failed the production build on /drafts.
			// Show a skeleton until the frame (and its providers) arrives.
			{
				loading: () => (
					<div aria-busy="true" className="min-h-40 animate-pulse rounded-2xl bg-surface-subtle" />
				),
			},
		) as Screen;
	}, [app, layout]);
	if (!Component) return <>{children}</>;
	return <Component>{children}</Component>;
}

/** A piece of another app's screen, shown only when that app is in the build (nothing otherwise). Booking shows Calendar's upcoming list this way. */
export function AppSlot({ app, name, ...props }: { app: string; name: string } & Record<string, unknown>) {
	const Component = lazyScreen(app, name, "slot");
	return Component ? <Component {...props} /> : null;
}
