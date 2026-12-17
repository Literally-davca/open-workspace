"use client";

import { SettingsHeading } from "@/components/settings/settings-heading";
import { RagSettings } from "@/components/settings/rag-settings";
import { useLanguage } from "@/components/language-provider";

export default function DocumentsSettingsPage() {
	const { t } = useLanguage();
	return <div className="space-y-4 pb-4">
		<SettingsHeading title={t("rag.title")} description={t("rag.description")} info={t("rag.descriptionInfo")} />
		<RagSettings />
	</div>;
}
