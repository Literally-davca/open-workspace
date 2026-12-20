"use client";

import { AppPageGate } from "@mailflare/plugin-sdk/host/plugins/app-page-gate";
import { SkipToContent } from "@mailflare/plugin-sdk/host/components/skip-to-content";
import { Suspense, useEffect } from "react";
import { SettingsModal } from "@mailflare/plugin-sdk/host/components/settings/settings-modal";
import { usePathname } from "next/navigation";
import { useLanguage } from "@mailflare/plugin-sdk/host/components/language-provider";
import { AgentPanel } from "@mailflare/plugin-sdk/host/components/agent/agent-panel";
import { AssistantButton } from "@mailflare/plugin-sdk/host/components/agent/use-assistant-panel";
import { AssistantOpenContext } from "@mailflare/plugin-sdk/host/components/agent/assistant-open-state";
import { AuthGuard } from "@mailflare/plugin-sdk/host/components/auth/auth-guard";
import { ComposeProvider } from "@mailflare/plugin-sdk/host/components/compose/compose-context";
import { FloatingComposer } from "@mailflare/plugin-sdk/host/components/compose/floating-composer";
import { LicenseIndicator } from "@mailflare/plugin-sdk/host/components/license-indicator";
import { MailSearchProvider } from "@mailflare/plugin-sdk/host/components/mail-search/mail-search-context";
import { MailboxProvider } from "@mailflare/plugin-sdk/host/components/mailbox-provider";
import { MailboxSelector } from "@mailflare/plugin-sdk/host/components/mailbox-selector";
import { AppHeader } from "@mailflare/plugin-sdk/host/components/app-header";
import { AppToaster } from "@mailflare/plugin-sdk/host/components/app-toaster";
import { SidebarAside, MobileMenuButton } from "@mailflare/plugin-sdk/host/components/sidebar-aside";
import { SidebarProvider } from "@mailflare/plugin-sdk/host/components/sidebar-state";
import { ShortcutsProvider } from "@mailflare/plugin-sdk/host/components/shortcuts";
import clsx from "clsx";
import { CalendarLogoBlock } from "./calendar-logo-block";
import { CalendarMobileUpcoming } from "./calendar-mobile-upcoming";
import { useDashboardState } from "@mailflare/plugin-sdk/host/app/(dashboard)/dashboard-state";
import { useAssistantAvailability } from "@mailflare/plugin-sdk/host/app/(dashboard)/use-assistant-availability";
import { RouteTitle } from "@mailflare/plugin-sdk/host/components/route-title";

export default function CalendarLayout({ children }: { children: React.ReactNode }) {
  const { t } = useLanguage();
  const pathname = usePathname();
  const { assistantOpen, setAssistantOpen, assistantFullSize, setAssistantFullSize } = useDashboardState();
  const assistantEnabled = useAssistantAvailability();
  const assistantVisible = assistantEnabled === true && assistantOpen;

  useEffect(() => {
    if (assistantEnabled === false && (assistantOpen || assistantFullSize)) {
      setAssistantOpen(false);
      setAssistantFullSize(false);
    }
  }, [assistantEnabled, assistantOpen, assistantFullSize, setAssistantOpen, setAssistantFullSize]);

  return (
    <AuthGuard requireFeature="calendar">
      <SidebarProvider mobileOverlay>
        <MailboxProvider>
          <ComposeProvider>
            <MailSearchProvider>
              <ShortcutsProvider>
                <RouteTitle />
              <div className="safe-area grid h-dvh grid-cols-[minmax(0,1fr)] overflow-hidden bg-[#f6f8fc] transition-[padding-right] duration-200 motion-reduce:transition-none lg:pr-(--ep-right-rail-width)">
                <SkipToContent />
                <SidebarAside className="md:hidden"><CalendarMobileUpcoming /></SidebarAside>
                <div className="flex min-h-0 min-w-0 flex-col">
                  <AppHeader
                    padded={false}
                    className="pr-4 max-md:h-auto max-md:flex-wrap max-md:gap-x-2 max-md:gap-y-2 max-md:pb-2 max-md:pr-2 max-md:pt-1"
                    leading={<>
                      <MobileMenuButton className="ml-1" />
                      <CalendarLogoBlock />
                      <div className="min-w-0 flex-1 basis-0 md:hidden" />
                    </>}
                    searchClassName="gap-3 md:min-w-0 max-md:contents"
                    search={<div id="calendar-header-slot" className="flex min-w-0 flex-1 items-center max-md:order-last max-md:basis-full max-md:pl-3 max-md:empty:hidden" />}
                    actions={<LicenseIndicator />}
                    controls={(
                      <div className="relative z-10 flex shrink-0 items-center gap-1">
                        <Suspense fallback={null}><SettingsModal /></Suspense>
                        {assistantEnabled && <AssistantButton open={assistantOpen} onToggle={() => { setAssistantOpen((current) => !current); setAssistantFullSize(false); }} />}
                        <MailboxSelector />
                      </div>
                    )}
                  />
                  <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
                    <AssistantOpenContext.Provider value={assistantVisible}>
                      <main id="main-content" tabIndex={-1} className="focus:outline-none min-h-0 min-w-0 flex-1 overflow-hidden bg-[#f6f8fc] overscroll-contain scrollbar-gutter-stable" aria-hidden={assistantVisible && assistantFullSize} inert={assistantVisible && assistantFullSize}>
                        <div key={pathname} className="page-transition-enter h-full min-h-0"><AppPageGate app={pathname?.startsWith("/booking") ? "app-booking" : "app-calendar"}>{children}</AppPageGate></div>
                      </main>
                    </AssistantOpenContext.Provider>
                    <aside className={clsx("min-h-0 min-w-0 shrink-0 overflow-hidden max-md:p-0 transition-[width,padding] duration-300 ease-in-out motion-reduce:transition-none", assistantVisible ? (assistantFullSize ? "pb-2 pr-2" : "pb-2 pl-4 pr-2") : "p-0 opacity-0")} style={{ width: assistantVisible ? assistantFullSize ? "100%" : "min(390px, 100%)" : "0px" }} aria-hidden={!assistantVisible} inert={!assistantVisible}>
                      {assistantEnabled && <AgentPanel open={assistantVisible} fullSize={assistantFullSize} onToggleFullSize={() => setAssistantFullSize((current) => !current)} onClose={() => { setAssistantOpen(false); setAssistantFullSize(false); }} />}
                    </aside>
                  </div>
                </div>
                <FloatingComposer />
                {/* One outlet for the whole frame (Calendar + Booking). */}
                <AppToaster />
              </div>
              </ShortcutsProvider>
            </MailSearchProvider>
          </ComposeProvider>
        </MailboxProvider>
      </SidebarProvider>
    </AuthGuard>
  );
}
