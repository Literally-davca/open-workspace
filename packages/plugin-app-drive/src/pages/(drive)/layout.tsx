"use client";

import { SkipToContent } from "@mailflare/plugin-sdk/host/components/skip-to-content";
import { Suspense } from "react";
import { AuthGuard } from "@mailflare/plugin-sdk/host/components/auth/auth-guard";
import { ComposeProvider } from "@mailflare/plugin-sdk/host/components/compose/compose-context";
import { FloatingComposer } from "@mailflare/plugin-sdk/host/components/compose/floating-composer";
import { useAssistantPanel } from "@mailflare/plugin-sdk/host/components/agent/use-assistant-panel";
import { AssistantOpenContext } from "@mailflare/plugin-sdk/host/components/agent/assistant-open-state";
import { SettingsModal } from "@mailflare/plugin-sdk/host/components/settings/settings-modal";
import { LicenseIndicator } from "@mailflare/plugin-sdk/host/components/license-indicator";
import { MailSearchProvider } from "@mailflare/plugin-sdk/host/components/mail-search/mail-search-context";
import { MailboxProvider } from "@mailflare/plugin-sdk/host/components/mailbox-provider";
import { MailboxSelector } from "@mailflare/plugin-sdk/host/components/mailbox-selector";
import { AppHeader } from "@mailflare/plugin-sdk/host/components/app-header";
import { AppToaster } from "@mailflare/plugin-sdk/host/components/app-toaster";
import { SidebarAside, MobileMenuButton } from "@mailflare/plugin-sdk/host/components/sidebar-aside";
import { SidebarHeader } from "@mailflare/plugin-sdk/host/components/sidebar-header";
import { SidebarResizeBoundary } from "@mailflare/plugin-sdk/host/components/sidebar-resize-boundary";
import { SidebarProvider, useSidebar } from "@mailflare/plugin-sdk/host/components/sidebar-state";
import { ShortcutsProvider } from "@mailflare/plugin-sdk/host/components/shortcuts";
import { DriveNav } from "./drive-nav";
import { RouteTitle } from "@mailflare/plugin-sdk/host/components/route-title";
import { AppPageGate } from "@mailflare/plugin-sdk/host/plugins/app-page-gate";

function DriveFrame({ children }: { children: React.ReactNode }) {
	const { mobile, toggle } = useSidebar();
	const assistant = useAssistantPanel();
	// Same grid and sidebar width as the dashboard, so the menu and the search line up and resizing carries over.
	return (
		<div className="safe-area grid h-dvh grid-cols-[minmax(0,1fr)] overflow-hidden bg-[#f6f8fc] transition-[grid-template-columns,padding-right] md:grid-cols-[var(--sidebar-width)_minmax(0,1fr)] lg:pr-(--ep-right-rail-width)" style={{ transitionDuration: "var(--sidebar-transition-duration)" }}>
			<SkipToContent />
			<SidebarAside>
				<div className="flex h-full min-h-0 flex-col">
					<div className="shrink-0 px-3 pt-4"><SidebarHeader href="/drive" icon="/icons/apps/drive.svg" label="Drive" /></div>
					<Suspense fallback={null}><DriveNav onNavigate={mobile ? toggle : undefined} /></Suspense>
				</div>
				<SidebarResizeBoundary />
			</SidebarAside>
			<div className="flex min-h-0 min-w-0 flex-col">
				<AppHeader
					padded={false}
					className="pr-4"
					leading={<MobileMenuButton className="ml-2" />}
					search={<div id="drive-header-slot" className="flex min-w-0 flex-1 items-center" />}
					actions={<LicenseIndicator />}
					controls={(
						<div className="flex shrink-0 items-center gap-1">
							<Suspense fallback={null}><SettingsModal /></Suspense>
							{assistant.button}
							<MailboxSelector />
						</div>
					)}
				/>
				<div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
					<AssistantOpenContext.Provider value={assistant.visible}>
						<main id="main-content" tabIndex={-1} className="focus:outline-none min-h-0 min-w-0 flex-1 overflow-hidden md:pr-4" aria-hidden={assistant.covering} inert={assistant.covering}><AppPageGate app="app-drive">{children}</AppPageGate></main>
					</AssistantOpenContext.Provider>
					{assistant.panel}
				</div>
			</div>
			<FloatingComposer />
			{/* One outlet for the whole Drive frame: sidebar actions and the
			    pdf-tools page toast too, not just the file list. bottomOffset
			    lifts desktop toasts above the sidebar storage block. */}
			<AppToaster bottomOffset={132} />
		</div>
	);
}

export default function DriveLayout({ children }: { children: React.ReactNode }) {
	return (
		<AuthGuard requireFeature="drive">
			<SidebarProvider mobileOverlay>
				<MailboxProvider>
					<ComposeProvider>
						<MailSearchProvider>
							<ShortcutsProvider>
							  <RouteTitle />
								<DriveFrame>{children}</DriveFrame>
							</ShortcutsProvider>
						</MailSearchProvider>
					</ComposeProvider>
				</MailboxProvider>
			</SidebarProvider>
		</AuthGuard>
	);
}
