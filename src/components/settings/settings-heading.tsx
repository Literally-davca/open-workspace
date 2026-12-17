"use client";

import { SectionHeading } from "@/design-system";
import { cn } from "@/lib/utils";
import { useSettingsModal } from "./settings-modal-context";

/** Keeps a heading at the top of the settings modal on a solid background (scrolling text must not ghost through it); on phones it scrolls with the page. Undefined outside the modal. */
export function useSettingsHeaderClass() {
	return useSettingsModal() ? "settings-heading z-10 md:sticky md:top-0 bg-surface py-4 shadow-[0_1px_0_var(--ep-border-subtle)] md:pr-6" : undefined;
}

export function SettingsHeading({ title, description, info, className }: { title: string; description?: string; info?: string; className?: string }) {
	const headerClass = useSettingsHeaderClass();
	return <SectionHeading title={title} description={description} info={info} className={cn(headerClass, className)} />;
}
