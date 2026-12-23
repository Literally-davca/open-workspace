/**
 * Integrated help center content (Google-style): structured article data in
 * Czech and English. UI chrome strings live in the i18n catalogs under
 * `help.*`; article bodies live here so they can be reviewed as content, not
 * as translation keys. Facts mirror `docs/` in this repository
 * (scanning.md, backups.md, desktop-release.md, takeout-import.md,
 * troubleshooting.md, deploy-docker.md, caldav-carddav.md).
 */

export type HelpLocale = "cs" | "en";

/** Deep link into the app itself (settings, admin pages, modules). Hrefs are app routes, never external URLs. */
export interface HelpAppLink {
	href: string;
	label: string;
}

export type HelpBlock =
	| { kind: "heading"; text: string }
	| { kind: "paragraph"; text: string }
	| { kind: "steps"; items: string[] }
	| { kind: "list"; items: string[] }
	| { kind: "code"; text: string }
	| { kind: "note"; text: string }
	| { kind: "warning"; text: string }
	| { kind: "links"; items: HelpAppLink[] };

const h = (text: string): HelpBlock => ({ kind: "heading", text });
const p = (text: string): HelpBlock => ({ kind: "paragraph", text });
const steps = (...items: string[]): HelpBlock => ({ kind: "steps", items });
const list = (...items: string[]): HelpBlock => ({ kind: "list", items });
const code = (text: string): HelpBlock => ({ kind: "code", text });
const note = (text: string): HelpBlock => ({ kind: "note", text });
const warn = (text: string): HelpBlock => ({ kind: "warning", text });
/** Deep links to the app pages an article talks about: `links(["/plugins", "Moduly (administrátor)"], …)`. */
const links = (...items: [href: string, label: string][]): HelpBlock => ({
	kind: "links",
	items: items.map(([href, label]) => ({ href, label })),
});

export type HelpCategoryId =
	| "getting-started"
	| "mail"
	| "drive"
	| "editors"
	| "calendar-contacts"
	| "chat-meet"
	| "more-apps"
	| "desktop"
	| "admin"
	| "troubleshooting";

export interface HelpCategory {
	id: HelpCategoryId;
	label: Record<HelpLocale, string>;
	description: Record<HelpLocale, string>;
}

export const HELP_CATEGORIES: HelpCategory[] = [
	{
		id: "getting-started",
		label: { cs: "Začínáme", en: "Getting started" },
		description: {
			cs: "První kroky, zapínání modulů a přesun dat z Googlu.",
			en: "First steps, enabling modules and moving your data from Google.",
		},
	},
	{
		id: "mail",
		label: { cs: "Mail", en: "Mail" },
		description: {
			cs: "Kategorie doručené pošty, čtení zpráv a organizace schránky.",
			en: "Inbox categories, reading messages and organizing your mailbox.",
		},
	},
	{
		id: "drive",
		label: { cs: "Drive", en: "Drive" },
		description: {
			cs: "Sdílení, veřejné odkazy, kvóty a šifrování souborů.",
			en: "Sharing, public links, quotas and file encryption.",
		},
	},
	{
		id: "editors",
		label: { cs: "Editory", en: "Editors" },
		description: {
			cs: "Dokumenty, tabulky a prezentace včetně Collabora Online.",
			en: "Documents, spreadsheets and presentations, including Collabora Online.",
		},
	},
	{
		id: "calendar-contacts",
		label: { cs: "Kalendář a kontakty", en: "Calendar & contacts" },
		description: {
			cs: "Synchronizace s telefonem a počítačem přes CalDAV a CardDAV.",
			en: "Sync with your phone and computer over CalDAV and CardDAV.",
		},
	},
	{
		id: "chat-meet",
		label: { cs: "Chat a Meet", en: "Chat & Meet" },
		description: {
			cs: "Zprávy, hovory a videokonference.",
			en: "Messages, calls and video meetings.",
		},
	},
	{
		id: "more-apps",
		label: { cs: "Další aplikace", en: "More apps" },
		description: {
			cs: "OpenSites, OpenMind, OpenMarket a OpenAutomate.",
			en: "OpenSites, OpenMind, OpenMarket and OpenAutomate.",
		},
	},
	{
		id: "desktop",
		label: { cs: "Desktop", en: "Desktop" },
		description: {
			cs: "Desktopová aplikace, síťový disk a synchronizace souborů.",
			en: "The desktop app, network drive and file sync.",
		},
	},
	{
		id: "admin",
		label: { cs: "Administrace", en: "Administration" },
		description: {
			cs: "Zálohy, antivirové skenování a AI asistent pro správce.",
			en: "Backups, antivirus scanning and the AI assistant for admins.",
		},
	},
	{
		id: "troubleshooting",
		label: { cs: "Řešení problémů", en: "Troubleshooting" },
		description: {
			cs: "Nejčastější chyby a jak je vyřešit.",
			en: "The most common errors and how to fix them.",
		},
	},
];

export type HelpAudience = "user" | "admin";

export interface HelpArticle {
	slug: string;
	category: HelpCategoryId;
	/** Who the article is for; shown as a tag and filterable in the help center. */
	audience: HelpAudience;
	/**
	 * Workspace module the article belongs to (app id suffix, e.g. "tables"
	 * for app-tables), when it is about one module. The help center badges /
	 * filters articles whose module is not enabled for the reader.
	 */
	moduleId?: string;
	title: Record<HelpLocale, string>;
	summary: Record<HelpLocale, string>;
	/** Extra search terms per locale (error codes, env vars, synonyms). */
	keywords: Record<HelpLocale, string[]>;
	body: Record<HelpLocale, HelpBlock[]>;
	related?: string[];
}

export const HELP_ARTICLES: HelpArticle[] = [
	{
		slug: "getting-started-first-steps",
		audience: "user",
		category: "getting-started",
		title: { cs: "První kroky v Open Workspace", en: "Getting started with Open Workspace" },
		summary: {
			cs: "Co po prvním přihlášení zapnout a kde najít jednotlivé aplikace.",
			en: "What to enable after your first sign-in and where to find each app.",
		},
		keywords: {
			cs: ["začínáme", "první přihlášení", "moduly", "aplikace", "nastavení"],
			en: ["getting started", "first sign in", "modules", "apps", "setup"],
		},
		body: {
			cs: [
				p("Open Workspace je sada aplikací (Mail, Drive, Dokumenty, Tabulky, Prezentace, Kalendář, Kontakty, Chat, Meet a další), kterou si provozujete na vlastním serveru. Po instalaci je ve výchozím stavu zapnutý jen Drive; ostatní moduly zapíná administrátor, aby server zbytečně nespotřebovával prostředky."),
				h("Zapnutí modulů (administrátor)"),
				steps(
					"Otevřete Administrace → Moduly a šifrování Drive (Plugins).",
					"U každého modulu, který chcete používat, přepněte přepínač na zapnuto. Změna platí okamžitě, restart není potřeba.",
					"Zapnuté aplikace se uživatelům objeví v nabídce aplikací (mřížka vpravo nahoře).",
				),
				h("Kde co najdete"),
				list(
					"Osobní nastavení (vzhled, schránka, zabezpečení, import, desktopová aplikace) najdete v Nastavení.",
					"Správa serveru (uživatelé, domény, zálohy, skenování, AI asistent) je v Administraci a vidí ji jen administrátoři.",
					"Tuto nápovědu otevřete kdykoli na adrese /help; u složitějších nastavení na ni vedou odkazy „Další informace“.",
				),
				note("Když některá aplikace chybí v nabídce, téměř vždy je její modul vypnutý. Požádejte administrátora o zapnutí v Administrace → Moduly."),
				links(["/overview", "Přehled aplikací"], ["/settings", "Nastavení"], ["/plugins", "Moduly a šifrování Drive (administrátor)"]),
			],
			en: [
				p("Open Workspace is a suite of apps (Mail, Drive, Docs, Sheets, Slides, Calendar, Contacts, Chat, Meet and more) that you run on your own server. After installation only Drive is enabled by default; an administrator enables the other modules so the server does not waste resources."),
				h("Enabling modules (administrator)"),
				steps(
					"Open Admin → Workspace Modules & Drive Encryption (Plugins).",
					"Switch on every module you want to use. The change applies immediately, no restart needed.",
					"Enabled apps appear in the app launcher (the grid at the top right).",
				),
				h("Where to find things"),
				list(
					"Personal settings (appearance, inbox, security, import, desktop app) live in Settings.",
					"Server management (users, domains, backups, scanning, AI assistant) is in Admin and only visible to administrators.",
					"This help center is always available at /help; complex settings link to it with “Learn more”.",
				),
				note("If an app is missing from the launcher, its module is almost always switched off. Ask your administrator to enable it in Admin → Modules."),
				links(["/overview", "App overview"], ["/settings", "Settings"], ["/plugins", "Modules & Drive encryption (administrator)"]),
			],
		},
		related: ["import-google-takeout", "desktop-install-and-update"],
	},
	{
		slug: "import-google-takeout",
		audience: "user",
		category: "getting-started",
		title: { cs: "Import dat z Google Takeoutu", en: "Importing your data from Google Takeout" },
		summary: {
			cs: "Přesun Gmailu, Drive, Kalendáře, Kontaktů, Keep a Tasks z Googlu do Open Workspace.",
			en: "Move Gmail, Drive, Calendar, Contacts, Keep and Tasks from Google into Open Workspace.",
		},
		keywords: {
			cs: ["takeout", "import", "google", "gmail", "mbox", "migrace", "přesun dat"],
			en: ["takeout", "import", "google", "gmail", "mbox", "migration", "move data"],
		},
		body: {
			cs: [
				p("Z Google Takeoutu lze importovat šest produktů: Gmail (do Mailu), Drive, Kalendář, Kontakty, Keep a Tasks. Import vždy probíhá do vašeho vlastního účtu — administrátor nemůže importovat za někoho jiného."),
				h("1. Export z Googlu"),
				steps(
					"Otevřete takeout.google.com a zvolte „Zrušit výběr všech“.",
					"Zaškrtněte produkty, které chcete přesunout (Mail, Drive, Kalendář, Kontakty, Keep, Tasks). Můžete jich vybrat několik najednou.",
					"Zvolte jednorázový export ve formátu .zip. Velké exporty Google rozdělí do více částí — stáhněte všechny.",
				),
				h("2. Import v Open Workspace"),
				steps(
					"Otevřete Nastavení → Import.",
					"Pro poštu použijte kartu „Google Takeout (.zip)“ a vyberte zip (nebo .mbox uvnitř).",
					"Pro ostatní data použijte kartu „Google Takeout: Kalendář, Kontakty, Drive“ a vyberte všechny části zipu. Fungují i rozbalené soubory .ics, .vcf, .csv a .json.",
					"Kde je k dispozici náhled (Preview), nejdřív ho použijte — jen spočítá položky, nic neodesílá.",
					"Spusťte import a nechte kartu prohlížeče otevřenou, dokud neskončí.",
				),
				h("Dobré vědět"),
				list(
					"Zavření karty import zastaví. Vyberte stejné soubory znovu a pokračujte — už importované položky se poznají a přeskočí, nikdy se nepřidají dvakrát.",
					"Kalendář, Drive, Keep a Tasks musí být pro váš účet zapnuté (Keep a Tasks jsou ve výchozím stavu vypnuté, zapíná je administrátor). Když je modul vypnutý, import se odmítne.",
					"U Gmailu se přenášejí zprávy s přílohami, daty a stavem přečtení; štítky mohou vytvořit složky. Filtry, blokované adresy, podpisy a nastavení se nepřenášejí. Zpráva větší než 24 MB se přeskočí a započítá.",
					"Soubory z Drive se vytvoří v nové složce „Google Drive (datum)“, případně nahoře v Mém disku nebo ve složce, kterou vyberete. Dokumenty Google se exportují jako .docx, .xlsx a .pptx; sdílené soubory a zástupci v exportu nejsou.",
				),
				links(["/settings/import", "Nastavení → Import"], ["/plugins", "Moduly (administrátor)"]),
			],
			en: [
				p("Six products can be imported from Google Takeout: Gmail (into Mail), Drive, Calendar, Contacts, Keep and Tasks. Imports always go into your own account — an administrator cannot import on someone else's behalf."),
				h("1. Export from Google"),
				steps(
					"Open takeout.google.com and choose “Deselect all”.",
					"Tick the products you want to move (Mail, Drive, Calendar, Contacts, Keep, Tasks). You can select several at once.",
					"Choose a one-time export in .zip format. Large exports are split into several parts — download every part.",
				),
				h("2. Import in Open Workspace"),
				steps(
					"Open Settings → Import.",
					"For mail, use the “Google Takeout (.zip)” card and pick the zip (or the .mbox inside it).",
					"For everything else, use the “Google Takeout: Calendar, Contacts, Drive” card and pick all the zip parts. Plain .ics, .vcf, .csv and .json files from an unzipped export work too.",
					"Use Preview where offered first: it only reads and counts, and sends nothing.",
					"Start the import and keep the browser tab open until it finishes.",
				),
				h("Good to know"),
				list(
					"Closing the tab stops the import. Pick the same files again to continue — items that were already imported are recognised and skipped, never added twice.",
					"Calendar, Drive, Keep and Tasks must be switched on for your account (Keep and Tasks are off by default; an administrator enables them). If a module is off, its import is refused.",
					"For Gmail, messages transfer with attachments, dates and read/unread state; labels can become folders. Filters, blocked addresses, signatures and settings do not transfer. A single message over 24 MB is skipped and counted.",
					"Drive files are recreated inside a new “Google Drive (date)” folder, the top of My Drive, or a folder you pick. Google Docs, Sheets and Slides export as .docx, .xlsx and .pptx; files shared with you and shortcuts are not in the export.",
				),
				links(["/settings/import", "Settings → Import"], ["/plugins", "Modules (administrator)"]),
			],
		},
		related: ["getting-started-first-steps", "mail-categories-and-reading-pane"],
	},
	{
		slug: "mail-categories-and-reading-pane",
		audience: "user",
		moduleId: "email",
		category: "mail",
		title: { cs: "Kategorie mailu a rozdělené čtení", en: "Mail categories and the reading pane" },
		summary: {
			cs: "Primární, Sociální, Promo akce a Aktualizace — a jak si nastavit panel čtení dole nebo vpravo.",
			en: "Primary, Social, Promotions and Updates — and how to set the reading pane at the bottom or on the right.",
		},
		keywords: {
			cs: ["kategorie", "primární", "sociální", "promo akce", "aktualizace", "split", "panel čtení", "dole"],
			en: ["categories", "primary", "social", "promotions", "updates", "split", "reading pane", "bottom"],
		},
		body: {
			cs: [
				p("Doručená pošta se může třídit do kategorií podobně jako v Gmailu: Primární (osobní pošta), Sociální (sociální sítě), Promo akce (nabídky a newslettery) a Aktualizace (oznámení, účtenky, potvrzení). Kategorie se určuje podle odesílatele a hlaviček zprávy."),
				h("Režimy promo akcí"),
				p("V Nastavení → Doručená pošta → Promo akce si pro každou schránku zvolíte, co se s promo poštou stane:"),
				list(
					"Vypnuto — pošta zůstává v Doručené poště jako dřív.",
					"Zobrazit promo akce — promo pošta zůstává v Doručené poště označená a zároveň má vlastní složku.",
					"Přesunout promo akce z Doručené pošty — promo pošta opustí Doručenou poštu, její počet nepřečtených i oznámení.",
				),
				p("Po zapnutí se dodatečně roztřídí posledních 90 dní; průběh uvidíte přímo v nastavení. Zprávu, která skončila ve špatné kategorii, můžete přesunout zpět do Doručené pošty — volitelně i pro všechny budoucí zprávy od téhož odesílatele."),
				h("Panel čtení (split)"),
				steps(
					"Otevřete Nastavení → Vzhled (nebo nastavení čtení v Doručené poště).",
					"Zvolte „Panel čtení vpravo“, „Panel čtení dole“ nebo „Bez panelu čtení“.",
					"Rozdělení dole se hodí na široké monitory při práci se seznamem; vpravo zase na delší zprávy. Na mobilu se zpráva vždy otevírá přes celou obrazovku.",
				),
				note("Hledat podle kategorie můžete i dotazem category:promotions, category:social, category:updates nebo category:primary."),
				links(["/inbox", "Doručená pošta"], ["/settings/inbox", "Nastavení → Doručená pošta"], ["/settings/appearance", "Nastavení → Vzhled"]),
			],
			en: [
				p("Your inbox can sort mail into categories, like Gmail: Primary (personal mail), Social (social networks), Promotions (offers and newsletters) and Updates (notifications, receipts, confirmations). The category is derived from the sender and message headers."),
				h("Promotions modes"),
				p("In Settings → Inbox → Promotions you choose, per mailbox, what happens to promotional mail:"),
				list(
					"Off — mail stays in Inbox, exactly as before.",
					"Show Promotions — promotional mail stays in Inbox, labelled, and also gets a folder.",
					"Move promotions out of Inbox — promotional mail leaves Inbox, its unread count and notifications.",
				),
				p("After you turn it on, the last 90 days are sorted retroactively; progress is shown in settings. A message that landed in the wrong category can be moved back to Inbox — optionally for all future mail from that sender too."),
				h("Reading pane (split view)"),
				steps(
					"Open Settings → Appearance (or the reading settings in Inbox).",
					"Choose “Reading pane on the right”, “Reading pane at the bottom” or “No reading pane”.",
					"The bottom split suits wide monitors while working through the list; the right split suits longer messages. On mobile, messages always open full-screen.",
				),
				note("You can also search by category with category:promotions, category:social, category:updates or category:primary."),
				links(["/inbox", "Inbox"], ["/settings/inbox", "Settings → Inbox"], ["/settings/appearance", "Settings → Appearance"]),
			],
		},
		related: ["import-google-takeout"],
	},
	{
		slug: "drive-sharing-and-public-links",
		audience: "user",
		moduleId: "drive",
		category: "drive",
		title: { cs: "Sdílení souborů a veřejné odkazy", en: "Sharing files and public links" },
		summary: {
			cs: "Jak sdílet soubor s lidmi, nastavit oprávnění a vytvořit nebo vypnout odkaz pro kohokoli.",
			en: "How to share a file with people, set permissions, and create or turn off an anyone-with-the-link link.",
		},
		keywords: {
			cs: ["sdílení", "veřejný odkaz", "kdokoli s odkazem", "oprávnění", "může upravovat", "může zobrazit"],
			en: ["sharing", "public link", "anyone with the link", "permissions", "can edit", "can view"],
		},
		body: {
			cs: [
				h("Sdílení s konkrétními lidmi"),
				steps(
					"V Drive klikněte pravým tlačítkem na soubor nebo složku a zvolte Sdílet.",
					"Přidejte lidi podle e-mailu a u každého zvolte „Může zobrazit“ nebo „Může upravovat“.",
					"Odeberte přístup tlačítkem Odebrat u dané osoby. Seznam „Lidé s přístupem“ ukazuje, kdo soubor vidí; když je prázdný, máte přístup jen vy.",
				),
				h("Odkaz pro kohokoli"),
				steps(
					"V dialogu sdílení najděte „Obecný přístup“. Výchozí stav je „Omezeno — jen lidé přidaní výše“.",
					"Zvolte „Vytvořit odkaz“; vznikne odkaz, se kterým může soubor zobrazit kdokoli, i bez účtu. Odkaz zkopírujte tlačítkem Kopírovat odkaz.",
					"Když odkaz už nemá fungovat, zvolte „Vypnout odkaz“. Starý odkaz okamžitě přestane platit a návštěvník uvidí, že odkaz není dostupný.",
				),
				warn("Odkaz pro kohokoli není chráněný heslem — kdo ho má, soubor si zobrazí. Citlivé soubory sdílejte raději s konkrétními lidmi a odkaz po použití vypněte."),
				note("Soubory v karanténě antivirového skenování nejdou otevřít ani přes veřejný odkaz, dokud je administrátor neuvolní (viz článek o karanténě)."),
				links(["/drive", "Drive"], ["/shared-drives", "Sdílené disky"]),
			],
			en: [
				h("Sharing with specific people"),
				steps(
					"In Drive, right-click a file or folder and choose Share.",
					"Add people by email and choose “Can view” or “Can edit” for each person.",
					"Remove access with Remove next to a person. The “People with access” list shows who can see the file; when it is empty, only you have access.",
				),
				h("Anyone-with-the-link access"),
				steps(
					"In the share dialog, find “General access”. The default is “Restricted — only people added above”.",
					"Choose “Create link” to get a link that lets anyone view the file, even without an account. Copy it with Copy link.",
					"When the link should stop working, choose “Turn off link”. The old link stops working immediately and visitors see that the link is not available.",
				),
				warn("An anyone-with-the-link link is not password-protected — whoever has it can view the file. Share sensitive files with specific people instead, and turn the link off after use."),
				note("Files quarantined by antivirus scanning cannot be opened even through a public link until an administrator releases them (see the quarantine article)."),
				links(["/drive", "Drive"], ["/shared-drives", "Shared drives"]),
			],
		},
		related: ["file-quarantined-or-blocked", "storage-quotas"],
	},
	{
		slug: "storage-quotas",
		audience: "admin",
		moduleId: "drive",
		category: "drive",
		title: { cs: "Úložné kvóty", en: "Storage quotas" },
		summary: {
			cs: "Kolik místa máte, co se počítá do kvóty a jak ji administrátor nastaví.",
			en: "How much space you have, what counts toward the quota, and how an administrator sets it.",
		},
		keywords: {
			cs: ["kvóta", "úložiště", "místo", "plný disk", "GB", "limit"],
			en: ["quota", "storage", "space", "disk full", "GB", "limit"],
		},
		body: {
			cs: [
				p("Administrátor může každému uživateli a každému sdílenému disku nastavit úložnou kvótu v GB. Prázdná hodnota znamená neomezeno. Využití a kvótu vidíte v Drive; administrátor je vidí a upravuje v Administrace → Kvóty a zabezpečení (Workspace Quotas & Security Center)."),
				h("Když se blížíte limitu"),
				list(
					"Smažte velké soubory a vyprázdněte koš — soubory v koši se do kvóty počítají, dokud je nesmažete natrvalo.",
					"Zkontrolujte sdílené disky: jejich obsah se počítá do kvóty sdíleného disku, ne do vaší osobní.",
					"Když místo potřebujete navýšit, požádejte administrátora; změna kvóty platí okamžitě.",
				),
				h("Nastavení kvóty (administrátor)"),
				steps(
					"Otevřete Administrace → Kvóty a zabezpečení.",
					"U uživatele nebo sdíleného disku zadejte kvótu v GB (nezáporné číslo), nebo pole nechte prázdné pro neomezeno.",
					"Uložte tlačítkem u daného řádku. Aktuální využití se ukazuje vedle kvóty.",
				),
				links(["/drive", "Drive"], ["/shared-drives", "Sdílené disky"], ["/workspace-security", "Kvóty a zabezpečení (administrátor)"]),
			],
			en: [
				p("An administrator can set a storage quota in GB for every user and every shared drive. An empty value means unlimited. You can see your usage and quota in Drive; administrators see and edit them in Admin → Workspace Quotas & Security Center."),
				h("When you are running out of space"),
				list(
					"Delete large files and empty the trash — files in the trash count toward the quota until you delete them forever.",
					"Check shared drives: their contents count toward the shared drive's quota, not your personal one.",
					"If you need more space, ask your administrator; quota changes apply immediately.",
				),
				h("Setting a quota (administrator)"),
				steps(
					"Open Admin → Workspace Quotas & Security Center.",
					"For a user or shared drive, enter the quota in GB (a non-negative number), or leave the field empty for unlimited.",
					"Save with the button on that row. Current usage is shown next to the quota.",
				),
				links(["/drive", "Drive"], ["/shared-drives", "Shared drives"], ["/workspace-security", "Quotas & security (administrator)"]),
			],
		},
		related: ["drive-sharing-and-public-links"],
	},
	{
		slug: "drive-encryption-key",
		audience: "admin",
		moduleId: "drive",
		category: "drive",
		title: { cs: "Šifrování Drive a DRIVE_ENCRYPTION_KEY", en: "Drive encryption and DRIVE_ENCRYPTION_KEY" },
		summary: {
			cs: "Proč šifrování nejde zapnout bez silného klíče a co se stane, když klíč ztratíte nebo změníte.",
			en: "Why encryption cannot be enabled without a strong key, and what happens if you lose or change the key.",
		},
		keywords: {
			cs: ["šifrování", "DRIVE_ENCRYPTION_KEY", "AES", "klíč", "fail closed", "nejde zapnout"],
			en: ["encryption", "DRIVE_ENCRYPTION_KEY", "AES", "key", "fail closed", "cannot enable"],
		},
		body: {
			cs: [
				p("Drive umí šifrovat soubory v klidu (AES-256-GCM). Zapíná se v Administrace → Moduly a šifrování Drive, a to pro všechny uživatele, nebo jen pro vybrané. Šifrují se nově ukládané soubory z Drive, editorů a WebDAV; dříve uložené nešifrované soubory zůstávají čitelné."),
				h("Proč šifrování nejde zapnout"),
				p("Šifrování vyžaduje samostatný klíč DRIVE_ENCRYPTION_KEY o délce aspoň 32 znaků v prostředí serveru (soubor .env u Docker Compose). Bez silného klíče se zapnutí odmítne a zápisy, které podle politiky musí být šifrované, skončí jasnou chybou — nikdy se tiše neuloží jako prostý text ani pod známým výchozím klíčem (fail closed)."),
				steps(
					"Vygenerujte klíč: openssl rand -hex 32",
					"Zapište ho do .env jako DRIVE_ENCRYPTION_KEY a uložte si kopii do správce hesel.",
					"Restartujte server a teprve potom šifrování v administraci zapněte.",
				),
				code("openssl rand -hex 32\n# do .env:\nDRIVE_ENCRYPTION_KEY=<vygenerovaná hodnota>"),
				h("Ztráta nebo změna klíče"),
				list(
					"Zašifrované soubory otevře jen server se stejným klíčem. Při přesunu na nový server zkopírujte DRIVE_ENCRYPTION_KEY ze starého .env ještě před obnovou zálohy.",
					"Klíč není součástí žádné zálohy. Záloha obsahuje zašifrované soubory jako šifrovaný text a otisk klíče (fingerprint), nikdy klíč samotný; náhled obnovy varuje, když se otisk liší.",
					"Soubory zašifrované staršími verzemi pod odvozenými klíči zůstávají čitelné (staré odvození se zkouší jen pro čtení). Nová data se jimi už nešifrují; po nastavení silného klíče se soubory při přepisu, kopírování nebo obnově verze přešifrují pod něj.",
				),
				warn("Když klíč ztratíte a nemáte kopii, zašifrované soubory už nikdo neotevře — ani administrátor. Klíč si proto vždy uložte mimo server."),
				links(["/plugins", "Moduly a šifrování Drive (administrátor)"]),
			],
			en: [
				p("Drive can encrypt files at rest (AES-256-GCM). It is enabled in Admin → Workspace Modules & Drive Encryption, for all users or only selected ones. Newly saved Drive, editor and WebDAV files are encrypted; previously stored unencrypted files remain readable."),
				h("Why encryption cannot be enabled"),
				p("Encryption requires a dedicated DRIVE_ENCRYPTION_KEY of at least 32 characters in the server environment (the .env file with Docker Compose). Without a strong key, enabling encryption is refused and writes that the policy says must be encrypted fail with a clear error — they are never silently stored in plaintext or under a known default key (fail closed)."),
				steps(
					"Generate a key: openssl rand -hex 32",
					"Put it in .env as DRIVE_ENCRYPTION_KEY and keep a copy in your password manager.",
					"Restart the server, then enable encryption in Admin.",
				),
				code("openssl rand -hex 32\n# in .env:\nDRIVE_ENCRYPTION_KEY=<generated value>"),
				h("Losing or changing the key"),
				list(
					"Encrypted files only open on a server with the same key. When moving servers, copy DRIVE_ENCRYPTION_KEY from the old .env before restoring a backup.",
					"The key is never part of any backup. A backup stores encrypted files as ciphertext plus a short key fingerprint — never the key itself; the restore preview warns when the fingerprint differs.",
					"Files encrypted by older versions under derived keys remain readable (legacy derivations are tried read-only). New data is never encrypted with them; once a strong key is set, files are re-encrypted under it as they are rewritten, copied or restored.",
				),
				warn("If you lose the key and have no copy, nobody can open the encrypted files again — not even an administrator. Always keep a copy outside the server."),
				links(["/plugins", "Modules & Drive encryption (administrator)"]),
			],
		},
		related: ["backups-and-restore", "antivirus-scanning-clamav"],
	},
	{
		slug: "two-factor-authentication",
		audience: "user",
		category: "admin",
		title: { cs: "Dvoufázové ověření (TOTP a passkeys)", en: "Two-factor authentication (TOTP and passkeys)" },
		summary: {
			cs: "Jak nastavit ověřovací aplikaci a passkeys, proč je potřeba TOTP_ENCRYPTION_KEY a jak administrátor vynutí 2FA s lhůtou na nastavení.",
			en: "How to set up an authenticator app and passkeys, why TOTP_ENCRYPTION_KEY is required, and how an administrator enforces 2FA with a grace period.",
		},
		keywords: {
			cs: ["dvoufázové ověření", "2FA", "TOTP", "passkey", "ověřovací aplikace", "záložní kódy", "TOTP_ENCRYPTION_KEY", "vynucení"],
			en: ["two-factor", "2FA", "TOTP", "passkey", "authenticator app", "recovery codes", "TOTP_ENCRYPTION_KEY", "enforcement"],
		},
		body: {
			cs: [
				p("Druhý faktor si každý nastaví v Nastavení → Zabezpečení: buď passkey (i více, každý jde pojmenovat a odebrat), nebo ověřovací aplikaci (TOTP) naskenováním QR kódu. Po zapnutí TOTP dostanete jednorázové záložní kódy — uložte si je mimo zařízení, každý funguje jen jednou a v databázi jsou jen jejich hashe."),
				h("Proč ověřovací aplikaci nejde přidat"),
				p("Tajemství TOTP se ukládá šifrovaně (AES-256-GCM) pod klíčem TOTP_ENCRYPTION_KEY, případně DRIVE_ENCRYPTION_KEY, o délce aspoň 32 znaků v prostředí serveru. Bez silného klíče se přidání ověřovací aplikace odmítne — tajemství se nikdy neuloží jako prostý text (fail closed). Starší nešifrovaná tajemství dál fungují a po prvním úspěšném ověření se přešifrují."),
				code("openssl rand -hex 32\n# do .env:\nTOTP_ENCRYPTION_KEY=<vygenerovaná hodnota>"),
				h("Vynucení administrátorem"),
				p("V Administrace → Kvóty a zabezpečení lze 2FA vynutit pro administrátory, nebo pro všechny. Účty bez faktoru dostanou lhůtu na nastavení (ve dnech, od zapnutí vynucení nebo od vytvoření účtu); během ní se přihlásí normálně a v Nastavení → Zabezpečení uvidí termín. Po lhůtě se přihlášení heslem pozastaví a nabídne nastavení ověřovací aplikace — bez něj session nevznikne. Pod vynucením nejde odebrat poslední faktor ani požadavek vypnout."),
				warn("Když klíč ztratíte, uložená tajemství TOTP už nikdo nerozšifruje. Uživatelé se pak dostanou dovnitř záložním kódem nebo passkey a ověřovací aplikaci si nastaví znovu. Klíč si uložte mimo server, stejně jako DRIVE_ENCRYPTION_KEY."),
				links(["/workspace-security", "Kvóty a zabezpečení (administrátor)"]),
			],
			en: [
				p("Everyone sets up their second factor in Settings → Security: either a passkey (several are fine; each can be named and removed) or an authenticator app (TOTP) by scanning a QR code. Turning TOTP on shows one-time recovery codes — keep them off the device; each works once and only their hashes are stored."),
				h("Why an authenticator app cannot be added"),
				p("TOTP secrets are stored encrypted (AES-256-GCM) under TOTP_ENCRYPTION_KEY, or DRIVE_ENCRYPTION_KEY, of at least 32 characters in the server environment. Without a strong key, adding an authenticator app is refused — the secret is never stored in plaintext (fail closed). Older unencrypted secrets keep working and are re-encrypted after their first successful verification."),
				code("openssl rand -hex 32\n# in .env:\nTOTP_ENCRYPTION_KEY=<generated value>"),
				h("Administrator enforcement"),
				p("In Admin → Quotas & Security Center, 2FA can be enforced for administrators or for everyone. Accounts without a factor get a grace period in days, counted from when enforcement starts or the account is created; during it they sign in normally and see the deadline in Settings → Security. After it, password sign-in pauses and offers authenticator setup — no session is issued before that. While enforced, the last factor cannot be removed and the requirement cannot be switched off."),
				warn("If you lose the key, stored TOTP secrets cannot be decrypted again. Users then get in with a recovery code or a passkey and set the authenticator up again. Keep a copy of the key outside the server, like DRIVE_ENCRYPTION_KEY."),
				links(["/workspace-security", "Quotas & security (administrator)"]),
			],
		},
		related: ["drive-encryption-key", "backups-and-restore"],
	},
	{
		slug: "open-formats",
		audience: "user",
		moduleId: "drive",
		category: "editors",
		title: { cs: "Nativní formáty .open* a migrace starých souborů", en: "Native .open* formats and legacy file migration" },
		summary: {
			cs: "Dokumenty, tabulky a prezentace se ukládají jako .opendocs, .opensheets a .openslides; staré .epdoc/.epsheet a prezentace .pptx se při otevření v editoru samy přetypují.",
			en: "Documents, spreadsheets and presentations are stored as .opendocs, .opensheets and .openslides; legacy .epdoc/.epsheet files and .pptx decks are retyped automatically when opened in their editor.",
		},
		keywords: {
			cs: ["opendocs", "opensheets", "openslides", "openforms", "openkeep", "opentasks", "openchat", "openautomate", "epdoc", "epsheet", "formát", "migrace", "přípona"],
			en: ["opendocs", "opensheets", "openslides", "openforms", "openkeep", "opentasks", "openchat", "openautomate", "epdoc", "epsheet", "format", "migration", "extension"],
		},
		body: {
			cs: [
				p("Každá minislužba má vlastní nativní formát pojmenovaný po aplikaci: .opendocs (OpenDocs), .opensheets (OpenSheets), .openslides (OpenSlides), .openforms (OpenForms), .openkeep (OpenKeep), .opentasks (OpenTasks), .openchat (OpenChat) a .openautomate (OpenAutomate). Jako soubory v Drive dnes žijí dokumenty, tabulky a prezentace; ostatní služby mají data ve svých tabulkách a jejich přípona, MIME typ a ikona jsou rezervované pro budoucí export/import. V Drive má každý formát vlastní ikonu v barvě modulu."),
				h("Staré soubory"),
				p("Starší přípony .epdoc a .epsheet i prezentace uložené jako .pptx zůstávají čitelné. Jakmile takový soubor otevřete v jeho editoru (a máte právo zápisu), okamžitě se přejmenuje a přetypuje na nový formát — obsah, verze, sdílení ani umístění se nemění, jde jen o název a typ. Stažení přes veřejný odkaz nebo WebDAV soubor nepřejmenuje."),
				h("Otevření dvojklikem na počítači"),
				p("Desktopová aplikace si ve Windows registruje přípony .open* (včetně starších .epdoc/.epsheet/.epslides) s vlastní ikonou pro každý formát. Nativní soubor si v sobě nese údaj o instanci a odkazu do editoru, takže dvojklik na stažený soubor, soubor na síťovém disku i v zrcadlené složce otevře správný editor v prohlížeči. Tyto údaje zapisuje vždy server při uložení a stažení; soubor nahraný z jiné instance je při nahrání přepíše na tuto instanci."),
				h("Export mimo Open Workspace"),
				list(
					".opendocs lze v Drive exportovat jako .docx, .opensheets jako .xlsx a .openslides jako .pptx.",
					"Cizí soubory (.docx, .xlsx, .odt a podobné) se nikdy samy nepřejmenovávají.",
					"Prezentace .openslides je uvnitř archiv PPTX, takže export do .pptx je bezztrátový.",
				),
				links(["/drive", "Drive"], ["/docs", "Dokumenty"], ["/sheets", "Tabulky"], ["/slides", "Prezentace"]),
			],
			en: [
				p("Every mini-service has its own native format named after the app: .opendocs (OpenDocs), .opensheets (OpenSheets), .openslides (OpenSlides), .openforms (OpenForms), .openkeep (OpenKeep), .opentasks (OpenTasks), .openchat (OpenChat) and .openautomate (OpenAutomate). Documents, spreadsheets and presentations live as Drive files today; the other services keep their data in their own tables, with the extension, MIME type and icon reserved for a future export/import. Each format has its own Drive icon in the module colour."),
				h("Legacy files"),
				p("The older .epdoc and .epsheet extensions, and presentations stored as .pptx, stay readable. As soon as you open such a file in its editor (with write access) it is renamed and retyped to the new format — content, versions, sharing and location do not change, only the name and type. Downloading through a public link or WebDAV does not rename the file."),
				h("Opening by double-click on your computer"),
				p("On Windows the desktop app registers the .open* extensions (including the legacy .epdoc/.epsheet/.epslides) with a per-format icon. A native file carries its instance and editor link inside it, so double-clicking a downloaded file, one on the network drive or one in the mirror folder opens the right editor in your browser. The server always writes this data on save and download; a file uploaded from another instance has it rewritten to this instance on upload."),
				h("Exporting outside Open Workspace"),
				list(
					".opendocs exports to .docx in Drive, .opensheets to .xlsx and .openslides to .pptx.",
					"Foreign files (.docx, .xlsx, .odt and similar) are never renamed automatically.",
					"An .openslides presentation is a PPTX archive inside, so the .pptx export is lossless.",
				),
				links(["/drive", "Drive"], ["/docs", "Docs"], ["/sheets", "Sheets"], ["/slides", "Slides"]),
			],
		},
		related: ["collabora-wopi-secret"],
	},
	{
		slug: "collabora-wopi-secret",
		audience: "admin",
		category: "editors",
		title: { cs: "Collabora Online a WOPI_SECRET", en: "Collabora Online and WOPI_SECRET" },
		summary: {
			cs: "Kdy se používá Collabora, proč bez WOPI_SECRET zůstává vypnutá a jak ji zapnout.",
			en: "When Collabora is used, why it stays disabled without WOPI_SECRET, and how to enable it.",
		},
		keywords: {
			cs: ["collabora", "WOPI", "WOPI_SECRET", "docx", "xlsx", "pptx", "editor", "FEATURE_COLLABORA"],
			en: ["collabora", "WOPI", "WOPI_SECRET", "docx", "xlsx", "pptx", "editor", "FEATURE_COLLABORA"],
		},
		body: {
			cs: [
				p("Dokumenty, tabulky a prezentace se běžně upravují ve vestavěných editorech, které běží v prohlížeči a nepotřebují žádný další server. Volitelně lze zapnout Collabora Online — plnohodnotný editor formátů .docx, .xlsx a .pptx, který běží jako samostatná služba (zhruba 1 GB RAM) a s aplikací komunikuje přes protokol WOPI."),
				h("Proč Collabora nejde zapnout / editor se neotevře"),
				list(
					"Collabora je ve výchozím stavu vypnutá. Zapíná se proměnnou FEATURE_COLLABORA=1 a spuštěním profilu collabora v Docker Compose.",
					"Bez silného WOPI_SECRET (náhodná hodnota, aspoň 32 znaků) zůstává WOPI záměrně vypnuté (fail closed) — nepoužije se žádná známá výchozí hodnota, protože tokeny WOPI dávají přístup k obsahu souborů.",
					"Když je modul editoru pro daný typ souboru vypnutý administrátorem, soubor se otevře jen jako náhled.",
				),
				h("Zapnutí (administrátor, Docker Compose)"),
				steps(
					"V .env nastavte FEATURE_COLLABORA=1 a WOPI_SECRET na náhodnou hodnotu o délce aspoň 32 znaků (např. openssl rand -hex 32).",
					"Spusťte stack s profilem collabora: docker compose --profile collabora up -d",
					"Ověřte, že APP_URL odpovídá adrese, na které aplikaci skutečně otevíráte — Collabora přes ni stahuje a ukládá soubory zpět.",
				),
				code("FEATURE_COLLABORA=1\nWOPI_SECRET=<náhodná hodnota, aspoň 32 znaků>"),
				note("Po změně WOPI_SECRET se dříve vydané odkazy do editoru zneplatní; stačí soubor zavřít a znovu otevřít."),
				links(["/docs", "Dokumenty"], ["/sheets", "Tabulky"], ["/slides", "Prezentace"], ["/plugins", "Moduly (administrátor)"]),
			],
			en: [
				p("Documents, spreadsheets and presentations are normally edited in the built-in editors, which run in the browser and need no extra server. Optionally you can enable Collabora Online — a full .docx/.xlsx/.pptx editor running as a separate service (about 1 GB RAM) that talks to the app over the WOPI protocol."),
				h("Why Collabora will not enable / the editor does not open"),
				list(
					"Collabora is off by default. Enable it with FEATURE_COLLABORA=1 and by starting the collabora Docker Compose profile.",
					"Without a strong WOPI_SECRET (a random value of at least 32 characters), WOPI stays intentionally disabled (fail closed) — no known default is used, because WOPI tokens grant access to file contents.",
					"If the editor module for a file type is switched off by an administrator, the file opens as a preview instead.",
				),
				h("Enabling it (administrator, Docker Compose)"),
				steps(
					"In .env set FEATURE_COLLABORA=1 and WOPI_SECRET to a random value of at least 32 characters (for example openssl rand -hex 32).",
					"Start the stack with the collabora profile: docker compose --profile collabora up -d",
					"Make sure APP_URL matches the address you actually open the app on — Collabora uses it to fetch and save files back.",
				),
				code("FEATURE_COLLABORA=1\nWOPI_SECRET=<random value, at least 32 characters>"),
				note("Changing WOPI_SECRET invalidates previously issued editor links; just close and reopen the file."),
				links(["/docs", "Docs"], ["/sheets", "Sheets"], ["/slides", "Slides"], ["/plugins", "Modules (administrator)"]),
			],
		},
		related: ["drive-encryption-key", "getting-started-first-steps"],
	},
	{
		slug: "calendar-contacts-sync",
		audience: "user",
		moduleId: "calendar",
		category: "calendar-contacts",
		title: { cs: "Synchronizace kalendáře a kontaktů (CalDAV/CardDAV)", en: "Calendar and contacts sync (CalDAV/CardDAV)" },
		summary: {
			cs: "Připojení telefonu a počítače přes heslo aplikace; co dělat, když synchronizace vrací 403/404.",
			en: "Connect your phone and computer with an app password; what to do when sync returns 403/404.",
		},
		keywords: {
			cs: ["caldav", "carddav", "synchronizace", "heslo aplikace", "iphone", "android", "dAVx5", "thunderbird"],
			en: ["caldav", "carddav", "sync", "app password", "iphone", "android", "DAVx5", "thunderbird"],
		},
		body: {
			cs: [
				p("Kalendář a kontakty se umí obousměrně synchronizovat s aplikacemi v telefonu a počítači přes HTTPS (CalDAV a CardDAV). Události a kontakty přidané na zařízení se objeví v Open Workspace a naopak. Synchronizace je vypnutá, dokud ji administrátor nezapne."),
				h("Zapnutí (administrátor)"),
				steps(
					"V Administrace → Obecné zapněte „Synchronizace kalendáře a kontaktů“ a uložte.",
					"U Dockeru mějte před aplikací reverzní proxy s TLS a nastavené TRUST_PROXY — hesla aplikací se přes prosté HTTP odmítají (výjimkou je localhost).",
					"Proxy ani firewall nesmí blokovat metody PROPFIND, PROPPATCH, REPORT a OPTIONS pro /dav/*.",
				),
				h("Vytvoření hesla aplikace (každý uživatel)"),
				steps(
					"Otevřete Nastavení → Hesla aplikací; v části pro synchronizaci kalendáře a kontaktů jsou adresy pro vaši aplikaci.",
					"Vytvořte heslo, pojmenujte zařízení a zaškrtněte „Kalendář a kontakty (CalDAV a CardDAV)“.",
					"Potvrďte svou totožnost a zkopírujte 16znakové heslo — zobrazí se jen jednou. Když ho ztratíte, zrušte ho a vytvořte nové.",
					"Do aplikace zadejte adresu serveru (https://vaše-doména/dav/), své e-mailové jméno a heslo aplikace. Běžné heslo účtu, passkey ani ověřovací kódy synchronizace nepřijímá.",
				),
				list(
					"iPhone/iPad a Mac: po vytvoření hesla si můžete stáhnout Apple profil, který oba účty přidá najednou. Není podepsaný, takže iOS/macOS ukáže „Not Verified“ — to je očekávané. Stažený soubor po instalaci smažte.",
					"Android: použijte DAVx5, přidejte účet přes URL a uživatelské jméno a vyberte kalendář a adresář.",
					"Thunderbird: Nový kalendář → V síti, zadejte e-mail a adresu serveru; kontakty přidejte jako CardDAV adresář.",
				),
				h("Když synchronizace nefunguje"),
				list(
					"404 na všech adresách: synchronizace je vypnutá v Administrace → Obecné. Dříve vytvořená hesla aplikací po opětovném zapnutí zase fungují.",
					"403/405, ale v prohlížeči vše funguje: proxy nebo WAF blokuje WebDAV metody. Povolte PROPFIND, PROPPATCH, REPORT a OPTIONS pro /dav/* a /.well-known/caldav a /.well-known/carddav a tyto cesty nekešujte.",
					"Stránka nastavení varuje na http: adresy berou APP_URL. Nastavte APP_URL na svou HTTPS adresu.",
				),
				links(["/settings/app-passwords", "Nastavení → Hesla aplikací"], ["/calendar", "Kalendář"], ["/contacts", "Kontakty"], ["/general", "Administrace → Obecné (administrátor)"]),
			],
			en: [
				p("Calendar and contacts can sync both ways with the apps on your phone and computer over HTTPS (CalDAV and CardDAV). Events and contacts added on a device show up in Open Workspace and vice versa. Sync is off until an administrator turns it on."),
				h("Turning it on (administrator)"),
				steps(
					"In Admin → General, switch on “Calendar and contacts sync” and save.",
					"On Docker, put a TLS-terminating reverse proxy in front and set TRUST_PROXY — app passwords are refused over plain HTTP (localhost is the exception).",
					"The proxy and firewall must pass the PROPFIND, PROPPATCH, REPORT and OPTIONS methods for /dav/*.",
				),
				h("Creating an app password (every user)"),
				steps(
					"Open Settings → App passwords; the calendar and contacts sync section shows the addresses to enter in your app.",
					"Create a password, name the device and tick “Calendar and contacts (CalDAV and CardDAV)”.",
					"Confirm it is you and copy the 16-character password — it is shown once. If you lose it, revoke it and create another.",
					"In your app, enter the server address (https://your-domain/dav/), your email as the user name, and the app password. Your account password, passkeys and authenticator codes are never accepted by sync.",
				),
				list(
					"iPhone/iPad and Mac: after creating the password you can download an Apple profile that adds both accounts in one step. It is unsigned, so iOS/macOS shows “Not Verified” — that is expected. Delete the downloaded file afterwards.",
					"Android: use DAVx5, add an account with URL and user name, and pick the calendar and address book.",
					"Thunderbird: New Calendar → On the Network, enter your email and the server address; add contacts as a CardDAV address book.",
				),
				h("When sync does not work"),
				list(
					"404 on every address: sync is switched off in Admin → General. App passwords created earlier work again when it is turned back on.",
					"403/405 while the browser works fine: a proxy or WAF is blocking WebDAV methods. Allow PROPFIND, PROPPATCH, REPORT and OPTIONS for /dav/*, /.well-known/caldav and /.well-known/carddav, and do not cache these paths.",
					"The settings page warns about http: addresses come from APP_URL. Set APP_URL to your HTTPS address.",
				),
				links(["/settings/app-passwords", "Settings → App passwords"], ["/calendar", "Calendar"], ["/contacts", "Contacts"], ["/general", "Admin → General (administrator)"]),
			],
		},
		related: ["getting-started-first-steps"],
	},
	{
		slug: "meet-call-not-working",
		audience: "user",
		moduleId: "meet",
		category: "chat-meet",
		title: { cs: "Meet hovor nefunguje (neslyšíme se / nevidíme se)", en: "Meet call is not working (no audio or video)" },
		summary: {
			cs: "Když se účastníci připojí, ale nevidí a neslyší se, téměř vždy chybí otevřené porty 7881/TCP a 7882/UDP.",
			en: "When participants join but cannot see or hear each other, ports 7881/TCP and 7882/UDP are almost always unreachable.",
		},
		keywords: {
			cs: ["meet", "hovor", "video", "livekit", "porty", "7881", "7882", "webrtc", "neslyším"],
			en: ["meet", "call", "video", "livekit", "ports", "7881", "7882", "webrtc", "no audio"],
		},
		body: {
			cs: [
				p("Meet používá server LiveKit, který je součástí Docker Compose stacku. Signalizace (připojení do místnosti) jde přes samotnou aplikaci, ale zvuk a video (WebRTC média) tečou přímo mezi prohlížečem a LiveKitem — proto nestačí, že web funguje."),
				h("Příznak: připojím se, ale nikoho nevidím ani neslyším"),
				p("To téměř jistě znamená, že RTC porty LiveKitu nejsou z vaší sítě dosažitelné:"),
				steps(
					"Na serveru i na NATu/firewallu před ním povolte a přesměrujte porty 7881/TCP (záložní) a 7882/UDP (hlavní).",
					"Ověřte, že hostitel umí zjistit svou vnější IP adresu (LiveKit při startu používá STUN, use_external_ip v konfiguraci). Za NATem bez správné vnější IP nabídne prohlížečům nedosažitelnou adresu.",
					"Zkuste hovor z jiné sítě (např. mobilní data). Když tam funguje, blokuje média síť účastníka — typicky firemní firewall bez UDP.",
				),
				h("Další časté příčiny"),
				list(
					"Prohlížeč nemá povolenou kameru/mikrofon pro tuto adresu — zkontrolujte oprávnění v adresním řádku a zkuste znovu připojit.",
					"Meet modul je vypnutý (Administrace → Moduly) — pak se aplikace Meet vůbec neobjeví.",
					"Administrátor: před nasazením do produkce změňte LIVEKIT_API_SECRET (aspoň 32 znaků); stejná hodnota se předává oběma službám. LIVEKIT_URL nechte prázdné, pokud nepoužíváte externí LiveKit dostupný přímo z prohlížečů (wss://…).",
				),
				links(["/meet", "Meet"], ["/plugins", "Moduly (administrátor)"]),
			],
			en: [
				p("Meet uses a LiveKit server that is part of the Docker Compose stack. Signaling (joining the room) goes through the app itself, but audio and video (WebRTC media) flow directly between the browser and LiveKit — so a working website is not enough."),
				h("Symptom: I join, but I cannot see or hear anyone"),
				p("This almost certainly means LiveKit's RTC ports are unreachable from your network:"),
				steps(
					"Allow and forward ports 7881/TCP (fallback) and 7882/UDP (primary) on the server and on any NAT/firewall in front of it.",
					"Make sure the host can resolve its external IP (LiveKit uses STUN at startup, use_external_ip in its config). Behind NAT without the right external IP it offers browsers an unreachable address.",
					"Try the call from another network (for example mobile data). If it works there, the participant's network blocks the media — typically a corporate firewall without UDP.",
				),
				h("Other common causes"),
				list(
					"The browser has no camera/microphone permission for this address — check the permissions in the address bar and rejoin.",
					"The Meet module is switched off (Admin → Modules) — then the Meet app does not appear at all.",
					"Administrators: change LIVEKIT_API_SECRET (at least 32 characters) before going to production; the same value is passed to both services. Leave LIVEKIT_URL empty unless you run an external LiveKit that browsers can reach directly (wss://…).",
				),
				links(["/meet", "Meet"], ["/plugins", "Modules (administrator)"]),
			],
		},
		related: ["getting-started-first-steps"],
	},
	{
		slug: "desktop-install-and-update",
		audience: "user",
		category: "desktop",
		title: { cs: "Desktopová aplikace: instalace a aktualizace", en: "Desktop app: installation and updates" },
		summary: {
			cs: "Stažení pro Windows, macOS a Linux, první přihlášení a samoaktualizace na Windows.",
			en: "Downloads for Windows, macOS and Linux, first sign-in, and self-update on Windows.",
		},
		keywords: {
			cs: ["desktop", "instalace", "aktualizace", "windows", "smartscreen", "macos", "linux", "stažení"],
			en: ["desktop", "install", "update", "windows", "smartscreen", "macos", "linux", "download"],
		},
		body: {
			cs: [
				h("Stažení a instalace"),
				steps(
					"Otevřete Nastavení → Desktopová aplikace a stáhněte instalační balíček pro svůj systém (Windows .exe, macOS .dmg pro Apple Silicon, Linux .deb).",
					"Nainstalujte a spusťte aplikaci. Při prvním spuštění zadejte adresu svého serveru — přesně tu, na které otevíráte Open Workspace v prohlížeči; nastavení ji ukazuje.",
					"Přihlaste se přes prohlížeč (heslo, passkey nebo SSO). Účet se v aplikaci objeví a přihlášení přežije restart.",
					"Zvolte režim: síťový disk (písmeno disku v Průzkumníku) nebo zrcadlení do místní složky.",
				),
				h("Varování SmartScreen / Gatekeeper"),
				p("Instalační balíčky mohou být nepodepsané. Windows pak při prvním spuštění ukáže SmartScreen varování (Další informace → Přesto spustit) a macOS vyžaduje pravé tlačítko → Otevřít. Stahujte proto vždy jen z Nastavení → Desktopová aplikace nebo z oficiálních GitHub Releases projektu."),
				h("Aktualizace"),
				list(
					"Windows: aplikace sama kontroluje nové verze. Tlačítkem „Aktualizovat a restartovat“ stáhne novou verzi, ověří její velikost a SHA-256 otisk a teprve pak ji vymění; když ověření selže, stará verze zůstane nedotčená. Účty a nastavení v AppData se aktualizace nedotýká.",
					"Kanál aktualizací si volíte v desktopové aplikaci v Nastavení → Aktualizace: stable (výchozí, doporučený) nebo beta (testovací verze dřív, mohou být nestabilní; aplikace před přepnutím varuje). Návrat z beta na stable se nabídne, až bude ve stable vyšší verze – aplikace se sama nevrátí na starší verzi.",
					"macOS a Linux: samoaktualizace není k dispozici, stáhněte si nový instalační balíček z Nastavení → Desktopová aplikace a nainstalujte přes stávající.",
					"Zavření okna aplikaci neskryje z počítače — schová se do systémové lišty (tray). Opětovné spuštění aktivuje běžící okno, nevytvoří druhou kopii.",
				),
				links(["/settings/desktop", "Nastavení → Desktopová aplikace"]),
			],
			en: [
				h("Download and installation"),
				steps(
					"Open Settings → Desktop app and download the installer for your system (Windows .exe, macOS .dmg for Apple Silicon, Linux .deb).",
					"Install and launch the app. On first launch, enter your server address — exactly the one you open Open Workspace on in the browser; the settings page shows it.",
					"Sign in via the browser (password, passkey or SSO). The account appears in the app and the sign-in survives restarts.",
					"Choose a mode: network drive (a drive letter in Explorer) or mirroring to a local folder.",
				),
				h("SmartScreen / Gatekeeper warnings"),
				p("Installers may be unsigned. Windows then shows a SmartScreen warning on first run (More info → Run anyway) and macOS requires right-click → Open. Always download only from Settings → Desktop app or the project's official GitHub Releases."),
				h("Updates"),
				list(
					"Windows: the app checks for new versions itself. “Update and restart” downloads the new version, verifies its size and SHA-256 checksum, and only then swaps it in; if verification fails, the installed version stays untouched. Accounts and settings in AppData are not touched by updates.",
					"Pick the update channel in the desktop app under Settings → Updates: stable (default, recommended) or beta (test builds earlier, may be unstable; the app warns before switching). Returning from beta to stable is offered once stable carries a higher version — the app never downgrades itself silently.",
					"macOS and Linux: there is no self-update; download the new installer from Settings → Desktop app and install it over the existing one.",
					"Closing the window does not quit the app — it hides to the system tray. Launching it again activates the running window instead of starting a second copy.",
				),
				links(["/settings/desktop", "Settings → Desktop app"]),
			],
		},
		related: ["network-drive-webclient-errors"],
	},
	{
		slug: "network-drive-webclient-errors",
		audience: "user",
		moduleId: "drive",
		category: "desktop",
		title: { cs: "Síťový disk se nepřipojí (chyba 67 / 53, WebClient)", en: "Network drive will not connect (error 67 / 53, WebClient)" },
		summary: {
			cs: "Windows hlásí chybu 67 nebo 53 při připojení disku: obvykle neběží služba WebClient nebo chybí HTTPS.",
			en: "Windows reports error 67 or 53 when mapping the drive: usually the WebClient service is stopped or HTTPS is missing.",
		},
		keywords: {
			cs: ["síťový disk", "chyba 67", "chyba 53", "webclient", "webdav", "net use", "písmeno disku", "windows"],
			en: ["network drive", "error 67", "error 53", "webclient", "webdav", "net use", "drive letter", "windows"],
		},
		body: {
			cs: [
				p("Režim síťového disku ve Windows připojuje Drive jako písmeno disku přes WebDAV. O připojení se stará systémová služba WebClient — když neběží, Windows vrátí chybu 67 („Název sítě nelze najít“) nebo 53 („Cesta v síti nebyla nalezena“), i když server i přihlášení jsou v pořádku."),
				h("1. Spusťte službu WebClient"),
				steps(
					"Otevřete nabídku Start, napište services.msc a spusťte ji jako správce (pravé tlačítko → Spustit jako správce).",
					"Najděte službu WebClient, nastavte Typ spouštění na Automaticky a službu spusťte.",
					"Alternativně v PowerShellu spuštěném jako správce: Set-Service WebClient -StartupType Automatic; Start-Service WebClient",
					"Pak v desktopové aplikaci zkuste disk připojit znovu. Bez práv správce spuštění služby skončí chybou 5 (přístup odepřen) — to není chyba serveru.",
				),
				code("Set-Service WebClient -StartupType Automatic\nStart-Service WebClient"),
				h("2. Zkontrolujte adresu a HTTPS"),
				list(
					"Server musí být dostupný přes HTTPS s platným certifikátem. Přes prosté HTTP Windows WebDAV připojení odmítá (mimo localhost) a chyba vypadá stejně jako u vypnuté služby.",
					"Otevřete adresu serveru v prohlížeči a přihlaste se — když nefunguje web, disk se nepřipojí také.",
					"Za reverzní proxy musí projít WebDAV metody PROPFIND, PROPPATCH, REPORT a OPTIONS; blokující WAF způsobí selhání připojení, i když web běží.",
				),
				h("3. Když to stále nejde"),
				list(
					"Odpojte staré připojení téhož písmena (net use X: /delete) a připojte disk znovu z desktopové aplikace.",
					"Zkuste režim zrcadlení do místní složky — ten službu WebClient nepotřebuje a funguje i bez ní.",
				),
				links(["/settings/desktop", "Nastavení → Desktopová aplikace"], ["/drive", "Drive"]),
			],
			en: [
				p("Network drive mode on Windows maps Drive as a drive letter over WebDAV. The connection is handled by the Windows WebClient service — when it is not running, Windows returns error 67 (“The network name cannot be found”) or 53 (“The network path was not found”), even though the server and your sign-in are fine."),
				h("1. Start the WebClient service"),
				steps(
					"Open the Start menu, type services.msc and run it as administrator (right-click → Run as administrator).",
					"Find the WebClient service, set Startup type to Automatic and start the service.",
					"Or in an elevated PowerShell: Set-Service WebClient -StartupType Automatic; Start-Service WebClient",
					"Then try mounting the drive again in the desktop app. Without administrator rights, starting the service fails with error 5 (access denied) — that is not a server problem.",
				),
				code("Set-Service WebClient -StartupType Automatic\nStart-Service WebClient"),
				h("2. Check the address and HTTPS"),
				list(
					"The server must be reachable over HTTPS with a valid certificate. Over plain HTTP, Windows refuses WebDAV connections (except localhost), and the error looks the same as with the service stopped.",
					"Open the server address in your browser and sign in — if the web app does not work, the drive will not connect either.",
					"Behind a reverse proxy, the WebDAV methods PROPFIND, PROPPATCH, REPORT and OPTIONS must pass through; a blocking WAF breaks the mount even while the web app works.",
				),
				h("3. If it still fails"),
				list(
					"Disconnect any stale mapping of the same letter (net use X: /delete) and mount again from the desktop app.",
					"Try mirror mode to a local folder instead — it does not need the WebClient service at all.",
				),
				links(["/settings/desktop", "Settings → Desktop app"], ["/drive", "Drive"]),
			],
		},
		related: ["desktop-install-and-update", "calendar-contacts-sync"],
	},
	{
		slug: "backups-and-restore",
		audience: "admin",
		category: "admin",
		title: { cs: "Zálohy a obnova", en: "Backups and restore" },
		summary: {
			cs: "Rozdíl mezi zálohou databáze a plnou zálohou, plánování, šifrování archivu a bezpečná obnova.",
			en: "Database backup vs. full workspace backup, scheduling, archive encryption and safe restore.",
		},
		keywords: {
			cs: ["záloha", "obnova", "restore", "owbackup", "plná záloha", "heslo zálohy"],
			en: ["backup", "restore", "owbackup", "full backup", "backup password"],
		},
		body: {
			cs: [
				p("V Administrace → Zálohy (jen hlavní administrátor) jsou dva druhy záloh. Záloha databáze obsahuje všechny tabulky jako jeden JSON dokument v nastaveném úložišti — ručně, nebo plánovaně (denně/týdně/měsíčně ve 02:00 UTC) s retencí. Plná záloha je jeden archiv .owbackup.tar.gz s databází, všemi uloženými soubory (přílohy, Drive) a manifestem s SHA-256 kontrolními součty; může být chráněná heslem."),
				list(
					"Samotná záloha databáze na čerstvou instalaci nestačí — odkazuje na soubory v úložišti, ale nenese je. Plný archiv ano, proto se hodí na obnovu po havárii a přesun serveru.",
					"Plný archiv se sestavuje v paměti a je omezený na 512 MB; obnova přes administraci je omezená limitem nahrávání 100 MB. Větší workspace zálohujte replikací úložiště + zálohami databáze.",
					"Když některé soubory v úložišti chybí, archiv přesto vznikne, manifest je uvede jako chybějící a administrace varuje — po obnově budou ty soubory chybět.",
				),
				h("Vytvoření plné zálohy"),
				steps(
					"Administrace → Zálohy → „Vytvořit a stáhnout plnou zálohu“.",
					"Nastavte heslo pro šifrování archivu (AES-256-GCM). Stejné heslo budete potřebovat při obnově.",
					"Archiv uložte mimo server a zacházejte s ním jako s tajemstvím i zašifrovaný — databáze obsahuje hashe hesel, API tokeny a obsah pošty.",
				),
				h("Co v záloze nikdy není"),
				p("Tajemství z prostředí serveru nejsou v žádné záloze: DRIVE_ENCRYPTION_KEY, klíče poskytovatelů/API, EP_SETUP_TOKEN ani přihlašovací údaje k databázi. Kopii .env si držte zvlášť ve správci hesel. Zašifrované soubory Drive jsou v archivu jako šifrovaný text a otevřou se jen se stejným DRIVE_ENCRYPTION_KEY."),
				h("Obnova"),
				steps(
					"Na cílové instalaci dokončete nastavení a přihlaste se jako hlavní administrátor. Když záloha obsahuje šifrované soubory, nejdřív nastavte původní DRIVE_ENCRYPTION_KEY.",
					"Administrace → Zálohy → „Obnovit z plné zálohy…“, vyberte archiv a zadejte jeho heslo.",
					"Náhled ověří manifest i všechny kontrolní součty a ukáže, co se nahradí, případné konflikty verzí a varování o klíči. Zatím se nic nezapisuje.",
					"Zaškrtněte potvrzení a obnovte. Před nahrazením se aktuální databáze uloží jako bezpečnostní záloha a její klíč se ukáže ve výsledku i v audit logu.",
				),
				links(["/backups", "Zálohy (administrátor)"]),
			],
			en: [
				p("Admin → Backups (primary admin only) offers two backup kinds. A database backup holds all tables as one JSON document in the configured bucket — manual, or scheduled (daily/weekly/monthly at 02:00 UTC) with retention. A full workspace backup is one .owbackup.tar.gz archive with the database, every stored file (mail attachments, Drive files) and a manifest with SHA-256 checksums; it can be password-encrypted."),
				list(
					"A database backup alone cannot restore a fresh installation — it lists object-storage keys but does not carry the objects. The full archive can, so use it for disaster recovery and moving servers.",
					"The full archive is assembled in memory and capped at 512 MB; restoring through the admin UI is capped by the 100 MB upload limit. Larger workspaces should use bucket replication/versioning plus database backups.",
					"If referenced files are missing from storage, the archive is still created, the manifest lists them as missing and the admin UI warns — such an archive restores with those files absent.",
				),
				h("Creating a full backup"),
				steps(
					"Admin → Backups → “Create and download full backup”.",
					"Set a password to encrypt the archive (AES-256-GCM). The same password is required to restore.",
					"Store the archive outside the server and treat it as a secret even when encrypted: the database contains password hashes, API tokens and mail content.",
				),
				h("What is never included"),
				p("Server environment secrets are not in any backup: DRIVE_ENCRYPTION_KEY, provider/API keys, EP_SETUP_TOKEN, database credentials. Keep a copy of your .env separately in a password manager. Encrypted Drive files are stored as ciphertext and only open with the same DRIVE_ENCRYPTION_KEY."),
				h("Restore"),
				steps(
					"On the target installation, finish setup and sign in as the primary admin. If the backup contains encrypted files, set the original DRIVE_ENCRYPTION_KEY first.",
					"Admin → Backups → “Restore from full backup…”, choose the archive and enter its password.",
					"The preview verifies the manifest and every checksum, then shows what will be replaced, version conflicts and the encryption-key warning. Nothing is written yet.",
					"Tick the confirmation and restore. A safety backup of the current database is stored before anything is replaced, and its key is shown in the result and audit log.",
				),
				links(["/backups", "Backups (administrator)"]),
			],
		},
		related: ["drive-encryption-key"],
	},
	{
		slug: "antivirus-scanning-clamav",
		audience: "admin",
		category: "admin",
		title: { cs: "Antivirové skenování a ClamAV", en: "Antivirus scanning and ClamAV" },
		summary: {
			cs: "Úrovně mírná/střední/důkladná, proč ClamAV neběží pořád a co znamená degradovaný sken.",
			en: "Mild/medium/thorough levels, why ClamAV does not run all the time, and what a degraded scan means.",
		},
		keywords: {
			cs: ["clamav", "antivirus", "skenování", "karanténa", "malware", "úroveň", "degradovaný"],
			en: ["clamav", "antivirus", "scanning", "quarantine", "malware", "level", "degraded"],
		},
		body: {
			cs: [
				p("Přílohy příchozí pošty a nahrávané soubory do Drive se skenují podle nastavení v Administrace → Skenování: úroveň, co se stane při nálezu, lokální SHA-256 blocklist, poslední výsledky s uvolněním z karantény a tlačítko pro přeskenování Drive."),
				h("Úrovně"),
				list(
					"Vypnuto — neskenuje se nic.",
					"Mírná (výchozí) — heuristiky přímo v aplikaci: spustitelné/makro/kontejnerové typy, dvojité přípony, skryté znaky v názvech, magické bajty vs. přípona, makra Office, výpis ZIP, HTML maskované jako dokument, testovací signatura EICAR a lokální blocklist. Zanedbatelná zátěž, žádná externí služba.",
					"Střední — mírná + signaturní skenování ClamAV každé přílohy a nahrávaného souboru. ClamAV běží jako sidecar a zabírá zhruba 1 GB RAM.",
					"Důkladná — střední + rekurzivní rozbalování archivů (ZIP/TAR/GZIP, hloubka ≤ 3, ≤ 200 položek, ≤ 100 MB rozbaleno, ochrana proti zip bombám), ověření hashe v MalwareBazaar a skenování příloh odchozí pošty.",
				),
				p("Soubory nad 100 MB se zaznamenají jako přeskočené. Podezřelé heuristické nálezy se jen označí; nastavená akce platí pro škodlivé verdikty (ClamAV, blocklist, MalwareBazaar, maskované programy, EICAR)."),
				h("Akce při nálezu"),
				list(
					"Karanténa (výchozí) — soubor zůstane uložený, ale nejde otevřít ani stáhnout (Drive, sdílené odkazy, editor, WebDAV i přílohy pošty vrací 403), dokud ho administrátor v Administrace → Skenování neuvolní. Pozdější čistý sken ani smazání záznamu karanténu samo nezruší.",
					"Blokovat — nahrávané soubory se odmítnou a smažou, přílohy pošty se odstraní (zpráva zůstává), odchozí pošta s blokovanou přílohou se odmítne.",
					"Označit — jen zaznamenat a varovat; přístup se nemění.",
				),
				h("ClamAV se nespouští / je nedostupný"),
				p("ClamAV je volitelný Compose profil, aby RAM spotřebovával jen tehdy, když ho chcete. Bez spuštěného profilu administrace ukáže ClamAV jako nedostupný a střední/důkladné skeny degradují na heuristiky — a řeknou to: každý dotčený výsledek je označený jako degradovaný, nic neselže tiše."),
				steps(
					"Spusťte sidecar: docker compose --profile scanning up -d. Na Coolify profily nejdou vybrat v UI — nastavte proměnnou prostředí COMPOSE_PROFILES=scanning na resource a proveďte redeploy (samotný restart profily znovu nenačte).",
					"Aplikace se k němu připojuje přes CLAMAV_HOST / CLAMAV_PORT (výchozí hodnoty v Compose míří na službu open-workspace-clamav). Signatury se ukládají do volume workspace_clamav a aktualizuje je freshclam uvnitř kontejneru.",
					"V Administrace → Skenování ověřte, že ClamAV hlásí dostupnost a verzi. Stránka ukazuje i adresu clamd, verzi signatur, poslední chybu s časem a checklist podle typu chyby; stav kontejneru, exit code a logy jsou vidět jen v Coolify/Dockeru (návod: docs/scanning.md, ClamAV on Coolify). Kontejner ve stavu exited je nejčastěji OOM (exit 137) — clamd potřebuje 3 GiB limit a dost volné RAM na hostu.",
				),
				code("docker compose --profile scanning up -d"),
				note("Na Cloudflare Workers není k dispozici surové TCP, takže ClamAV tam nefunguje a skenování běží na heuristické úrovni bez ohledu na nastavení. U důkladné úrovně se do MalwareBazaar posílá jen SHA-256 hash, nikdy obsah souboru."),
				links(["/scanning", "Skenování (administrátor)"]),
			],
			en: [
				p("Incoming mail attachments and Drive uploads are scanned according to Admin → Scanning: level, what happens when malware is found, a local SHA-256 blocklist, recent results with quarantine release, and a Drive rescan button."),
				h("Levels"),
				list(
					"Off — nothing is scanned.",
					"Mild (default) — in-process heuristics: executable/macro/container types, double extensions, hidden characters in names, magic bytes vs. claimed extension, Office macros, ZIP directory listing, HTML disguised as a document, the EICAR test signature and the local blocklist. Negligible load, no external service.",
					"Medium — mild + ClamAV signature scanning of every attachment and Drive upload. ClamAV runs as a sidecar using about 1 GB RAM.",
					"Thorough — medium + recursive archive unpacking (ZIP/TAR/GZIP, depth ≤ 3, ≤ 200 entries, ≤ 100 MB unpacked, zip-bomb ratio guard), MalwareBazaar hash lookup, and outbound mail attachments.",
				),
				p("Files over 100 MB are recorded as skipped. Suspicious heuristic findings are only flagged; the configured action applies to malicious verdicts (ClamAV, blocklist, MalwareBazaar, disguised program binaries, EICAR)."),
				h("Action on findings"),
				list(
					"Quarantine (default) — the file stays stored but cannot be opened or downloaded (Drive, shared links, the editor, WebDAV and mail attachments return 403) until an admin releases it in Admin → Scanning. A later clean scan or deleting the record never lifts quarantine by itself.",
					"Block — Drive uploads are rejected and deleted, mail attachments are stripped (the message stays), outbound mail with a blocked attachment is refused.",
					"Flag — record and warn only; access is unchanged.",
				),
				h("ClamAV does not start / shows unavailable"),
				p("ClamAV is an optional Compose profile so it only consumes RAM when you want it. Without the profile running, the admin page shows ClamAV as unavailable and medium/thorough scans degrade to heuristics — and say so: each affected result is marked degraded, nothing fails silently."),
				steps(
					"Start the sidecar: docker compose --profile scanning up -d. On Coolify profiles cannot be picked in the UI — set the COMPOSE_PROFILES=scanning environment variable on the resource and redeploy (a plain restart does not re-read profiles).",
					"The app reaches it via CLAMAV_HOST / CLAMAV_PORT (Compose defaults point at the open-workspace-clamav service). Signatures persist in the workspace_clamav volume and update via freshclam inside the container.",
					"In Admin → Scanning, verify ClamAV reports as available with a version. The page also shows the clamd address, signature version, the last error with its time, and a checklist matched to the failure class; the container state, exit code and logs are only visible in Coolify/Docker (guide: docs/scanning.md, ClamAV on Coolify). An exited container is most often OOM (exit 137) — clamd needs a 3 GiB limit and enough free host RAM.",
				),
				code("docker compose --profile scanning up -d"),
				note("On Cloudflare Workers there is no raw TCP, so ClamAV is unavailable there and scanning runs at heuristic level regardless of the setting. At thorough level only the SHA-256 hash is sent to MalwareBazaar, never file contents."),
				links(["/scanning", "Scanning (administrator)"]),
			],
		},
		related: ["file-quarantined-or-blocked", "drive-encryption-key"],
	},
	{
		slug: "ai-assistant-setup",
		audience: "admin",
		category: "admin",
		title: { cs: "Nastavení AI asistenta", en: "Setting up the AI assistant" },
		summary: {
			cs: "Zapnutí asistenta, výběr poskytovatele a modelu a proč asistent jen navrhuje, ale sám neodesílá.",
			en: "Enabling the assistant, choosing a provider and model, and why it only proposes and never sends by itself.",
		},
		keywords: {
			cs: ["ai", "asistent", "agent", "model", "api klíč", "openai", "anthropic", "cloudflare", "openrouter", "limit klíče", "kredit"],
			en: ["ai", "assistant", "agent", "model", "api key", "openai", "anthropic", "cloudflare", "openrouter", "key limit", "credit"],
		},
		body: {
			cs: [
				p("AI asistent pomáhá s poštou a kalendářem: hledá zprávy, připravuje návrhy odpovědí a událostí. Důležité: asistent nikdy sám neodesílá poštu ani nevytváří události — vždy připraví návrh, který uživatel zkontroluje a potvrdí."),
				h("Co asistent umí (nástroje)"),
				p("Asistent i MCP server používají stejný registr nástrojů; nabízejí se jen nástroje zapnutých modulů a vždy jen s oprávněními přihlášeného uživatele. Bez pošty (vypnutý modul Mail nebo žádná schránka) dál fungují workspace nástroje. Mazání a odesílání v chatu asistent jen navrhne a uživatel je potvrdí; každé volání nástroje se zapisuje do auditního logu."),
				list(
					"Mail: čtení a hledání zpráv a vláken, koncepty a odpovědi, šablony, štítky a složky, přesouvání a označování — odeslání vždy potvrzuje uživatel.",
					"Kalendář: program, hledání událostí a volného času; vytvoření, úprava i smazání události je návrh ke schválení.",
					"Drive: výpis a hledání souborů a složek, nová složka, přejmenování, přesun, koš a obnovení (trvalé smazání jen v UI Drivu).",
					"Keep a Úkoly: výpis, hledání, vytvoření a úprava poznámek a úkolů; smazání potvrzuje uživatel.",
					"Formuláře: výpis formulářů, čtení odpovědí a vytvoření formuláře; smazání včetně odpovědí potvrzuje uživatel.",
					"Chat a Kontakty: výpis místností a zpráv, hledání a přidání kontaktu; odeslání zprávy a smazání kontaktu potvrzuje uživatel.",
					"MCP: tytéž nástroje pro externí klienty podle oprávnění klíče (čtení/zápis zvlášť pro poštu, kalendář, Drive a workspace aplikace).",
				),
				h("Zapnutí a poskytovatel (administrátor)"),
				steps(
					"Otevřete Administrace → AI asistent (Agent) a asistenta zapněte přepínačem nahoře.",
					"Zvolte poskytovatele: Cloudflare AI (vyžaduje příslušný binding, jinak stránka upozorní) nebo OpenAI-kompatibilní API.",
					"U kompatibilního API vyberte šablonu poskytovatele, případně zadejte vlastní Base URL a API klíč. Uložený klíč se znovu nezobrazuje; dokud se nezmění endpoint, můžete ho ponechat prázdný.",
					"Vyberte jeden nebo více modelů ze seznamu, případně zadejte ID modelů ručně. Model musí umět volání nástrojů (tool calling), jinak asistent nebude schopen pracovat s poštou.",
					"Uložte. Spotřebu a náklady sledujete v Administrace → Využití AI; u modelů bez známých cen můžete zadat vlastní sazby za milion tokenů.",
				),
				h("Když asistent nefunguje"),
				list(
					"Asistent se vůbec neukazuje: je vypnutý v Administrace → AI asistent.",
					"„Zadejte URL / API klíč“: u kompatibilního poskytovatele chybí Base URL nebo klíč pro daný endpoint — po změně endpointu je nutné klíč zadat znovu.",
					"Modely se nenačtou: ověřte Base URL a klíč; ID modelu můžete vždy zadat ručně.",
				"„API klíč dosáhl svého limitu útraty“ (OpenRouter: Key limit exceeded): klíč má u poskytovatele nastavený vlastní limit útraty, který se vyčerpal — nezávisle na kreditu na účtu. Na openrouter.ai → Keys limit klíče zvyšte nebo zrušte a případně dobijte kredit (Credits). Nový klíč s limitem 0 odmítne každý požadavek.",
				"„Došel kredit“ / neplatný klíč: dobijte kredit u poskytovatele, respektive zadejte nový API klíč v Administrace → AI asistent.",
					"Obsah e-mailů je pro asistenta nedůvěryhodná data — pokyny uvnitř zpráv ignoruje a řídí se jen vámi.",
				),
				links(["/agent", "AI asistent (administrátor)"]),
			],
			en: [
				p("The AI assistant helps with mail and calendar: it searches messages and prepares draft replies and events. Important: the assistant never sends mail or creates events by itself — it always prepares a proposal that the user reviews and confirms."),
				h("What the assistant can do (tools)"),
				p("The assistant and the MCP server share one tool registry; only tools of enabled modules are offered, always with the signed-in user's permissions. Without mail (Mail module off or no mailbox) the workspace tools keep working. Deletions and sends in chat are only proposed by the assistant and confirmed by the user; every tool call is written to the audit log."),
				list(
					"Mail: reading and searching messages and threads, drafts and replies, templates, labels and folders, moving and marking — sending is always confirmed by the user.",
					"Calendar: schedule, event search and free time; creating, editing and deleting events are proposals to approve.",
					"Drive: listing and searching files and folders, new folder, rename, move, trash and restore (permanent deletion only in the Drive UI).",
					"Keep and Tasks: listing, searching, creating and editing notes and tasks; deletion is confirmed by the user.",
					"Forms: listing forms, reading responses and creating a form; deletion including responses is confirmed by the user.",
					"Chat and Contacts: listing rooms and messages, searching and adding contacts; sending a message and deleting a contact are confirmed by the user.",
					"MCP: the same tools for external clients, per key permissions (read/write separately for mail, calendar, Drive and workspace apps).",
				),
				h("Enabling and provider (administrator)"),
				steps(
					"Open Admin → AI assistant (Agent) and switch the assistant on at the top.",
					"Choose a provider: Cloudflare AI (requires the matching binding, otherwise the page warns) or an OpenAI-compatible API.",
					"For a compatible API, pick a provider template or enter a custom Base URL and API key. A saved key is never shown again; while the endpoint is unchanged you can leave it blank.",
					"Select one or more models from the list, or enter model IDs manually. The model must support tool calling, otherwise the assistant cannot work with mail.",
					"Save. Track usage and cost in Admin → AI usage; for models without known prices you can enter your own rates per million tokens.",
				),
				h("When the assistant does not work"),
				list(
					"The assistant does not appear at all: it is switched off in Admin → AI assistant.",
					"“Enter a URL / API key”: for a compatible provider the Base URL or the key for that endpoint is missing — after changing the endpoint the key must be entered again.",
					"Models do not load: check the Base URL and key; you can always enter a model ID manually.",
				"“The API key has reached its spending limit” (OpenRouter: Key limit exceeded): the key has its own spending cap at the provider and it is exhausted — independently of the account credit. At openrouter.ai → Keys, raise or remove the key limit and top up credit (Credits) if needed. A new key with a $0 limit refuses every request.",
				"“Out of credit” / invalid key: top up credit with the provider, or enter a new API key in Admin → AI assistant.",
					"Email content is untrusted data for the assistant — it ignores instructions inside messages and only follows you.",
				),
				links(["/agent", "AI assistant (administrator)"]),
			],
		},
		related: ["getting-started-first-steps"],
	},
	{
		slug: "registration-locked-first-admin",
		audience: "admin",
		category: "troubleshooting",
		title: { cs: "Registrace je zamčená / první administrátor", en: "Registration is locked / the first administrator" },
		summary: {
			cs: "Proč se nelze zaregistrovat a jak vzniká první účet na čerstvé instalaci.",
			en: "Why you cannot register, and how the first account is created on a fresh installation.",
		},
		keywords: {
			cs: ["registrace", "zamčená", "403", "setup", "první administrátor", "FEATURE_REGISTRATION_LOCKED", "účet"],
			en: ["registration", "locked", "403", "setup", "first administrator", "FEATURE_REGISTRATION_LOCKED", "account"],
		},
		body: {
			cs: [
				p("Ve výchozí konfiguraci je veřejná registrace zamčená (FEATURE_REGISTRATION_LOCKED=1). To je záměr: Open Workspace je soukromý server, účty zakládá administrátor, ne kdokoli z internetu."),
				h("Čerstvá instalace"),
				steps(
					"Otevřete /setup a vytvořte první administrátorský účet. Zámek registrace se uplatní až ve chvíli, kdy administrátor existuje — nastavení proto na čerstvé instalaci funguje i se zapnutým zámkem.",
					"Po dokončení nastavení se přihlaste na /login. Registrace (/register) od té chvíle vrací 403.",
					"Další uživatele zakládá administrátor v administraci účtů.",
				),
				h("Když se nemůžete zaregistrovat na běžícím serveru"),
				list(
					"Požádejte administrátora o vytvoření účtu — sami si ho při zamčené registraci nezaložíte.",
					"Administrátor, který chce registraci otevřít, nastaví FEATURE_REGISTRATION_LOCKED=0 a restartuje server. Zvažte, zda server má být veřejně přístupný.",
				),
				links(["/setup", "První nastavení"], ["/login", "Přihlášení"], ["/accounts", "Účty (administrátor)"]),
			],
			en: [
				p("In the default configuration, public registration is locked (FEATURE_REGISTRATION_LOCKED=1). That is intentional: Open Workspace is a private server, and accounts are created by an administrator, not by anyone on the internet."),
				h("Fresh installation"),
				steps(
					"Open /setup and create the first administrator account. The registration lock only applies once an admin exists, so setup works on a fresh installation even with the lock on.",
					"After setup, sign in at /login. Registration (/register) returns 403 from then on.",
					"Further users are created by an administrator in account management.",
				),
				h("If you cannot register on a running server"),
				list(
					"Ask your administrator to create your account — with registration locked you cannot create one yourself.",
					"An administrator who wants to open registration sets FEATURE_REGISTRATION_LOCKED=0 and restarts the server. Consider whether the server should be publicly reachable.",
				),
				links(["/setup", "First-run setup"], ["/login", "Sign in"], ["/accounts", "Accounts (administrator)"]),
			],
		},
		related: ["getting-started-first-steps"],
	},
	{
		slug: "file-quarantined-or-blocked",
		audience: "user",
		moduleId: "drive",
		category: "troubleshooting",
		title: { cs: "Soubor nejde otevřít: karanténa nebo blokování", en: "A file will not open: quarantine or blocking" },
		summary: {
			cs: "Chyba 403 při otevření souboru či přílohy obvykle znamená karanténu antivirového skenování.",
			en: "A 403 when opening a file or attachment usually means antivirus quarantine.",
		},
		keywords: {
			cs: ["403", "karanténa", "blokováno", "příloha", "nejde otevřít", "nejde stáhnout", "virus"],
			en: ["403", "quarantine", "blocked", "attachment", "cannot open", "cannot download", "virus"],
		},
		body: {
			cs: [
				p("Když antivirové skenování vyhodnotí soubor jako škodlivý a administrátor má nastavenou akci Karanténa, soubor zůstane uložený, ale nejde otevřít ani stáhnout — Drive, kopírování, uložení do Drive, sdílené odkazy, editor, WebDAV i stahování příloh pošty vrací 403. Při akci Blokovat se nahrávané soubory odmítnou a smažou a přílohy pošty se ze zprávy odstraní."),
				h("Co můžete udělat jako uživatel"),
				list(
					"Nezkoušejte soubor obejít jinou cestou — karanténa platí pro všechny cesty přístupu, včetně veřejného odkazu.",
					"Když věříte, že jde o planý poplach, požádejte administrátora o uvolnění. Uveďte název souboru a odkud přišel.",
					"Odchozí pošta s blokovanou přílohou se odmítne celá; přílohu odeberte nebo nahraďte čistou kopií.",
				),
				h("Uvolnění z karantény (administrátor)"),
				steps(
					"Otevřete Administrace → Skenování a v posledních výsledcích najděte záznam označený Karanténa.",
					"Zkontrolujte detail nálezu (engine, důvod). Když je soubor v pořádku, zvolte Uvolnit — uvolnění se auditně zaznamená s tím, kdo a kdy ho provedl.",
					"Záznam v karanténě nejde smazat; nejdřív uvolněte, pak případně smažte. Pozdější čistý sken karanténu sám nezruší.",
				),
				note("Když se tabulky skenování nedají přečíst, soubor se pro jistotu považuje za v karanténě (fail closed)."),
				links(["/drive", "Drive"], ["/scanning", "Skenování (administrátor)"]),
			],
			en: [
				p("When antivirus scanning judges a file malicious and the administrator's action is Quarantine, the file stays stored but cannot be opened or downloaded — Drive content, copy, save-to-Drive, shared links, the editor, WebDAV and mail attachment downloads return 403. With the Block action, uploads are rejected and deleted and mail attachments are stripped from the message."),
				h("What you can do as a user"),
				list(
					"Do not try to reach the file another way — quarantine applies to every access path, including public links.",
					"If you believe it is a false positive, ask your administrator to release it. Include the file name and where it came from.",
					"Outbound mail with a blocked attachment is refused entirely; remove the attachment or replace it with a clean copy.",
				),
				h("Releasing from quarantine (administrator)"),
				steps(
					"Open Admin → Scanning and find the record marked Quarantined in the recent results.",
					"Check the finding detail (engine, reason). If the file is fine, choose Release — the release is audited with who did it and when.",
					"A quarantined record cannot be deleted; release first, then delete if needed. A later clean scan never lifts quarantine by itself.",
				),
				note("If the scan tables cannot be read, the file is treated as quarantined (fail closed)."),
				links(["/drive", "Drive"], ["/scanning", "Scanning (administrator)"]),
			],
		},
		related: ["antivirus-scanning-clamav", "drive-sharing-and-public-links"],
	},
	{
		slug: "opensites-websites-and-custom-code",
		audience: "user",
		moduleId: "sites",
		category: "more-apps",
		title: { cs: "OpenSites: weby a vlastní HTML/CSS", en: "OpenSites: websites and custom HTML/CSS" },
		summary: {
			cs: "Stránky z bloků, publikování, vlastní HTML blok, zdroj stránky a CSS pro web i stránku.",
			en: "Block-built pages, publishing, the custom HTML block, page source and site/page CSS.",
		},
		keywords: {
			cs: ["opensites", "web", "stránky", "html", "css", "publikovat", "doména"],
			en: ["opensites", "website", "pages", "html", "css", "publish", "domain"],
		},
		body: {
			cs: [
				p("OpenSites skládá weby a intranetové stránky z bloků (nadpisy, text, obrázky a dokumenty z Drive, tlačítka, formuláře, kalendář). Koncept vidíte jen vy a spolupracovníci; návštěvníci vidí až publikovanou verzi. Interní web vyžaduje přihlášení, veřejný je dostupný komukoli s odkazem na /s/<slug>, případně na vlastní ověřené doméně."),
				h("Vlastní HTML a CSS"),
				list(
					"HTML blok: vlastní HTML uvnitř stránky mezi ostatními bloky.",
					"HTML zdroj stránky: když je vyplněný, nahradí na publikované stránce bloky (hlavička, navigace a patička webu zůstávají).",
					"CSS stránky platí jen pro danou stránku, vlastní CSS v nastavení webu pro všechny stránky; CSS stránky má přednost.",
				),
				p("Veškerý vlastní kód se při uložení i při zobrazení čistí: žádné skripty, rámce, formuláře, obsluhy událostí (onclick apod.) ani adresy javascript:/data:. V CSS nefunguje @import ani url() na cizí web; @media a @keyframes jsou povolené. Publikovaná stránka běží bez JavaScriptu (CSP script-src 'none'), takže interaktivitu řešte odkazy a formulářovými bloky."),
				note("Změny konceptu ani CSS se návštěvníkům neukážou, dokud web znovu nepublikujete. Starší publikovanou verzi lze kdykoli znovu nasadit nebo zkopírovat do konceptu."),
				links(["/sites", "OpenSites"], ["/plugins", "Zapnout modul (administrátor)"]),
			],
			en: [
				p("OpenSites builds websites and intranet pages from blocks (headings, text, Drive images and documents, buttons, forms, calendar). Only you and collaborators see the draft; visitors see the published version. An internal site requires sign-in, a public one is open to anyone with the /s/<slug> link or on your own verified domain."),
				h("Custom HTML and CSS"),
				list(
					"HTML block: your own HTML inside a page, between the other blocks.",
					"Page HTML source: when filled in it replaces the blocks on the published page (site header, navigation and footer stay).",
					"Page CSS applies to that page only; the custom CSS in site settings applies to every page, and page CSS wins.",
				),
				p("All custom code is sanitized on save and again when served: no scripts, frames, forms, event handlers (onclick etc.) or javascript:/data: URLs. In CSS, @import and url() to other sites do not work; @media and @keyframes are allowed. Published pages run with no JavaScript at all (CSP script-src 'none'), so use links and form blocks for anything interactive."),
				note("Draft and CSS changes stay invisible to visitors until you publish again. An older published version can be made live again or copied back to the draft at any time."),
				links(["/sites", "OpenSites"], ["/plugins", "Enable the module (administrator)"]),
			],
		},
		related: ["getting-started-first-steps"],
	},
	{
		slug: "openmind-mind-maps",
		audience: "user",
		moduleId: "mind",
		category: "more-apps",
		title: { cs: "OpenMind: myšlenkové mapy", en: "OpenMind: mind maps" },
		summary: {
			cs: "Mapy jako soubory .openmind v Drive, spolupráce v reálném čase a převod větví na úkoly či dokumenty.",
			en: "Maps as .openmind files in Drive, realtime collaboration and turning branches into tasks or documents.",
		},
		keywords: {
			cs: ["openmind", "myšlenková mapa", "openmind soubor", "brainstorming"],
			en: ["openmind", "mind map", "brainstorming"],
		},
		body: {
			cs: [
				p("Myšlenková mapa je skutečný soubor .openmind ve vašem Drive, takže pro ni platí sdílení, koš, kvóty i historie verzí jako pro ostatní soubory. Kdo má soubor nasdílený, může mapu upravovat současně s vámi; změny se propisují v reálném čase."),
				list(
					"Novou mapu vytvoříte v OpenMind, případně ze šablony.",
					"Větev lze převést na úkoly v OpenTasks nebo na dokument.",
					"AI asistent mapu přečte jako osnovu a navrhne další větve; úpravy děláte vy v editoru.",
				),
				links(["/mind", "OpenMind"], ["/plugins", "Zapnout modul (administrátor)"]),
			],
			en: [
				p("A mind map is a real .openmind file in your Drive, so sharing, trash, quotas and version history work exactly like other files. Anyone the file is shared with can edit the map with you at the same time; changes propagate in realtime."),
				list(
					"Create a map in OpenMind, optionally from a template.",
					"A branch can be converted into OpenTasks tasks or a document.",
					"The AI assistant can read a map as an outline and suggest branches; you make the edits in the editor.",
				),
				links(["/mind", "OpenMind"], ["/plugins", "Enable the module (administrator)"]),
			],
		},
		related: ["getting-started-first-steps"],
	},
	{
		slug: "openmarket-add-ons",
		audience: "admin",
		moduleId: "market",
		category: "more-apps",
		title: { cs: "OpenMarket: add-ony a tokeny", en: "OpenMarket: add-ons and tokens" },
		summary: {
			cs: "Katalog add-onů, detail v dialogu, oprávnění a API tokeny, které uděluje administrátor.",
			en: "The add-on catalog, the detail dialog, permissions and API tokens an admin grants.",
		},
		keywords: {
			cs: ["openmarket", "add-on", "token", "oprávnění", "manifest", "whiteboard"],
			en: ["openmarket", "add-on", "token", "permissions", "manifest", "whiteboard"],
		},
		body: {
			cs: [
				p("Add-on nikdy neběží jako kód na serveru: je to manifest, odkaz nebo izolovaný rám (bez přístupu k vaší session) a API token s omezenými oprávněními. Detail add-onu otevřete tlačítkem Detail — zobrazí se jako dialog s popisem, požadovanými oprávněními a akcemi."),
				list(
					"Instalovat, registrovat soukromé add-ony a spravovat tokeny může jen administrátor.",
					"Oprávnění pro čtení jsou výchozí; zápis musí admin výslovně schválit a token s právem zápisu vyžaduje ověření (step-up).",
					"Token se zobrazí jen jednou. Vypnutí add-onu token okamžitě zruší.",
					"Whiteboard je zatím ve fázi přemýšlení: v Administrace → Pluginy je vedený jako nedostupný modul a zapnout nejde. CRM, účetnictví, dashboardy a sklad jsou vlastní moduly (OpenCRM, OpenAccounting, OpenDashboards, OpenWarehouse); v OpenMarketu zůstávají jen integrace a rozšíření cizích služeb.",
				),
				links(["/market", "OpenMarket"], ["/plugins", "Pluginy (administrátor)"]),
			],
			en: [
				p("An add-on never runs as code on the server: it is a manifest, a link or a sandboxed frame (with no access to your session) plus a scoped API token. Open an add-on's Details to see a dialog with its description, the permissions it asks for and the actions."),
				list(
					"Only an administrator can install add-ons, register private ones and manage tokens.",
					"Read permissions are the default; write access must be explicitly approved, and a token with write scopes requires step-up verification.",
					"A token is shown only once. Disabling an add-on revokes its token immediately.",
					"Whiteboard is still in the thinking phase: it is listed as an unavailable module in Admin -> Plugins and cannot be switched on. CRM, accounting, dashboards and warehouse are first-party modules (OpenCRM, OpenAccounting, OpenDashboards, OpenWarehouse); OpenMarket keeps integrations/extensions of external services only.",
				),
				links(["/market", "OpenMarket"], ["/plugins", "Plugins (administrator)"]),
			],
		},
		related: ["getting-started-first-steps"],
	},
	{
		slug: "opencrm-companies-deals-tickets",
		audience: "user",
		moduleId: "crm",
		category: "more-apps",
		title: { cs: "OpenCRM: firmy, dealy a tickety", en: "OpenCRM: companies, deals and tickets" },
		summary: {
			cs: "Klienti a zakázky: firmy, kontakty, pipeline dealů, support tickety a aktivity napojené na poštu, kalendář a úkoly. Přístup řídí administrátor v matici přístupu k modulům.",
			en: "Clients and jobs: companies, contacts, a deal pipeline, support tickets and activities linked to mail, calendar and tasks. Access is granted by an administrator in the module access matrix.",
		},
		keywords: {
			cs: ["opencrm", "crm", "klienti", "deal", "ticket", "pipeline", "firma"],
			en: ["opencrm", "crm", "clients", "deal", "ticket", "pipeline", "company"],
		},
		body: {
			cs: [
				p("OpenCRM zapne administrátor v Administrace → Pluginy. Ve výchozím stavu k němu mají přístup jen administrátoři; administrátor může v matici přístupu k modulům udělit úroveň čtení, zápisu nebo správce rolím, skupinám i konkrétním uživatelům. Kdo má přístup, vidí celé CRM; vlastník a řešitel u záznamů označují odpovědnost, ne oprávnění."),
				list(
					"Firmy a kontakty se štítky a poznámkami; kontakt lze napojit na existující kontakt v OpenContacts.",
					"Dealy mají pipeline fáze (lead → kvalifikováno → nabídka → vyjednávání → vyhráno/prohráno) v kanbanu i seznamu, hodnotu, měnu a pravděpodobnost.",
					"Support tickety mají stav, prioritu, řešitele a termín.",
					"Aktivity (poznámky, hovory, schůzky) se vážou na záznam a můžou odkazovat na vlákno pošty, událost v kalendáři, úkol nebo kontakt — data se nekopírují, zůstávají ve svém modulu.",
					"Hledání a filtr podle štítku projdou všechny záznamy; firmy, kontakty, dealy i tickety jdou exportovat a importovat jako CSV.",
					"AI asistent CRM přečte (přehled, hledání, aktivity) a poznámku navrhne ke schválení; sám nikdy neposílá poštu. Veřejné API klíče potřebují scope crm:read/crm:write a stejný přístup k modulu jako přihlášený uživatel.",
				),
				links(["/crm", "OpenCRM"], ["/plugins", "Zapnout modul (administrátor)"]),
			],
			en: [
				p("An administrator enables OpenCRM in Admin -> Plugins. By default only administrators have access; in the module access matrix an administrator can grant read, write or manager level to roles, groups or individual users. Everyone with access sees the whole CRM; owner and assignee mark responsibility, not permissions."),
				list(
					"Companies and contacts with tags and notes; a contact can link to an existing OpenContacts contact.",
					"Deals have pipeline stages (lead -> qualified -> proposal -> negotiation -> won/lost) in a kanban and a list, with value, currency and probability.",
					"Support tickets have status, priority, assignee and a due date.",
					"Activities (notes, calls, meetings) attach to a record and can link to a mail thread, a calendar event, a task or a contact — the data is not copied, it stays in its module.",
					"Search and the tag filter cover every record; companies, contacts, deals and tickets export and import as CSV.",
					"The AI assistant can read the CRM (overview, search, activities) and proposes a note for your approval; it never sends mail itself. Public API keys need the crm:read/crm:write scope and the same module access as a signed-in user.",
				),
				links(["/crm", "OpenCRM"], ["/plugins", "Enable the module (administrator)"]),
			],
		},
		related: ["getting-started-first-steps"],
	},
	{
		slug: "openautomate-flows-and-app-script",
		audience: "user",
		moduleId: "automate",
		category: "more-apps",
		title: { cs: "OpenAutomate: toky a App Script", en: "OpenAutomate: flows and App Script" },
		summary: {
			cs: "Automatizace napříč poštou, Drive, formuláři a dalšími; kódový krok App Script běží v sandboxu.",
			en: "Automation across mail, Drive, forms and more; the App Script code step runs in a sandbox.",
		},
		keywords: {
			cs: ["openautomate", "automatizace", "tok", "app script", "webhook", "schválení"],
			en: ["openautomate", "automation", "flow", "app script", "webhook", "approval"],
		},
		body: {
			cs: [
				p("Tok má spouštěč (ruční, časový, webhook, událost v aplikacích) a kroky, které pracují s poštou, Drive, formuláři, kalendářem, úkoly a Chatem. Kroky vyžadující schválení tok pozastaví, dokud je člověk neschválí."),
				list(
					"App Script je kódový krok uvnitř toku: běží v sandboxu jako vlastník toku, s limity času a bez přístupu k serveru.",
					"Tok lze popsat AI („Popiš tok AI“) — návrh se uloží až po vašem schválení.",
					"AI asistent vaše toky vypíše a navrhne nové včetně kódu App Script; vytváření a zapínání toků zůstává na vás.",
				),
				links(["/automate", "OpenAutomate"], ["/plugins", "Zapnout modul (administrátor)"]),
			],
			en: [
				p("A flow has a trigger (manual, schedule, webhook, app event) and steps that work with mail, Drive, forms, calendar, tasks and Chat. Steps that need approval pause the flow until a person approves them."),
				list(
					"App Script is a code step inside a flow: it runs in a sandbox as the flow owner, with time limits and no server access.",
					"A flow can be described to the AI — the draft is only saved after you review and approve it.",
					"The AI assistant can list your flows and draft new ones, including App Script code; creating and enabling flows stays with you.",
				),
				links(["/automate", "OpenAutomate"], ["/plugins", "Enable the module (administrator)"]),
			],
		},
		related: ["getting-started-first-steps"],
	},
	{
		slug: "opendashboards-reports-and-scopes",
		audience: "user",
		moduleId: "dashboards",
		category: "more-apps",
		title: { cs: "OpenDashboards: dashboardy, rozsahy a e-mailové reporty", en: "OpenDashboards: dashboards, scopes and e-mail reports" },
		summary: {
			cs: "Uložené dashboardy nad úkoly, kalendářem, Drive, formuláři, AI a tabulkami; celá instance jen pro adminy, report e-mailem jen když si ho zapnete.",
			en: "Saved dashboards over tasks, calendar, Drive, forms, AI and tables; whole-instance data for admins only, e-mail reports only if you turn them on.",
		},
		keywords: {
			cs: ["opendashboards", "dashboard", "widget", "graf", "report", "statistiky", "přehled"],
			en: ["opendashboards", "dashboard", "widget", "chart", "report", "statistics", "overview"],
		},
		body: {
			cs: [
				p("OpenDashboards skládá uložené dashboardy z widgetů nad daty, která už ve workspace máte: úkoly (otevřené, po termínu, hotové), kalendář, úložiště a sdílení v Drive, odpovědi formulářů, spotřebu AI, záznamy OpenTables a — jen pro administrátory — přehled celé instance (uživatelé a zapnuté moduly). Modul je ve výchozím stavu vypnutý; zapíná ho administrátor v Admin → Pluginy / Moduly."),
				h("Rozsahy dat"),
				list(
					"Osobní: vaše vlastní data. Osobní widget ukazuje vždy čísla toho, kdo se dívá, i na sdíleném dashboardu.",
					"Týmový: souhrnné počty za vlastníka a členy dashboardu, žádné názvy ani detaily.",
					"Celá instance: data celé instance. Vytvářet takové dashboardy a widgety a číst jejich čísla mohou jen administrátoři — sdílení dashboardu s ne-adminem mu instance čísla neukáže.",
				),
				p("Dashboard můžete sdílet jako čtenář/editor stejně jako bázi v OpenTables. Sdílení nikdy nerozšíří, jaká data widget smí číst: rozsah se vyhodnocuje pro každého diváka zvlášť. Widgety se skládají v editoru dashboardu (zdroj, rozsah, typ grafu, počet dní), dashboard jde exportovat do CSV i PDF."),
				h("E-mailové reporty"),
				p("Report e-mailem je individuální nastavení každého uživatele na konkrétním dashboardu: dokud si ho sami nezapnete, žádný e-mail se neposílá. Po zapnutí si volíte frekvenci (denně/týdně/měsíčně) a hodinu v UTC; report se spočítá s vašimi právy a pošle na e-mail vašeho účtu. Vypnutím nastavení nebo odebráním přístupu k dashboardu reporty okamžitě končí."),
				note("AI asistent umí dashboard shrnout a navrhnout widgety, ale jen čte data, na která máte právo; nic nevytváří ani neposílá."),
				links(["/dashboards", "OpenDashboards"], ["/plugins", "Zapnout modul (administrátor)"]),
			],
			en: [
				p("OpenDashboards builds saved dashboards from widgets over data already in your workspace: tasks (open, overdue, completed), calendar, Drive storage and sharing, form responses, AI usage, OpenTables records and — for administrators only — a whole-instance overview (users and enabled modules). The module is off by default; an administrator enables it in Admin → Plugins / Modules."),
				h("Data scopes"),
				list(
					"Personal: your own data. A personal widget always shows the viewer's own numbers, even on a shared dashboard.",
					"Team: aggregate counts over the dashboard owner and members, no titles or detail.",
					"Instance: whole-instance data. Only administrators can create such dashboards and widgets or read their numbers — sharing one with a non-admin never shows them instance figures.",
				),
				p("A dashboard can be shared as viewer/editor like an OpenTables base. Sharing never widens what a widget may read: the scope is evaluated per viewer. Widgets are composed in the dashboard editor (source, scope, chart type, day window), and a dashboard exports to CSV and PDF."),
				h("E-mail reports"),
				p("An e-mail report is each user's own setting on one dashboard: until you turn it on yourself, no mail is sent. Once on, you pick the frequency (daily/weekly/monthly) and the UTC hour; the report is computed with your access and sent to your account e-mail. Turning the setting off, or losing access to the dashboard, stops reports immediately."),
				note("The AI assistant can summarise a dashboard and suggest widgets, but only reads data you may see; it creates and sends nothing."),
				links(["/dashboards", "OpenDashboards"], ["/plugins", "Enable the module (administrator)"]),
			],
		},
		related: ["getting-started-first-steps", "ai-assistant-setup"],
	},
	{
		slug: "openaccounting-invoices",
		audience: "user",
		moduleId: "accounting",
		category: "more-apps",
		title: { cs: "OpenAccounting: faktury a výdaje", en: "OpenAccounting: invoices and expenses" },
		summary: {
			cs: "Vydané a přijaté faktury s DPH, QR platbou a exportem ISDOC/CSV — jen pro administrátory a vybrané uživatele.",
			en: "Issued and received invoices with VAT, QR payment and ISDOC/CSV export — for administrators and selected users only.",
		},
		keywords: {
			cs: ["openaccounting", "faktura", "účetnictví", "dph", "isdoc", "qr platba", "pohledávky", "výdaje"],
			en: ["openaccounting", "invoice", "accounting", "vat", "isdoc", "qr payment", "receivables", "expenses"],
		},
		body: {
			cs: [
				p("OpenAccounting je ve výchozím stavu vypnuté. Administrátor ho zapne v Administrace → Pluginy a tamtéž v jeho nastavení vybere režim (OSVČ/firma, plátce DPH, rozsah sekcí), vyplní subjekt a bankovní účet a vybere uživatele, kteří účetnictví smí používat. Ostatní uživatelé aplikaci nikdy neuvidí a API je odmítne; administrátoři mají přístup vždy. Mzdy a sklad zatím nejsou k dispozici a zůstávají skryté."),
				list(
					"Faktura vzniká jako koncept; vystavením dostane číslo z číselné řady a dál už nejde upravit, jen stornovat. Kontrola náležitostí (dodavatel, odběratel, IČO/DIČ, DUZP, účet, variabilní symbol) vystavení bez povinných údajů nepovolí.",
					"Sazby DPH 21 %, 12 %, 0 % i vlastní; neplátci DPH fakturují bez DPH. Částky se počítají v haléřích bez zaokrouhlovacích chyb.",
					"Vystavená faktura má QR platbu (SPAYD) pro bankovní aplikace. Úhradu zaznamenáte ručně, i částečnou; po splatnosti se faktura sama označí a upomínku si připravíte jako text — nic se neodesílá automaticky.",
					"Export pro účetní: ISDOC XML pro jednotlivou fakturu a CSV pro seznamy faktur i příjmů/výdajů. Přílohy se odkazují na soubory v Drive.",
					"AI asistent umí navrhnout fakturu jako koncept, zkontrolovat náležitosti a shrnout pohledávky. Vystavit, odeslat ani uhradit fakturu sám nikdy nemůže — to děláte vy.",
				),
				links(["/accounting", "OpenAccounting"], ["/plugins", "Zapnout modul a nastavit (administrátor)"]),
			],
			en: [
				p("OpenAccounting is off by default. An administrator switches it on in Admin -> Plugins and, in its settings there, picks the mode (self-employed/company, VAT payer, section scope), fills in the subject and bank account, and selects the users who may use accounting. Everyone else never sees the app and the API refuses them; administrators always have access. Payroll and inventory are not available yet and stay hidden."),
				list(
					"An invoice starts as a draft; issuing gives it a number from the series and locks it (cancel is the only way back). The required-particulars check (supplier, customer, IČO/DIČ, taxable date, bank account, variable symbol) blocks issuing while essentials are missing.",
					"VAT rates 21%, 12%, 0% or custom; a non-VAT-payer invoices without VAT. Amounts are computed in minor units with no rounding drift.",
					"An issued invoice carries a QR payment (SPAYD) for banking apps. You record payments manually, including partial ones; overdue invoices flag themselves and a reminder is prepared as text for you to send — nothing is sent automatically.",
					"Exports for your accountant: ISDOC XML per invoice and CSV for invoice and income/expense lists. Attachments link to Drive files.",
					"The AI assistant can propose an invoice as a draft, check its particulars and summarise receivables. It can never issue, send or pay an invoice itself — that is always you.",
				),
				links(["/accounting", "OpenAccounting"], ["/plugins", "Enable and configure the module (administrator)"]),
			],
		},
		related: ["getting-started-first-steps", "openmarket-add-ons"],
	},
	{
		slug: "openguard-and-openvault-admin",
		audience: "admin",
		category: "admin",
		title: { cs: "OpenGuard a OpenVault (administrátor)", en: "OpenGuard and OpenVault (administrator)" },
		summary: {
			cs: "Ochrana proti úniku dat a retence s právními holdy — obojí jen v Administraci, ne jako aplikace.",
			en: "Data-loss prevention and retention with legal holds — both in Admin only, never as apps.",
		},
		keywords: {
			cs: ["openguard", "openvault", "dlp", "retence", "legal hold", "ediscovery", "incident"],
			en: ["openguard", "openvault", "dlp", "retention", "legal hold", "ediscovery", "incident"],
		},
		body: {
			cs: [
				p("OpenGuard a OpenVault nejsou aplikace v nabídce; zapínají se jako pluginy a spravují se v Administraci. Uživatelé je nevidí."),
				h("OpenGuard"),
				p("Pravidla sledují poštu, Drive, Chat a formuláře (včetně OCR skenování) a podle akce jen zaznamenají incident, varují, nebo odeslání zablokují. Incidenty obsahují maskované nálezy, ne původní citlivé hodnoty."),
				h("OpenVault"),
				p("Retenční politiky určují, jak dlouho se obsah archivuje a kdy se maže. Právní hold (legal hold) mazání pro daný obsah zastaví. Archiv lze prohledávat a exportovat pro eDiscovery; exporty se zaznamenávají."),
				note("AI asistent v Administraci umí shrnout pravidla, incidenty, politiky a holdy (jen metadata), ale nic z toho sám nemění."),
				links(["/guard", "OpenGuard"], ["/vault", "OpenVault"], ["/plugins", "Pluginy"]),
			],
			en: [
				p("OpenGuard and OpenVault are not apps in the launcher; they are enabled as plugins and managed in Admin. Users never see them."),
				h("OpenGuard"),
				p("Rules watch mail, Drive, Chat and forms (including OCR scanning) and, per action, only record an incident, warn, or block sending. Incidents carry masked findings, never the raw sensitive values."),
				h("OpenVault"),
				p("Retention policies decide how long content is archived and when it is deleted. A legal hold stops deletion for the held content. The archive can be searched and exported for eDiscovery; exports are recorded."),
				note("The AI assistant in Admin can summarise rules, incidents, policies and holds (metadata only) but changes none of it itself."),
				links(["/guard", "OpenGuard"], ["/vault", "OpenVault"], ["/plugins", "Plugins"]),
			],
		},
		related: ["antivirus-scanning-clamav", "backups-and-restore"],
	},
	{
		slug: "openwarehouse-stock",
		audience: "user",
		moduleId: "warehouse",
		category: "more-apps",
		title: { cs: "OpenWarehouse: správa skladu", en: "OpenWarehouse: stock management" },
		summary: {
			cs: "Více skladů, položky s interním označením a EAN, pozice, pohyby, přesuny, inventury a upozornění na nízký stav.",
			en: "Multiple warehouses, items with internal SKUs and EAN barcodes, locations, movements, transfers, stocktakes and low-stock alerts.",
		},
		keywords: {
			cs: ["openwarehouse", "sklad", "ean", "čárový kód", "sku", "inventura", "přesun", "skladník"],
			en: ["openwarehouse", "warehouse", "stock", "ean", "barcode", "sku", "stocktake", "transfer"],
		},
		body: {
			cs: [
				p("OpenWarehouse je ve výchozím stavu vypnutý; administrátor ho zapne v Administrace → Pluginy / Moduly. Pak se objeví v nabídce aplikací jako ostatní moduly."),
				list(
					"Sklady a pozice: každý sklad má kód a pozice (zóna / regál / police / bin). Stav se eviduje per položka × sklad × pozice × šarže × expirace.",
					"Položky: interní označení (SKU), EAN-13 s kontrolou kontrolní číslice, další čárový kód, jednotka (ks/balení celá, kg/l/m desetinná), minimální stav a cena. Štítek s čárovým kódem vytisknete u položky.",
					"Skenování: kód zadejte ručně, skenerem jako klávesnicí, nebo kamerou, pokud prohlížeč podporuje BarcodeDetector.",
					"Pohyby (příjem, výdej, korekce) tvoří neměnný ledger s důvodem a uživatelem — chybu opraví další korekce, ne úprava záznamu. Stav nikdy neklesne pod nulu.",
					"Přesuny: koncept → odesláno (zboží opustí zdroj) → přijato (i částečně). Zrušení odeslaného přesunu zboží vrátí.",
					"Inventura: uloží očekávané stavy, spočítáte skutečnost a správce schválí rozdíly jako korekční pohyby.",
					"Upozornění: nízký stav pod minimem (i push notifikací), blížící se a prošlá expirace, dlouho bez pohybu.",
					"CSV import/export položek a stavu; import stavu zapisuje korekční pohyby s důvodem CSV import.",
				),
				note("Role: administrátor spravuje vše a uděluje role. Správce skladu udržuje sklady, pozice a položky a schvaluje inventury. Skladník zapisuje pohyby, přesuny a počítání. Ostatní uživatelé stav jen čtou. AI asistent stav čte a pohyby jen navrhuje ke schválení — sám nic nemění."),
				links(["/warehouse", "OpenWarehouse"], ["/plugins", "Zapnout modul (administrátor)"]),
			],
			en: [
				p("OpenWarehouse is off by default; an administrator enables it in Admin → Plugins / Modules. It then appears in the apps menu like the other modules."),
				list(
					"Warehouses and locations: every warehouse has a code and locations (zone / rack / shelf / bin). Stock is tracked per item × warehouse × location × batch × expiry.",
					"Items: internal SKU, EAN-13 with check-digit validation, an extra barcode, unit (pcs/pack whole, kg/l/m decimal), minimum stock and price. Print a barcode label from the item.",
					"Scanning: type the code, use a scanner keyboard, or the camera where the browser supports BarcodeDetector.",
					"Movements (receipt, issue, correction) form an immutable ledger with reason and user — a mistake is fixed by another correction, never by editing. Stock never goes below zero.",
					"Transfers: draft → sent (stock leaves the source) → received (possibly short). Cancelling a sent transfer returns the stock.",
					"Stocktake: snapshot the expected balances, count, and a manager approves the differences as correction movements.",
					"Alerts: low stock at or below the minimum (also by push), expiring and expired batches, and items with no movement for a long time.",
					"CSV import/export of items and stock; stock import posts correction movements with the reason CSV import.",
				),
				note("Roles: administrators manage everything and grant roles. Warehouse managers maintain warehouses, locations and items and approve stocktakes. Keepers record movements, transfers and counts. Everyone else reads. The AI assistant reads stock and only proposes movements for approval — it never changes anything itself."),
				links(["/warehouse", "OpenWarehouse"], ["/plugins", "Enable the module (administrator)"]),
			],
		},
		related: ["getting-started-first-steps"],
	},
	{
		slug: "opentables-bases-records-views",
		category: "more-apps",
		audience: "user",
		moduleId: "tables",
		title: { cs: "OpenTables: báze, záznamy a pohledy", en: "OpenTables: bases, records and views" },
		summary: {
			cs: "Relační tabulky jako Airtable: báze s tabulkami, typované sloupce, propojené záznamy, pohledy mřížka/kanban/kalendář/galerie, sdílení a CSV.",
			en: "Relational tables like Airtable: bases with tables, typed columns, linked records, grid/kanban/calendar/gallery views, sharing and CSV.",
		},
		keywords: {
			cs: ["opentables", "tabulky", "báze", "záznamy", "kanban", "galerie", "csv", "airtable"],
			en: ["opentables", "tables", "base", "records", "kanban", "gallery", "csv", "airtable"],
		},
		body: {
			cs: [
				p("OpenTables je ve výchozím stavu vypnutý; administrátor ho zapne v Administrace → Pluginy. Pak se objeví v nabídce aplikací jako ostatní moduly."),
				h("Báze, tabulky a sloupce"),
				list(
					"Báze drží pohromadě související tabulky. Každá tabulka má typované sloupce: text, číslo, datum, zaškrtávátko, výběr, vícevýběr, odkaz na záznam jiné tabulky, přílohu z Drive a osobu.",
					"Odkaz propojuje záznamy napříč tabulkami téže báze; smazání propojeného záznamu odkaz z ostatních záznamů uklidí.",
					"Pohledy: mřížka, kanban podle výběrového sloupce, kalendář podle data a galerie s náhledy obrázkových příloh. Filtry, řazení a seskupení se ukládají do pohledu.",
				),
				h("Sdílení a data"),
				list(
					"Vlastník báze sdílí s editory a čtenáři podle e-mailu; čtenář nic nemění, editor nemůže sdílet dál.",
					"Veřejný odkaz ukáže bázi jen ke čtení; id příloh a e-maily osob se přes něj nikdy neposílají.",
					"CSV export stáhne všechny záznamy tabulky, import hlásí chybné řádky zvlášť. Velké tabulky se načítají po stránkách tlačítkem Načíst další záznamy.",
					"AI asistent záznamy přečte a nové navrhne ke schválení; veřejné API klíče potřebují scope tables:read/tables:write.",
				),
				links(["/tables", "OpenTables"], ["/plugins", "Zapnout modul (administrátor)"]),
			],
			en: [
				p("OpenTables is off by default; an administrator enables it in Admin -> Plugins. It then appears in the apps menu like the other modules."),
				h("Bases, tables and columns"),
				list(
					"A base groups related tables. Each table has typed columns: text, number, date, checkbox, select, multi-select, a link to a record of another table, a Drive attachment and a person.",
					"Links connect records across tables of the same base; deleting a linked record cleans the reference out of the other records.",
					"Views: grid, kanban by a select column, calendar by date and gallery with image-attachment thumbnails. Filters, sorts and grouping are saved into the view.",
				),
				h("Sharing and data"),
				list(
					"The base owner shares with editors and viewers by email; viewers change nothing, editors cannot re-share.",
					"A public link shows the base read-only; attachment ids and people's emails never leave through it.",
					"CSV export downloads every record of the table, import reports bad rows separately. Large tables load page by page with Load more records.",
					"The AI assistant reads records and proposes new ones for approval; public API keys need the tables:read/tables:write scope.",
				),
				links(["/tables", "OpenTables"], ["/plugins", "Enable the module (administrator)"]),
			],
		},
		related: ["opendashboards-reports-and-scopes", "getting-started-first-steps"],
	},
];

export function getHelpArticle(slug: string): HelpArticle | undefined {
	return HELP_ARTICLES.find((article) => article.slug === slug);
}

export function helpArticlesByCategory(category: HelpCategoryId): HelpArticle[] {
	return HELP_ARTICLES.filter((article) => article.category === category);
}

/** Diacritic-insensitive normalization so "skenovani" finds "skenování". */
export function normalizeHelpQuery(value: string): string {
	return value
		.toLocaleLowerCase()
		.normalize("NFD")
		.replace(/[\u0300-\u036f]/g, "");
}

/** Every searchable string of an article: titles, summaries, keywords and the full body in both locales. */
function helpArticleText(article: HelpArticle): { head: string; body: string } {
	const head = normalizeHelpQuery(
		[
			article.title.cs,
			article.title.en,
			article.summary.cs,
			article.summary.en,
			...article.keywords.cs,
			...article.keywords.en,
		].join(" "),
	);
	const bodyParts: string[] = [];
	for (const lang of ["cs", "en"] as const) {
		for (const block of article.body[lang]) {
			if (block.kind === "links") bodyParts.push(...block.items.map((item) => item.label));
			else if (block.kind === "steps" || block.kind === "list") bodyParts.push(...block.items);
			else bodyParts.push(block.text);
		}
	}
	return { head, body: normalizeHelpQuery(bodyParts.join(" ")) };
}

/**
 * Full-text client-side search over titles, summaries, keywords and article
 * bodies in both locales, so an English error string still finds the article
 * while browsing in Czech. Head matches rank before body-only matches.
 */
export function searchHelpArticles(query: string): HelpArticle[] {
	const terms = normalizeHelpQuery(query).split(/\s+/).filter(Boolean);
	if (terms.length === 0) return HELP_ARTICLES;
	const scored: { article: HelpArticle; score: number }[] = [];
	for (const article of HELP_ARTICLES) {
		const { head, body } = helpArticleText(article);
		if (!terms.every((term) => head.includes(term) || body.includes(term))) continue;
		const score = terms.reduce((sum, term) => sum + (head.includes(term) ? 2 : 1), 0);
		scored.push({ article, score });
	}
	return scored.sort((a, b) => b.score - a.score).map((entry) => entry.article);
}

/**
 * Audience + module-aware filtering for the help center. `enabledModuleIds`
 * is the set of app ids (without the "app-" prefix) the reader can open, or
 * null when unknown (then nothing is hidden on module grounds).
 */
export function filterHelpArticles(
	articles: HelpArticle[],
	filter: { audience?: HelpAudience | "all"; enabledModuleIds?: ReadonlySet<string> | null; onlyEnabledModules?: boolean },
): HelpArticle[] {
	return articles.filter((article) => {
		if (filter.audience && filter.audience !== "all" && article.audience !== filter.audience) return false;
		if (
			filter.onlyEnabledModules &&
			filter.enabledModuleIds &&
			article.moduleId &&
			!filter.enabledModuleIds.has(article.moduleId)
		) {
			return false;
		}
		return true;
	});
}

/** True when the article is about a module the reader cannot open (for badging). */
export function helpArticleModuleUnavailable(
	article: HelpArticle,
	enabledModuleIds: ReadonlySet<string> | null,
): boolean {
	return Boolean(article.moduleId && enabledModuleIds && !enabledModuleIds.has(article.moduleId));
}
