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
	meet: "/icons/apps/meet.svg",
	chat: "/icons/apps/chat.svg",
	forms: "/icons/apps/forms.svg",
	calendar: "/icons/apps/calendar.svg",
	contacts: "/icons/apps/contacts.svg",
	booking: "/icons/apps/booking.svg",
} as const;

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
	"app-meet": WORKSPACE_APP_ICONS.meet,
	"app-chat": WORKSPACE_APP_ICONS.chat,
	"app-forms": WORKSPACE_APP_ICONS.forms,
	"app-editor": WORKSPACE_APP_ICONS.docs,
	"app-calendar": WORKSPACE_APP_ICONS.calendar,
	"app-contacts": WORKSPACE_APP_ICONS.contacts,
	"app-booking": WORKSPACE_APP_ICONS.booking,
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
