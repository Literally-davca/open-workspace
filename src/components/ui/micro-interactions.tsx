"use client";

import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export function IconSwap({
	swapped,
	icon,
	swappedIcon,
	className,
}: {
	swapped: boolean;
	icon: ReactNode;
	swappedIcon: ReactNode;
	className?: string;
}) {
	return (
		<span className={cn("ep-icon-swap shrink-0", className)} aria-hidden="true">
			<span data-active={swapped ? "false" : "true"}>{icon}</span>
			<span data-active={swapped ? "true" : "false"}>{swappedIcon}</span>
		</span>
	);
}

export function TextStateSwap<K extends string>({
	activeKey,
	states,
	className,
}: {
	activeKey: K;
	states: Record<K, string>;
	className?: string;
}) {
	const entries = Object.entries(states) as [K, string][];
	const activeIndex = entries.findIndex(([k]) => k === activeKey);
	return (
		<span className={cn("ep-text-swap", className)}>
			{entries.map(([key, label], idx) => {
				const state = key === activeKey ? "active" : idx < activeIndex ? "exit" : "enter";
				return (
					<span key={key} data-state={state} aria-hidden={key !== activeKey}>
						{label}
					</span>
				);
			})}
		</span>
	);
}
