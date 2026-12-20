/**
 * OpenMind UI strings (EN + CS), resolved locally like wave1-i18n so the
 * wave-2 patch does not churn the locale catalogs; keys are namespaced
 * like catalog keys so they can be lifted verbatim later.
 */

export const MIND_STRINGS = {
	en: {
		"mind.title": "OpenMind",
		"mind.subtitle": "Mind maps stored as .openmind files in Drive — share and version them like any other file.",
		"mind.new": "New mind map",
		"mind.newTitle": "Map title",
		"mind.create": "Create",
		"mind.templates": "Start from a template",
		"mind.template.blank": "Blank",
		"mind.template.swot": "SWOT analysis",
		"mind.template.roadmap": "Roadmap",
		"mind.template.brainstorm": "Brainstorming",
		"mind.empty": "No mind maps yet. Create your first one above.",
		"mind.shared": "Shared with you",
		"mind.loadFailed": "Could not load mind maps.",
		"mind.createFailed": "Could not create the mind map.",
		"mind.back": "All mind maps",
		"mind.addChild": "Add child (Tab)",
		"mind.addSibling": "Add sibling (Enter)",
		"mind.rename": "Rename (F2)",
		"mind.delete": "Delete branch (Del)",
		"mind.collapse": "Collapse branch",
		"mind.expand": "Expand branch",
		"mind.color": "Branch colour",
		"mind.note": "Note",
		"mind.notePlaceholder": "Add a note to the selected node…",
		"mind.saveNote": "Save note",
		"mind.zoomIn": "Zoom in",
		"mind.zoomOut": "Zoom out",
		"mind.fit": "Fit to view",
		"mind.toTasks": "Branch → tasks",
		"mind.toDoc": "Branch → document",
		"mind.convertedTasks": "Created {count} task(s) in OpenTasks list “{list}”.",
		"mind.convertedDoc": "Created document “{name}”.",
		"mind.openDoc": "Open document",
		"mind.convertFailed": "Conversion failed.",
		"mind.readOnly": "View only — you do not have edit access to this file.",
		"mind.online": "Online now",
		"mind.you": "you",
		"mind.editingNode": "selected: {text}",
		"mind.conflict": "A peer edited the same node at the same time; the latest change won.",
		"mind.disconnected": "Connection lost — reconnecting…",
		"mind.saved": "All changes saved to Drive.",
		"mind.openInDrive": "Open in Drive (sharing & versions)",
		"mind.shareHint": "Share this map from Drive like any file; editors you share with can co-edit here in realtime.",
		"mind.keysHint": "Tab child · Enter sibling · F2 rename · Del delete · arrows move · drag to pan · wheel to zoom",
		"mind.newNode": "New idea",
		"mind.untitled": "Untitled mind map",
		"mind.notFound": "This mind map could not be opened. It may have been deleted or not shared with you.",
	},
	cs: {
		"mind.title": "OpenMind",
		"mind.subtitle": "Myšlenkové mapy uložené jako soubory .openmind v Drive — sdílejte a verzujte je jako ostatní soubory.",
		"mind.new": "Nová myšlenková mapa",
		"mind.newTitle": "Název mapy",
		"mind.create": "Vytvořit",
		"mind.templates": "Začít ze šablony",
		"mind.template.blank": "Prázdná",
		"mind.template.swot": "SWOT analýza",
		"mind.template.roadmap": "Roadmapa",
		"mind.template.brainstorm": "Brainstorming",
		"mind.empty": "Zatím žádné myšlenkové mapy. Vytvořte první výše.",
		"mind.shared": "Sdíleno s vámi",
		"mind.loadFailed": "Myšlenkové mapy se nepodařilo načíst.",
		"mind.createFailed": "Myšlenkovou mapu se nepodařilo vytvořit.",
		"mind.back": "Všechny myšlenkové mapy",
		"mind.addChild": "Přidat poduzel (Tab)",
		"mind.addSibling": "Přidat sourozence (Enter)",
		"mind.rename": "Přejmenovat (F2)",
		"mind.delete": "Smazat větev (Del)",
		"mind.collapse": "Sbalit větev",
		"mind.expand": "Rozbalit větev",
		"mind.color": "Barva větve",
		"mind.note": "Poznámka",
		"mind.notePlaceholder": "Přidejte poznámku k vybranému uzlu…",
		"mind.saveNote": "Uložit poznámku",
		"mind.zoomIn": "Přiblížit",
		"mind.zoomOut": "Oddálit",
		"mind.fit": "Přizpůsobit zobrazení",
		"mind.toTasks": "Větev → úkoly",
		"mind.toDoc": "Větev → dokument",
		"mind.convertedTasks": "Vytvořeno {count} úkolů v seznamu OpenTasks „{list}“.",
		"mind.convertedDoc": "Vytvořen dokument „{name}“.",
		"mind.openDoc": "Otevřít dokument",
		"mind.convertFailed": "Převod se nezdařil.",
		"mind.readOnly": "Jen pro čtení — k tomuto souboru nemáte oprávnění k úpravám.",
		"mind.online": "Právě online",
		"mind.you": "vy",
		"mind.editingNode": "vybráno: {text}",
		"mind.conflict": "Kolega upravil stejný uzel ve stejný čas; platí poslední změna.",
		"mind.disconnected": "Spojení ztraceno — znovu se připojuji…",
		"mind.saved": "Všechny změny jsou uložené v Drive.",
		"mind.openInDrive": "Otevřít v Drive (sdílení a verze)",
		"mind.shareHint": "Mapu sdílejte z Drive jako každý soubor; sdílení editoři tu mohou upravovat současně v reálném čase.",
		"mind.keysHint": "Tab poduzel · Enter sourozenec · F2 přejmenovat · Del smazat · šipky pohyb · tažením posun · kolečkem zoom",
		"mind.newNode": "Nový nápad",
		"mind.untitled": "Myšlenková mapa bez názvu",
		"mind.notFound": "Tuto myšlenkovou mapu nelze otevřít. Možná byla smazána nebo s vámi není sdílená.",
	},
} as const;

export type MindStringKey = keyof (typeof MIND_STRINGS)["en"];

export function mindText(
	locale: string,
	key: MindStringKey,
	vars?: Record<string, string | number>,
): string {
	const table = locale.toLowerCase().startsWith("cs") ? MIND_STRINGS.cs : MIND_STRINGS.en;
	let text: string = table[key] ?? MIND_STRINGS.en[key] ?? key;
	if (vars) {
		for (const [name, value] of Object.entries(vars)) {
			text = text.replaceAll(`{${name}}`, String(value));
		}
	}
	return text;
}
