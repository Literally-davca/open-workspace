"use client";

import { useEffect, useEffectEvent } from "react";
import type { RefObject } from "react";

/**
 * Closes a popover on Escape, outside pointer down, or focus leaving it.
 * `extra` is for popovers rendered in a portal: the panel lives outside
 * `container` in the DOM, so clicks/focus inside it must count as inside.
 */
export function useDismissible(
	open: boolean,
	onClose: () => void,
	container: RefObject<HTMLElement | null>,
	extra?: RefObject<HTMLElement | null>,
) {
	const close = useEffectEvent(onClose);

	useEffect(() => {
		if (!open) return;
		const inside = (target: Node) =>
			Boolean(container.current?.contains(target) || extra?.current?.contains(target));

		function onKeyDown(event: KeyboardEvent) {
			if (event.key !== "Escape") return;
			event.stopPropagation();
			close();
			container.current?.querySelector<HTMLElement>("[aria-expanded]")?.focus();
		}
		function onPointerDown(event: PointerEvent) {
			if (!inside(event.target as Node)) close();
		}
		function onFocusIn(event: FocusEvent) {
			if (!inside(event.target as Node)) close();
		}

		document.addEventListener("keydown", onKeyDown);
		document.addEventListener("pointerdown", onPointerDown);
		document.addEventListener("focusin", onFocusIn);
		return () => {
			document.removeEventListener("keydown", onKeyDown);
			document.removeEventListener("pointerdown", onPointerDown);
			document.removeEventListener("focusin", onFocusIn);
		};
	}, [open, container, extra]);
}
