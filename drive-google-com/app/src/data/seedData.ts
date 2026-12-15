import { DriveItem, Workspace } from '../types/drive';

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

export function createSeedWorkspaces(): Workspace[] {
  return [
    {
      id: 'ws_personal',
      name: 'Osobní prostor',
      description: 'Vaše soukromé dokumenty, poznámky a zálohy v otevřených formátech.',
      accent: '#1a73e8',
      badge: 'OP',
      isTeam: false,
      memberCount: 1,
    },
    {
      id: 'ws_product',
      name: 'Tým — Produkt',
      description: 'Sdílený pracovní prostor pro roadmapu, návrhy, rozpočty a týmové porady.',
      accent: '#188038',
      badge: 'TP',
      isTeam: true,
      memberCount: 6,
    },
    {
      id: 'ws_public',
      name: 'Otevřená znalostní báze',
      description: 'Veřejně sdílené příručky, šablony a dokumentace pro komunitu.',
      accent: '#7b1fa2',
      badge: 'ZB',
      isTeam: true,
      memberCount: 14,
    },
  ];
}

export function createSeedItems(now = Date.now()): DriveItem[] {
  const meOwner = 'Já';
  const meEmail = 'ja@opendrive.local';

  return [
    // === PERSONAL WORKSPACE ===
    {
      id: 'fld_projects',
      workspaceId: 'ws_personal',
      parentId: null,
      name: 'Projekty 2026',
      kind: 'folder',
      mimeType: 'application/vnd.opendrive.folder',
      size: 0,
      createdAt: now - 32 * DAY,
      modifiedAt: now - 2 * HOUR,
      lastOpenedAt: now - 2 * HOUR,
      owner: meOwner,
      ownerEmail: meEmail,
      starred: true,
      trashed: false,
      folderColor: '#1a73e8',
      description: 'Hlavní složka pro aktivní klientské i interní projekty.',
      shareAccess: 'private',
      shareSlug: 'projekty-2026',
      collaborators: [
        { id: 'c1', name: 'Já (Vlastník)', email: meEmail, role: 'owner', avatarColor: '#1a73e8' },
        { id: 'c2', name: 'Tereza Nováková', email: 'tereza@openworkspace.cz', role: 'editor', avatarColor: '#188038' },
      ],
      comments: [],
      activity: [
        { id: 'a1', actor: 'Já', action: 'vytvořil(a) složku Projekty 2026', timestamp: now - 32 * DAY },
        { id: 'a2', actor: 'Tereza Nováková', action: 'upravil(a) soubor Strategie Q3 2026', timestamp: now - 2 * HOUR },
      ],
    },
    {
      id: 'fld_finance',
      workspaceId: 'ws_personal',
      parentId: null,
      name: 'Finance a faktury',
      kind: 'folder',
      mimeType: 'application/vnd.opendrive.folder',
      size: 0,
      createdAt: now - 54 * DAY,
      modifiedAt: now - 1 * DAY,
      lastOpenedAt: now - 1 * DAY,
      owner: meOwner,
      ownerEmail: meEmail,
      starred: false,
      trashed: false,
      folderColor: '#188038',
      description: 'Rozpočty, výdaje a exporty tabulek v CSV.',
      shareAccess: 'private',
      shareSlug: 'finance-faktury',
      collaborators: [
        { id: 'c1', name: 'Já (Vlastník)', email: meEmail, role: 'owner', avatarColor: '#1a73e8' },
      ],
      comments: [],
      activity: [
        { id: 'a3', actor: 'Já', action: 'vytvořil(a) složku Finance a faktury', timestamp: now - 54 * DAY },
      ],
    },
    {
      id: 'fld_templates',
      workspaceId: 'ws_personal',
      parentId: null,
      name: 'Šablony a brand',
      kind: 'folder',
      mimeType: 'application/vnd.opendrive.folder',
      size: 0,
      createdAt: now - 20 * DAY,
      modifiedAt: now - 5 * DAY,
      owner: meOwner,
      ownerEmail: meEmail,
      starred: false,
      trashed: false,
      folderColor: '#e37400',
      description: 'Prezentace, vizuální podklady a znovupoužitelné šablony.',
      shareAccess: 'link-view',
      shareSlug: 'sablony-brand',
      collaborators: [
        { id: 'c1', name: 'Já (Vlastník)', email: meEmail, role: 'owner', avatarColor: '#1a73e8' },
      ],
      comments: [],
      activity: [
        { id: 'a4', actor: 'Já', action: 'zapnul(a) sdílení odkazem pro čtení', timestamp: now - 5 * DAY },
      ],
    },
    {
      id: 'doc_welcome',
      workspaceId: 'ws_personal',
      parentId: null,
      name: 'Vítejte v OpenDrive — Průvodce',
      kind: 'doc',
      mimeType: 'text/markdown',
      size: 3840,
      createdAt: now - 14 * DAY,
      modifiedAt: now - 35 * 60 * 1000,
      lastOpenedAt: now - 35 * 60 * 1000,
      owner: meOwner,
      ownerEmail: meEmail,
      starred: true,
      trashed: false,
      description: 'Úvodní dokument představující otevřený pracovní prostor a jeho možnosti.',
      shareAccess: 'link-view',
      shareSlug: 'vitejte-opendrive',
      collaborators: [
        { id: 'c1', name: 'Já (Vlastník)', email: meEmail, role: 'owner', avatarColor: '#1a73e8' },
      ],
      comments: [
        {
          id: 'cm1',
          author: 'Tereza Nováková',
          authorInitials: 'TN',
          text: 'Skvělý přehled! Líbí se mi možnost exportovat celý prostor do jednoho JSON souboru.',
          createdAt: now - 4 * HOUR,
        },
      ],
      activity: [
        { id: 'a5', actor: 'Já', action: 'upravil(a) dokument', timestamp: now - 35 * 60 * 1000 },
        { id: 'a6', actor: 'Tereza Nováková', action: 'přidal(a) komentář', timestamp: now - 4 * HOUR },
      ],
      docContent: `# Vítejte v OpenDrive

**OpenDrive** je váš otevřený pracovní prostor navržený jako nezávislá náhrada za Google Drive. Všechna data zůstávají pod vaší kontrolou v otevřených formátech (Markdown, CSV, JSON) a ukládají se přímo v prohlížeči.

## Co tu můžete dělat hned teď

- **Vytvářet dokumenty, tabulky a prezentace** pomocí tlačítka **+ Nový** vlevo nahoře.
- **Nahrávat vlastní soubory** (obrázky, PDF, text, kód, audio/video) prostým přetažením do okna.
- **Organizovat složky** — měnit jim barvy, přetahovat soubory mezi složkami a používat hvězdičky.
- **Přepínat pracovní prostory** v levém panelu mezi osobním diskem a sdílenými týmovými prostory.
- **Exportovat a zálohovat** celý prostor v sekci **Úložiště**, takže o svá data nikdy nepřijdete.

> Tip: Vyzkoušejte klávesovou zkratku \`/\` pro rychlé hledání nebo \`V\` pro přepnutí mezi seznamem a mřížkou.

## Otevřený formát bez uzamčení

- [x] Dokumenty exportovatelné do \`.md\` a \`.html\`
- [x] Tabulky se živými vzorci (\`=SUM\`, \`=AVG\`, \`=B2*C2\`) a exportem do \`.csv\`
- [x] Prezentace s celoobrazovkovým promítáním
- [x] Lokální trvalé úložiště (IndexedDB + LocalStorage)`,
    },
    {
      id: 'sheet_budget',
      workspaceId: 'ws_personal',
      parentId: null,
      name: 'Rozpočet projektu 2026',
      kind: 'sheet',
      mimeType: 'text/csv',
      size: 4620,
      createdAt: now - 10 * DAY,
      modifiedAt: now - 3 * HOUR,
      lastOpenedAt: now - 3 * HOUR,
      owner: meOwner,
      ownerEmail: meEmail,
      starred: true,
      trashed: false,
      description: 'Čtvrtletní rozpočet s automatickým výpočtem součtů a průměrů.',
      shareAccess: 'private',
      shareSlug: 'rozpocet-2026',
      collaborators: [
        { id: 'c1', name: 'Já (Vlastník)', email: meEmail, role: 'owner', avatarColor: '#1a73e8' },
        { id: 'c3', name: 'Martin Dvořák', email: 'martin@openworkspace.cz', role: 'commenter', avatarColor: '#e37400' },
      ],
      comments: [],
      activity: [
        { id: 'a7', actor: 'Já', action: 'aktualizoval(a) vzorce v tabulce', timestamp: now - 3 * HOUR },
      ],
      sheetContent: {
        columns: ['A', 'B', 'C', 'D', 'E', 'F'],
        rows: [
          ['Položka', 'Kategorie', 'Množství', 'Cena/ks (Kč)', 'Celkem (Kč)', 'Stav'],
          ['Vlastní server (VPS)', 'Infrastruktura', '12', '890', '=C2*D2', 'Schváleno'],
          ['Doména a SSL certifikáty', 'Infrastruktura', '2', '450', '=C3*D3', 'Schváleno'],
          ['Zálohovací objektové úložiště', 'Data', '12', '320', '=C4*D4', 'Schváleno'],
          ['Design systému a ikony', 'Produkt', '1', '14500', '=C5*D5', 'Probíhá'],
          ['Bezpečnostní audit', 'Kvalita', '1', '18000', '=C6*D6', 'Plánováno'],
          ['Celkové roční náklady', '', '', '', '=SUM(E2:E6)', ''],
          ['Průměr na položku', '', '', '', '=AVG(E2:E6)', ''],
          ['', '', '', '', '', ''],
          ['', '', '', '', '', ''],
        ],
      },
    },
    {
      id: 'slide_pitch',
      workspaceId: 'ws_personal',
      parentId: null,
      name: 'Představení OpenDrive',
      kind: 'slide',
      mimeType: 'application/vnd.opendrive.slides',
      size: 6180,
      createdAt: now - 8 * DAY,
      modifiedAt: now - 18 * HOUR,
      lastOpenedAt: now - 18 * HOUR,
      owner: meOwner,
      ownerEmail: meEmail,
      starred: false,
      trashed: false,
      description: 'Krátká prezentace pro tým o přechodu na otevřený pracovní prostor.',
      shareAccess: 'link-view',
      shareSlug: 'predstaveni-opendrive',
      collaborators: [
        { id: 'c1', name: 'Já (Vlastník)', email: meEmail, role: 'owner', avatarColor: '#1a73e8' },
      ],
      comments: [],
      activity: [
        { id: 'a8', actor: 'Já', action: 'přidal(a) 4. snímek', timestamp: now - 18 * HOUR },
      ],
      slidesContent: [
        {
          id: 'sl_1',
          title: 'OpenDrive Workspace',
          subtitle: 'Otevřená náhrada za Google Drive bez vendor lock-inu',
          bullets: ['Jednotné místo pro soubory, dokumenty, tabulky i prezentace'],
          accent: '#1a73e8',
          layout: 'cover',
        },
        {
          id: 'sl_2',
          title: 'Proč otevřený pracovní prostor?',
          subtitle: 'Plná kontrola nad firemními i osobními daty',
          bullets: [
            'Otevřené a čitelné formáty: Markdown, CSV, JSON',
            'Okamžitý export celého pracovního prostoru jedním kliknutím',
            'Oddělené týmové prostory s jasnými oprávněními',
            'Funguje rychle přímo v prohlížeči bez těžkých závislostí',
          ],
          accent: '#188038',
          layout: 'bullets',
        },
        {
          id: 'sl_3',
          title: 'Klíčové funkce pro každodenní práci',
          subtitle: 'Známé prostředí, nulová křivka učení',
          bullets: [
            'Seznam i mřížka, rychlé vyhledávání a filtry podle typu i data',
            'Integrovaný editor dokumentů, tabulek se vzorci a prezentací',
            'Drag & drop nahrávání souborů a přesouvání do složek',
            'Komentáře, historie aktivity a sdílecí odkazy',
          ],
          accent: '#e37400',
          layout: 'split',
        },
        {
          id: 'sl_4',
          title: 'Další kroky pro tým',
          subtitle: 'Jak začít během 5 minut',
          bullets: [
            '1. Vytvořte sdílený pracovní prostor pro svůj projekt',
            '2. Nahrajte podklady a roztřiďte je do barevných složek',
            '3. Nastavte pravidelný export záloh v sekci Úložiště',
          ],
          accent: '#7b1fa2',
          layout: 'bullets',
        },
      ],
    },
    {
      id: 'note_meeting',
      workspaceId: 'ws_personal',
      parentId: 'fld_projects',
      name: 'Poznámky z porady — 15. prosince.md',
      kind: 'note',
      mimeType: 'text/markdown',
      size: 1920,
      createdAt: now - 3 * DAY,
      modifiedAt: now - 2 * HOUR,
      lastOpenedAt: now - 2 * HOUR,
      owner: meOwner,
      ownerEmail: meEmail,
      starred: false,
      trashed: false,
      description: 'Zápis z pravidelného pondělního synchronizačního hovoru.',
      shareAccess: 'private',
      shareSlug: 'poznamky-porada-15-12',
      collaborators: [
        { id: 'c1', name: 'Já (Vlastník)', email: meEmail, role: 'owner', avatarColor: '#1a73e8' },
      ],
      comments: [],
      activity: [
        { id: 'a9', actor: 'Já', action: 'upravil(a) poznámku', timestamp: now - 2 * HOUR },
      ],
      docContent: `# Zápis z porady — 15. prosince

**Účastníci:** Já, Tereza, Martin, Klára

## Rozhodnutí
- Přejdeme z rozptýlených dokumentů na jednotný **OpenDrive** workspace.
- Každý projekt má vlastní složku se standardní strukturou (\`01-Specifikace\`, \`02-Rozpocet\`, \`03-Vystupy\`).

## Úkoly
- [x] Připravit úvodní strukturu složek
- [x] Naplnit rozpočet projektu vzorci
- [ ] Dokončit migraci starších PDF smluv
- [ ] Nasdílet veřejnou znalostní bázi partnerům`,
    },
    {
      id: 'doc_strategy',
      workspaceId: 'ws_personal',
      parentId: 'fld_projects',
      name: 'Strategie Q3 2026',
      kind: 'doc',
      mimeType: 'text/markdown',
      size: 5120,
      createdAt: now - 12 * DAY,
      modifiedAt: now - 6 * HOUR,
      owner: meOwner,
      ownerEmail: meEmail,
      starred: false,
      trashed: false,
      description: 'Produktové priority a milníky pro třetí čtvrtletí.',
      shareAccess: 'link-edit',
      shareSlug: 'strategie-q3-2026',
      collaborators: [
        { id: 'c1', name: 'Já (Vlastník)', email: meEmail, role: 'owner', avatarColor: '#1a73e8' },
        { id: 'c2', name: 'Tereza Nováková', email: 'tereza@openworkspace.cz', role: 'editor', avatarColor: '#188038' },
      ],
      comments: [],
      activity: [
        { id: 'a10', actor: 'Tereza Nováková', action: 'doplnila sekci KPI metriky', timestamp: now - 6 * HOUR },
      ],
      docContent: `# Strategie produktu — Q3 2026

## Hlavní cíl
Vytvořit spolehlivý, rychlý a plně přenositelný pracovní prostor pro soubory a dokumenty.

## Klíčové pilíře
1. **Rychlost a přehlednost** — okamžité filtrování a klávesové zkratky.
2. **Otevřené formáty** — žádný soubor není uvězněn v proprietárním formátu.
3. **Týmové prostory** — snadné přepínání mezi soukromou a týmovou prací.`,
    },
    {
      id: 'sheet_invoices',
      workspaceId: 'ws_personal',
      parentId: 'fld_finance',
      name: 'Přehled faktur Q4.csv',
      kind: 'sheet',
      mimeType: 'text/csv',
      size: 2410,
      createdAt: now - 16 * DAY,
      modifiedAt: now - 1 * DAY,
      owner: meOwner,
      ownerEmail: meEmail,
      starred: false,
      trashed: false,
      description: 'Měsíční přehled vystavených a uhrazených faktur.',
      shareAccess: 'private',
      shareSlug: 'prehled-faktur-q4',
      collaborators: [
        { id: 'c1', name: 'Já (Vlastník)', email: meEmail, role: 'owner', avatarColor: '#1a73e8' },
      ],
      comments: [],
      activity: [],
      sheetContent: {
        columns: ['A', 'B', 'C', 'D', 'E'],
        rows: [
          ['Číslo faktury', 'Klient', 'Datum', 'Částka (Kč)', 'Stav'],
          ['2026-101', 'Studio Sever', '12.10.2026', '42000', 'Uhrazeno'],
          ['2026-102', 'Nordic Craft s.r.o.', '28.10.2026', '28500', 'Uhrazeno'],
          ['2026-103', 'Ateliér Labe', '14.11.2026', '54000', 'Uhrazeno'],
          ['2026-104', 'Kreativní dílna', '02.12.2026', '19800', 'Čeká na úhradu'],
          ['Celkem Q4', '', '', '=SUM(D2:D5)', ''],
        ],
      },
    },
    {
      id: 'code_config',
      workspaceId: 'ws_personal',
      parentId: 'fld_templates',
      name: 'workspace-manifest.json',
      kind: 'code',
      mimeType: 'application/json',
      size: 1180,
      createdAt: now - 7 * DAY,
      modifiedAt: now - 4 * DAY,
      owner: meOwner,
      ownerEmail: meEmail,
      starred: false,
      trashed: false,
      description: 'Ukázkový konfigurační manifest pro otevřenou synchronizaci.',
      shareAccess: 'link-view',
      shareSlug: 'workspace-manifest',
      collaborators: [
        { id: 'c1', name: 'Já (Vlastník)', email: meEmail, role: 'owner', avatarColor: '#1a73e8' },
      ],
      comments: [],
      activity: [],
      textContent: JSON.stringify(
        {
          schema: 'opendrive/workspace/v1',
          name: 'OpenDrive Osobní prostor',
          locale: 'cs-CZ',
          openFormats: ['markdown', 'csv', 'json', 'pdf', 'svg'],
          sync: {
            mode: 'local-first',
            encryption: 'optional-e2ee',
            backupSchedule: 'weekly',
          },
        },
        null,
        2
      ),
    },

    // === SHARED WITH ME ===
    {
      id: 'doc_shared_handbook',
      workspaceId: 'ws_personal',
      parentId: null,
      name: 'Týmový manuál a onboarding',
      kind: 'doc',
      mimeType: 'text/markdown',
      size: 6420,
      createdAt: now - 25 * DAY,
      modifiedAt: now - 5 * HOUR,
      lastOpenedAt: now - 2 * DAY,
      owner: 'Tereza Nováková',
      ownerEmail: 'tereza@openworkspace.cz',
      starred: true,
      trashed: false,
      sharedWithMe: true,
      description: 'Sdílený manuál pro nové členy týmu.',
      shareAccess: 'link-edit',
      shareSlug: 'tymovy-manual',
      collaborators: [
        { id: 'c2', name: 'Tereza Nováková', email: 'tereza@openworkspace.cz', role: 'owner', avatarColor: '#188038' },
        { id: 'c1', name: 'Já', email: meEmail, role: 'editor', avatarColor: '#1a73e8' },
      ],
      comments: [],
      activity: [
        { id: 'a11', actor: 'Tereza Nováková', action: 'sdílela dokument s vámi', timestamp: now - 5 * HOUR },
      ],
      docContent: `# Týmový manuál a onboarding

Vítejte v týmu! Tento dokument shrnuje naše společné návyky pro práci v OpenDrive.

## Pravidla pojmenování souborů
- Používejte srozumitelné názvy bez zkratek.
- U měsíčních reportů uvádějte období (např. \`Report 2026-12\`).
- Důležité dokumenty označte hvězdičkou pro rychlý přístup.`,
    },
    {
      id: 'sheet_shared_roadmap',
      workspaceId: 'ws_personal',
      parentId: null,
      name: 'Kvartální kapacity týmu',
      kind: 'sheet',
      mimeType: 'text/csv',
      size: 3120,
      createdAt: now - 11 * DAY,
      modifiedAt: now - 28 * HOUR,
      owner: 'Martin Dvořák',
      ownerEmail: 'martin@openworkspace.cz',
      starred: false,
      trashed: false,
      sharedWithMe: true,
      description: 'Sdílený přehled alokace hodin na sprinty.',
      shareAccess: 'link-view',
      shareSlug: 'kapacity-tymu',
      collaborators: [
        { id: 'c3', name: 'Martin Dvořák', email: 'martin@openworkspace.cz', role: 'owner', avatarColor: '#e37400' },
        { id: 'c1', name: 'Já', email: meEmail, role: 'viewer', avatarColor: '#1a73e8' },
      ],
      comments: [],
      activity: [],
      sheetContent: {
        columns: ['A', 'B', 'C', 'D', 'E'],
        rows: [
          ['Člen týmu', 'Role', 'Sprint 14 (h)', 'Sprint 15 (h)', 'Celkem (h)'],
          ['Tereza Nováková', 'Produkt', '32', '36', '=C2+D2'],
          ['Martin Dvořák', 'Vývoj', '40', '38', '=C3+D3'],
          ['Klára Veselá', 'Design', '36', '36', '=C4+D4'],
          ['Jakub Král', 'QA & Ops', '30', '34', '=C5+D5'],
          ['Celkem tým', '', '=SUM(C2:C5)', '=SUM(D2:D5)', '=SUM(E2:E5)'],
        ],
      },
    },

    // === TEAM WORKSPACE: Tým — Produkt ===
    {
      id: 'fld_team_specs',
      workspaceId: 'ws_product',
      parentId: null,
      name: '01 — Specifikace funkcí',
      kind: 'folder',
      mimeType: 'application/vnd.opendrive.folder',
      size: 0,
      createdAt: now - 40 * DAY,
      modifiedAt: now - 1 * DAY,
      owner: 'Tereza Nováková',
      ownerEmail: 'tereza@openworkspace.cz',
      starred: false,
      trashed: false,
      folderColor: '#00897b',
      description: 'Funkční návrhy a technická zadání.',
      shareAccess: 'link-edit',
      shareSlug: 'team-specs',
      collaborators: [
        { id: 'c2', name: 'Tereza Nováková', email: 'tereza@openworkspace.cz', role: 'owner', avatarColor: '#188038' },
        { id: 'c1', name: 'Já', email: meEmail, role: 'editor', avatarColor: '#1a73e8' },
      ],
      comments: [],
      activity: [],
    },
    {
      id: 'doc_team_okr',
      workspaceId: 'ws_product',
      parentId: null,
      name: 'Týmové cíle a OKR — Zima 2026',
      kind: 'doc',
      mimeType: 'text/markdown',
      size: 4280,
      createdAt: now - 9 * DAY,
      modifiedAt: now - 4 * HOUR,
      owner: 'Tereza Nováková',
      ownerEmail: 'tereza@openworkspace.cz',
      starred: true,
      trashed: false,
      description: 'Hlavní cíle produktového týmu.',
      shareAccess: 'link-edit',
      shareSlug: 'team-okr-2026',
      collaborators: [
        { id: 'c2', name: 'Tereza Nováková', email: 'tereza@openworkspace.cz', role: 'owner', avatarColor: '#188038' },
        { id: 'c1', name: 'Já', email: meEmail, role: 'editor', avatarColor: '#1a73e8' },
      ],
      comments: [],
      activity: [],
      docContent: `# Týmové cíle (OKR) — Zima 2026

## Cíl 1: Nulová závislost na uzavřených formátech
- **KR1:** 100 % interních dokumentů v Markdown / CSV / JSON.
- **KR2:** Zkrácení vyhledávání podkladů pod 5 sekund díky filtrům.

## Cíl 2: Spolehlivá spolupráce
- **KR1:** Každý projekt má sdílenou složku a jasného vlastníka.`,
    },
    {
      id: 'slide_team_review',
      workspaceId: 'ws_product',
      parentId: 'fld_team_specs',
      name: 'Demo sprintu #14',
      kind: 'slide',
      mimeType: 'application/vnd.opendrive.slides',
      size: 5100,
      createdAt: now - 4 * DAY,
      modifiedAt: now - 12 * HOUR,
      owner: 'Klára Veselá',
      ownerEmail: 'klara@openworkspace.cz',
      starred: false,
      trashed: false,
      description: 'Ukázka dokončených úkolů za minulý sprint.',
      shareAccess: 'link-view',
      shareSlug: 'demo-sprint-14',
      collaborators: [
        { id: 'c4', name: 'Klára Veselá', email: 'klara@openworkspace.cz', role: 'owner', avatarColor: '#7b1fa2' },
      ],
      comments: [],
      activity: [],
      slidesContent: [
        {
          id: 'ts1',
          title: 'Sprint #14 — Přehled',
          subtitle: 'Dokončené milníky a zpětná vazba uživatelů',
          bullets: ['Nové rozhraní pracovních prostorů a tmavý režim'],
          accent: '#00897b',
          layout: 'cover',
        },
        {
          id: 'ts2',
          title: 'Co jsme dodali',
          subtitle: 'Hlavní změny v této verzi',
          bullets: [
            'Rychlé filtry podle typu souboru, vlastníka a data',
            'Přetahování souborů přímo na složky a drobečkovou navigaci',
            'Export zálohy celého prostoru do JSON',
          ],
          accent: '#1a73e8',
          layout: 'bullets',
        },
      ],
    },

    // === PUBLIC KNOWLEDGE BASE WORKSPACE ===
    {
      id: 'doc_kb_manifesto',
      workspaceId: 'ws_public',
      parentId: null,
      name: 'Manifest otevřeného pracovního prostoru',
      kind: 'doc',
      mimeType: 'text/markdown',
      size: 3250,
      createdAt: now - 19 * DAY,
      modifiedAt: now - 2 * DAY,
      owner: meOwner,
      ownerEmail: meEmail,
      starred: false,
      trashed: false,
      description: 'Principy otevřenosti, soukromí a přenositelnosti dat.',
      shareAccess: 'link-view',
      shareSlug: 'manifest-otevreneho-prostoru',
      collaborators: [
        { id: 'c1', name: 'Já (Vlastník)', email: meEmail, role: 'owner', avatarColor: '#1a73e8' },
      ],
      comments: [],
      activity: [],
      docContent: `# Manifest otevřeného pracovního prostoru

1. **Data patří vám** — kdykoliv si je můžete stáhnout v čitelném formátu.
2. **Jednoduchost nade vše** — čisté rozhraní bez reklam a zbytečného šumu.
3. **Spolupráce bez bariér** — přehledná oprávnění a jasná historie změn.`,
    },

    // === ONE ITEM IN TRASH (so Trash view is immediately demonstrable!) ===
    {
      id: 'doc_old_draft',
      workspaceId: 'ws_personal',
      parentId: null,
      name: 'Starý koncept — 2025 (smazáno)',
      kind: 'note',
      mimeType: 'text/markdown',
      size: 980,
      createdAt: now - 60 * DAY,
      modifiedAt: now - 15 * DAY,
      owner: meOwner,
      ownerEmail: meEmail,
      starred: false,
      trashed: true,
      trashedAt: now - 3 * DAY,
      description: 'Původní pracovní poznámky přesunuté do koše.',
      shareAccess: 'private',
      shareSlug: 'stary-koncept-2025',
      collaborators: [
        { id: 'c1', name: 'Já (Vlastník)', email: meEmail, role: 'owner', avatarColor: '#1a73e8' },
      ],
      comments: [],
      activity: [
        { id: 'a12', actor: 'Já', action: 'přesunul(a) položku do koše', timestamp: now - 3 * DAY },
      ],
      docContent: '# Starý koncept\n\nTento soubor lze z koše kdykoliv obnovit nebo trvale odstranit.',
    },
  ];
}
