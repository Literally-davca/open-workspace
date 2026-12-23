/*
 * OpenAutomate flow definitions: the pure, dependency-free core.
 *
 * A flow definition is plain JSON the owner edits in the visual editor (or the
 * AI proposes and the owner approves): one trigger, an ordered list of steps,
 * and optional named variables. This module owns the catalog of triggers and
 * actions the editor offers, validation/normalisation of untrusted definitions
 * (editor input and AI proposals alike), {{variable}} interpolation, condition
 * evaluation, schedule maths and the built-in templates. It imports nothing so
 * the engine tests can bundle it alone, and the client editor can import the
 * catalog without pulling server code into the browser.
 */

export const AUTOMATE_MAX_STEPS = 50;
export const AUTOMATE_MAX_FLOWS_PER_USER = 100;
export const AUTOMATE_MAX_DEFINITION_BYTES = 64 * 1024;
export const AUTOMATE_MAX_RUNS_PER_FLOW_HOUR = 60;
export const AUTOMATE_MAX_RUNS_PER_OWNER_DAY = 500;
export const AUTOMATE_MAX_CHAIN_DEPTH = 5;
export const AUTOMATE_STEP_TIMEOUT_MS = 30_000;
export const AUTOMATE_AI_STEP_TIMEOUT_MS = 90_000;
export const AUTOMATE_RUN_TIMEOUT_MS = 5 * 60_000;
export const AUTOMATE_APPROVAL_TTL_MS = 7 * 24 * 60 * 60_000;
/** App Script ("code" step) limits; enforced again in the sandbox runner. */
export const AUTOMATE_CODE_MAX_CHARS = 16_000;
export const AUTOMATE_CODE_DEFAULT_TIMEOUT_SECONDS = 5;
export const AUTOMATE_CODE_MAX_TIMEOUT_SECONDS = 30;
export const AUTOMATE_CODE_MAX_ALLOWED_DOMAINS = 20;

export type AutomateTriggerType =
	| "manual"
	| "mail"
	| "form"
	| "drive"
	| "schedule"
	| "webhook"
	| "crm_event"
	| "warehouse_event"
	| "tables_event"
	| "accounting_event";

export type AutomateStepType =
	| "condition"
	| "approval"
	| "ai"
	| "set_variable"
	| "day_brief"
	| "send_mail"
	| "create_task"
	| "create_event"
	| "create_drive_file"
	| "create_drive_folder"
	| "send_chat"
	| "notify"
	| "move_mail"
	| "code"
	| "crm_create_activity"
	| "crm_create_deal"
	| "crm_create_ticket"
	| "crm_update_record"
	| "warehouse_movement"
	| "warehouse_create_transfer"
	| "warehouse_find_item"
	| "tables_add_record"
	| "tables_update_record"
	| "tables_query_records"
	| "accounting_draft_expense"
	| "accounting_create_draft_invoice"
	| "dashboards_report"
	| "site_publish"
	| "http_request";

export type AutomateConditionOperator =
	| "equals"
	| "not_equals"
	| "contains"
	| "not_contains"
	| "starts_with"
	| "ends_with"
	| "greater_than"
	| "greater_or_equal"
	| "less_than"
	| "less_or_equal"
	| "is_empty"
	| "is_not_empty"
	| "matches";

export const CONDITION_OPERATORS: AutomateConditionOperator[] = [
	"equals", "not_equals", "contains", "not_contains", "starts_with", "ends_with",
	"greater_than", "greater_or_equal", "less_than", "less_or_equal", "is_empty", "is_not_empty", "matches",
];

export type AutomateCondition = { left: string; operator: AutomateConditionOperator; right?: string };

export type AutomateStep = {
	id: string;
	type: AutomateStepType;
	/** Free-form string parameters; every value may carry {{variables}}. */
	params: Record<string, string>;
	/** When set and false, the step is skipped (recorded as skipped in the run). */
	condition?: AutomateCondition;
};

export type AutomateTrigger = { type: AutomateTriggerType; params: Record<string, string> };

export type AutomateDefinition = {
	version: 1;
	trigger: AutomateTrigger;
	steps: AutomateStep[];
	variables: Record<string, string>;
};

/* ------------------------------------------------------------------ catalog */

export type AutomateFieldKind = "text" | "textarea" | "select" | "number" | "time" | "weekdays";

export type AutomateField = {
	key: string;
	kind: AutomateFieldKind;
	required?: boolean;
	/** Select choices: value plus bilingual label. */
	options?: { value: string; en: string; cs: string }[];
	placeholder?: string;
	en: string;
	cs: string;
	hintEn?: string;
	hintCs?: string;
};

export type AutomateCatalogEntry<T extends string> = {
	type: T;
	en: string;
	cs: string;
	descriptionEn: string;
	descriptionCs: string;
	fields: AutomateField[];
	/** Variables this trigger/step makes available, for the editor hint. */
	outputs?: string[];
};

const field = (f: AutomateField): AutomateField => f;

export const TRIGGER_CATALOG: AutomateCatalogEntry<AutomateTriggerType>[] = [
	{
		type: "manual", en: "Manual", cs: "Ruční spuštění",
		descriptionEn: "Runs only when you press Run.", descriptionCs: "Běží jen po stisknutí Spustit.",
		fields: [], outputs: ["trigger.startedAt"],
	},
	{
		type: "mail", en: "New email arrives", cs: "Přijde nový e-mail",
		descriptionEn: "Fires for new mail in your mailboxes, optionally filtered.",
		descriptionCs: "Spustí se při novém e-mailu ve vašich schránkách, volitelně s filtrem.",
		fields: [
			field({ key: "fromContains", kind: "text", en: "Sender contains", cs: "Odesílatel obsahuje", placeholder: "boss@example.com" }),
			field({ key: "subjectContains", kind: "text", en: "Subject contains", cs: "Předmět obsahuje" }),
			field({ key: "mailboxId", kind: "text", en: "Mailbox ID (optional)", cs: "ID schránky (volitelné)" }),
		],
		outputs: ["trigger.from", "trigger.subject", "trigger.snippet", "trigger.body", "trigger.messageId", "trigger.mailboxId"],
	},
	{
		type: "form", en: "Form response submitted", cs: "Odeslání formuláře",
		descriptionEn: "Fires when someone submits one of your forms (or any of them).",
		descriptionCs: "Spustí se při odeslání vašeho formuláře (nebo kteréhokoli z nich).",
		fields: [field({ key: "formId", kind: "text", en: "Form ID (empty = all my forms)", cs: "ID formuláře (prázdné = všechny moje)" })],
		outputs: ["trigger.formId", "trigger.formTitle", "trigger.respondentEmail", "trigger.answersText", "trigger.responseId"],
	},
	{
		type: "drive", en: "New file in Drive", cs: "Nový soubor v Drive",
		descriptionEn: "Fires for new files/folders you own, optionally in one folder. Checked every minute.",
		descriptionCs: "Spustí se pro nové soubory/složky ve vašem Drive, volitelně v jedné složce. Kontrola každou minutu.",
		fields: [
			field({ key: "folderId", kind: "text", en: "Folder ID (optional)", cs: "ID složky (volitelné)" }),
			field({ key: "nameContains", kind: "text", en: "Name contains", cs: "Název obsahuje" }),
			field({
				key: "kind", kind: "select", en: "Kind", cs: "Druh",
				options: [
					{ value: "", en: "Files and folders", cs: "Soubory i složky" },
					{ value: "file", en: "Files only", cs: "Jen soubory" },
					{ value: "folder", en: "Folders only", cs: "Jen složky" },
				],
			}),
		],
		outputs: ["trigger.itemId", "trigger.name", "trigger.kind", "trigger.parentId", "trigger.size", "trigger.contentType"],
	},
	{
		type: "schedule", en: "On a schedule", cs: "Podle plánu",
		descriptionEn: "Interval, daily, weekly or a cron expression, in your timezone.",
		descriptionCs: "Interval, denně, týdně nebo cron výraz, ve vašem časovém pásmu.",
		fields: [
			field({
				key: "mode", kind: "select", required: true, en: "Mode", cs: "Režim",
				options: [
					{ value: "daily", en: "Daily at a time", cs: "Denně v čase" },
					{ value: "weekly", en: "Weekly on weekdays", cs: "Týdně ve dnech" },
					{ value: "interval", en: "Every N minutes", cs: "Každých N minut" },
					{ value: "cron", en: "Cron expression", cs: "Cron výraz" },
				],
			}),
			field({ key: "time", kind: "time", en: "Time", cs: "Čas", placeholder: "08:00" }),
			field({ key: "weekdays", kind: "weekdays", en: "Weekdays (0=Sun … 6=Sat)", cs: "Dny v týdnu (0=ne … 6=so)", placeholder: "1,2,3,4,5" }),
			field({ key: "everyMinutes", kind: "number", en: "Every N minutes (min 5)", cs: "Každých N minut (min 5)" }),
			field({ key: "cron", kind: "text", en: "Cron (minute hour day month weekday)", cs: "Cron (minuta hodina den měsíc den-v-týdnu)", placeholder: "0 8 * * 1-5" }),
			field({ key: "timeZone", kind: "text", en: "Timezone", cs: "Časové pásmo", placeholder: "Europe/Prague" }),
		],
		outputs: ["trigger.scheduledFor", "trigger.date"],
	},
	{
		type: "webhook", en: "Webhook (HTTP request)", cs: "Webhook (HTTP požadavek)",
		descriptionEn: "Fires on POST to the flow's secret URL. The token is shown once when you save.",
		descriptionCs: "Spustí se POST požadavkem na tajnou URL toku. Token se zobrazí jednou při uložení.",
		fields: [], outputs: ["trigger.bodyText", "trigger.payloadJson"],
	},
	{
		type: "crm_event", en: "OpenCRM event", cs: "Událost v OpenCRM",
		descriptionEn: "Fires on a new deal, deal stage change, or new support ticket.",
		descriptionCs: "Spustí se při novém obchodu, změně fáze obchodu nebo novém ticketu.",
		fields: [
			field({
				key: "event", kind: "select", required: true, en: "Event", cs: "Událost",
				options: [
					{ value: "deal_created", en: "New deal", cs: "Nový obchod" },
					{ value: "deal_stage_changed", en: "Deal stage changed", cs: "Změna fáze obchodu" },
					{ value: "ticket_created", en: "New ticket", cs: "Nový ticket" },
				],
			}),
		],
		outputs: ["trigger.event", "trigger.entityType", "trigger.entityId", "trigger.title", "trigger.stage", "trigger.previousStage", "trigger.status", "trigger.priority"],
	},
	{
		type: "warehouse_event", en: "OpenWarehouse event", cs: "Událost v OpenWarehouse",
		descriptionEn: "Fires on low-stock alert, batch expiry, or stock movement.",
		descriptionCs: "Spustí se při poklesu pod minimum, expiraci šarže nebo skladovém pohybu.",
		fields: [
			field({
				key: "event", kind: "select", required: true, en: "Event", cs: "Událost",
				options: [
					{ value: "low_stock", en: "Below minimum stock", cs: "Stav pod minimem" },
					{ value: "expiry_soon", en: "Batch expiring soon", cs: "Blížící se expirace" },
					{ value: "movement_posted", en: "Stock movement posted", cs: "Zapsaný pohyb" },
				],
			}),
		],
		outputs: ["trigger.event", "trigger.itemId", "trigger.sku", "trigger.itemName", "trigger.warehouseId", "trigger.warehouseCode", "trigger.qty", "trigger.qtyMilli", "trigger.movementId", "trigger.expiryDate", "trigger.batch"],
	},
	{
		type: "tables_event", en: "OpenTables record event", cs: "Událost v OpenTables",
		descriptionEn: "Fires when a record is created or updated in a table.",
		descriptionCs: "Spustí se při vytvoření nebo úpravě záznamu v tabulce.",
		fields: [
			field({ key: "tableId", kind: "text", required: true, en: "Table ID", cs: "ID tabulky" }),
			field({
				key: "event", kind: "select", en: "Event", cs: "Událost",
				options: [
					{ value: "", en: "Created or updated", cs: "Vytvoření i úprava" },
					{ value: "record_created", en: "Record created", cs: "Záznam vytvořen" },
					{ value: "record_updated", en: "Record updated", cs: "Záznam upraven" },
				],
			}),
		],
		outputs: ["trigger.event", "trigger.tableId", "trigger.recordId", "trigger.valuesJson"],
	},
	{
		type: "accounting_event", en: "OpenAccounting invoice event", cs: "Událost v OpenAccounting",
		descriptionEn: "Fires when an invoice is issued, paid, or becomes overdue.",
		descriptionCs: "Spustí se při vystavení, zaplacení nebo prodlení faktury.",
		fields: [
			field({
				key: "event", kind: "select", required: true, en: "Event", cs: "Událost",
				options: [
					{ value: "invoice_issued", en: "Invoice issued", cs: "Faktura vystavena" },
					{ value: "invoice_paid", en: "Invoice paid", cs: "Faktura zaplacena" },
					{ value: "invoice_overdue", en: "Invoice overdue", cs: "Faktura po splatnosti" },
				],
			}),
		],
		outputs: ["trigger.event", "trigger.invoiceId", "trigger.number", "trigger.status", "trigger.totalMinor", "trigger.currency", "trigger.dueDate", "trigger.partnerName"],
	},
];

export const STEP_CATALOG: AutomateCatalogEntry<AutomateStepType>[] = [
	{
		type: "condition", en: "Condition", cs: "Podmínka",
		descriptionEn: "Compare values; stop the run or skip the next step when false.",
		descriptionCs: "Porovná hodnoty; při nesplnění zastaví běh, nebo přeskočí další krok.",
		fields: [
			field({ key: "left", kind: "text", required: true, en: "Left value", cs: "Levá hodnota", placeholder: "{{trigger.subject}}" }),
			field({
				key: "operator", kind: "select", required: true, en: "Operator", cs: "Operátor",
				options: CONDITION_OPERATORS.map((op) => ({ value: op, en: op.replace(/_/g, " "), cs: op.replace(/_/g, " ") })),
			}),
			field({ key: "right", kind: "text", en: "Right value", cs: "Pravá hodnota" }),
			field({
				key: "onFalse", kind: "select", en: "When false", cs: "Když neplatí",
				options: [
					{ value: "stop", en: "Stop the run", cs: "Zastavit běh" },
					{ value: "skip_next", en: "Skip the next step", cs: "Přeskočit další krok" },
				],
			}),
		],
		outputs: ["result"],
	},
	{
		type: "approval", en: "Approval", cs: "Schválení",
		descriptionEn: "Pauses the run until the approver approves or rejects it in OpenAutomate.",
		descriptionCs: "Pozastaví běh, dokud schvalovatel v OpenAutomate neschválí, nebo nezamítne.",
		fields: [
			field({ key: "title", kind: "text", required: true, en: "What to approve", cs: "Co se schvaluje", placeholder: "{{trigger.subject}}" }),
			field({ key: "details", kind: "textarea", en: "Details", cs: "Podrobnosti" }),
			field({ key: "approverEmail", kind: "text", en: "Approver email (empty = me)", cs: "E-mail schvalovatele (prázdné = já)" }),
		],
		outputs: ["decision", "decidedBy"],
	},
	{
		type: "ai", en: "AI assistant", cs: "AI asistent",
		descriptionEn: "Summarise, classify or draft text with the configured AI provider. Never sends anything.",
		descriptionCs: "Shrnutí, klasifikace nebo návrh textu přes nastaveného AI providera. Nikdy nic neodesílá.",
		fields: [
			field({
				key: "mode", kind: "select", required: true, en: "Mode", cs: "Režim",
				options: [
					{ value: "summarize", en: "Summarise", cs: "Shrnout" },
					{ value: "classify", en: "Classify into a category", cs: "Zařadit do kategorie" },
					{ value: "draft", en: "Draft text", cs: "Navrhnout text" },
				],
			}),
			field({ key: "input", kind: "textarea", required: true, en: "Input text", cs: "Vstupní text", placeholder: "{{trigger.body}}" }),
			field({ key: "instructions", kind: "textarea", en: "Instructions", cs: "Pokyny" }),
			field({ key: "categories", kind: "text", en: "Categories (classify, comma-separated)", cs: "Kategorie (klasifikace, oddělené čárkou)", placeholder: "invoice, support, other" }),
			field({ key: "saveAs", kind: "text", en: "Save result as variable", cs: "Uložit výsledek jako proměnnou", placeholder: "summary" }),
		],
		outputs: ["text", "category"],
	},
	{
		type: "set_variable", en: "Set variable", cs: "Nastavit proměnnou",
		descriptionEn: "Stores a value for later steps as {{variables.name}}.",
		descriptionCs: "Uloží hodnotu pro další kroky jako {{variables.nazev}}.",
		fields: [
			field({ key: "name", kind: "text", required: true, en: "Variable name", cs: "Název proměnné" }),
			field({ key: "value", kind: "textarea", en: "Value", cs: "Hodnota" }),
		],
		outputs: ["value"],
	},
	{
		type: "day_brief", en: "Day brief (mail, calendar, tasks)", cs: "Přehled dne (mail, kalendář, úkoly)",
		descriptionEn: "Collects today's unread mail count, events and due tasks as text.",
		descriptionCs: "Sesbírá dnešní nepřečtenou poštu, události a splatné úkoly jako text.",
		fields: [field({ key: "saveAs", kind: "text", en: "Save as variable", cs: "Uložit jako proměnnou", placeholder: "brief" })],
		outputs: ["text", "unreadCount", "eventCount", "taskCount"],
	},
	{
		type: "send_mail", en: "Send email", cs: "Odeslat e-mail",
		descriptionEn: "Sends mail from your mailbox. Only runs because you enabled this flow with this action; every send is audited.",
		descriptionCs: "Odešle e-mail z vaší schránky. Běží jen proto, že jste tento tok s touto akcí zapnuli; každé odeslání se audití.",
		fields: [
			field({ key: "to", kind: "text", required: true, en: "To", cs: "Komu", placeholder: "someone@example.com" }),
			field({ key: "subject", kind: "text", required: true, en: "Subject", cs: "Předmět" }),
			field({ key: "body", kind: "textarea", required: true, en: "Body", cs: "Text" }),
			field({ key: "mailboxId", kind: "text", en: "Mailbox ID (optional)", cs: "ID schránky (volitelné)" }),
		],
		outputs: ["messageId"],
	},
	{
		type: "create_task", en: "Create task", cs: "Vytvořit úkol",
		descriptionEn: "Creates a task in OpenTasks.", descriptionCs: "Vytvoří úkol v OpenTasks.",
		fields: [
			field({ key: "title", kind: "text", required: true, en: "Title", cs: "Název", placeholder: "{{trigger.subject}}" }),
			field({ key: "notes", kind: "textarea", en: "Notes", cs: "Poznámky" }),
			field({ key: "listName", kind: "text", en: "List", cs: "Seznam" }),
			field({ key: "dueInDays", kind: "number", en: "Due in days", cs: "Termín za dní" }),
		],
		outputs: ["taskId", "title"],
	},
	{
		type: "create_event", en: "Create calendar event", cs: "Vytvořit událost v kalendáři",
		descriptionEn: "Creates an event in OpenCal.", descriptionCs: "Vytvoří událost v OpenCal.",
		fields: [
			field({ key: "title", kind: "text", required: true, en: "Title", cs: "Název" }),
			field({ key: "description", kind: "textarea", en: "Description", cs: "Popis" }),
			field({ key: "location", kind: "text", en: "Location", cs: "Místo" }),
			field({ key: "startsAt", kind: "text", en: "Starts at (ISO, empty = in 1 hour)", cs: "Začátek (ISO, prázdné = za hodinu)", placeholder: "2026-12-20T09:00:00+01:00" }),
			field({ key: "durationMinutes", kind: "number", en: "Duration (minutes)", cs: "Délka (minuty)" }),
			field({ key: "attendees", kind: "text", en: "Attendees (emails, comma-separated)", cs: "Účastníci (e-maily, oddělené čárkou)" }),
		],
		outputs: ["eventId", "startsAt"],
	},
	{
		type: "create_drive_file", en: "Create Drive file", cs: "Vytvořit soubor v Drive",
		descriptionEn: "Creates a text file in Drive.", descriptionCs: "Vytvoří textový soubor v Drive.",
		fields: [
			field({ key: "name", kind: "text", required: true, en: "File name", cs: "Název souboru", placeholder: "response-{{trigger.responseId}}.txt" }),
			field({ key: "content", kind: "textarea", en: "Content", cs: "Obsah" }),
			field({ key: "folderId", kind: "text", en: "Folder ID (optional)", cs: "ID složky (volitelné)" }),
		],
		outputs: ["itemId", "name"],
	},
	{
		type: "create_drive_folder", en: "Create Drive folder", cs: "Vytvořit složku v Drive",
		descriptionEn: "Creates a folder in Drive.", descriptionCs: "Vytvoří složku v Drive.",
		fields: [
			field({ key: "name", kind: "text", required: true, en: "Folder name", cs: "Název složky" }),
			field({ key: "parentId", kind: "text", en: "Parent folder ID (optional)", cs: "ID nadřazené složky (volitelné)" }),
		],
		outputs: ["itemId", "name"],
	},
	{
		type: "send_chat", en: "Send Chat message", cs: "Poslat zprávu do Chatu",
		descriptionEn: "Posts a message to a Chat space you can access.", descriptionCs: "Pošle zprávu do Chat prostoru, do kterého máte přístup.",
		fields: [
			field({ key: "roomId", kind: "text", required: true, en: "Room ID", cs: "ID místnosti" }),
			field({ key: "body", kind: "textarea", required: true, en: "Message", cs: "Zpráva" }),
		],
		outputs: ["messageId"],
	},
	{
		type: "notify", en: "Send notification", cs: "Poslat notifikaci",
		descriptionEn: "Push notification to you (or another workspace user).",
		descriptionCs: "Push notifikace vám (nebo jinému uživateli workspace).",
		fields: [
			field({ key: "title", kind: "text", required: true, en: "Title", cs: "Nadpis" }),
			field({ key: "body", kind: "textarea", en: "Body", cs: "Text" }),
			field({ key: "userEmail", kind: "text", en: "Recipient email (empty = me)", cs: "E-mail příjemce (prázdné = já)" }),
		],
		outputs: ["notifiedUserId"],
	},
	{
		type: "move_mail", en: "Move / label email", cs: "Přesunout / označit e-mail",
		descriptionEn: "Moves the triggering email (or a given message) and/or applies a label.",
		descriptionCs: "Přesune spouštěcí e-mail (nebo zadanou zprávu) a/nebo přidá štítek.",
		fields: [
			field({
				key: "destination", kind: "select", en: "Destination", cs: "Cíl",
				options: [
					{ value: "", en: "Keep in place", cs: "Ponechat" },
					{ value: "archived", en: "Archive", cs: "Archiv" },
					{ value: "trash", en: "Trash", cs: "Koš" },
					{ value: "spam", en: "Spam", cs: "Spam" },
					{ value: "received", en: "Inbox", cs: "Doručená pošta" },
				],
			}),
			field({ key: "labelName", kind: "text", en: "Label name (optional)", cs: "Název štítku (volitelné)" }),
			field({ key: "markRead", kind: "select", en: "Mark read", cs: "Označit jako přečtené", options: [
				{ value: "", en: "No", cs: "Ne" }, { value: "1", en: "Yes", cs: "Ano" },
			] }),
			field({ key: "star", kind: "select", en: "Star", cs: "Hvězdička", options: [
				{ value: "", en: "No", cs: "Ne" }, { value: "1", en: "Yes", cs: "Ano" },
			] }),
			field({ key: "messageId", kind: "text", en: "Message ID (empty = triggering mail)", cs: "ID zprávy (prázdné = spouštěcí e-mail)" }),
		],
		outputs: ["messageId", "destination"],
	},
	{
		type: "code", en: "App Script (code)", cs: "App Script (kód)",
		descriptionEn: "Runs your JavaScript in a sandbox as you. No require/process/filesystem; ow.variables, ow.trigger, ow.log and ow.fetch (only to the domains you list, HTTPS only). Return a value or call ow.setVariable(name, value).",
		descriptionCs: "Spustí váš JavaScript v sandboxu vaším jménem. Bez require/process/souborů; ow.variables, ow.trigger, ow.log a ow.fetch (jen na uvedené domény, jen HTTPS). Vraťte hodnotu, nebo zavolejte ow.setVariable(nazev, hodnota).",
		fields: [
			field({ key: "code", kind: "textarea", required: true, en: "JavaScript code", cs: "JavaScript kód", placeholder: "return ow.trigger.subject?.toUpperCase();",
				hintEn: "Async is allowed (await ow.fetch(...)). {{variables}} are NOT substituted into code — read ow.variables instead, so trigger data can never inject code.",
				hintCs: "Async je povolené (await ow.fetch(...)). {{proměnné}} se do kódu NEDOSAZUJÍ — čtěte ow.variables, aby data triggeru nikdy nemohla vložit kód." }),
			field({ key: "allowedDomains", kind: "text", en: "Allowed fetch domains (comma-separated, empty = no internet)", cs: "Povolené domény pro fetch (oddělené čárkou, prázdné = bez internetu)", placeholder: "api.example.com, *.example.org",
				hintEn: "Exact hosts or *.domain. Private/localhost/metadata addresses are always blocked.",
				hintCs: "Přesné hosty nebo *.doména. Privátní/localhost/metadata adresy jsou vždy blokované." }),
			field({ key: "timeoutSeconds", kind: "number", en: "Timeout (seconds, 1–30, default 5)", cs: "Časový limit (sekundy, 1–30, výchozí 5)" }),
			field({ key: "saveAs", kind: "text", en: "Save result text as variable", cs: "Uložit text výsledku jako proměnnou", placeholder: "scriptResult" }),
		],
		outputs: ["text", "result", "log"],
	},
	{
		type: "crm_create_activity", en: "OpenCRM: add activity", cs: "OpenCRM: přidat aktivitu",
		descriptionEn: "Records a note, call, meeting, or task activity in OpenCRM (requires CRM write access).",
		descriptionCs: "Zapíše poznámku, hovor, schůzku nebo úkol do OpenCRM (vyžaduje právo zápisu do CRM).",
		fields: [
			field({ key: "entityType", kind: "select", required: true, en: "Record type", cs: "Typ záznamu", options: [
				{ value: "company", en: "Company", cs: "Firma" },
				{ value: "contact", en: "Contact", cs: "Kontakt" },
				{ value: "deal", en: "Deal", cs: "Obchod" },
				{ value: "ticket", en: "Ticket", cs: "Ticket" },
			] }),
			field({ key: "entityId", kind: "text", required: true, en: "Record ID", cs: "ID záznamu" }),
			field({ key: "kind", kind: "select", en: "Activity kind", cs: "Druh aktivity", options: [
				{ value: "note", en: "Note", cs: "Poznámka" },
				{ value: "call", en: "Call", cs: "Hovor" },
				{ value: "email", en: "Email", cs: "E-mail" },
				{ value: "meeting", en: "Meeting", cs: "Schůzka" },
				{ value: "task", en: "Task", cs: "Úkol" },
			] }),
			field({ key: "title", kind: "text", en: "Title", cs: "Nadpis", placeholder: "{{trigger.subject}}" }),
			field({ key: "body", kind: "textarea", en: "Body", cs: "Text" }),
			field({ key: "summary", kind: "textarea", en: "Summary (legacy, used as title when title is empty)", cs: "Shrnutí (starší pole, použije se jako nadpis, když je nadpis prázdný)" }),
		],
		outputs: ["activityId", "title"],
	},
	{
		type: "warehouse_movement", en: "OpenWarehouse: record movement", cs: "OpenWarehouse: zapsat pohyb",
		descriptionEn: "Posts a stock receipt, issue, or correction (requires Warehouse write access).",
		descriptionCs: "Zapíše příjem, výdej nebo korekci na skladě (vyžaduje právo zápisu do skladu).",
		fields: [
			field({ key: "itemId", kind: "text", required: true, en: "Item ID", cs: "ID položky" }),
			field({ key: "warehouseId", kind: "text", required: true, en: "Warehouse ID", cs: "ID skladu" }),
			field({ key: "kind", kind: "select", required: true, en: "Kind", cs: "Druh", options: [
				{ value: "receipt", en: "Receipt", cs: "Příjem" },
				{ value: "issue", en: "Issue", cs: "Výdej" },
				{ value: "correction", en: "Correction", cs: "Korekce" },
			] }),
			field({ key: "qty", kind: "text", required: true, en: "Quantity", cs: "Množství" }),
			field({ key: "locationId", kind: "text", en: "Location ID (optional)", cs: "ID umístění (volitelné)" }),
			field({ key: "batch", kind: "text", en: "Batch (optional)", cs: "Šarže (volitelná)" }),
			field({ key: "expiryDate", kind: "text", en: "Expiry date (YYYY-MM-DD, optional)", cs: "Expirace (RRRR-MM-DD, volitelná)" }),
			field({ key: "reason", kind: "text", en: "Reason", cs: "Důvod" }),
		],
		outputs: ["movementId", "qtyAfter"],
	},
	{
		type: "tables_add_record", en: "OpenTables: add record", cs: "OpenTables: přidat záznam",
		descriptionEn: "Inserts a record into an OpenTables table (requires Tables write access).",
		descriptionCs: "Přidá záznam do tabulky v OpenTables (vyžaduje právo zápisu do OpenTables).",
		fields: [
			field({ key: "tableId", kind: "text", required: true, en: "Table ID", cs: "ID tabulky" }),
			field({ key: "valuesJson", kind: "textarea", required: true, en: "Values JSON", cs: "Hodnoty (JSON)", placeholder: "{\"fld_1\": \"Hello\"}" }),
		],
		outputs: ["recordId"],
	},
	{
		type: "accounting_draft_expense", en: "OpenAccounting: log expense", cs: "OpenAccounting: zapsat výdaj",
		descriptionEn: "Records an expense transaction in OpenAccounting (requires Accounting write access).",
		descriptionCs: "Zapíše výdajovou transakci do OpenAccounting (vyžaduje právo zápisu do účetnictví).",
		fields: [
			field({ key: "description", kind: "text", required: true, en: "Description", cs: "Popis" }),
			field({ key: "amountMinor", kind: "number", required: true, en: "Amount (minor units)", cs: "Částka (haléře/centy)" }),
			field({ key: "category", kind: "text", en: "Category", cs: "Kategorie", placeholder: "automate" }),
			field({ key: "partnerName", kind: "text", en: "Partner name", cs: "Partner" }),
			field({ key: "date", kind: "text", en: "Date (YYYY-MM-DD, empty = today)", cs: "Datum (RRRR-MM-DD, prázdné = dnes)" }),
			field({ key: "currency", kind: "text", en: "Currency (ignored: transactions use the accounting currency)", cs: "Měna (ignoruje se: transakce používají měnu účetnictví)", placeholder: "CZK" }),
		],
		outputs: ["transactionId", "amountMinor"],
	},
	{
		type: "crm_create_deal", en: "OpenCRM: create deal", cs: "OpenCRM: vytvořit obchod",
		descriptionEn: "Creates a deal in OpenCRM (requires CRM write access).",
		descriptionCs: "Vytvoří obchod v OpenCRM (vyžaduje právo zápisu do CRM).",
		fields: [
			field({ key: "title", kind: "text", required: true, en: "Title", cs: "Název" }),
			field({ key: "companyId", kind: "text", en: "Company ID (optional)", cs: "ID firmy (volitelné)" }),
			field({ key: "contactId", kind: "text", en: "Contact ID (optional)", cs: "ID kontaktu (volitelné)" }),
			field({ key: "stage", kind: "select", en: "Stage", cs: "Fáze", options: [
				{ value: "lead", en: "Lead", cs: "Lead" }, { value: "qualified", en: "Qualified", cs: "Kvalifikovaný" },
				{ value: "proposal", en: "Proposal", cs: "Nabídka" }, { value: "negotiation", en: "Negotiation", cs: "Vyjednávání" },
				{ value: "won", en: "Won", cs: "Vyhraný" }, { value: "lost", en: "Lost", cs: "Prohraný" },
			] }),
			field({ key: "valueMinor", kind: "number", en: "Value (minor units)", cs: "Hodnota (haléře/centy)" }),
			field({ key: "currency", kind: "text", en: "Currency", cs: "Měna", placeholder: "CZK" }),
			field({ key: "notes", kind: "textarea", en: "Notes", cs: "Poznámky" }),
		],
		outputs: ["dealId", "title", "stage"],
	},
	{
		type: "crm_create_ticket", en: "OpenCRM: create ticket", cs: "OpenCRM: vytvořit ticket",
		descriptionEn: "Creates a support ticket in OpenCRM (requires CRM write access).",
		descriptionCs: "Vytvoří ticket v OpenCRM (vyžaduje právo zápisu do CRM).",
		fields: [
			field({ key: "subject", kind: "text", required: true, en: "Subject", cs: "Předmět" }),
			field({ key: "description", kind: "textarea", en: "Description", cs: "Popis" }),
			field({ key: "companyId", kind: "text", en: "Company ID (optional)", cs: "ID firmy (volitelné)" }),
			field({ key: "contactId", kind: "text", en: "Contact ID (optional)", cs: "ID kontaktu (volitelné)" }),
			field({ key: "priority", kind: "select", en: "Priority", cs: "Priorita", options: [
				{ value: "low", en: "Low", cs: "Nízká" }, { value: "normal", en: "Normal", cs: "Normální" },
				{ value: "high", en: "High", cs: "Vysoká" }, { value: "urgent", en: "Urgent", cs: "Urgentní" },
			] }),
		],
		outputs: ["ticketId", "subject", "status"],
	},
	{
		type: "crm_update_record", en: "OpenCRM: update record", cs: "OpenCRM: upravit záznam",
		descriptionEn: "Updates a deal stage/status or other fields from a JSON object (requires CRM write access).",
		descriptionCs: "Upraví fázi/stav obchodu či jiná pole z JSON objektu (vyžaduje právo zápisu do CRM).",
		fields: [
			field({ key: "entity", kind: "select", required: true, en: "Record type", cs: "Typ záznamu", options: [
				{ value: "deals", en: "Deal", cs: "Obchod" }, { value: "tickets", en: "Ticket", cs: "Ticket" },
				{ value: "companies", en: "Company", cs: "Firma" }, { value: "contacts", en: "Contact", cs: "Kontakt" },
			] }),
			field({ key: "entityId", kind: "text", required: true, en: "Record ID", cs: "ID záznamu" }),
			field({ key: "fieldsJson", kind: "textarea", required: true, en: "Fields JSON", cs: "Pole (JSON)", placeholder: "{\"stage\": \"won\"}" }),
		],
		outputs: ["entityId", "stage", "status"],
	},
	{
		type: "warehouse_create_transfer", en: "OpenWarehouse: create transfer", cs: "OpenWarehouse: vytvořit převod",
		descriptionEn: "Creates a draft transfer of one item between warehouses (requires Warehouse write access). It is not sent automatically.",
		descriptionCs: "Vytvoří koncept převodu jedné položky mezi sklady (vyžaduje právo zápisu do skladu). Neodesílá se automaticky.",
		fields: [
			field({ key: "itemId", kind: "text", required: true, en: "Item ID", cs: "ID položky" }),
			field({ key: "fromWarehouseId", kind: "text", required: true, en: "From warehouse ID", cs: "ID zdrojového skladu" }),
			field({ key: "toWarehouseId", kind: "text", required: true, en: "To warehouse ID", cs: "ID cílového skladu" }),
			field({ key: "fromLocationId", kind: "text", en: "From location ID (optional)", cs: "ID zdrojového umístění (volitelné)" }),
			field({ key: "toLocationId", kind: "text", en: "To location ID (optional)", cs: "ID cílového umístění (volitelné)" }),
			field({ key: "qty", kind: "text", required: true, en: "Quantity", cs: "Množství" }),
			field({ key: "batch", kind: "text", en: "Batch (optional)", cs: "Šarže (volitelná)" }),
			field({ key: "note", kind: "text", en: "Note", cs: "Poznámka" }),
		],
		outputs: ["transferId", "status"],
	},
	{
		type: "warehouse_find_item", en: "OpenWarehouse: find item", cs: "OpenWarehouse: najít položku",
		descriptionEn: "Looks an item up by SKU, EAN or barcode and reports its total stock (requires Warehouse read access).",
		descriptionCs: "Najde položku podle SKU, EAN nebo čárového kódu a vrátí celkový stav (vyžaduje právo čtení skladu).",
		fields: [
			field({ key: "code", kind: "text", required: true, en: "SKU / EAN / barcode", cs: "SKU / EAN / čárový kód" }),
			field({ key: "saveAs", kind: "text", en: "Save summary text as variable", cs: "Uložit shrnutí jako proměnnou", placeholder: "stockSummary" }),
		],
		outputs: ["found", "itemId", "sku", "itemName", "totalMilli", "text"],
	},
	{
		type: "tables_update_record", en: "OpenTables: update record", cs: "OpenTables: upravit záznam",
		descriptionEn: "Updates fields of an OpenTables record (requires Tables write access).",
		descriptionCs: "Upraví pole záznamu v OpenTables (vyžaduje právo zápisu do OpenTables).",
		fields: [
			field({ key: "tableId", kind: "text", required: true, en: "Table ID", cs: "ID tabulky" }),
			field({ key: "recordId", kind: "text", required: true, en: "Record ID", cs: "ID záznamu" }),
			field({ key: "valuesJson", kind: "textarea", required: true, en: "Values JSON", cs: "Hodnoty (JSON)", placeholder: "{\"fld_1\": \"Done\"}" }),
		],
		outputs: ["recordId"],
	},
	{
		type: "tables_query_records", en: "OpenTables: query records", cs: "OpenTables: dotaz na záznamy",
		descriptionEn: "Reads records from an OpenTables table as JSON text (requires Tables read access).",
		descriptionCs: "Přečte záznamy z tabulky v OpenTables jako JSON text (vyžaduje právo čtení OpenTables).",
		fields: [
			field({ key: "tableId", kind: "text", required: true, en: "Table ID", cs: "ID tabulky" }),
			field({ key: "search", kind: "text", en: "Search text (optional)", cs: "Hledaný text (volitelné)" }),
			field({ key: "limit", kind: "number", en: "Limit (1-100, default 20)", cs: "Limit (1-100, výchozí 20)" }),
			field({ key: "saveAs", kind: "text", en: "Save JSON text as variable", cs: "Uložit JSON text jako proměnnou", placeholder: "recordsJson" }),
		],
		outputs: ["count", "recordsJson", "text"],
	},
	{
		type: "accounting_create_draft_invoice", en: "OpenAccounting: create draft invoice", cs: "OpenAccounting: vytvořit koncept faktury",
		descriptionEn: "Creates a DRAFT invoice only — never issued, sent or paid (requires Accounting write access).",
		descriptionCs: "Vytvoří jen KONCEPT faktury — nikdy ji nevystaví, nepošle ani nezaplatí (vyžaduje právo zápisu do účetnictví).",
		fields: [
			field({ key: "direction", kind: "select", en: "Direction", cs: "Směr", options: [
				{ value: "issued", en: "Issued", cs: "Vydaná" }, { value: "received", en: "Received", cs: "Přijatá" },
			] }),
			field({ key: "partnerName", kind: "text", required: true, en: "Partner name", cs: "Partner" }),
			field({ key: "itemDescription", kind: "text", required: true, en: "Item description", cs: "Popis položky" }),
			field({ key: "amountMinor", kind: "number", required: true, en: "Unit price (minor units, excl. VAT)", cs: "Jednotková cena (haléře, bez DPH)" }),
			field({ key: "quantity", kind: "text", en: "Quantity (default 1)", cs: "Množství (výchozí 1)" }),
			field({ key: "vatRateBps", kind: "number", en: "VAT rate (basis points, 2100 = 21%)", cs: "Sazba DPH (bazické body, 2100 = 21 %)" }),
			field({ key: "note", kind: "textarea", en: "Note", cs: "Poznámka" }),
		],
		outputs: ["invoiceId", "status", "totalMinor"],
	},
	{
		type: "dashboards_report", en: "OpenDashboards: KPI report text", cs: "OpenDashboards: text KPI reportu",
		descriptionEn: "Computes a dashboard as its owner would see it and returns the KPI report as text for later steps (requires Dashboards read access).",
		descriptionCs: "Spočítá dashboard tak, jak ho vidí vlastník, a vrátí KPI report jako text pro další kroky (vyžaduje právo čtení OpenDashboards).",
		fields: [
			field({ key: "dashboardId", kind: "text", required: true, en: "Dashboard ID", cs: "ID dashboardu" }),
			field({ key: "saveAs", kind: "text", en: "Save report text as variable", cs: "Uložit text reportu jako proměnnou", placeholder: "kpiReport" }),
		],
		outputs: ["dashboardName", "text"],
	},
	{
		type: "site_publish", en: "OpenSites: publish site", cs: "OpenSites: publikovat web",
		descriptionEn: "Publishes the current draft of an OpenSites website (requires Sites write access).",
		descriptionCs: "Publikuje aktuální koncept webu v OpenSites (vyžaduje právo zápisu do OpenSites).",
		fields: [
			field({ key: "siteId", kind: "text", required: true, en: "Site ID", cs: "ID webu" }),
		],
		outputs: ["versionNo", "publicPath"],
	},
	{
		type: "http_request", en: "External HTTP Request", cs: "Externí HTTP požadavek",
		descriptionEn: "Calls an external HTTPS endpoint (GET/POST/PATCH) with optional JSON headers and body. Only port 443; private/localhost/metadata hosts are blocked literally and after DNS resolution, redirects are re-validated, and time/response size are capped.",
		descriptionCs: "Zavolá externí HTTPS endpoint (GET/POST/PATCH) s volitelnými hlavičkami a tělem. Jen port 443; privátní/localhost/metadata hosty jsou blokované doslovně i po DNS rozlišení, přesměrování se znovu ověřují a čas i velikost odpovědi jsou omezené.",
		fields: [
			field({ key: "method", kind: "select", required: true, en: "Method", cs: "Metoda", options: [
				{ value: "GET", en: "GET", cs: "GET" },
				{ value: "POST", en: "POST", cs: "POST" },
				{ value: "PATCH", en: "PATCH", cs: "PATCH" },
			] }),
			field({ key: "url", kind: "text", required: true, en: "HTTPS URL", cs: "HTTPS URL", placeholder: "https://api.example.com/hook" }),
			field({ key: "headersJson", kind: "textarea", en: "Headers (JSON object, optional)", cs: "Hlavičky (JSON objekt, volitelné)" }),
			field({ key: "body", kind: "textarea", en: "Body (optional)", cs: "Tělo požadavku (volitelné)" }),
			field({ key: "saveAs", kind: "text", en: "Save response text as variable", cs: "Uložit odpověď jako proměnnou", placeholder: "httpResponse" }),
		],
		outputs: ["status", "ok", "text", "json"],
	},
];

export const TRIGGER_TYPES = TRIGGER_CATALOG.map((entry) => entry.type);
export const STEP_TYPES = STEP_CATALOG.map((entry) => entry.type);

/* ------------------------------------------------------------ code step */

/**
 * Parses the code step's allowedDomains parameter: comma/space separated exact
 * hosts or `*.domain` wildcards. Schemes, paths, ports, userinfo, localhost,
 * *.local/*.internal and IP literals are rejected here; the runner re-checks
 * every fetch (including DNS results and redirects) at run time.
 */
export function parseAllowedDomains(raw: string | undefined): { domains: string[]; errors: string[] } {
	const domains: string[] = [];
	const errors: string[] = [];
	for (const part of (raw ?? "").split(/[,\s]+/).filter(Boolean)) {
		const host = part.trim().toLowerCase().replace(/\.$/, "");
		const bare = host.startsWith("*.") ? host.slice(2) : host;
		if (domains.length >= AUTOMATE_CODE_MAX_ALLOWED_DOMAINS) { errors.push(`at most ${AUTOMATE_CODE_MAX_ALLOWED_DOMAINS} allowed domains`); break; }
		if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(bare) || bare.length > 253) {
			errors.push(`"${part}" is not a valid domain (use example.com or *.example.com, no scheme/port/path)`);
			continue;
		}
		if (bare === "localhost" || bare.endsWith(".localhost") || bare.endsWith(".local") || bare.endsWith(".internal") || /^\d+\.\d+\.\d+\.\d+$/.test(bare)) {
			errors.push(`"${part}" is a local/private address and can never be allowed`);
			continue;
		}
		if (!domains.includes(host)) domains.push(host);
	}
	return { domains, errors };
}

/** True when `hostname` is allowed by a parsed allowedDomains list. */
export function hostAllowedByDomains(hostname: string, domains: string[]): boolean {
	const host = hostname.toLowerCase().replace(/\.$/, "");
	return domains.some((domain) => domain.startsWith("*.") ? host.endsWith(domain.slice(1)) && host !== domain.slice(2) : host === domain);
}

/**
 * Syntax-checks App Script code exactly as the sandbox wraps it
 * (`(async () => { … })()`, so top-level `return`/`await` are legal) and
 * returns the parser's message, or null when the code parses. This is
 * parse-only: constructing a function never runs its body, so checking
 * untrusted editor/AI code here cannot execute it. A non-SyntaxError (a
 * browser CSP refusing code generation) is not proof the code is wrong, so
 * it does not block the save — the server re-checks without that limit.
 */
export function validateCodeSyntax(code: string): string | null {
	try {
		// eslint-disable-next-line no-new-func -- parse-only, never invoked (see above)
		new Function(`return (async () => {\n${code}\n})();`);
		return null;
	} catch (error) {
		return error instanceof SyntaxError ? error.message.slice(0, 300) : null;
	}
}

/* --------------------------------------------------------------- validation */

const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const VARIABLE_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const MAX_PARAM_LENGTH = 20_000;

function asRecord(value: unknown): Record<string, unknown> | null {
	return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function cleanParams(raw: unknown, allowed: Set<string>, errors: string[], where: string): Record<string, string> {
	const params: Record<string, string> = {};
	const record = asRecord(raw);
	if (raw !== undefined && !record) {
		errors.push(`${where}: params must be an object`);
		return params;
	}
	for (const [key, value] of Object.entries(record ?? {})) {
		if (!allowed.has(key)) continue; // unknown keys are dropped, never stored
		if (value === null || value === undefined) continue;
		const text = typeof value === "string" ? value : typeof value === "number" || typeof value === "boolean" ? String(value) : null;
		if (text === null) {
			errors.push(`${where}: parameter "${key}" must be text`);
			continue;
		}
		if (text.length > MAX_PARAM_LENGTH) {
			errors.push(`${where}: parameter "${key}" is too long`);
			continue;
		}
		if (text !== "") params[key] = text;
	}
	return params;
}

function cleanCondition(raw: unknown, errors: string[], where: string): AutomateCondition | undefined {
	if (raw === undefined || raw === null) return undefined;
	const record = asRecord(raw);
	if (!record) {
		errors.push(`${where}: condition must be an object`);
		return undefined;
	}
	const operator = String(record.operator ?? "");
	if (!CONDITION_OPERATORS.includes(operator as AutomateConditionOperator)) {
		errors.push(`${where}: unknown condition operator "${operator}"`);
		return undefined;
	}
	const left = typeof record.left === "string" ? record.left.slice(0, MAX_PARAM_LENGTH) : "";
	const right = typeof record.right === "string" ? record.right.slice(0, MAX_PARAM_LENGTH) : undefined;
	return { left, operator: operator as AutomateConditionOperator, ...(right !== undefined && right !== "" ? { right } : {}) };
}

export type DefinitionValidation = { ok: true; definition: AutomateDefinition } | { ok: false; errors: string[] };

/**
 * Validates and normalises an untrusted definition (editor save, template,
 * AI proposal). Unknown trigger/step types and unknown parameters are
 * rejected or dropped here, so nothing downstream ever executes a shape the
 * catalog does not describe. `checkCodeSyntax: false` is only for reading
 * back a definition stored before syntax checking existed (parseDefinition):
 * such a flow must stay openable so its owner can fix the code, instead of
 * the whole definition vanishing from the editor.
 */
export function validateDefinition(
	input: unknown,
	options: { checkCodeSyntax?: boolean } = {},
): DefinitionValidation {
	const errors: string[] = [];
	const root = asRecord(input);
	if (!root) return { ok: false, errors: ["definition must be an object"] };
	if (JSON.stringify(input).length > AUTOMATE_MAX_DEFINITION_BYTES) {
		return { ok: false, errors: ["definition is too large"] };
	}

	const triggerRaw = asRecord(root.trigger);
	const triggerType = String(triggerRaw?.type ?? "") as AutomateTriggerType;
	const triggerEntry = TRIGGER_CATALOG.find((entry) => entry.type === triggerType);
	if (!triggerEntry) errors.push(`unknown trigger type "${triggerType}"`);
	const triggerParams = cleanParams(
		triggerRaw?.params,
		new Set((triggerEntry?.fields ?? []).map((f) => f.key)),
		errors,
		"trigger",
	);
	if (triggerEntry) {
		for (const f of triggerEntry.fields) {
			if (f.required && !triggerParams[f.key]) errors.push(`trigger: "${f.key}" is required`);
			if (f.kind === "select" && triggerParams[f.key] && f.options && !f.options.some((o) => o.value === triggerParams[f.key])) {
				errors.push(`trigger: "${f.key}" has an unsupported value`);
			}
		}
		if (triggerType === "schedule") errors.push(...validateScheduleParams(triggerParams));
	}

	const stepsRaw = Array.isArray(root.steps) ? root.steps : null;
	if (!stepsRaw) errors.push("steps must be an array");
	if (stepsRaw && stepsRaw.length > AUTOMATE_MAX_STEPS) errors.push(`at most ${AUTOMATE_MAX_STEPS} steps`);
	const steps: AutomateStep[] = [];
	const seenIds = new Set<string>();
	for (const [index, rawStep] of (stepsRaw ?? []).entries()) {
		const where = `step ${index + 1}`;
		const record = asRecord(rawStep);
		if (!record) {
			errors.push(`${where}: must be an object`);
			continue;
		}
		const type = String(record.type ?? "") as AutomateStepType;
		const entry = STEP_CATALOG.find((item) => item.type === type);
		if (!entry) {
			errors.push(`${where}: unknown step type "${type}"`);
			continue;
		}
		let id = typeof record.id === "string" && ID_PATTERN.test(record.id) ? record.id : `step${index + 1}`;
		while (seenIds.has(id)) id = `${id}_`;
		seenIds.add(id);
		const params = cleanParams(record.params, new Set(entry.fields.map((f) => f.key)), errors, where);
		for (const f of entry.fields) {
			if (f.required && !params[f.key]) errors.push(`${where} (${type}): "${f.key}" is required`);
			if (f.kind === "select" && params[f.key] && f.options && !f.options.some((o) => o.value === params[f.key])) {
				errors.push(`${where} (${type}): "${f.key}" has an unsupported value`);
			}
			if (f.kind === "number" && params[f.key] && !Number.isFinite(Number(params[f.key]))) {
				errors.push(`${where} (${type}): "${f.key}" must be a number`);
			}
		}
		if ((type === "ai" || type === "day_brief" || type === "http_request" || type === "warehouse_find_item" || type === "tables_query_records" || type === "dashboards_report") && params.saveAs && !VARIABLE_PATTERN.test(params.saveAs)) {
			errors.push(`${where} (${type}): "saveAs" must be a variable name`);
		}
		if (type === "set_variable" && params.name && !VARIABLE_PATTERN.test(params.name)) {
			errors.push(`${where} (set_variable): "name" must be a variable name`);
		}
		if (type === "code") {
			if (params.code && params.code.length > AUTOMATE_CODE_MAX_CHARS) errors.push(`${where} (code): code is longer than ${AUTOMATE_CODE_MAX_CHARS} characters`);
			if (params.code && options.checkCodeSyntax !== false) {
				const syntaxError = validateCodeSyntax(params.code);
				if (syntaxError) errors.push(`${where} (code): syntax error: ${syntaxError}`);
			}
			for (const error of parseAllowedDomains(params.allowedDomains).errors) errors.push(`${where} (code): ${error}`);
			if (params.timeoutSeconds) {
				const timeout = Number(params.timeoutSeconds);
				if (!Number.isInteger(timeout) || timeout < 1 || timeout > AUTOMATE_CODE_MAX_TIMEOUT_SECONDS) errors.push(`${where} (code): "timeoutSeconds" must be an integer 1–${AUTOMATE_CODE_MAX_TIMEOUT_SECONDS}`);
			}
			if (params.saveAs && !VARIABLE_PATTERN.test(params.saveAs)) errors.push(`${where} (code): "saveAs" must be a variable name`);
		}
		const condition = cleanCondition(record.condition, errors, where);
		steps.push({ id, type, params, ...(condition ? { condition } : {}) });
	}

	const variables: Record<string, string> = {};
	const variablesRaw = asRecord(root.variables);
	if (root.variables !== undefined && !variablesRaw) errors.push("variables must be an object");
	for (const [name, value] of Object.entries(variablesRaw ?? {})) {
		if (!VARIABLE_PATTERN.test(name)) {
			errors.push(`variable "${name}" has an invalid name`);
			continue;
		}
		if (typeof value !== "string" || value.length > MAX_PARAM_LENGTH) {
			errors.push(`variable "${name}" must be text`);
			continue;
		}
		variables[name] = value;
	}
	if (Object.keys(variables).length > 50) errors.push("at most 50 variables");

	if (errors.length) return { ok: false, errors };
	return {
		ok: true,
		definition: { version: 1, trigger: { type: triggerType, params: triggerParams }, steps, variables },
	};
}

export function parseDefinition(json: string | null | undefined): AutomateDefinition | null {
	if (!json) return null;
	try {
		// Stored definitions skip the syntax check (see validateDefinition):
		// a flow saved with broken code before that check existed must still
		// load so it can be fixed; running it records the syntax error.
		const result = validateDefinition(JSON.parse(json), { checkCodeSyntax: false });
		return result.ok ? result.definition : null;
	} catch {
		return null;
	}
}

/* ---------------------------------------------------------------- schedule */

const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

export function validateScheduleParams(params: Record<string, string>): string[] {
	const errors: string[] = [];
	const mode = params.mode ?? "daily";
	if (mode === "daily" || mode === "weekly") {
		if (!TIME_PATTERN.test(params.time ?? "")) errors.push('trigger: "time" must be HH:MM');
	}
	if (mode === "weekly") {
		const days = parseWeekdays(params.weekdays);
		if (!days.length) errors.push('trigger: "weekdays" must list days 0-6');
	}
	if (mode === "interval") {
		const every = Number(params.everyMinutes);
		if (!Number.isInteger(every) || every < 5 || every > 7 * 24 * 60) {
			errors.push('trigger: "everyMinutes" must be between 5 and 10080');
		}
	}
	if (mode === "cron" && !parseCron(params.cron ?? "")) {
		errors.push('trigger: "cron" must be a 5-field cron expression');
	}
	if (params.timeZone && !isValidTimeZone(params.timeZone)) errors.push('trigger: "timeZone" is not a valid timezone');
	return errors;
}

export function isValidTimeZone(timeZone: string): boolean {
	try {
		new Intl.DateTimeFormat("en-US", { timeZone });
		return true;
	} catch {
		return false;
	}
}

export function parseWeekdays(raw: string | undefined): number[] {
	if (!raw) return [];
	const days = raw.split(/[,\s]+/).filter(Boolean).map(Number);
	return [...new Set(days.filter((day) => Number.isInteger(day) && day >= 0 && day <= 6))].sort();
}

type CronField = { values: Set<number> | null }; // null = *

function parseCronField(raw: string, min: number, max: number): CronField | null {
	if (raw === "*") return { values: null };
	const values = new Set<number>();
	for (const part of raw.split(",")) {
		const match = /^(\*|\d+)(?:-(\d+))?(?:\/(\d+))?$/.exec(part);
		if (!match) return null;
		const step = match[3] ? Number(match[3]) : 1;
		if (!Number.isInteger(step) || step < 1 || step > max - min + 1) return null;
		const from = match[1] === "*" ? min : Number(match[1]);
		const to = match[2] ? Number(match[2]) : match[1] === "*" ? max : from;
		if (from < min || to > max || from > to) return null;
		for (let value = from; value <= to; value += step) values.add(value);
	}
	return values.size ? { values } : null;
}

export type CronExpression = { minute: CronField; hour: CronField; dayOfMonth: CronField; month: CronField; dayOfWeek: CronField };

/** Five-field cron (minute hour day-of-month month day-of-week); names are not supported. */
export function parseCron(raw: string): CronExpression | null {
	const parts = raw.trim().split(/\s+/);
	if (parts.length !== 5) return null;
	const minute = parseCronField(parts[0], 0, 59);
	const hour = parseCronField(parts[1], 0, 23);
	const dayOfMonth = parseCronField(parts[2], 1, 31);
	const month = parseCronField(parts[3], 1, 12);
	// 7 is Sunday in classic cron; normalise it to 0.
	const dowRaw = parts[4].replace(/\b7\b/g, "0");
	const dayOfWeek = parseCronField(dowRaw, 0, 6);
	if (!minute || !hour || !dayOfMonth || !month || !dayOfWeek) return null;
	return { minute, hour, dayOfMonth, month, dayOfWeek };
}

export type ZonedParts = { year: number; month: number; day: number; hour: number; minute: number; weekday: number; dateKey: string };

/** Wall-clock parts of `date` in `timeZone` (UTC when the zone is missing/invalid). */
export function zonedParts(date: Date, timeZone: string | undefined): ZonedParts {
	const zone = timeZone && isValidTimeZone(timeZone) ? timeZone : "UTC";
	const parts = new Intl.DateTimeFormat("en-US", {
		timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit",
		hour: "2-digit", minute: "2-digit", hourCycle: "h23", weekday: "short",
	}).formatToParts(date);
	const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
	const weekdays: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
	const year = Number(get("year"));
	const month = Number(get("month"));
	const day = Number(get("day"));
	return {
		year, month, day,
		hour: Number(get("hour")) % 24,
		minute: Number(get("minute")),
		weekday: weekdays[get("weekday")] ?? 0,
		dateKey: `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
	};
}

function cronMatches(cron: CronExpression, parts: ZonedParts): boolean {
	const inField = (field: CronField, value: number) => field.values === null || field.values.has(value);
	if (!inField(cron.minute, parts.minute) || !inField(cron.hour, parts.hour) || !inField(cron.month, parts.month)) return false;
	// Classic cron: when both day fields are restricted, either may match.
	const domRestricted = cron.dayOfMonth.values !== null;
	const dowRestricted = cron.dayOfWeek.values !== null;
	const dom = inField(cron.dayOfMonth, parts.day);
	const dow = inField(cron.dayOfWeek, parts.weekday);
	if (domRestricted && dowRestricted) return dom || dow;
	return dom && dow;
}

/**
 * The dedupe key of the schedule slot that is due at `now`, or null. The sweep
 * runs every minute and inserts a run with this key under a unique index, so
 * a slot fires exactly once even across restarts and overlapping sweeps:
 * daily/weekly slots stay due for the rest of their day (a missed 08:00 still
 * fires when the server comes back at 09:30, once), interval slots are
 * fixed buckets, cron slots are the matching minute.
 */
export function scheduleSlotKey(params: Record<string, string>, now: Date): string | null {
	const mode = params.mode ?? "daily";
	const parts = zonedParts(now, params.timeZone);
	if (mode === "interval") {
		const every = Number(params.everyMinutes);
		if (!Number.isInteger(every) || every < 5) return null;
		return `interval:${Math.floor(now.getTime() / (every * 60_000))}`;
	}
	if (mode === "cron") {
		const cron = parseCron(params.cron ?? "");
		if (!cron || !cronMatches(cron, parts)) return null;
		return `cron:${parts.dateKey}T${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}`;
	}
	if (!TIME_PATTERN.test(params.time ?? "")) return null;
	const [hour, minute] = params.time.split(":").map(Number);
	if (parts.hour * 60 + parts.minute < hour * 60 + minute) return null;
	if (mode === "weekly" && !parseWeekdays(params.weekdays).includes(parts.weekday)) return null;
	return `${mode}:${parts.dateKey}`;
}

/* ------------------------------------------------------------ interpolation */

export type AutomateContext = {
	trigger: Record<string, unknown>;
	steps: Record<string, Record<string, unknown>>;
	variables: Record<string, string>;
	flow: { id: string; name: string };
	run: { id: string };
	/** Approval decisions by step id, filled when a paused run resumes. */
	approvals: Record<string, { decision: "approved" | "rejected"; decidedBy: string; note?: string }>;
};

export function emptyContext(flow: { id: string; name: string }, runId: string, trigger: Record<string, unknown>, variables: Record<string, string>): AutomateContext {
	return { trigger, steps: {}, variables: { ...variables }, flow, run: { id: runId }, approvals: {} };
}

function lookupPath(context: AutomateContext, path: string): unknown {
	const segments = path.split(".").filter(Boolean);
	if (!segments.length || segments.length > 6) return undefined;
	let current: unknown = context as unknown as Record<string, unknown>;
	for (const segment of segments) {
		if (!current || typeof current !== "object") return undefined;
		// Never walk the prototype chain: {{trigger.constructor}} must stay empty.
		if (!Object.prototype.hasOwnProperty.call(current, segment)) return undefined;
		current = (current as Record<string, unknown>)[segment];
	}
	return current;
}

export function stringifyValue(value: unknown): string {
	if (value === null || value === undefined) return "";
	if (typeof value === "string") return value;
	if (typeof value === "number" || typeof value === "boolean") return String(value);
	try {
		return JSON.stringify(value);
	} catch {
		return "";
	}
}

export function escapeHtml(text: string): string {
	return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/**
 * Renders {{path.to.value}} placeholders from the run context. `\{{` is an
 * escaped literal `{{`. Unknown paths render empty. With `escapeHtml`, the
 * substituted values (not the template itself) are HTML-escaped, so trigger
 * data can never inject markup into an outgoing mail body.
 */
export function renderTemplate(template: string, context: AutomateContext, options: { escapeHtml?: boolean } = {}): string {
	const ESCAPED = "\u0000AUTOMATE_LBRACE\u0000";
	return template
		.replace(/\\\{\{/g, ESCAPED)
		.replace(/\{\{\s*([A-Za-z0-9_.]+)\s*\}\}/g, (_match, path: string) => {
			const value = stringifyValue(lookupPath(context, path));
			return options.escapeHtml ? escapeHtml(value) : value;
		})
		.split(ESCAPED)
		.join("{{");
}

export function renderParams(params: Record<string, string>, context: AutomateContext): Record<string, string> {
	const rendered: Record<string, string> = {};
	for (const [key, value] of Object.entries(params)) rendered[key] = renderTemplate(value, context);
	return rendered;
}

/* --------------------------------------------------------------- conditions */

export function evaluateCondition(condition: AutomateCondition, context: AutomateContext): boolean {
	const left = renderTemplate(condition.left ?? "", context);
	const right = renderTemplate(condition.right ?? "", context);
	const leftTrim = left.trim();
	const rightTrim = right.trim();
	switch (condition.operator) {
		case "is_empty": return leftTrim === "";
		case "is_not_empty": return leftTrim !== "";
		case "equals": return leftTrim.toLowerCase() === rightTrim.toLowerCase();
		case "not_equals": return leftTrim.toLowerCase() !== rightTrim.toLowerCase();
		case "contains": return left.toLowerCase().includes(rightTrim.toLowerCase());
		case "not_contains": return !left.toLowerCase().includes(rightTrim.toLowerCase());
		case "starts_with": return leftTrim.toLowerCase().startsWith(rightTrim.toLowerCase());
		case "ends_with": return leftTrim.toLowerCase().endsWith(rightTrim.toLowerCase());
		case "matches": {
			// Bounded pattern and input: a flow author cannot stall the engine.
			if (rightTrim.length > 200) return false;
			try {
				return new RegExp(rightTrim, "i").test(left.slice(0, 10_000));
			} catch {
				return false;
			}
		}
		default: {
			const a = Number(leftTrim);
			const b = Number(rightTrim);
			if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
			if (condition.operator === "greater_than") return a > b;
			if (condition.operator === "greater_or_equal") return a >= b;
			if (condition.operator === "less_than") return a < b;
			return a <= b;
		}
	}
}

/* ----------------------------------------------------------- trigger match */

export function mailTriggerMatches(params: Record<string, string>, mail: { from: string; subject: string; mailboxId: string }): boolean {
	if (params.mailboxId && params.mailboxId !== mail.mailboxId) return false;
	if (params.fromContains && !mail.from.toLowerCase().includes(params.fromContains.trim().toLowerCase())) return false;
	if (params.subjectContains && !mail.subject.toLowerCase().includes(params.subjectContains.trim().toLowerCase())) return false;
	return true;
}

export function formTriggerMatches(params: Record<string, string>, formId: string): boolean {
	return !params.formId || params.formId === formId;
}

export function driveTriggerMatches(
	params: Record<string, string>,
	item: { name: string; kind: string; parentId: string | null },
): boolean {
	if (params.folderId && params.folderId !== (item.parentId ?? "")) return false;
	if (params.kind && params.kind !== item.kind) return false;
	if (params.nameContains && !item.name.toLowerCase().includes(params.nameContains.trim().toLowerCase())) return false;
	return true;
}

/* -------------------------------------------------------------- permissions */

export type FlowAccess = { ownerId: string; sharedViewerIds: string[] };

export function canViewFlow(flow: FlowAccess, userId: string): boolean {
	return flow.ownerId === userId || flow.sharedViewerIds.includes(userId);
}

/** Only the owner edits, enables, runs or deletes; shares are read-only. */
export function canEditFlow(flow: FlowAccess, userId: string): boolean {
	return flow.ownerId === userId;
}

/**
 * The central module-access requirement of every trigger and step, in one
 * place so the executor, the trigger dispatcher and the tests cannot drift.
 * `null` means the step/trigger touches no other module (the flow owner's
 * right to run OpenAutomate itself is checked separately); day_brief reads
 * several personal modules and filters per section instead of failing.
 * Module ids are WorkspaceModuleId values, kept as strings here so this
 * module stays dependency-free for the client editor and unit tests.
 */
export type AutomateModuleRequirement = { moduleId: string; level: "read" | "write" };

export const TRIGGER_MODULE_REQUIREMENT: Record<AutomateTriggerType, AutomateModuleRequirement | null> = {
	manual: null,
	mail: { moduleId: "mail", level: "read" },
	form: { moduleId: "forms", level: "read" },
	drive: { moduleId: "drive", level: "read" },
	schedule: null,
	webhook: null,
	crm_event: { moduleId: "crm", level: "read" },
	warehouse_event: { moduleId: "warehouse", level: "read" },
	tables_event: { moduleId: "tables", level: "read" },
	accounting_event: { moduleId: "accounting", level: "read" },
};

export const STEP_MODULE_REQUIREMENT: Record<AutomateStepType, AutomateModuleRequirement | null> = {
	condition: null,
	approval: null,
	ai: null,
	set_variable: null,
	day_brief: null,
	send_mail: { moduleId: "mail", level: "write" },
	create_task: { moduleId: "tasks", level: "write" },
	create_event: { moduleId: "calendar", level: "write" },
	create_drive_file: { moduleId: "drive", level: "write" },
	create_drive_folder: { moduleId: "drive", level: "write" },
	send_chat: { moduleId: "chat", level: "write" },
	notify: null,
	move_mail: { moduleId: "mail", level: "write" },
	code: null,
	crm_create_activity: { moduleId: "crm", level: "write" },
	crm_create_deal: { moduleId: "crm", level: "write" },
	crm_create_ticket: { moduleId: "crm", level: "write" },
	crm_update_record: { moduleId: "crm", level: "write" },
	warehouse_movement: { moduleId: "warehouse", level: "write" },
	warehouse_create_transfer: { moduleId: "warehouse", level: "write" },
	warehouse_find_item: { moduleId: "warehouse", level: "read" },
	tables_add_record: { moduleId: "tables", level: "write" },
	tables_update_record: { moduleId: "tables", level: "write" },
	tables_query_records: { moduleId: "tables", level: "read" },
	accounting_draft_expense: { moduleId: "accounting", level: "write" },
	accounting_create_draft_invoice: { moduleId: "accounting", level: "write" },
	dashboards_report: { moduleId: "dashboards", level: "read" },
	site_publish: { moduleId: "sites", level: "write" },
	http_request: null,
};

/**
 * Whether a module event (CRM/Warehouse/Tables/Accounting) matches a flow's
 * trigger parameters. `event` is the concrete event name the module hook
 * emitted; an empty/absent trigger event parameter matches any of them
 * (Tables), a set one must match exactly.
 */
export function moduleEventTriggerMatches(
	params: Record<string, string>,
	event: { event: string; tableId?: string },
): boolean {
	if (params.event && params.event !== event.event) return false;
	if (params.tableId && params.tableId !== (event.tableId ?? "")) return false;
	return true;
}

/* ----------------------------------------------------------------- secrets */

const SECRET_KEY = /(token|secret|password|passwd|authorization|signature|api[-_]?key|credential)/i;

/** Deep-copies a value for run history with secret-looking fields masked. */
export function redactSecrets<T>(value: T, depth = 0): T {
	if (depth > 8 || value === null || typeof value !== "object") return value;
	if (Array.isArray(value)) return value.map((item) => redactSecrets(item, depth + 1)) as T;
	const out: Record<string, unknown> = {};
	for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
		out[key] = SECRET_KEY.test(key) && typeof item === "string" && item ? "•••" : redactSecrets(item, depth + 1);
	}
	return out as T;
}

/** Truncates long strings inside a value so run history stays bounded. */
export function boundForHistory<T>(value: T, maxString = 4_000, depth = 0): T {
	if (typeof value === "string") return (value.length > maxString ? `${value.slice(0, maxString)}…` : value) as T;
	if (depth > 8 || value === null || typeof value !== "object") return value;
	if (Array.isArray(value)) return value.slice(0, 100).map((item) => boundForHistory(item, maxString, depth + 1)) as T;
	const out: Record<string, unknown> = {};
	for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
		out[key] = boundForHistory(item, maxString, depth + 1);
	}
	return out as T;
}

/* --------------------------------------------------------------- templates */

export type AutomateTemplate = {
	id: string;
	en: string;
	cs: string;
	descriptionEn: string;
	descriptionCs: string;
	flowNameEn: string;
	flowNameCs: string;
	definition: AutomateDefinition;
};

const step = (id: string, type: AutomateStepType, params: Record<string, string>): AutomateStep => ({ id, type, params });

export const AUTOMATE_TEMPLATES: AutomateTemplate[] = [
	{
		id: "mail-to-task",
		en: "Email → task", cs: "E-mail → úkol",
		descriptionEn: "Every new email becomes a task with the subject as its title.",
		descriptionCs: "Každý nový e-mail se stane úkolem s předmětem jako názvem.",
		flowNameEn: "Email to task", flowNameCs: "E-mail na úkol",
		definition: {
			version: 1,
			trigger: { type: "mail", params: {} },
			steps: [step("task", "create_task", { title: "{{trigger.subject}}", notes: "From: {{trigger.from}}\n\n{{trigger.snippet}}" })],
			variables: {},
		},
	},
	{
		id: "mail-ai-summary-task",
		en: "Important email → AI summary → task", cs: "Důležitý e-mail → AI shrnutí → úkol",
		descriptionEn: "AI summarises matching mail and files it as a task.",
		descriptionCs: "AI shrne vyhovující e-mail a uloží ho jako úkol.",
		flowNameEn: "Summarise mail into tasks", flowNameCs: "Shrnout e-maily do úkolů",
		definition: {
			version: 1,
			trigger: { type: "mail", params: { subjectContains: "" } },
			steps: [
				step("summary", "ai", { mode: "summarize", input: "Subject: {{trigger.subject}}\nFrom: {{trigger.from}}\n\n{{trigger.body}}", saveAs: "summary" }),
				step("task", "create_task", { title: "{{trigger.subject}}", notes: "{{variables.summary}}" }),
			],
			variables: {},
		},
	},
	{
		id: "form-to-drive-notify",
		en: "Form response → Drive file + notification", cs: "Odpověď formuláře → soubor v Drive + notifikace",
		descriptionEn: "Saves each form response as a Drive text file and notifies you.",
		descriptionCs: "Každou odpověď formuláře uloží jako textový soubor v Drive a pošle notifikaci.",
		flowNameEn: "Form responses to Drive", flowNameCs: "Odpovědi formuláře do Drive",
		definition: {
			version: 1,
			trigger: { type: "form", params: {} },
			steps: [
				step("file", "create_drive_file", {
					name: "{{trigger.formTitle}} – {{trigger.responseId}}.txt",
					content: "Form: {{trigger.formTitle}}\nRespondent: {{trigger.respondentEmail}}\n\n{{trigger.answersText}}",
				}),
				step("notify", "notify", { title: "{{trigger.formTitle}}", body: "New response from {{trigger.respondentEmail}}" }),
			],
			variables: {},
		},
	},
	{
		id: "daily-summary",
		en: "Daily summary", cs: "Denní shrnutí",
		descriptionEn: "Weekday mornings: day brief, AI summary, notification.",
		descriptionCs: "Všední rána: přehled dne, AI shrnutí, notifikace.",
		flowNameEn: "Daily summary", flowNameCs: "Denní shrnutí",
		definition: {
			version: 1,
			trigger: { type: "schedule", params: { mode: "weekly", time: "08:00", weekdays: "1,2,3,4,5" } },
			steps: [
				step("brief", "day_brief", { saveAs: "brief" }),
				step("summary", "ai", { mode: "summarize", input: "{{variables.brief}}", instructions: "Write a short morning brief with the most important items first.", saveAs: "summary" }),
				step("notify", "notify", { title: "Daily summary", body: "{{variables.summary}}" }),
			],
			variables: {},
		},
	},
	{
		id: "drive-file-notify",
		en: "New Drive file → notification", cs: "Nový soubor v Drive → notifikace",
		descriptionEn: "Notifies you about new files in Drive.",
		descriptionCs: "Upozorní na nové soubory v Drive.",
		flowNameEn: "New Drive files", flowNameCs: "Nové soubory v Drive",
		definition: {
			version: 1,
			trigger: { type: "drive", params: { kind: "file" } },
			steps: [step("notify", "notify", { title: "New file in Drive", body: "{{trigger.name}}" })],
			variables: {},
		},
	},
	{
		id: "approval-mail",
		en: "Email → approval → archive", cs: "E-mail → schválení → archiv",
		descriptionEn: "Asks for approval, then archives the email.",
		descriptionCs: "Vyžádá schválení a pak e-mail archivuje.",
		flowNameEn: "Approve then archive", flowNameCs: "Schválit a archivovat",
		definition: {
			version: 1,
			trigger: { type: "mail", params: {} },
			steps: [
				step("approve", "approval", { title: "{{trigger.subject}}", details: "From: {{trigger.from}}\n\n{{trigger.snippet}}" }),
				step("archive", "move_mail", { destination: "archived", markRead: "1" }),
			],
			variables: {},
		},
	},
];

/* ------------------------------------------------------------ AI proposals */

/**
 * Parses an AI-proposed flow from raw model text: extracts the JSON object
 * (fenced or bare), then runs the same validation as an editor save. The
 * result is only ever a draft for the owner to review — callers must create
 * it disabled.
 */
export function parseAiFlowProposal(raw: string): DefinitionValidation & { name?: string } {
	const text = raw.trim();
	const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
	const candidate = fenced ? fenced[1] : text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
	if (!candidate || !candidate.includes("{")) return { ok: false, errors: ["the AI reply contained no flow JSON"] };
	let parsed: unknown;
	try {
		parsed = JSON.parse(candidate);
	} catch {
		return { ok: false, errors: ["the AI reply was not valid JSON"] };
	}
	const record = asRecord(parsed);
	const name = typeof record?.name === "string" ? record.name.slice(0, 120) : undefined;
	// Accept both {name, definition:{...}} and a bare definition.
	const definitionInput = record && asRecord(record.definition) ? record.definition : parsed;
	const result = validateDefinition(definitionInput);
	return result.ok ? { ...result, name } : result;
}

/** True when a definition would send mail — the UI warns before enabling. */
export function definitionSendsMail(definition: AutomateDefinition): boolean {
	return definition.steps.some((item) => item.type === "send_mail");
}
