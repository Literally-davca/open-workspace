"use client";

import { useEffect, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";

const HIGHLIGHT_DURATION_MS = 5000;

type HighlightRect = {
	top: number;
	left: number;
	width: number;
	height: number;
};

/**
 * Global spotlight controller:
 * When the URL contains `?highlight=<id>`, locates all `[data-ow-highlight="<id>"]`
 * elements on the page, scrolls the group into view, and renders a 5-second pulsing
 * highlight box around the entire group (keeping `?highlight=<id>` in the URL so the
 * link can be copied and shared). Respects `prefers-reduced-motion`.
 */
export function SpotlightHighlightController() {
	const pathname = usePathname();
	const searchParams = useSearchParams();
	const highlightId = searchParams?.get("highlight")?.trim() ?? "";

	const [rect, setRect] = useState<HighlightRect | null>(null);
	const [activeKey, setActiveKey] = useState<string | null>(null);

	useEffect(() => {
		if (!highlightId) {
			setRect(null);
			setActiveKey(null);
			return;
		}

		const runKey = `${pathname}?highlight=${highlightId}`;
		let cancelled = false;
		let dismissTimer: ReturnType<typeof setTimeout> | null = null;
		let observer: MutationObserver | null = null;
		let giveUpTimer: ReturnType<typeof setTimeout> | null = null;

		const computeGroupRect = (nodes: Element[]): HighlightRect | null => {
			if (nodes.length === 0) return null;
			let minLeft = Infinity;
			let minTop = Infinity;
			let maxRight = -Infinity;
			let maxBottom = -Infinity;
			for (const el of nodes) {
				const r = el.getBoundingClientRect();
				if (r.width === 0 && r.height === 0) continue;
				minLeft = Math.min(minLeft, r.left);
				minTop = Math.min(minTop, r.top);
				maxRight = Math.max(maxRight, r.right);
				maxBottom = Math.max(maxBottom, r.bottom);
			}
			if (!Number.isFinite(minLeft)) return null;
			const pad = 6;
			return {
				left: Math.max(4, minLeft - pad),
				top: Math.max(4, minTop - pad),
				width: maxRight - minLeft + pad * 2,
				height: maxBottom - minTop + pad * 2,
			};
		};

		const activate = (nodes: Element[]) => {
			if (cancelled) return;
			nodes[0]?.scrollIntoView({ behavior: "smooth", block: "center" });
			const updateRect = () => {
				if (cancelled) return;
				setRect(computeGroupRect(nodes));
			};
			// Wait briefly for smooth scroll to settle, then track resize/scroll
			updateRect();
			const settle = setTimeout(updateRect, 350);
			setActiveKey(runKey);

			const onScrollOrResize = () => updateRect();
			const onInteract = (e: MouseEvent) => {
				if (nodes.some((n) => n.contains(e.target as Node))) {
					cleanupActive();
				}
			};
			const cleanupActive = () => {
				clearTimeout(settle);
				if (dismissTimer) clearTimeout(dismissTimer);
				window.removeEventListener("scroll", onScrollOrResize, true);
				window.removeEventListener("resize", onScrollOrResize);
				document.removeEventListener("mousedown", onInteract, true);
				setRect(null);
			};

			window.addEventListener("scroll", onScrollOrResize, true);
			window.addEventListener("resize", onScrollOrResize);
			document.addEventListener("mousedown", onInteract, true);
			dismissTimer = setTimeout(cleanupActive, HIGHLIGHT_DURATION_MS);
		};

		const findNodes = () =>
			Array.from(document.querySelectorAll(`[data-ow-highlight="${CSS.escape(highlightId)}"]`));

		const initial = findNodes();
		if (initial.length > 0) {
			activate(initial);
		} else {
			observer = new MutationObserver(() => {
				const found = findNodes();
				if (found.length > 0) {
					observer?.disconnect();
					observer = null;
					if (giveUpTimer) clearTimeout(giveUpTimer);
					activate(found);
				}
			});
			observer.observe(document.body, { childList: true, subtree: true });
			giveUpTimer = setTimeout(() => {
				observer?.disconnect();
				observer = null;
			}, 3000);
		}

		return () => {
			cancelled = true;
			observer?.disconnect();
			if (giveUpTimer) clearTimeout(giveUpTimer);
			if (dismissTimer) clearTimeout(dismissTimer);
		};
	}, [highlightId, pathname]);

	if (!rect || !activeKey) return null;

	return (
		<>
			<style>{`
				@keyframes owSpotlightPulse {
					0%   { box-shadow: 0 0 0 0 rgba(37, 99, 235, 0.55), 0 0 0 3px rgba(37, 99, 235, 0.9); opacity: 1; }
					50%  { box-shadow: 0 0 0 10px rgba(37, 99, 235, 0), 0 0 0 3px rgba(37, 99, 235, 1); opacity: 1; }
					85%  { box-shadow: 0 0 0 0 rgba(37, 99, 235, 0.35), 0 0 0 3px rgba(37, 99, 235, 0.85); opacity: 1; }
					100% { box-shadow: 0 0 0 0 rgba(37, 99, 235, 0), 0 0 0 3px rgba(37, 99, 235, 0); opacity: 0; }
				}
				.ow-spotlight-box {
					animation: owSpotlightPulse 5s ease-out forwards;
				}
				@media (prefers-reduced-motion: reduce) {
					.ow-spotlight-box {
						animation: none;
						box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.95);
					}
				}
			`}</style>
			<div
				aria-hidden="true"
				style={{
					position: "fixed",
					left: rect.left,
					top: rect.top,
					width: rect.width,
					height: rect.height,
					pointerEvents: "none",
					zIndex: 320,
				}}
				className="ow-spotlight-box rounded-2xl bg-blue-500/8"
			/>
		</>
	);
}
