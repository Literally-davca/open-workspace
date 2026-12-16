"use client";

import { ChoicePicker, Preview, SettingRow } from "@/design-system";
import { HelpLink } from "@/components/help/help-link";
import { useLanguage } from "@/components/language-provider";
import { Switch } from "@/components/ui/switch";
import { useReadingPaneMode, type ReadingPaneMode } from "@/components/messages/use-two-column-reading";
import { useAutoAdvanceEnabled } from "@/components/messages/use-auto-advance";
import { useMessageListDensity, type MessageListDensity } from "@/components/messages/use-message-list-density";

/** Tiny message-list drawing whose row spacing shows the density it stands for. */
function DensityPreview({ density }: { density: MessageListDensity }) {
	const rows = density === "comfortable" ? 3 : density === "compact" ? 6 : 4;
	const gap = density === "comfortable" ? "gap-2.5" : density === "compact" ? "gap-1" : "gap-1.5";
	return (
		<span aria-hidden="true" className={`flex h-full w-full flex-col justify-center bg-surface-muted px-3 py-2 ${gap}`}>
			{Array.from({ length: rows }, (_, index) => (
				<span key={index} className="flex items-center gap-1.5">
					<span className="h-1.5 w-1.5 shrink-0 rounded-full bg-surface-strong" />
					<span className={`h-1 rounded-full bg-surface-strong ${index % 2 === 0 ? "w-3/4" : "w-1/2"}`} />
				</span>
			))}
		</span>
	);
}

/** Tiny drawing of a list with the reading pane below it. */
function BottomPanePreview() {
	return (
		<span aria-hidden="true" className="flex h-full w-full flex-col justify-center gap-1 bg-surface-muted px-3 py-2">
			<span className="h-1 w-3/4 rounded-full bg-surface-strong" />
			<span className="h-1 w-1/2 rounded-full bg-surface-strong" />
			<span className="mt-1 h-px bg-surface-strong" />
			<span className="h-1 w-2/3 rounded-full bg-surface-strong" />
			<span className="h-1 w-full rounded-full bg-surface-strong" />
		</span>
	);
}

export function InboxReadingLayoutSettings() {
	const { t } = useLanguage();
	const [readingPaneMode, setReadingPaneMode] = useReadingPaneMode();
	const [autoAdvance, setAutoAdvance] = useAutoAdvanceEnabled();
	const [density, setDensity] = useMessageListDensity();

	return (
		<div>
			<SettingRow label={t("settings.reading.title")} description={t("settings.reading.description")} wide>
				<ChoicePicker<ReadingPaneMode>
					label={t("settings.reading.title")}
					value={readingPaneMode}
					onChange={setReadingPaneMode}
					options={[
						{ value: "right", label: t("settings.reading.columns"), preview: <Preview layout="columns" /> },
						{ value: "bottom", label: t("settings.reading.bottom"), preview: <BottomPanePreview /> },
						{ value: "off", label: t("settings.reading.off"), preview: <Preview layout="rows" /> },
					]}
				/>
			</SettingRow>
			<SettingRow label={t("settings.density.title")} description={t("settings.density.description")} wide>
				<ChoicePicker
					label={t("settings.density.title")}
					value={density}
					onChange={setDensity}
					options={[
						{ value: "comfortable", label: t("settings.density.comfortable"), preview: <DensityPreview density="comfortable" /> },
						{ value: "default", label: t("settings.density.default"), preview: <DensityPreview density="default" /> },
						{ value: "compact", label: t("settings.density.compact"), preview: <DensityPreview density="compact" /> },
					]}
				/>
			</SettingRow>
			<SettingRow label={t("settings.reading.autoAdvanceTitle")} description={t("settings.reading.autoAdvanceDescription")}>
				<Switch checked={autoAdvance} onCheckedChange={setAutoAdvance} aria-label={t("settings.reading.autoAdvanceTitle")} />
			</SettingRow>
			<p className="pt-2"><HelpLink slug="mail-categories-and-reading-pane" /></p>
		</div>
	);
}
