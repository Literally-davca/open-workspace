/**
 * Wave 1 UI strings (Forms quiz/upload/AI, location reminders, Admin
 * organization + AI usage). Locales are owned by another wave, so these live
 * here as a fallback dictionary: `w1(locale, key)` returns Czech for cs and
 * English otherwise. When the keys land in the catalogs, callers can swap to
 * t() without changing key names.
 */
export const WAVE1_STRINGS = {
	"forms.type.fileUpload": { en: "File upload", cs: "Nahrání souboru" },
	"forms.quiz.title": { en: "Quiz", cs: "Kvíz" },
	"forms.quiz.enable": { en: "Make this a quiz (grade answers)", cs: "Uděl z toho kvíz (známkovat odpovědi)" },
	"forms.quiz.release": { en: "Release results", cs: "Zveřejnění výsledků" },
	"forms.quiz.releaseImmediately": { en: "Immediately after submitting", cs: "Hned po odeslání" },
	"forms.quiz.releaseAfterReview": { en: "After I review and release them", cs: "Až po mé kontrole a zveřejnění" },
	"forms.quiz.releaseNever": { en: "Never (owner only)", cs: "Nikdy (jen vlastník)" },
	"forms.quiz.points": { en: "Points", cs: "Body" },
	"forms.quiz.correctAnswers": { en: "Correct answer(s), one per line", cs: "Správná odpověď / odpovědi, každá na řádku" },
	"forms.quiz.feedbackCorrect": { en: "Feedback when correct", cs: "Zpětná vazba při správné odpovědi" },
	"forms.quiz.feedbackIncorrect": { en: "Feedback when incorrect", cs: "Zpětná vazba při nesprávné odpovědi" },
	"forms.quiz.manualReview": { en: "Grade by hand", cs: "Známkovat ručně" },
	"forms.quiz.score": { en: "Score: {earned} / {max} ({percent} %)", cs: "Skóre: {earned} / {max} ({percent} %)" },
	"forms.quiz.pendingReview": { en: "Some answers still wait for manual grading.", cs: "Některé odpovědi ještě čekají na ruční oznámkování." },
	"forms.quiz.releaseResults": { en: "Release results", cs: "Zveřejnit výsledky" },
	"forms.quiz.released": { en: "Results released", cs: "Výsledky zveřejněny" },
	"forms.quiz.gradeResponse": { en: "Grade", cs: "Oznámkovat" },
	"forms.quiz.resultPending": { en: "Your result will be available after the owner releases it.", cs: "Výsledek bude k dispozici po zveřejnění vlastníkem." },
	"forms.quiz.yourResult": { en: "Your result", cs: "Váš výsledek" },
	"forms.upload.sharedDrive": { en: "Destination shared drive", cs: "Cílový sdílený disk" },
	"forms.upload.folderId": { en: "Folder id inside the drive (optional)", cs: "ID složky na disku (nepovinné)" },
	"forms.upload.maxFiles": { en: "Max files", cs: "Max. souborů" },
	"forms.upload.maxSizeMb": { en: "Max size (MB each)", cs: "Max. velikost (MB / soubor)" },
	"forms.upload.extensions": { en: "Allowed extensions (comma separated, empty = safe defaults)", cs: "Povolené přípony (oddělené čárkou, prázdné = bezpečný výchozí seznam)" },
	"forms.upload.chooseDrive": { en: "Choose a shared drive…", cs: "Vyberte sdílený disk…" },
	"forms.upload.addFiles": { en: "Add files", cs: "Přidat soubory" },
	"forms.upload.uploading": { en: "Uploading…", cs: "Nahrávám…" },
	"forms.upload.failed": { en: "Upload failed", cs: "Nahrání selhalo" },
	"forms.upload.hint": { en: "Up to {maxFiles} file(s), {maxSizeMb} MB each.", cs: "Nejvýše {maxFiles} soubor(ů), každý {maxSizeMb} MB." },
	"forms.ai.title": { en: "AI", cs: "AI" },
	"forms.ai.fromPdf": { en: "Generate questions from a PDF", cs: "Vygenerovat otázky z PDF" },
	"forms.ai.fromPdfHint": { en: "OCR chain: optional PaddleOCR/RapidOCR profile, then Tesseract, then the PDF text layer. With no OCR profile enabled, scanned PDFs are refused.", cs: "OCR řetěz: volitelný profil PaddleOCR/RapidOCR, pak Tesseract, pak textová vrstva PDF. Bez zapnutého OCR profilu se naskenovaná PDF odmítnou." },
	"forms.ai.generate": { en: "Generate", cs: "Vygenerovat" },
	"forms.ai.generating": { en: "Generating…", cs: "Generuji…" },
	"forms.ai.appended": { en: "{count} question(s) appended — review them before saving.", cs: "Přidáno {count} otázek — před uložením je zkontrolujte." },
	"forms.ai.summarize": { en: "Summarize responses with AI", cs: "Shrnout odpovědi pomocí AI" },
	"forms.ai.summarySources": { en: "Cited responses", cs: "Citované odpovědi" },
	"forms.ai.failed": { en: "AI request failed", cs: "AI požadavek selhal" },
	"location.title": { en: "Location reminders", cs: "Připomínky podle polohy" },
	"location.hint": { en: "Places and reminders are saved now; background tracking needs a future native app. On the web, check your location manually — nothing is tracked while the page is closed.", cs: "Místa a připomínky se ukládají už teď; sledování na pozadí bude potřebovat budoucí nativní aplikaci. Na webu polohu zkontrolujte ručně — při zavřené stránce se nic nesleduje." },
	"location.placeName": { en: "Place name (e.g. Home, Office)", cs: "Název místa (např. Doma, Kancelář)" },
	"location.radius": { en: "Radius (m)", cs: "Poloměr (m)" },
	"location.useCurrent": { en: "Use my current location", cs: "Použít moji aktuální polohu" },
	"location.addPlace": { en: "Add place", cs: "Přidat místo" },
	"location.attach": { en: "Remind me", cs: "Připomenout" },
	"location.arrive": { en: "when I arrive", cs: "při příchodu" },
	"location.leave": { en: "when I leave", cs: "při odchodu" },
	"location.target": { en: "Note / task", cs: "Poznámka / úkol" },
	"location.save": { en: "Save reminder", cs: "Uložit připomínku" },
	"location.checkNow": { en: "Check my location now", cs: "Zkontrolovat moji polohu teď" },
	"location.triggered": { en: "Triggered: {count}", cs: "Spuštěno: {count}" },
	"location.noneTriggered": { en: "No reminder triggered.", cs: "Žádná připomínka se nespustila." },
	"location.delete": { en: "Delete", cs: "Smazat" },
	"location.failed": { en: "Could not save. Try again.", cs: "Nepodařilo se uložit. Zkuste to znovu." },
	"admin.org.title": { en: "Organization", cs: "Organizace" },
	"admin.org.description": { en: "Organizational units, groups, inherited settings and temporary admin roles.", cs: "Organizační jednotky, skupiny, děděná nastavení a dočasné admin role." },
	"admin.org.units": { en: "Organizational units", cs: "Organizační jednotky" },
	"admin.org.groups": { en: "Groups", cs: "Skupiny" },
	"admin.org.unitName": { en: "Unit name", cs: "Název jednotky" },
	"admin.org.groupName": { en: "Group name", cs: "Název skupiny" },
	"admin.org.parent": { en: "Parent unit", cs: "Nadřazená jednotka" },
	"admin.org.noParent": { en: "No parent (root)", cs: "Bez nadřazené (kořen)" },
	"admin.org.create": { en: "Create", cs: "Vytvořit" },
	"admin.org.settingsJson": { en: "Settings JSON (modules, quotaBytes, aiEnabled, aiMonthlyTokenLimit, aiMonthlyCostLimitUsdMicros)", cs: "Nastavení JSON (modules, quotaBytes, aiEnabled, aiMonthlyTokenLimit, aiMonthlyCostLimitUsdMicros)" },
	"admin.org.assign": { en: "Assign user", cs: "Přiřadit uživatele" },
	"admin.org.userOu": { en: "User's unit (one per user)", cs: "Jednotka uživatele (jedna na uživatele)" },
	"admin.org.userGroups": { en: "User's groups", cs: "Skupiny uživatele" },
	"admin.org.effective": { en: "Effective settings", cs: "Efektivní nastavení" },
	"admin.org.save": { en: "Save", cs: "Uložit" },
	"admin.tempAdmin.title": { en: "Temporary admin roles", cs: "Dočasné admin role" },
	"admin.tempAdmin.hint": { en: "A grant elevates the account for at most 30 days, is audited, and is removed automatically at expiry.", cs: "Udělení povýší účet nejvýše na 30 dní, zaznamená se do auditu a po expiraci se automaticky odebere." },
	"admin.tempAdmin.scope": { en: "Scope", cs: "Rozsah" },
	"admin.tempAdmin.reason": { en: "Reason", cs: "Důvod" },
	"admin.tempAdmin.expires": { en: "Expires", cs: "Expiruje" },
	"admin.tempAdmin.grant": { en: "Grant", cs: "Udělit" },
	"admin.tempAdmin.revoke": { en: "Revoke", cs: "Odebrat" },
	"admin.tempAdmin.active": { en: "active", cs: "aktivní" },
	"admin.tempAdmin.ended": { en: "ended", cs: "ukončeno" },
	"admin.aiUsage.byUser": { en: "By user", cs: "Podle uživatele" },
	"admin.aiUsage.byModule": { en: "By module", cs: "Podle modulu" },
	"admin.aiUsage.byModel": { en: "By model", cs: "Podle modelu" },
	"admin.aiUsage.user": { en: "User", cs: "Uživatel" },
	"admin.aiUsage.module": { en: "Module", cs: "Modul" },
	"admin.aiUsage.exportCsv": { en: "Export CSV", cs: "Export CSV" },
	"admin.aiUsage.limits": { en: "Monthly AI limits per user", cs: "Měsíční AI limity na uživatele" },
	"admin.aiUsage.tokenLimit": { en: "Token limit / month", cs: "Limit tokenů / měsíc" },
	"admin.aiUsage.costLimit": { en: "Cost limit USD / month", cs: "Limit ceny USD / měsíc" },
	"admin.aiUsage.unknownUser": { en: "(not recorded)", cs: "(nezaznamenáno)" },
	"admin.aiUsage.detailNote": { en: "Per-user rows come from detailed recording (Forms AI so far); older totals have no user. Prompt content is never stored.", cs: "Řádky podle uživatele pocházejí z detailního záznamu (zatím Forms AI); starší součty uživatele nemají. Obsah promptů se nikdy neukládá." },
} as const;

export type Wave1Key = keyof typeof WAVE1_STRINGS;

export function w1(locale: string, key: Wave1Key, vars?: Record<string, string | number>): string {
	const entry = WAVE1_STRINGS[key];
	let text: string = locale === "cs" ? entry.cs : entry.en;
	if (vars) {
		for (const [name, value] of Object.entries(vars)) {
			text = text.replaceAll(`{${name}}`, String(value));
		}
	}
	return text;
}
