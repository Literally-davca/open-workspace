"use client";

import { lazy, Suspense, useState } from "react";
import { usePathname } from "next/navigation";
import { Sparkles } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import { MailboxProvider } from "@/components/mailbox-provider";
import { ComposeProvider } from "@/components/compose/compose-context";
import { FloatingComposer } from "@/components/compose/floating-composer";
import { useAssistantAvailability } from "@/app/(dashboard)/use-assistant-availability";
import { cn } from "@/lib/utils";

// Only downloaded when the assistant is opened on one of these surfaces.
const AgentPanel = lazy(() => import("./agent-panel").then((module) => ({ default: module.AgentPanel })));

/**
 * Surfaces whose layout has no assistant button of its own. Mail, Drive, Calendar, Admin and the
 * launcher already place the panel in their header, so they are not listed here.
 */
const FLOATING_PREFIXES = ["/keep", "/tasks", "/chat", "/forms", "/contacts", "/settings"];

/**
 * Floating AI assistant for the main surfaces without a header button. It is gated only by the
 * assistant's own availability (admin toggle; the panel explains a missing AI provider), never by
 * the Mail app: with no mailbox selected the chat is workspace-scoped.
 */
export function FloatingAssistant() {
	const { t } = useLanguage();
	const pathname = usePathname() ?? "";
	const enabled = useAssistantAvailability();
	const [open, setOpen] = useState(false);
	const [fullSize, setFullSize] = useState(false);

	if (!enabled || !FLOATING_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`))) return null;

	return (
		<>
			{open && (
				<div
					className={cn(
						"fixed z-40",
						fullSize
							? "inset-4"
							: "bottom-36 right-4 h-[min(640px,calc(100dvh-11rem))] w-[min(390px,calc(100vw-2rem))] lg:bottom-24 lg:right-[calc(var(--ep-right-rail-width)+1rem)]",
					)}
				>
					<MailboxProvider>
						<ComposeProvider>
							<Suspense fallback={null}>
								<AgentPanel
									open={open}
									fullSize={fullSize}
									onToggleFullSize={() => setFullSize((current) => !current)}
									onClose={() => { setOpen(false); setFullSize(false); }}
								/>
							</Suspense>
							<FloatingComposer />
						</ComposeProvider>
					</MailboxProvider>
				</div>
			)}
			<button
				type="button"
				onClick={() => { setOpen((current) => !current); setFullSize(false); }}
				aria-expanded={open}
				aria-controls="email-assistant-panel"
				aria-label={open ? t("agent.assistant.close") : t("agent.assistant.open")}
				title={open ? t("agent.assistant.close") : t("agent.assistant.open")}
				className={cn(
					"fixed bottom-20 right-4 z-40 flex h-12 w-12 items-center justify-center rounded-full border border-[var(--ep-border-subtle)] bg-surface/95 shadow-lg backdrop-blur-xs transition-[right,background-color,color] duration-200 motion-reduce:transition-none hover:bg-surface-muted lg:bottom-6 lg:right-[calc(var(--ep-right-rail-width)+1rem)]",
					open ? "text-blue-700" : "text-fg-muted hover:text-fg",
				)}
			>
				<Sparkles className="h-5 w-5" aria-hidden="true" />
			</button>
		</>
	);
}
