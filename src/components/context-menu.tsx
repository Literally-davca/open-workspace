"use client";

/**
 * App-wide custom context menu.
 *
 * - Right-click anywhere gets a menu with actions for that surface: link
 *   actions on links, image actions on images, "copy selection" when text is
 *   selected, plus page actions (back / forward / reload / copy link / print).
 * - Surfaces with their own actions call `openContextMenu(...)` or spread
 *   `useContextMenu(() => items)` handlers onto their element; those take
 *   precedence over the generic menu.
 * - Text fields, editable regions, selects and `[data-native-context-menu]`
 *   keep the native browser menu (spellcheck, paste, …). Handlers that
 *   already called preventDefault (e.g. the overview card menu) also win.
 * - Keyboard: Shift+F10 / Menu key opens it for the focused element,
 *   arrows/Home/End/typeahead move, Enter/Space activates, Esc closes and
 *   returns focus.
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, ArrowRight, Copy, ExternalLink, Image, Link2, Printer, RefreshCw } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import {
	NATIVE_CONTEXT_MENU_SELECTOR,
	clampMenuPosition,
	edgeMenuIndex,
	moveMenuIndex,
	typeaheadMenuIndex,
} from "@/lib/context-menu-utils";

export type ContextMenuAction = {
	label: string;
	icon?: ReactNode;
	shortcut?: string;
	danger?: boolean;
	disabled?: boolean;
	onSelect: () => void;
};
export type ContextMenuItem = ContextMenuAction | { separator: true };

type OpenRequest = {
	x: number;
	y: number;
	items: ContextMenuItem[];
	label?: string;
	returnFocusTo?: HTMLElement | null;
};

const OPEN_EVENT = "ep:open-context-menu";

/** Opens the app context menu at viewport coordinates. */
export function openContextMenu(request: OpenRequest) {
	window.dispatchEvent(new CustomEvent<OpenRequest>(OPEN_EVENT, { detail: request }));
}

/**
 * Handlers for a surface with its own context actions. Spread onto the
 * element: `<div {...useContextMenu(() => [...])}>`. Returning null/empty
 * falls through to the generic menu.
 */
export function useContextMenu(getItems: () => ContextMenuItem[] | null, label?: string) {
	const onContextMenu = useCallback(
		(event: React.MouseEvent) => {
			const items = getItems();
			if (!items || items.length === 0) return;
			event.preventDefault();
			event.stopPropagation();
			openContextMenu({
				x: event.clientX,
				y: event.clientY,
				items,
				label,
				returnFocusTo: document.activeElement instanceof HTMLElement ? document.activeElement : null,
			});
		},
		[getItems, label],
	);
	const onKeyDown = useCallback(
		(event: React.KeyboardEvent) => {
			if (!(event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))) return;
			const items = getItems();
			if (!items || items.length === 0) return;
			event.preventDefault();
			event.stopPropagation();
			const rect = event.currentTarget.getBoundingClientRect();
			openContextMenu({
				x: rect.left,
				y: rect.bottom,
				items,
				label,
				returnFocusTo: event.currentTarget as HTMLElement,
			});
		},
		[getItems, label],
	);
	return { onContextMenu, onKeyDown };
}

async function copyText(text: string) {
	try {
		await navigator.clipboard.writeText(text);
	} catch {
		const area = document.createElement("textarea");
		area.value = text;
		area.style.position = "fixed";
		area.style.opacity = "0";
		document.body.appendChild(area);
		area.select();
		document.execCommand("copy");
		area.remove();
	}
}

function isSeparator(item: ContextMenuItem): item is { separator: true } {
	return "separator" in item;
}

export function ContextMenuHost() {
	const { t } = useLanguage();
	const [menu, setMenu] = useState<OpenRequest | null>(null);
	const [position, setPosition] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
	const [active, setActive] = useState(-1);
	const menuRef = useRef<HTMLDivElement | null>(null);
	const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);

	const close = useCallback((returnFocus = false) => {
		setMenu((current) => {
			if (returnFocus) current?.returnFocusTo?.focus?.();
			return null;
		});
		setActive(-1);
	}, []);

	const open = useCallback((request: OpenRequest) => {
		if (request.items.length === 0) return;
		setPosition({ x: request.x, y: request.y });
		setMenu(request);
		const disabled = request.items.map((item) => isSeparator(item) || Boolean(item.disabled));
		setActive(edgeMenuIndex(disabled, "first"));
	}, []);

	// Generic per-surface actions for a right-click that no surface claimed.
	const genericItems = useCallback(
		(target: Element): ContextMenuItem[] => {
			const items: ContextMenuItem[] = [];
			const selection = window.getSelection()?.toString().trim() ?? "";
			if (selection) {
				items.push({
					label: t("contextMenu.copySelection"),
					icon: <Copy size={15} />,
					shortcut: "Ctrl+C",
					onSelect: () => void copyText(selection),
				});
			}
			const link = target.closest<HTMLAnchorElement>("a[href]");
			if (link && link.href && !link.href.startsWith("javascript:")) {
				if (items.length) items.push({ separator: true });
				items.push(
					{
						label: t("contextMenu.openLink"),
						icon: <ExternalLink size={15} />,
						onSelect: () => {
							if (link.target === "_blank") window.open(link.href, "_blank", "noopener");
							else window.location.assign(link.href);
						},
					},
					{
						label: t("contextMenu.openInNewTab"),
						icon: <ExternalLink size={15} />,
						onSelect: () => window.open(link.href, "_blank", "noopener"),
					},
					{
						label: t("contextMenu.copyLink"),
						icon: <Link2 size={15} />,
						onSelect: () => void copyText(link.href),
					},
				);
			}
			const image = target.closest<HTMLImageElement>("img[src]");
			if (image?.src) {
				if (items.length) items.push({ separator: true });
				items.push(
					{
						label: t("contextMenu.openImage"),
						icon: <Image size={15} />,
						onSelect: () => window.open(image.src, "_blank", "noopener"),
					},
					{
						label: t("contextMenu.copyImageUrl"),
						icon: <Link2 size={15} />,
						onSelect: () => void copyText(image.src),
					},
				);
			}
			if (items.length) items.push({ separator: true });
			items.push(
				{ label: t("contextMenu.back"), icon: <ArrowLeft size={15} />, onSelect: () => window.history.back() },
				{ label: t("contextMenu.forward"), icon: <ArrowRight size={15} />, onSelect: () => window.history.forward() },
				{ label: t("contextMenu.reload"), icon: <RefreshCw size={15} />, shortcut: "Ctrl+R", onSelect: () => window.location.reload() },
				{
					label: t("contextMenu.copyPageLink"),
					icon: <Link2 size={15} />,
					onSelect: () => void copyText(window.location.href),
				},
				{ label: t("contextMenu.print"), icon: <Printer size={15} />, shortcut: "Ctrl+P", onSelect: () => window.print() },
			);
			return items;
		},
		[t],
	);

	useEffect(() => {
		const onOpen = (event: Event) => open((event as CustomEvent<OpenRequest>).detail);
		const onContextMenu = (event: MouseEvent) => {
			if (event.defaultPrevented) return;
			const target = event.target instanceof Element ? event.target : null;
			if (!target || target.closest(NATIVE_CONTEXT_MENU_SELECTOR)) return;
			// Our own menu: right-clicking it just closes it.
			if (menuRef.current?.contains(target)) {
				event.preventDefault();
				close();
				return;
			}
			event.preventDefault();
			// Long-press/keyboard context menus can report 0,0; anchor those
			// to the target element instead of the top-left page corner.
			const rect = event.clientX === 0 && event.clientY === 0 ? target.getBoundingClientRect() : null;
			open({
				x: rect ? rect.left : event.clientX,
				y: rect ? rect.bottom : event.clientY,
				items: genericItems(target),
				returnFocusTo: document.activeElement instanceof HTMLElement ? document.activeElement : null,
			});
		};
		const onKeyDown = (event: KeyboardEvent) => {
			if (!(event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))) return;
			if (event.defaultPrevented) return;
			const target = document.activeElement instanceof Element ? document.activeElement : document.body;
			if (target.closest(NATIVE_CONTEXT_MENU_SELECTOR)) return;
			event.preventDefault();
			const rect = target.getBoundingClientRect();
			open({
				x: rect.left || window.innerWidth / 2,
				y: rect.bottom || window.innerHeight / 2,
				items: genericItems(target),
				returnFocusTo: target instanceof HTMLElement ? target : null,
			});
		};
		window.addEventListener(OPEN_EVENT, onOpen);
		document.addEventListener("contextmenu", onContextMenu);
		document.addEventListener("keydown", onKeyDown);
		return () => {
			window.removeEventListener(OPEN_EVENT, onOpen);
			document.removeEventListener("contextmenu", onContextMenu);
			document.removeEventListener("keydown", onKeyDown);
		};
	}, [close, genericItems, open]);

	// Close on outside interaction, scroll and resize (like a native menu).
	useEffect(() => {
		if (!menu) return;
		const onPointerDown = (event: PointerEvent) => {
			if (event.target instanceof Node && menuRef.current?.contains(event.target)) return;
			close();
		};
		const onScrollOrResize = (event: Event) => {
			// Scrolling inside the menu itself (long menus) must not close it.
			if (event.target instanceof Node && menuRef.current?.contains(event.target)) return;
			close();
		};
		document.addEventListener("pointerdown", onPointerDown, true);
		window.addEventListener("scroll", onScrollOrResize, true);
		window.addEventListener("resize", onScrollOrResize);
		window.addEventListener("blur", onScrollOrResize);
		return () => {
			document.removeEventListener("pointerdown", onPointerDown, true);
			window.removeEventListener("scroll", onScrollOrResize, true);
			window.removeEventListener("resize", onScrollOrResize);
			window.removeEventListener("blur", onScrollOrResize);
		};
	}, [menu, close]);

	// Clamp inside the viewport once the real size is known, then focus.
	useLayoutEffect(() => {
		if (!menu || !menuRef.current) return;
		// offset* is the untransformed size; getBoundingClientRect() would
		// measure the popover-in scale animation and under-clamp long menus.
		const rect = { width: menuRef.current.offsetWidth, height: menuRef.current.offsetHeight };
		const clamped = clampMenuPosition(menu.x, menu.y, rect, {
			width: window.innerWidth,
			height: window.innerHeight,
		});
		setPosition((current) =>
			current.x === clamped.x && current.y === clamped.y ? current : clamped,
		);
	}, [menu]);

	useEffect(() => {
		if (menu && active >= 0) itemRefs.current[active]?.focus();
	}, [menu, active]);

	if (!menu) return null;

	const hasIcons = menu.items.some((item) => !isSeparator(item) && item.icon);
	const disabled = menu.items.map((item) => isSeparator(item) || Boolean(item.disabled));
	const labels = menu.items.map((item) => (isSeparator(item) ? "" : item.label));

	return (
		<div
			ref={menuRef}
			role="menu"
			aria-label={menu.label ?? t("contextMenu.label")}
			style={{
				left: position.x,
				top: position.y,
				// Grow out of the click point, even after viewport clamping
				// moved the menu away from it.
				transformOrigin: `${menu.x - position.x}px ${menu.y - position.y}px`,
			}}
			className="ep-popover-in ep-menu-stagger fixed z-[450] w-60 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-2xl border border-line bg-surface p-1.5 shadow-xl [max-height:calc(100dvh-1rem)]"
			onContextMenu={(event) => event.preventDefault()}
			onKeyDown={(event) => {
				if (event.key === "Escape") {
					event.preventDefault();
					close(true);
				} else if (event.key === "Tab") {
					event.preventDefault();
					close(true);
				} else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
					event.preventDefault();
					setActive(moveMenuIndex(disabled, active, event.key === "ArrowDown" ? 1 : -1));
				} else if (event.key === "Home" || event.key === "End") {
					event.preventDefault();
					setActive(edgeMenuIndex(disabled, event.key === "Home" ? "first" : "last"));
				} else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
					const next = typeaheadMenuIndex(labels, disabled, active, event.key);
					if (next >= 0) setActive(next);
				}
			}}
		>
			{menu.label && (
				<p className="truncate px-3 pb-1.5 pt-2 text-xs font-medium text-fg-muted" title={menu.label}>
					{menu.label}
				</p>
			)}
			{menu.items.map((item, index) =>
				isSeparator(item) ? (
					<div key={index} role="separator" className="mx-2 my-1 border-t border-line" />
				) : (
					<button
						key={index}
						ref={(node) => {
							itemRefs.current[index] = node;
						}}
						type="button"
						role="menuitem"
						disabled={item.disabled}
						tabIndex={index === active ? 0 : -1}
						onMouseEnter={() => {
							if (!item.disabled) setActive(index);
						}}
						onClick={() => {
							close();
							item.onSelect();
						}}
						className={`flex min-h-9 w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-sm max-md:min-h-11 outline-none transition-[background-color,transform] duration-150 active:scale-[0.97] motion-reduce:transition-none disabled:opacity-40 ${
							item.danger ? "text-red-600 dark:text-red-400" : "text-fg"
						} ${index === active && !item.disabled ? "bg-surface-muted" : ""}`}
					>
						{hasIcons && (
							<span aria-hidden="true" className="flex w-[15px] shrink-0 items-center justify-center text-fg-muted">
								{item.icon}
							</span>
						)}
						<span className="min-w-0 flex-1 truncate">{item.label}</span>
						{item.shortcut && <span className="shrink-0 text-[11px] text-fg-muted">{item.shortcut}</span>}
					</button>
				),
			)}
		</div>
	);
}
