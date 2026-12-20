"use client";

import { useLanguage } from "@/components/language-provider";
import { tx } from "@/components/mail-i18n-fallback";

export type Wave1ComposeOptions = {
	/** Mail merge CSV text; empty = normal send. */
	mergeCsv: string;
	/** Confidential expiry in days; null = off. */
	confidentialDays: number | null;
};

export const emptyWave1Options: Wave1ComposeOptions = { mergeCsv: "", confidentialDays: null };

/** Mail merge + confidential mode controls, shown above the composer toolbar. */
export function Wave1ComposePanel({
	value,
	onChange,
	disabled,
}: {
	value: Wave1ComposeOptions;
	onChange: (next: Wave1ComposeOptions) => void;
	disabled?: boolean;
}) {
	const { t } = useLanguage();
	const mergeOn = value.mergeCsv.trim().length > 0;
	return (
		<div className="space-y-3 border-t border-neutral-100 px-4 py-3 text-sm">
			<div className="flex flex-wrap items-center gap-4">
				<label className="flex items-center gap-2">
					<input
						type="checkbox"
						checked={value.confidentialDays !== null}
						disabled={disabled}
						onChange={(event) => onChange({ ...value, confidentialDays: event.target.checked ? 7 : null })}
					/>
					{tx(t, "mail.confidential.toggle", "Confidential mode")}
				</label>
				{value.confidentialDays !== null && (
					<label className="flex items-center gap-2">
						{tx(t, "mail.confidential.expiresIn", "Expires in")}
						<select
							value={value.confidentialDays}
							disabled={disabled}
							onChange={(event) => onChange({ ...value, confidentialDays: Number(event.target.value) })}
							className="h-8 rounded-lg border border-neutral-300 px-1"
						>
							{[1, 7, 30, 90].map((days) => (
								<option key={days} value={days}>
									{tx(t, "mail.confidential.days", "{count} days", { count: days })}
								</option>
							))}
						</select>
					</label>
				)}
			</div>
			{value.confidentialDays !== null && (
				<p className="text-xs text-neutral-500">
					{tx(t, "mail.confidential.hint", "Recipients get a secure link instead of the message body. You will see an access code to share with them separately; you can revoke access later.")}
				</p>
			)}
			<div>
				<label className="mb-1 block font-medium" htmlFor="wave1-merge-csv">
					{tx(t, "mail.merge.title", "Mail merge (CSV)")}
				</label>
				<textarea
					id="wave1-merge-csv"
					value={value.mergeCsv}
					disabled={disabled}
					onChange={(event) => onChange({ ...value, mergeCsv: event.target.value })}
					rows={mergeOn ? 5 : 2}
					placeholder={"email,name\nalice@example.com,Alice"}
					className="w-full rounded-lg border border-neutral-300 px-3 py-2 font-mono text-xs"
				/>
				<p className="mt-1 text-xs text-neutral-500">
					{tx(t, "mail.merge.hint", "One personalised message per row. Use {{name}} placeholders in the subject and body; the email column is required. Leave empty for a normal send.")}
				</p>
			</div>
		</div>
	);
}
