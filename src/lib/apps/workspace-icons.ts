export const WORKSPACE_APP_ICONS = {
	overview: "/icons/apps/overview.svg",
	mail: "/icons/apps/mail.svg",
	drive: "/icons/apps/drive.svg",
	sharedDrives: "/icons/apps/shared-drives.svg",
	docs: "/icons/apps/docs.svg",
	sheets: "/icons/apps/sheets.svg",
	slides: "/icons/apps/slides.svg",
	keep: "/icons/apps/keep.svg",
	tasks: "/icons/apps/tasks.svg",
	automate: "/icons/apps/automate.svg",
	mind: "/icons/apps/mind.svg",
	sign: "/icons/apps/sign.svg",
	guard: "/icons/apps/guard.svg",
	vault: "/icons/apps/vault.svg",
	market: "/icons/apps/market.svg",
	tables: "/icons/apps/tables.svg",
	dashboards: "/icons/apps/dashboards.svg",
	crm: "/icons/apps/crm.svg",
	accounting: "/icons/apps/accounting.svg",
	warehouse: "/icons/apps/warehouse.svg",
	meet: "/icons/apps/meet.svg",
	chat: "/icons/apps/chat.svg",
	forms: "/icons/apps/forms.svg",
	sites: "/icons/apps/sites.svg",
	calendar: "/icons/apps/calendar.svg",
	contacts: "/icons/apps/contacts.svg",
	booking: "/icons/apps/booking.svg",
	calls: "/icons/apps/calls.svg",
	pdfcraft: "/icons/apps/pdfcraft.svg",
	figcraft: "/icons/apps/figcraft.svg",
	photocraft: "/icons/apps/photocraft.svg",
	vectorcraft: "/icons/apps/vectorcraft.svg",
	designcraft: "/icons/apps/designcraft.svg",
	admin: "/icons/apps/admin.svg",
} as const;

/**
 * File-type icons for the native `.open*` formats (document shape in the
 * module colour). The launcher keeps the app icons above; anywhere a *file*
 * of that type is shown (Drive, hubs, mentions, search) use these instead.
 * Mirrors OPEN_FORMATS in lib/workspace/files.ts.
 */
export const OPEN_FORMAT_ICONS = {
	docs: "/icons/formats/opendocs.svg",
	sheets: "/icons/formats/opensheets.svg",
	slides: "/icons/formats/openslides.svg",
	forms: "/icons/formats/openforms.svg",
	keep: "/icons/formats/openkeep.svg",
	tasks: "/icons/formats/opentasks.svg",
	chat: "/icons/formats/openchat.svg",
	automate: "/icons/formats/openautomate.svg",
	mind: "/icons/formats/openmind.svg",
} as const;

/** Format icon per workspace editor kind (doc/sheet/slide). */
export const WORKSPACE_KIND_FORMAT_ICON: Record<"doc" | "sheet" | "slide", string> = {
	doc: OPEN_FORMAT_ICONS.docs,
	sheet: OPEN_FORMAT_ICONS.sheets,
	slide: OPEN_FORMAT_ICONS.slides,
};

export const APP_ID_TO_WORKSPACE_ICON: Record<string, string> = {
	"app-overview": WORKSPACE_APP_ICONS.overview,
	"app-email": WORKSPACE_APP_ICONS.mail,
	"app-drive": WORKSPACE_APP_ICONS.drive,
	"app-shared-drives": WORKSPACE_APP_ICONS.sharedDrives,
	"app-docs": WORKSPACE_APP_ICONS.docs,
	"app-sheets": WORKSPACE_APP_ICONS.sheets,
	"app-slides": WORKSPACE_APP_ICONS.slides,
	"app-keep": WORKSPACE_APP_ICONS.keep,
	"app-tasks": WORKSPACE_APP_ICONS.tasks,
	"app-automate": WORKSPACE_APP_ICONS.automate,
	"app-mind": WORKSPACE_APP_ICONS.mind,
	"app-sign": WORKSPACE_APP_ICONS.sign,
	"app-guard": WORKSPACE_APP_ICONS.guard,
	"app-vault": WORKSPACE_APP_ICONS.vault,
	"app-market": WORKSPACE_APP_ICONS.market,
	"app-tables": WORKSPACE_APP_ICONS.tables,
	"app-dashboards": WORKSPACE_APP_ICONS.dashboards,
	"app-crm": WORKSPACE_APP_ICONS.crm,
	"app-accounting": WORKSPACE_APP_ICONS.accounting,
	"app-warehouse": WORKSPACE_APP_ICONS.warehouse,
	"app-meet": WORKSPACE_APP_ICONS.meet,
	"app-chat": WORKSPACE_APP_ICONS.chat,
	"app-forms": WORKSPACE_APP_ICONS.forms,
	"app-sites": WORKSPACE_APP_ICONS.sites,
	"app-editor": WORKSPACE_APP_ICONS.docs,
	"app-calendar": WORKSPACE_APP_ICONS.calendar,
	"app-contacts": WORKSPACE_APP_ICONS.contacts,
	"app-booking": WORKSPACE_APP_ICONS.booking,
	"app-pdfcraft": WORKSPACE_APP_ICONS.pdfcraft,
	"app-figcraft": WORKSPACE_APP_ICONS.figcraft,
	"app-photocraft": WORKSPACE_APP_ICONS.photocraft,
	"app-vectorcraft": WORKSPACE_APP_ICONS.vectorcraft,
	"app-designcraft": WORKSPACE_APP_ICONS.designcraft,
	"app-admin": WORKSPACE_APP_ICONS.admin,
};

/** Icon per workspace module id (Admin → Modules), so every module shows its own app icon there too. */
export const MODULE_ID_TO_WORKSPACE_ICON: Record<string, string> = {
	drive: WORKSPACE_APP_ICONS.drive,
	mail: WORKSPACE_APP_ICONS.mail,
	docs: WORKSPACE_APP_ICONS.docs,
	sheets: WORKSPACE_APP_ICONS.sheets,
	slides: WORKSPACE_APP_ICONS.slides,
	calendar: WORKSPACE_APP_ICONS.calendar,
	contacts: WORKSPACE_APP_ICONS.contacts,
	meet: WORKSPACE_APP_ICONS.meet,
	chat: WORKSPACE_APP_ICONS.chat,
	forms: WORKSPACE_APP_ICONS.forms,
	sites: WORKSPACE_APP_ICONS.sites,
	keep: WORKSPACE_APP_ICONS.keep,
	tasks: WORKSPACE_APP_ICONS.tasks,
	automate: WORKSPACE_APP_ICONS.automate,
	mind: WORKSPACE_APP_ICONS.mind,
	sign: WORKSPACE_APP_ICONS.sign,
	guard: WORKSPACE_APP_ICONS.guard,
	vault: WORKSPACE_APP_ICONS.vault,
	market: WORKSPACE_APP_ICONS.market,
	tables: WORKSPACE_APP_ICONS.tables,
	dashboards: WORKSPACE_APP_ICONS.dashboards,
	crm: WORKSPACE_APP_ICONS.crm,
	accounting: WORKSPACE_APP_ICONS.accounting,
	warehouse: WORKSPACE_APP_ICONS.warehouse,
	booking: WORKSPACE_APP_ICONS.booking,
	pdfcraft: WORKSPACE_APP_ICONS.pdfcraft,
	figcraft: WORKSPACE_APP_ICONS.figcraft,
	photocraft: WORKSPACE_APP_ICONS.photocraft,
	vectorcraft: WORKSPACE_APP_ICONS.vectorcraft,
	designcraft: WORKSPACE_APP_ICONS.designcraft,
};

export function resolveWorkspaceAppIcon(srcOrId: string): string {
	if (APP_ID_TO_WORKSPACE_ICON[srcOrId]) {
		return APP_ID_TO_WORKSPACE_ICON[srcOrId];
	}
	const match = /\/app-icons\/(app-[a-z-]+)\.[a-z0-9]+$/i.exec(srcOrId);
	if (match && APP_ID_TO_WORKSPACE_ICON[match[1]]) {
		return APP_ID_TO_WORKSPACE_ICON[match[1]];
	}
	return srcOrId;
}
