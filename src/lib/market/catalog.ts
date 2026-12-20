/*
 * The official OpenMarket catalog, in code (private add-ons live in
 * ep_market_addons). Status is truthful about today:
 *
 * - "available" = the capability already ships in Open Workspace as a
 *   built-in module/page, so installing records the add-on, links to the
 *   built-in surface and can issue a scoped token for an external tool.
 *   The note says exactly which part is built in.
 * - "coming-soon" = proposed only. It cannot be installed and no token
 *   can be issued for it; the declared scopes are a preview of what it
 *   would ask for. Nothing here is sold as working when it is not.
 *
 * No catalog entry carries executable code, and none ever will: an add-on
 * is a manifest + link/sandboxed iframe + scoped token (see core.ts).
 */

import type { MarketScope } from "./core";

export type MarketCatalogStatus = "available" | "coming-soon";

export type MarketCatalogEntry = {
	id: string;
	name: { en: string; cs: string };
	description: { en: string; cs: string };
	/** What is true today (built-in part / what is missing), EN + CS. */
	note: { en: string; cs: string };
	category: string;
	status: MarketCatalogStatus;
	version: string;
	vendor: string;
	/** Internal path of the built-in surface; null for coming-soon entries. */
	launchPath: string | null;
	scopes: MarketScope[];
};

export const MARKET_CATALOG: readonly MarketCatalogEntry[] = [
	{
		id: "import-google",
		name: { en: "Import from Google / IMAP", cs: "Import z Googlu / IMAP" },
		description: {
			en: "Bring mail, Drive files, calendar, contacts, Keep notes and tasks in from a Google Takeout export or an IMAP account.",
			cs: "Přeneste poštu, soubory z Drive, kalendář, kontakty, poznámky Keep a úkoly z exportu Google Takeout nebo účtu IMAP.",
		},
		note: {
			en: "Built in today: Google Takeout and IMAP import in Settings → Import. Direct Nextcloud / Microsoft 365 migration is a separate, not-yet-available entry below.",
			cs: "Dnes vestavěné: import Google Takeout a IMAP v Nastavení → Import. Přímá migrace z Nextcloudu / Microsoft 365 je samostatná, zatím nedostupná položka níže.",
		},
		category: "migration",
		status: "available",
		version: "1.0.0",
		vendor: "Open Workspace",
		launchPath: "/settings/import",
		scopes: ["drive:write", "workspace:write", "calendar:write"],
	},
	{
		id: "booking-meet",
		name: { en: "Booking & video meetings", cs: "Rezervace a videohovory" },
		description: {
			en: "Public appointment booking pages linked to your calendar, with video meetings for the booked slots.",
			cs: "Veřejné rezervační stránky napojené na kalendář, s videohovory pro rezervované termíny.",
		},
		note: {
			en: "Built in today as the OpenBooking and OpenMeet modules (an admin enables them in Admin → Modules). External providers such as Zoom/Teams are not integrated.",
			cs: "Dnes vestavěné jako moduly OpenBooking a OpenMeet (admin je zapne v Admin → Moduly). Externí poskytovatelé jako Zoom/Teams integrovaní nejsou.",
		},
		category: "meetings",
		status: "available",
		version: "1.0.0",
		vendor: "Open Workspace",
		launchPath: "/booking",
		scopes: ["calendar:read", "calendar:write"],
	},
	{
		id: "ai-providers",
		name: { en: "AI providers", cs: "Poskytovatelé AI" },
		description: {
			en: "Connect the assistant and AI features to your own AI provider account and model choices.",
			cs: "Napojte asistenta a AI funkce na vlastní účet poskytovatele AI a výběr modelů.",
		},
		note: {
			en: "Built in today: provider/model configuration and usage limits in Admin → AI assistant. The provider key stays on the server; add-ons never receive it.",
			cs: "Dnes vestavěné: nastavení poskytovatele/modelů a limitů v Admin → AI asistent. Klíč poskytovatele zůstává na serveru; add-ony ho nikdy nedostanou.",
		},
		category: "ai",
		status: "available",
		version: "1.0.0",
		vendor: "Open Workspace",
		launchPath: "/agent",
		scopes: ["drive:read", "workspace:read", "mail:read"],
	},
	{
		id: "ocr-translate",
		name: { en: "OCR & translation", cs: "OCR a překlad" },
		description: {
			en: "Recognise text in scanned PDFs and translate documents and mail with the assistant.",
			cs: "Rozpoznávejte text ve skenovaných PDF a překládejte dokumenty a poštu pomocí asistenta.",
		},
		note: {
			en: "Built in today: OCR runs in the browser inside the PDF tools (nothing is uploaded to a third party) and translation is an assistant tool. A server-side OCR engine for bulk/DLP scanning is not part of this entry.",
			cs: "Dnes vestavěné: OCR běží v prohlížeči v PDF nástrojích (nic se neposílá třetí straně) a překlad je nástroj asistenta. Serverové OCR pro hromadné/DLP skenování součástí této položky není.",
		},
		category: "ai",
		status: "available",
		version: "1.0.0",
		vendor: "Open Workspace",
		launchPath: "/craft/pdfcraft",
		scopes: ["drive:read", "drive:write"],
	},
	{
		id: "media-convert",
		name: { en: "File conversion", cs: "Převody souborů" },
		description: {
			en: "Convert documents, spreadsheets and presentations between office formats and PDF from Drive.",
			cs: "Převádějte dokumenty, tabulky a prezentace mezi kancelářskými formáty a PDF přímo z Drive.",
		},
		note: {
			en: "Built in today for document/spreadsheet/presentation formats in Drive. Audio/video media conversion is not included yet.",
			cs: "Dnes vestavěné pro formáty dokumentů, tabulek a prezentací v Drive. Převody zvuku/videa zatím součástí nejsou.",
		},
		category: "files",
		status: "available",
		version: "1.0.0",
		vendor: "Open Workspace",
		launchPath: "/drive",
		scopes: ["drive:read", "drive:write"],
	},
	{
		id: "github-gitlab",
		name: { en: "GitHub / GitLab", cs: "GitHub / GitLab" },
		description: {
			en: "Link repositories, issues and merge/pull requests to tasks and documents; sync release notes into Drive.",
			cs: "Propojte repozitáře, issues a merge/pull requesty s úkoly a dokumenty; synchronizujte poznámky k vydáním do Drive.",
		},
		note: {
			en: "Not available yet — no GitHub/GitLab integration ships today. Until it does, a private add-on manifest can already be registered by an admin.",
			cs: "Zatím nedostupné — integrace GitHub/GitLab dnes neexistuje. Do té doby může admin zaregistrovat soukromý add-on manifestem.",
		},
		category: "developer",
		status: "coming-soon",
		version: "0.1.0",
		vendor: "Open Workspace",
		launchPath: null,
		scopes: ["drive:read", "drive:write", "workspace:read", "workspace:write"],
	},
	{
		id: "import-nextcloud-m365",
		name: { en: "Import from Nextcloud / Microsoft 365", cs: "Import z Nextcloudu / Microsoft 365" },
		description: {
			en: "Direct migration of files, mail, calendar and contacts from Nextcloud or Microsoft 365.",
			cs: "Přímá migrace souborů, pošty, kalendáře a kontaktů z Nextcloudu nebo Microsoft 365.",
		},
		note: {
			en: "Not available yet. Today only Google Takeout / IMAP import is built in (see the entry above).",
			cs: "Zatím nedostupné. Dnes je vestavěný jen import Google Takeout / IMAP (viz položka výše).",
		},
		category: "migration",
		status: "coming-soon",
		version: "0.1.0",
		vendor: "Open Workspace",
		launchPath: null,
		scopes: ["drive:write", "workspace:write", "calendar:write", "mail:draft"],
	},
	{
		id: "backups-s3-webdav",
		name: { en: "Backups to S3 / WebDAV", cs: "Zálohy na S3 / WebDAV" },
		description: {
			en: "Scheduled off-site backups of the whole instance to an S3-compatible bucket or a WebDAV server.",
			cs: "Plánované zálohy celé instance mimo server na S3-kompatibilní úložiště nebo WebDAV server.",
		},
		note: {
			en: "Not available yet as an add-on destination. Built-in instance backups exist in Admin → Backups; S3/WebDAV targets are planned.",
			cs: "Jako cíl záloh zatím nedostupné. Vestavěné zálohy instance jsou v Admin → Zálohy; cíle S3/WebDAV jsou v plánu.",
		},
		category: "admin",
		status: "coming-soon",
		version: "0.1.0",
		vendor: "Open Workspace",
		launchPath: null,
		scopes: ["drive:read", "workspace:read", "calendar:read", "mail:read"],
	},
	{
		id: "crm-helpdesk",
		name: { en: "CRM / helpdesk", cs: "CRM / helpdesk" },
		description: {
			en: "Customer records and support tickets linked to mail threads, contacts and tasks.",
			cs: "Zákaznické záznamy a tickety podpory propojené s vlákny pošty, kontakty a úkoly.",
		},
		note: {
			en: "Not available yet. Shared mailboxes with thread assignment exist in OpenMail; a CRM/helpdesk add-on does not.",
			cs: "Zatím nedostupné. Sdílené schránky s přiřazováním vláken v OpenMail existují; CRM/helpdesk add-on nikoli.",
		},
		category: "business",
		status: "coming-soon",
		version: "0.1.0",
		vendor: "Open Workspace",
		launchPath: null,
		scopes: ["mail:read", "mail:draft", "mail:organize", "workspace:read", "workspace:write"],
	},
	{
		id: "accounting",
		name: { en: "Accounting", cs: "Účetnictví" },
		description: {
			en: "Invoices, expenses and exports for your accountant, stored as documents in Drive.",
			cs: "Faktury, výdaje a exporty pro účetní, uložené jako dokumenty v Drive.",
		},
		note: {
			en: "Not available yet — no accounting module or integration ships today.",
			cs: "Zatím nedostupné — žádný účetní modul ani integrace dnes neexistuje.",
		},
		category: "business",
		status: "coming-soon",
		version: "0.1.0",
		vendor: "Open Workspace",
		launchPath: null,
		scopes: ["drive:read", "drive:write", "workspace:read", "workspace:write", "mail:read"],
	},
	{
		id: "rss-reader",
		name: { en: "RSS reader", cs: "RSS čtečka" },
		description: {
			en: "Follow feeds in a shared reader and save articles to Drive or Keep.",
			cs: "Sledujte kanály ve sdílené čtečce a ukládejte články do Drive nebo Keep.",
		},
		note: {
			en: "Not available yet — there is no RSS reader in Open Workspace today.",
			cs: "Zatím nedostupné — RSS čtečka v Open Workspace dnes není.",
		},
		category: "productivity",
		status: "coming-soon",
		version: "0.1.0",
		vendor: "Open Workspace",
		launchPath: null,
		scopes: ["drive:write", "workspace:write"],
	},
	{
		id: "qualified-signatures",
		name: { en: "Qualified signatures (eIDAS)", cs: "Kvalifikované podpisy (eIDAS)" },
		description: {
			en: "Advanced/qualified electronic signatures with a trust-service provider certificate.",
			cs: "Zaručené/kvalifikované elektronické podpisy s certifikátem poskytovatele důvěryhodných služeb.",
		},
		note: {
			en: "Not available yet. OpenSign provides simple electronic signatures only; it is not a qualified signature under eIDAS.",
			cs: "Zatím nedostupné. OpenSign poskytuje jen prosté elektronické podpisy; nejde o kvalifikovaný podpis dle eIDAS.",
		},
		category: "documents",
		status: "coming-soon",
		version: "0.1.0",
		vendor: "Open Workspace",
		launchPath: null,
		scopes: ["drive:read", "drive:write", "mail:request-send"],
	},
	{
		id: "dashboards",
		name: { en: "Dashboards & reports", cs: "Dashboardy a reporty" },
		description: {
			en: "Instance dashboards over mail, Drive, tasks and AI usage, with scheduled report exports.",
			cs: "Dashboardy instance nad poštou, Drive, úkoly a využitím AI, s plánovanými exporty reportů.",
		},
		note: {
			en: "Not available yet as an add-on. Admin pages show AI usage and system state today; configurable dashboards do not exist.",
			cs: "Jako add-on zatím nedostupné. Admin stránky dnes ukazují využití AI a stav systému; konfigurovatelné dashboardy neexistují.",
		},
		category: "admin",
		status: "coming-soon",
		version: "0.1.0",
		vendor: "Open Workspace",
		launchPath: null,
		scopes: ["drive:read", "workspace:read", "calendar:read", "mail:read"],
	},
];

export function catalogEntry(id: string): MarketCatalogEntry | null {
	return MARKET_CATALOG.find((entry) => entry.id === id) ?? null;
}
