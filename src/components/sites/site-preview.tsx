"use client";

/**
 * OpenSites draft preview with a responsive device toggle (patch46 segment C),
 * split out of the site editor page. The iframe width is the only thing that
 * changes; the preview route itself is unchanged.
 */

import { useState } from "react";
import { siteText, type SiteStringKey } from "@/lib/sites/i18n";

export type PreviewDevice = "desktop" | "tablet" | "mobile";

const DEVICE_WIDTH: Record<PreviewDevice, string> = {
	desktop: "100%",
	tablet: "768px",
	mobile: "390px",
};
const DEVICES: { id: PreviewDevice; labelKey: SiteStringKey }[] = [
	{ id: "desktop", labelKey: "sites.previewDesktop" },
	{ id: "tablet", labelKey: "sites.previewTablet" },
	{ id: "mobile", labelKey: "sites.previewMobile" },
];

export function SitePreview({
	siteId,
	pagePath,
	previewKey,
	locale,
}: {
	siteId: string;
	pagePath: string;
	previewKey: number;
	locale: string;
}) {
	const [device, setDevice] = useState<PreviewDevice>("desktop");
	const t = (key: SiteStringKey) => siteText(locale, key);
	return (
		<div className="mt-6">
			<div className="flex flex-wrap items-center gap-2" role="group" aria-label={t("sites.preview")}>
				{DEVICES.map((candidate) => (
					<button
						key={candidate.id}
						type="button"
						aria-pressed={device === candidate.id}
						onClick={() => setDevice(candidate.id)}
						className={`rounded-full border px-3 py-1 text-sm ${
							device === candidate.id
								? "border-blue-600 bg-blue-600/10 font-medium text-fg"
								: "border-line text-fg-body hover:bg-surface-muted"
						}`}
					>
						{t(candidate.labelKey)}
					</button>
				))}
				<span className="text-xs text-fg-muted">{DEVICE_WIDTH[device]}</span>
			</div>
			<div className="mt-3 flex justify-center rounded-2xl bg-surface-muted p-3">
				<iframe
					key={previewKey}
					title={t("sites.preview")}
					src={`/api/sites/${siteId}/preview${pagePath ? `/${pagePath}` : ""}`}
					style={{ width: DEVICE_WIDTH[device], maxWidth: "100%" }}
					className="h-[36rem] rounded-xl border border-line bg-white transition-[width] duration-200 motion-reduce:transition-none"
				/>
			</div>
		</div>
	);
}
