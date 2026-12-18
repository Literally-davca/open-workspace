"use client";

import { Toaster } from "react-hot-toast";
import { useIsMobile } from "./sidebar-mobile-utils";

/**
 * The app's react-hot-toast outlet: themed for light and dark, at the top on
 * phones. `bottomOffset` lifts desktop toasts above a sidebar footer (Drive's
 * storage block) instead of covering it.
 */
export function AppToaster({ bottomOffset }: { bottomOffset?: number } = {}) {
	const mobile = useIsMobile();
	return (
		<Toaster
			position={mobile ? "top-center" : "bottom-left"}
			containerClassName="text-sm"
			containerStyle={mobile ? { top: "max(1rem, env(safe-area-inset-top))" } : bottomOffset ? { bottom: bottomOffset } : undefined}
			toastOptions={{ style: { background: "var(--color-surface)", color: "var(--color-fg)" } }}
		/>
	);
}
