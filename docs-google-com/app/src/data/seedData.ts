import { WorkspaceData } from '../types';

const nowIso = () => new Date().toISOString();

export const initialWorkspaceData: WorkspaceData = {
  docs: [
    {
      id: 'doc-plan',
      kind: 'doc',
      title: 'Projektový plán — OpenWorkspace 2026',
      starred: true,
      updatedAt: nowIso(),
      content: `
        <h1>Projektový plán — OpenWorkspace 2026</h1>
        <p>Tento dokument slouží jako centrální přehled cílů, milníků a rozdělení úkolů pro náš nový otevřený pracovní prostor bez závislosti na uzavřeném cloudu.</p>
        <h2>1. Hlavní moduly pracovní sady</h2>
        <ul>
          <li><strong>Dokumenty</strong> — plnohodnotný textový editor s osnovou, komentáři a exportem do HTML, Markdownu a PDF.</li>
          <li><strong>Tabulky</strong> — interaktivní tabulkový kalkulátor s podporou vzorců (<code>SUM</code>, <code>AVERAGE</code>, <code>IF</code>) a více listů.</li>
          <li><strong>Prezentace</strong> — editor snímků 16:9 s volným rozvržením, motivy a celoobrazovkovým promítáním.</li>
          <li><strong>Formuláře</strong> — tvorba dotazníků, živé vyplňování a vyhodnocení odpovědí jedním klikem do Tabulek.</li>
          <li><strong>Keep &amp; Úkoly</strong> — rychlé poznámky, seznamy a termíny vždy po ruce v bočním panelu.</li>
        </ul>
        <h2>2. Harmonogram milníků</h2>
        <table>
          <thead>
            <tr>
              <th>Fáze</th>
              <th>Cíl</th>
              <th>Stav</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Fáze 1</td>
              <td>Jádro editorů a lokální ukládání dat</td>
              <td>Dokončeno</td>
            </tr>
            <tr>
              <td>Fáze 2</td>
              <td>Propojení Keep a Úkolů v bočním panelu</td>
              <td>Dokončeno</td>
            </tr>
            <tr>
              <td>Fáze 3</td>
              <td>Export dat a sdílení šablon v týmu</td>
              <td>Probíhá</td>
            </tr>
          </tbody>
        </table>
        <h3>Poznámka k soukromí</h3>
        <blockquote>Všechny vaše soubory zůstávají uloženy přímo v prohlížeči a kdykoli je můžete zazálohovat do jednoho JSON souboru.</blockquote>
      `,
      comments: [
        {
          id: 'c-1',
          author: 'Tereza Nováková',
          text: 'Skvělý přehled! Můžeme prosím doplnit ještě termín interního testování formulářů?',
          createdAt: nowIso(),
          resolved: false,
        },
      ],
    },
    {
      id: 'doc-meeting',
      kind: 'doc',
      title: 'Zápis ze schůzky týmu',
      starred: false,
      updatedAt: new Date(Date.now() - 86400000).toISOString(),
      content: `
        <h1>Zápis ze schůzky — pondělní synchronizace</h1>
        <p><strong>Účastníci:</strong> David, Tereza, Marek, Klára</p>
        <h2>Projednané body</h2>
        <ol>
          <li>Kontrola měsíčního rozpočtu v modulu Tabulky.</li>
          <li>Příprava prezentace pro čtvrteční demo.</li>
          <li>Rozeslání zpětné vazby přes nový Formulář.</li>
        </ol>
        <h2>Další kroky</h2>
        <p>Všechny navazující akce byly přidány přímo do panelu <strong>Úkoly</strong> vpravo.</p>
      `,
      comments: [],
    },
  ],
  sheets: [
    {
      id: 'sheet-budget',
      kind: 'sheet',
      title: 'Měsíční rozpočet & Cashflow',
      starred: true,
      updatedAt: nowIso(),
      tabs: [
        {
          id: 'tab-overview',
          name: 'Přehled',
          rows: 22,
          cols: 10,
          cells: {
            A1: { raw: 'Kategorie', bold: true, bg: '#e8f0fe', color: '#1a73e8' },
            B1: { raw: 'Plán (Kč)', bold: true, bg: '#e8f0fe', color: '#1a73e8', align: 'right' },
            C1: { raw: 'Skutečnost (Kč)', bold: true, bg: '#e8f0fe', color: '#1a73e8', align: 'right' },
            D1: { raw: 'Rozdíl', bold: true, bg: '#e8f0fe', color: '#1a73e8', align: 'right' },
            E1: { raw: 'Stav', bold: true, bg: '#e8f0fe', color: '#1a73e8', align: 'center' },

            A2: { raw: 'Kancelář a energie' },
            B2: { raw: '28000', format: 'currency', align: 'right' },
            C2: { raw: '26500', format: 'currency', align: 'right' },
            D2: { raw: '=B2-C2', format: 'currency', align: 'right' },
            E2: { raw: '=IF(D2>=0,"V normě","Překročeno")', align: 'center' },

            A3: { raw: 'Cloud a domény' },
            B3: { raw: '8500', format: 'currency', align: 'right' },
            C3: { raw: '7200', format: 'currency', align: 'right' },
            D3: { raw: '=B3-C3', format: 'currency', align: 'right' },
            E3: { raw: '=IF(D3>=0,"V normě","Překročeno")', align: 'center' },

            A4: { raw: 'Marketing a kampaně' },
            B4: { raw: '15000', format: 'currency', align: 'right' },
            C4: { raw: '16400', format: 'currency', align: 'right' },
            D4: { raw: '=B4-C4', format: 'currency', align: 'right' },
            E4: { raw: '=IF(D4>=0,"V normě","Překročeno")', align: 'center' },

            A5: { raw: 'Vybavení a licence' },
            B5: { raw: '12000', format: 'currency', align: 'right' },
            C5: { raw: '9800', format: 'currency', align: 'right' },
            D5: { raw: '=B5-C5', format: 'currency', align: 'right' },
            E5: { raw: '=IF(D5>=0,"V normě","Překročeno")', align: 'center' },

            A6: { raw: 'Týmové workshopy' },
            B6: { raw: '9000', format: 'currency', align: 'right' },
            C6: { raw: '8500', format: 'currency', align: 'right' },
            D6: { raw: '=B6-C6', format: 'currency', align: 'right' },
            E6: { raw: '=IF(D6>=0,"V normě","Překročeno")', align: 'center' },

            A8: { raw: 'Celkem', bold: true, bg: '#e6f4ea' },
            B8: { raw: '=SUM(B2:B6)', bold: true, format: 'currency', bg: '#e6f4ea', align: 'right' },
            C8: { raw: '=SUM(C2:C6)', bold: true, format: 'currency', bg: '#e6f4ea', align: 'right' },
            D8: { raw: '=SUM(D2:D6)', bold: true, format: 'currency', bg: '#e6f4ea', align: 'right' },
            E8: { raw: '=IF(D8>=0,"Úspora","Deficit")', bold: true, bg: '#e6f4ea', align: 'center' },

            A9: { raw: 'Průměr na položku', italic: true, color: '#5f6368' },
            B9: { raw: '=AVERAGE(B2:B6)', format: 'currency', align: 'right', color: '#5f6368' },
            C9: { raw: '=AVERAGE(C2:C6)', format: 'currency', align: 'right', color: '#5f6368' },
            D9: { raw: '=C8/B8', format: 'percent', align: 'right', color: '#188038', bold: true },
            E9: { raw: 'Čerpání plánu', color: '#5f6368', align: 'center' },
          },
        },
        {
          id: 'tab-team',
          name: 'Tým & Kapacity',
          rows: 20,
          cols: 8,
          cells: {
            A1: { raw: 'Člen týmu', bold: true, bg: '#f1f3f4' },
            B1: { raw: 'Role', bold: true, bg: '#f1f3f4' },
            C1: { raw: 'Hodiny / týden', bold: true, bg: '#f1f3f4', align: 'right' },
            A2: { raw: 'David' },
            B2: { raw: 'Produkt & Strategie' },
            C2: { raw: '40', align: 'right' },
            A3: { raw: 'Tereza' },
            B3: { raw: 'Design & UX' },
            C3: { raw: '32', align: 'right' },
            A4: { raw: 'Marek' },
            B4: { raw: 'Vývoj' },
            C4: { raw: '40', align: 'right' },
            A5: { raw: 'Celkem hodin', bold: true },
            C5: { raw: '=SUM(C2:C4)', bold: true, align: 'right' },
          },
        },
      ],
    },
  ],
  slides: [
    {
      id: 'slide-intro',
      kind: 'slide',
      title: 'Představení OpenWorkspace',
      starred: true,
      updatedAt: nowIso(),
      theme: 'light',
      slides: [
        {
          id: 's1',
          notes: 'Přivítejte účastníky a krátce představte vizi otevřené náhrady za kancelářský balík.',
          elements: [
            {
              id: 'el-1',
              type: 'rounded',
              x: 8,
              y: 12,
              w: 22,
              h: 8,
              text: 'OPEN WORKSPACE',
              fontSize: 15,
              bold: true,
              align: 'center',
              color: '#1a73e8',
              bg: '#e8f0fe',
            },
            {
              id: 'el-2',
              type: 'text',
              x: 8,
              y: 26,
              w: 84,
              h: 26,
              text: 'Celá kancelář na jednom místě',
              fontSize: 48,
              bold: true,
              align: 'left',
              color: '#202124',
              bg: 'transparent',
            },
            {
              id: 'el-3',
              type: 'text',
              x: 8,
              y: 56,
              w: 76,
              h: 18,
              text: 'Dokumenty, Tabulky, Prezentace, Formuláře, Keep i Úkoly — rychle, přehledně a zcela pod vaší kontrolou.',
              fontSize: 22,
              align: 'left',
              color: '#5f6368',
              bg: 'transparent',
            },
          ],
        },
        {
          id: 's2',
          notes: 'Zdůrazněte, že všechny moduly sdílejí stejný čistý design a pracují bez čekání.',
          elements: [
            {
              id: 'el-4',
              type: 'text',
              x: 7,
              y: 10,
              w: 86,
              h: 14,
              text: '6 propojených nástrojů v jedné aplikaci',
              fontSize: 34,
              bold: true,
              align: 'left',
              color: '#202124',
              bg: 'transparent',
            },
            {
              id: 'el-5',
              type: 'rounded',
              x: 7,
              y: 30,
              w: 27,
              h: 26,
              text: 'Dokumenty\n\nFormátování, osnova, tabulky a export.',
              fontSize: 18,
              bold: false,
              align: 'left',
              color: '#1a73e8',
              bg: '#e8f0fe',
            },
            {
              id: 'el-6',
              type: 'rounded',
              x: 37,
              y: 30,
              w: 27,
              h: 26,
              text: 'Tabulky\n\nŽivé vzorce SUM, AVERAGE, IF a CSV export.',
              fontSize: 18,
              bold: false,
              align: 'left',
              color: '#188038',
              bg: '#e6f4ea',
            },
            {
              id: 'el-7',
              type: 'rounded',
              x: 67,
              y: 30,
              w: 26,
              h: 26,
              text: 'Prezentace\n\nSnímky 16:9 a promítání na celou obrazovku.',
              fontSize: 18,
              bold: false,
              align: 'left',
              color: '#b06000',
              bg: '#fef7e0',
            },
            {
              id: 'el-8',
              type: 'rounded',
              x: 7,
              y: 62,
              w: 41,
              h: 24,
              text: 'Formuláře — sběr odpovědí a automatické grafy',
              fontSize: 18,
              bold: true,
              align: 'center',
              color: '#7627bb',
              bg: '#f3e8fd',
            },
            {
              id: 'el-9',
              type: 'rounded',
              x: 52,
              y: 62,
              w: 41,
              h: 24,
              text: 'Keep & Úkoly — vždy dostupný pravý panel',
              fontSize: 18,
              bold: true,
              align: 'center',
              color: '#202124',
              bg: '#f1f3f4',
            },
          ],
        },
        {
          id: 's3',
          notes: 'Závěrečný snímek s prostorem pro dotazy.',
          elements: [
            {
              id: 'el-10',
              type: 'text',
              x: 10,
              y: 34,
              w: 80,
              h: 18,
              text: 'Děkujeme za pozornost!',
              fontSize: 46,
              bold: true,
              align: 'center',
              color: '#1a73e8',
              bg: 'transparent',
            },
            {
              id: 'el-11',
              type: 'text',
              x: 15,
              y: 55,
              w: 70,
              h: 14,
              text: 'Vyzkoušejte úpravu prvků přetažením nebo klikněte na Prezentovat.',
              fontSize: 20,
              align: 'center',
              color: '#5f6368',
              bg: 'transparent',
            },
          ],
        },
      ],
    },
  ],
  forms: [
    {
      id: 'form-feedback',
      kind: 'form',
      title: 'Zpětná vazba na týmový workshop',
      description: 'Pomozte nám zlepšit příští setkání. Vyplnění zabere méně než 2 minuty.',
      accent: '#7627bb',
      starred: false,
      updatedAt: nowIso(),
      questions: [
        {
          id: 'q1',
          type: 'short',
          title: 'Vaše jméno (nepovinné)',
          required: false,
          options: [],
        },
        {
          id: 'q2',
          type: 'scale',
          title: 'Jak přínosný pro vás workshop celkově byl?',
          required: true,
          options: ['1', '2', '3', '4', '5'],
          scaleMinLabel: 'Málo přínosný',
          scaleMaxLabel: 'Skvělý',
        },
        {
          id: 'q3',
          type: 'checkbox',
          title: 'Které moduly OpenWorkspace plánujete používat nejvíce?',
          required: true,
          options: ['Dokumenty', 'Tabulky', 'Prezentace', 'Formuláře', 'Keep & Úkoly'],
        },
        {
          id: 'q4',
          type: 'radio',
          title: 'Vyhovoval vám zvolený formát setkání?',
          required: true,
          options: ['Ano, plně', 'Spíše ano', 'Raději kratší bloky'],
        },
        {
          id: 'q5',
          type: 'paragraph',
          title: 'Co bychom měli příště doplnit nebo vylepšit?',
          required: false,
          options: [],
        },
      ],
      responses: [
        {
          id: 'resp-1',
          submittedAt: new Date(Date.now() - 7200000).toISOString(),
          answers: {
            q1: 'Tereza Nováková',
            q2: '5',
            q3: ['Dokumenty', 'Prezentace', 'Keep & Úkoly'],
            q4: 'Ano, plně',
            q5: 'Skvělé propojení poznámek Keep přímo vedle editoru dokumentů.',
          },
        },
        {
          id: 'resp-2',
          submittedAt: new Date(Date.now() - 3600000).toISOString(),
          answers: {
            q1: 'Marek Dvořák',
            q2: '4',
            q3: ['Tabulky', 'Formuláře'],
            q4: 'Ano, plně',
            q5: 'Export výsledků formuláře přímo do nové Tabulky šetří spoustu času.',
          },
        },
        {
          id: 'resp-3',
          submittedAt: new Date(Date.now() - 1800000).toISOString(),
          answers: {
            q1: 'Klára Veselá',
            q2: '5',
            q3: ['Dokumenty', 'Tabulky', 'Keep & Úkoly'],
            q4: 'Spíše ano',
            q5: 'Možná přidat ještě více šablon pro projektové dokumenty.',
          },
        },
      ],
    },
  ],
  notes: [
    {
      id: 'note-1',
      title: 'Rychlý checklist na demo',
      body: '',
      isChecklist: true,
      checklist: [
        { id: 'ck-1', text: 'Ukázat formátování a osnovu v Dokumentech', done: true },
        { id: 'ck-2', text: 'Vyzkoušet živé vzorce v Tabulkách', done: true },
        { id: 'ck-3', text: 'Spustit celoobrazovkovou Prezentaci', done: false },
        { id: 'ck-4', text: 'Vyplnit Formulář a otevřít odpovědi v Tabulce', done: false },
      ],
      color: 'yellow',
      labels: ['Práce', 'Demo'],
      pinned: true,
      archived: false,
      updatedAt: nowIso(),
    },
    {
      id: 'note-2',
      title: 'Nápady na šablony',
      body: '• Faktura a kalkulace projektu v Tabulkách\n• Týdenní přehled pro tým v Dokumentech\n• Onboarding dotazník ve Formulářích',
      isChecklist: false,
      checklist: [],
      color: 'mint',
      labels: ['Nápady'],
      pinned: true,
      archived: false,
      updatedAt: nowIso(),
    },
    {
      id: 'note-3',
      title: 'Klávesové zkratky v Tabulkách',
      body: 'Šipky: pohyb po buňkách\nEnter: upravit / potvrdit buňku\nTab: další sloupec\n=SUM(A1:A5) nebo =IF(B2>0,"OK","Pozor")',
      isChecklist: false,
      checklist: [],
      color: 'blue',
      labels: ['Tipy'],
      pinned: false,
      archived: false,
      updatedAt: nowIso(),
    },
    {
      id: 'note-4',
      title: 'Nákup do kanceláře',
      body: '',
      isChecklist: true,
      checklist: [
        { id: 'ck-5', text: 'Zrnková káva', done: false },
        { id: 'ck-6', text: 'Fixy na tabuli', done: false },
        { id: 'ck-7', text: 'Poznámkové bločky', done: true },
      ],
      color: 'coral',
      labels: ['Osobní'],
      pinned: false,
      archived: false,
      updatedAt: nowIso(),
    },
  ],
  taskLists: [
    { id: 'list-my', name: 'Moje úkoly' },
    { id: 'list-work', name: 'Práce' },
    { id: 'list-personal', name: 'Osobní' },
  ],
  tasks: [
    {
      id: 'task-1',
      listId: 'list-work',
      title: 'Dokončit revizi měsíčního rozpočtu',
      notes: 'Zkontrolovat položku Marketing a kampaně v modulu Tabulky.',
      dueDate: new Date().toISOString().slice(0, 10),
      starred: true,
      completed: false,
      subtasks: [
        { id: 'st-1', title: 'Ověřit faktury za cloud', done: true },
        { id: 'st-2', title: 'Aktualizovat sloupec Skutečnost', done: false },
      ],
      createdAt: nowIso(),
    },
    {
      id: 'task-2',
      listId: 'list-work',
      title: 'Rozeslat dotazník zpětné vazby účastníkům',
      notes: 'Použít připravený formulář v modulu Formuláře.',
      dueDate: new Date(Date.now() + 86400000 * 2).toISOString().slice(0, 10),
      starred: true,
      completed: false,
      subtasks: [],
      createdAt: nowIso(),
    },
    {
      id: 'task-3',
      listId: 'list-my',
      title: 'Vytvořit zálohu pracovního prostoru (Export JSON)',
      notes: 'Tlačítko zálohy je v horní liště domovské obrazovky.',
      dueDate: new Date(Date.now() + 86400000 * 4).toISOString().slice(0, 10),
      starred: false,
      completed: false,
      subtasks: [],
      createdAt: nowIso(),
    },
    {
      id: 'task-4',
      listId: 'list-personal',
      title: 'Objednat kávu a zápisníky',
      notes: '',
      dueDate: '',
      starred: false,
      completed: true,
      subtasks: [],
      createdAt: nowIso(),
    },
  ],
};
