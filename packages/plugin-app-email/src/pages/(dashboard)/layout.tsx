"use client";

import { SkipToContent } from "@mailflare/plugin-sdk/host/components/skip-to-content";
import { Suspense, useEffect } from "react";
import { useLanguage } from "@mailflare/plugin-sdk/host/components/language-provider";
import { AuthGuard } from "@mailflare/plugin-sdk/host/components/auth/auth-guard";
import { ComposeProvider } from "@mailflare/plugin-sdk/host/components/compose/compose-context";
import { FloatingComposer } from "@mailflare/plugin-sdk/host/components/compose/floating-composer";
import { MailSearchInput } from "../../system/components/mail-search/mail-search-input";
import { MailSearchProvider } from "@mailflare/plugin-sdk/host/components/mail-search/mail-search-context";
import { MailboxProvider } from "@mailflare/plugin-sdk/host/components/mailbox-provider";
import { MailboxSelector } from "@mailflare/plugin-sdk/host/components/mailbox-selector";
import { AppHeader } from "@mailflare/plugin-sdk/host/components/app-header";
import { AgentPanel } from "@mailflare/plugin-sdk/host/components/agent/agent-panel";
import { AssistantButton } from "@mailflare/plugin-sdk/host/components/agent/use-assistant-panel";
import { AssistantOpenContext } from "@mailflare/plugin-sdk/host/components/agent/assistant-open-state";
import { DnsSkippedBanner } from "../../system/components/dns-skipped-banner";
import { LicenseIndicator } from "@mailflare/plugin-sdk/host/components/license-indicator";
import { DashboardNav } from "../../system/components/dashboard-nav";
import { SidebarProvider } from "@mailflare/plugin-sdk/host/components/sidebar-state";
import { SidebarAside, MobileMenuButton } from "@mailflare/plugin-sdk/host/components/sidebar-aside";
import { SidebarResizeBoundary } from "@mailflare/plugin-sdk/host/components/sidebar-resize-boundary";
import { ShortcutsProvider } from "@mailflare/plugin-sdk/host/components/shortcuts";
import clsx from "clsx";
import { usePathname } from "next/navigation";
import { useDashboardState } from "@mailflare/plugin-sdk/host/app/(dashboard)/dashboard-state";
import { useAssistantAvailability } from "@mailflare/plugin-sdk/host/app/(dashboard)/use-assistant-availability";
import { RouteTitle } from "@mailflare/plugin-sdk/host/components/route-title";
import { useAppBadge } from "../../system/hooks/use-app-badge";
import { UndoToasts } from "../../system/components/messages/undo-toasts";
import { AppToaster } from "@mailflare/plugin-sdk/host/components/app-toaster";
import { PromotionToast } from "../../system/components/messages/promotion-toast";
import { SettingsModal } from "@mailflare/plugin-sdk/host/components/settings/settings-modal";
import { AppPageGate } from "@mailflare/plugin-sdk/host/plugins/app-page-gate";

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { t } = useLanguage();
  const pathname = usePathname();
  // Contacts is a list page like Mailboxes: gray page, white rows, no white panel.
  const listPage = pathname === "/contacts" || pathname.startsWith("/contacts/");
  const { assistantOpen, setAssistantOpen, assistantFullSize, setAssistantFullSize } = useDashboardState();
  const assistantEnabled = useAssistantAvailability();
  const assistantVisible = assistantEnabled === true && assistantOpen;
  useAppBadge();

  useEffect(() => {
    if (assistantEnabled === false && (assistantOpen || assistantFullSize)) {
      setAssistantOpen(false);
      setAssistantFullSize(false);
    }
  }, [assistantEnabled, assistantOpen, assistantFullSize, setAssistantOpen, setAssistantFullSize]);

  return (
    <AuthGuard>
      <SidebarProvider mobileOverlay>
        <MailboxProvider>
          <ComposeProvider>
            <MailSearchProvider>
              <ShortcutsProvider>
                <RouteTitle />
                <AppPageGate app="app-email">
                <div className="safe-area grid h-dvh grid-cols-[minmax(0,1fr)] overflow-hidden bg-[#f6f8fc] transition-[grid-template-columns,padding-right] md:grid-cols-[var(--sidebar-width)_minmax(0,1fr)] lg:pr-(--ep-right-rail-width)" style={{ transitionDuration: "var(--sidebar-transition-duration)" }}>
                  <SkipToContent />
                  <SidebarAside>
                    <div className="h-full">
                      <DashboardNav />
                    </div>
                    <SidebarResizeBoundary />
                  </SidebarAside>
                  <div className="flex min-h-0 min-w-0 flex-col">
                    <AppHeader
                      padded={false}
                      className="pr-4"
                      leading={<MobileMenuButton className="ml-2" />}
                      search={<MailSearchInput mobileEnd />}
                      actions={<LicenseIndicator />}
                      controls={(
                        <div className="flex shrink-0 items-center gap-1">
                          <Suspense fallback={null}><SettingsModal /></Suspense>
                          {assistantEnabled && <AssistantButton open={assistantOpen} onToggle={() => { setAssistantOpen((current) => !current); setAssistantFullSize(false); }} />}
                          <MailboxSelector />
                        </div>
                      )}
                    />
                    <DnsSkippedBanner />
                    <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
                      <AssistantOpenContext.Provider value={assistantVisible}>
                        <main id="main-content" tabIndex={-1} className={clsx("focus:outline-none page-flush min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain scrollbar-gutter-stable", listPage ? "rounded-tl-3xl max-md:rounded-t-3xl max-md:bg-white max-md:pb-24" : "rounded-t-3xl bg-white")} aria-hidden={assistantVisible && assistantFullSize} inert={assistantVisible && assistantFullSize}>
                          {children}
                        </main>
                      </AssistantOpenContext.Provider>
                      <aside className={clsx("min-h-0 min-w-0 shrink-0 overflow-hidden transition-[width,padding] duration-300 ease-in-out motion-reduce:transition-none max-md:p-0", assistantVisible ? (assistantFullSize ? "pb-2 pr-2" : "pb-2 pl-4 pr-2") : "p-0 opacity-0")} style={{ width: assistantVisible ? assistantFullSize ? "100%" : "min(390px, 100%)" : "0px" }} aria-hidden={!assistantVisible} inert={!assistantVisible}>
                        {assistantEnabled && <AgentPanel open={assistantVisible} fullSize={assistantFullSize} onToggleFullSize={() => setAssistantFullSize((current) => !current)} onClose={() => { setAssistantOpen(false); setAssistantFullSize(false); }} />}
                      </aside>
                    </div>
                  </div>
                  <FloatingComposer showButton={!assistantVisible} />
                  <UndoToasts />
                  <AppToaster />
                  <PromotionToast />
                </div>
                </AppPageGate>
              </ShortcutsProvider>
            </MailSearchProvider>
          </ComposeProvider>
        </MailboxProvider>
      </SidebarProvider>
    </AuthGuard>
  );
}
