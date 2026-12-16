"use client";

import { DateTimeField } from "@mailflare/plugin-sdk/host/design-system";
import { useMemo, useState } from "react";
import { formatSnoozeDateTime, getSnoozePresets, snoozeMessage } from "../messages/message-list-row-actions-utils";
import { suggestSnoozeFromContent } from "../messages/snooze-suggestion-utils";
import { useLanguage } from "@mailflare/plugin-sdk/host/components/language-provider";
import { Button } from "@mailflare/plugin-sdk/host/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@mailflare/plugin-sdk/host/components/ui/dialog";
import type { MessageSnoozeDialogProps } from "@mailflare/plugin-sdk/host/components/message-actions/types";
import { formatUserDate, getUserTimeZone } from "@mailflare/plugin-sdk/host/lib/time/utils";

export function MessageSnoozeDialog({ messageId, open, onOpenChange, subject, bodyText }: MessageSnoozeDialogProps) {
	const { t } = useLanguage();
	const [snoozedUntil, setSnoozedUntil] = useState(() => getSnoozePresets()[0].value);
	const [snoozing, setSnoozing] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const snoozePresets = getSnoozePresets();
	// A date the message itself mentions ("do pátku", "next Friday"), offered
	// next to the fixed presets; it never pre-selects itself.
	const suggestion = useMemo(
		() => (open ? suggestSnoozeFromContent(subject, bodyText, new Date(), getUserTimeZone()) : null),
		[open, subject, bodyText],
	);
	const suggestionValue = suggestion ? formatSnoozeDateTime(suggestion.until) : null;

	async function handleSnooze() {
		setSnoozing(true);
		setError(null);
		try {
			await snoozeMessage(messageId, snoozedUntil);
			onOpenChange(false);
		} catch (nextError) {
			setError(nextError instanceof Error ? nextError.message : t("snooze.failed"));
		} finally {
			setSnoozing(false);
		}
	}

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>{t("snooze.title")}</DialogTitle>
					<DialogDescription>{t("snooze.description")}</DialogDescription>
				</DialogHeader>
				<div className="space-y-4">
					{suggestion && suggestionValue && (
						<Button
							type="button"
							variant="outline"
							size="sm"
							aria-pressed={snoozedUntil === suggestionValue}
							onClick={() => setSnoozedUntil(suggestionValue)}
							className="w-full justify-start border-blue-200 bg-blue-50/60 text-blue-700 hover:bg-blue-50"
						>
							{t("snooze.suggested", {
								when: formatUserDate(suggestion.until, { weekday: "short", day: "numeric", month: "numeric", hour: "numeric", minute: "2-digit" }),
								matched: suggestion.matched,
							})}
						</Button>
					)}
					<div className="grid gap-2 sm:grid-cols-3">
						{snoozePresets.map((preset) => (
							<Button key={preset.labelKey} type="button" variant="outline" size="sm" aria-pressed={snoozedUntil === preset.value} onClick={() => setSnoozedUntil(preset.value)}>
								{t(preset.labelKey)}
							</Button>
						))}
					</div>
					<div className="space-y-2">
						<label htmlFor={`header-snooze-until-${messageId}`} className="text-sm font-medium text-neutral-700">{t("snooze.selectDateTime", { timeZone: getUserTimeZone() })}</label>
						<DateTimeField id={`header-snooze-until-${messageId}`} value={snoozedUntil} onChange={(event) => setSnoozedUntil(event.target.value)} />
					</div>
					{error && <p role="alert" className="text-sm text-red-600">{error}</p>}
					<Button type="button" onClick={() => void handleSnooze()} disabled={snoozing}>
						{snoozing ? t("common.snoozing") : t("common.snooze")}
					</Button>
				</div>
			</DialogContent>
		</Dialog>
	);
}
