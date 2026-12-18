"use client";

import { SettingsHeading } from "@/components/settings/settings-heading";
import { AiMemorySettings } from "@/components/settings/ai-memory-settings";
import { useLanguage } from "@/components/language-provider";

export default function AiMemorySettingsPage() {
	const { t } = useLanguage();
	return <div className="space-y-4 pb-4" data-ow-highlight="ai-memory">
		<SettingsHeading title={t("aiMemory.title")} description={t("aiMemory.description")} />
		<AiMemorySettings />
	</div>;
}
