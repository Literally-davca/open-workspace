import { resolveWorkspaceAppIcon } from "@/lib/apps/workspace-icons";
import { cn } from "@/lib/utils";

/**
 * An app's icon image. Decorative: put the app's name next to it.
 *
 * @example
 * <AppIcon src="/icons/apps/mail.svg" />
 */
export function AppIcon({ src, className }: { src: string; className?: string }) {
	return <img src={resolveWorkspaceAppIcon(src)} alt="" className={cn("size-16 md:size-20 object-contain", className)} />;
}
