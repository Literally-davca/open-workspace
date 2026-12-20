"use client";

import { Toaster } from "react-hot-toast";
import { useIsMobile } from "./sidebar-mobile-utils";

/**
 * Shared toast timing/look, mirrored by the compose notice
 * (compose-context/floating-composer) and the overview notice so a toast
 * reads the same wherever it comes from: top-center with 1rem edge margins
 * on phones, bottom-left on desktop, 3.2s for success and longer for
 * errors (they usually carry something to read or retry).
 */
export const TOAST_DURATION_MS = 3200;
export const TOAST_ERROR_DURATION_MS = 6000;
export const TOAST_UNDO_DURATION_MS = 6000;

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
			containerStyle={
				mobile
					? {
							top: "max(1rem, env(safe-area-inset-top))",
							left: "max(1rem, env(safe-area-inset-left))",
							right: "max(1rem, env(safe-area-inset-right))",
						}
					: {
							left: "max(1.5rem, env(safe-area-inset-left))",
							bottom: bottomOffset ?? "max(1.5rem, env(safe-area-inset-bottom))",
						}
			}
			toastOptions={{
				duration: TOAST_DURATION_MS,
				success: { duration: TOAST_DURATION_MS },
				error: { duration: TOAST_ERROR_DURATION_MS },
				style: {
					background: "var(--color-surface)",
					color: "var(--color-fg)",
					border: "1px solid var(--color-line)",
					borderRadius: "0.75rem",
					padding: "0.75rem 1rem",
					fontWeight: 500,
					boxShadow: "0 10px 15px -3px rgb(0 0 0 / 0.1), 0 4px 6px -4px rgb(0 0 0 / 0.1)",
					// Never wider than the phone minus the 1rem margins above;
					// long messages wrap instead of pushing off-screen.
					maxWidth: "min(24rem, calc(100vw - 2rem))",
					overflowWrap: "anywhere",
				},
			}}
		/>
	);
}
