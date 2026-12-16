"use client";

import Link from "next/link";
import { HelpCircle } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import { cn } from "@/lib/utils";

/**
 * Contextual link into the integrated help center (/help/[slug]), Google-style.
 *
 * - `variant="text"` (default): "Learn more" / "Další informace" text link,
 *   for settings descriptions and error messages.
 * - `variant="icon"`: round "?" icon button, for card/section titles.
 *
 * Pass `label` to override the visible text (text variant) or aria-label
 * (icon variant) when the surrounding copy needs something more specific.
 */
export function HelpLink({
	slug,
	variant = "text",
	label,
	className,
}: {
	slug: string;
	variant?: "text" | "icon";
	label?: string;
	className?: string;
}) {
	const { t } = useLanguage();
	const href = `/help/${slug}`;

	if (variant === "icon") {
		return (
			<Link
				href={href}
				aria-label={label ?? t("help.openArticle")}
				title={label ?? t("help.learnMore")}
				className={cn(
					"inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-fg-muted transition-colors hover:bg-surface-muted hover:text-fg",
					className,
				)}
			>
				<HelpCircle aria-hidden="true" className="h-[18px] w-[18px]" />
			</Link>
		);
	}

	return (
		<Link
			href={href}
			className={cn(
				"inline-flex items-center gap-1 text-sm font-medium text-blue-700 hover:underline dark:text-blue-300",
				className,
			)}
		>
			<HelpCircle aria-hidden="true" className="h-4 w-4 shrink-0" />
			{label ?? t("help.learnMore")}
		</Link>
	);
}
