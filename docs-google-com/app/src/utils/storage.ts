import {
  DocItem,
  FormItem,
  SheetItem,
  SlideDeckItem,
  WorkspaceData,
} from '../types';
import { initialWorkspaceData } from '../data/seedData';

const STORAGE_KEY = 'openworkspace_data_v1';

export function uid(prefix = 'id'): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export function loadWorkspace(): WorkspaceData {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return initialWorkspaceData;
    const parsed = JSON.parse(raw) as Partial<WorkspaceData>;
    return {
      docs: Array.isArray(parsed.docs) ? parsed.docs : initialWorkspaceData.docs,
      sheets: Array.isArray(parsed.sheets) ? parsed.sheets : initialWorkspaceData.sheets,
      slides: Array.isArray(parsed.slides) ? parsed.slides : initialWorkspaceData.slides,
      forms: Array.isArray(parsed.forms) ? parsed.forms : initialWorkspaceData.forms,
      notes: Array.isArray(parsed.notes) ? parsed.notes : initialWorkspaceData.notes,
      taskLists: Array.isArray(parsed.taskLists) && parsed.taskLists.length
        ? parsed.taskLists
        : initialWorkspaceData.taskLists,
      tasks: Array.isArray(parsed.tasks) ? parsed.tasks : initialWorkspaceData.tasks,
    };
  } catch {
    return initialWorkspaceData;
  }
}

export function saveWorkspace(data: WorkspaceData): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  } catch {
    // Ignore quota errors gracefully
  }
}

export function formatRelativeDate(iso: string): string {
  try {
    const d = new Date(iso);
    const now = new Date();
    const diffMs = now.getTime() - d.getTime();
    const diffMin = Math.floor(diffMs / 60000);
    if (diffMin < 1) return 'Právě teď';
    if (diffMin < 60) return `Před ${diffMin} min`;
    const diffH = Math.floor(diffMin / 60);
    if (diffH < 24 && d.getDate() === now.getDate()) {
      return `Dnes v ${d.toLocaleTimeString('cs-CZ', { hour: '2-digit', minute: '2-digit' })}`;
    }
    return d.toLocaleDateString('cs-CZ', {
      day: 'numeric',
      month: 'short',
      year: d.getFullYear() !== now.getFullYear() ? 'numeric' : undefined,
    });
  } catch {
    return '';
  }
}

export function formatShortDue(ymd: string): { label: string; overdue: boolean; today: boolean } {
  if (!ymd) return { label: '', overdue: false, today: false };
  const todayStr = new Date().toISOString().slice(0, 10);
  if (ymd === todayStr) return { label: 'Dnes', overdue: false, today: true };
  const d = new Date(`${ymd}T00:00:00`);
  const todayDate = new Date(`${todayStr}T00:00:00`);
  const diffDays = Math.round((d.getTime() - todayDate.getTime()) / 86400000);
  if (diffDays === 1) return { label: 'Zítra', overdue: false, today: false };
  if (diffDays === -1) return { label: 'Včera', overdue: true, today: false };
  return {
    label: d.toLocaleDateString('cs-CZ', { day: 'numeric', month: 'short' }),
    overdue: diffDays < 0,
    today: false,
  };
}

export function downloadFile(filename: string, content: string, mime = 'text/plain;charset=utf-8'): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function createDocFromTemplate(template: 'blank' | 'meeting' | 'proposal'): DocItem {
  const now = new Date().toISOString();
  if (template === 'meeting') {
    return {
      id: uid('doc'),
      kind: 'doc',
      title: 'Zápis ze schůzky',
      starred: false,
      updatedAt: now,
      comments: [],
      content: `
        <h1>Zápis ze schůzky</h1>
        <p><strong>Datum:</strong> ${new Date().toLocaleDateString('cs-CZ')}</p>
        <p><strong>Účastníci:</strong> Doplňte jména účastníků</p>
        <h2>Agenda</h2>
        <ul>
          <li>Kontrola předchozích úkolů</li>
          <li>Hlavní témata a rozhodnutí</li>
        </ul>
        <h2>Rozhodnutí a další kroky</h2>
        <ol>
          <li>První konkrétní akční krok</li>
          <li>Druhý akční krok s termínem</li>
        </ol>
      `,
    };
  }
  if (template === 'proposal') {
    return {
      id: uid('doc'),
      kind: 'doc',
      title: 'Projektový návrh',
      starred: false,
      updatedAt: now,
      comments: [],
      content: `
        <h1>Název projektového návrhu</h1>
        <p>Stručné shrnutí problému a navrhovaného řešení.</p>
        <h2>Cíle a přínosy</h2>
        <ul>
          <li>Měřitelný cíl 1</li>
          <li>Měřitelný cíl 2</li>
        </ul>
        <h2>Časový plán a rozpočet</h2>
        <table>
          <thead><tr><th>Milník</th><th>Termín</th><th>Odpovědnost</th></tr></thead>
          <tbody>
            <tr><td>Analýza</td><td>Týden 1–2</td><td>Produkt</td></tr>
            <tr><td>Realizace</td><td>Týden 3–6</td><td>Vývoj</td></tr>
          </tbody>
        </table>
      `,
    };
  }
  return {
    id: uid('doc'),
    kind: 'doc',
    title: 'Dokument bez názvu',
    starred: false,
    updatedAt: now,
    comments: [],
    content: '<h1>Dokument bez názvu</h1><p>Začněte psát zde…</p>',
  };
}

export function createSheetFromTemplate(template: 'blank' | 'budget' | 'tracker'): SheetItem {
  const now = new Date().toISOString();
  if (template === 'budget') {
    return {
      id: uid('sheet'),
      kind: 'sheet',
      title: 'Měsíční rozpočet',
      starred: false,
      updatedAt: now,
      tabs: [
        {
          id: uid('tab'),
          name: 'Rozpočet',
          rows: 20,
          cols: 8,
          cells: {
            A1: { raw: 'Položka', bold: true, bg: '#e6f4ea', color: '#188038' },
            B1: { raw: 'Plán', bold: true, bg: '#e6f4ea', color: '#188038', align: 'right' },
            C1: { raw: 'Skutečnost', bold: true, bg: '#e6f4ea', color: '#188038', align: 'right' },
            D1: { raw: 'Rozdíl', bold: true, bg: '#e6f4ea', color: '#188038', align: 'right' },
            A2: { raw: 'Bydlení' },
            B2: { raw: '18000', format: 'currency', align: 'right' },
            C2: { raw: '18000', format: 'currency', align: 'right' },
            D2: { raw: '=B2-C2', format: 'currency', align: 'right' },
            A3: { raw: 'Potraviny' },
            B3: { raw: '9000', format: 'currency', align: 'right' },
            C3: { raw: '8450', format: 'currency', align: 'right' },
            D3: { raw: '=B3-C3', format: 'currency', align: 'right' },
            A4: { raw: 'Doprava' },
            B4: { raw: '2500', format: 'currency', align: 'right' },
            C4: { raw: '2100', format: 'currency', align: 'right' },
            D4: { raw: '=B4-C4', format: 'currency', align: 'right' },
            A6: { raw: 'Celkem', bold: true, bg: '#f1f3f4' },
            B6: { raw: '=SUM(B2:B4)', bold: true, format: 'currency', bg: '#f1f3f4', align: 'right' },
            C6: { raw: '=SUM(C2:C4)', bold: true, format: 'currency', bg: '#f1f3f4', align: 'right' },
            D6: { raw: '=SUM(D2:D4)', bold: true, format: 'currency', bg: '#f1f3f4', align: 'right' },
          },
        },
      ],
    };
  }
  if (template === 'tracker') {
    return {
      id: uid('sheet'),
      kind: 'sheet',
      title: 'Sledování projektu',
      starred: false,
      updatedAt: now,
      tabs: [
        {
          id: uid('tab'),
          name: 'Úkoly projektu',
          rows: 20,
          cols: 8,
          cells: {
            A1: { raw: 'Úkol', bold: true, bg: '#e8f0fe', color: '#1a73e8' },
            B1: { raw: 'Vlastník', bold: true, bg: '#e8f0fe', color: '#1a73e8' },
            C1: { raw: 'Stav', bold: true, bg: '#e8f0fe', color: '#1a73e8' },
            D1: { raw: 'Hotovo (%)', bold: true, bg: '#e8f0fe', color: '#1a73e8', align: 'right' },
            A2: { raw: 'Návrh struktury' },
            B2: { raw: 'Tereza' },
            C2: { raw: 'Hotovo' },
            D2: { raw: '1', format: 'percent', align: 'right' },
            A3: { raw: 'Implementace' },
            B3: { raw: 'Marek' },
            C3: { raw: 'Probíhá' },
            D3: { raw: '0.65', format: 'percent', align: 'right' },
            A4: { raw: 'Testování' },
            B4: { raw: 'David' },
            C4: { raw: 'Plánováno' },
            D4: { raw: '0.1', format: 'percent', align: 'right' },
            A6: { raw: 'Průměrný postup', bold: true },
            D6: { raw: '=AVERAGE(D2:D4)', bold: true, format: 'percent', align: 'right' },
          },
        },
      ],
    };
  }
  return {
    id: uid('sheet'),
    kind: 'sheet',
    title: 'Tabulka bez názvu',
    starred: false,
    updatedAt: now,
    tabs: [
      {
        id: uid('tab'),
        name: 'List 1',
        rows: 22,
        cols: 10,
        cells: {},
      },
    ],
  };
}

export function createSlideDeckFromTemplate(template: 'blank' | 'pitch'): SlideDeckItem {
  const now = new Date().toISOString();
  if (template === 'pitch') {
    return {
      id: uid('slide'),
      kind: 'slide',
      title: 'Firemní prezentace',
      starred: false,
      updatedAt: now,
      theme: 'blue',
      slides: [
        {
          id: uid('s'),
          notes: 'Úvodní snímek s hlavní myšlenkou prezentace.',
          elements: [
            {
              id: uid('el'),
              type: 'text',
              x: 8,
              y: 28,
              w: 84,
              h: 22,
              text: 'Název projektu nebo produktu',
              fontSize: 46,
              bold: true,
              align: 'left',
              color: '#ffffff',
              bg: 'transparent',
            },
            {
              id: uid('el'),
              type: 'text',
              x: 8,
              y: 54,
              w: 72,
              h: 16,
              text: 'Krátký podtitul, datum a jméno prezentujícího',
              fontSize: 22,
              align: 'left',
              color: '#d2e3fc',
              bg: 'transparent',
            },
          ],
        },
        {
          id: uid('s'),
          notes: 'Hlavní problém a navrhované řešení.',
          elements: [
            {
              id: uid('el'),
              type: 'text',
              x: 8,
              y: 12,
              w: 84,
              h: 14,
              text: 'Problém a řešení',
              fontSize: 34,
              bold: true,
              align: 'left',
              color: '#ffffff',
              bg: 'transparent',
            },
            {
              id: uid('el'),
              type: 'rounded',
              x: 8,
              y: 32,
              w: 40,
              h: 48,
              text: 'Výzva\n\nPopište současnou situaci a klíčové překážky.',
              fontSize: 20,
              align: 'left',
              color: '#202124',
              bg: '#ffffff',
            },
            {
              id: uid('el'),
              type: 'rounded',
              x: 52,
              y: 32,
              w: 40,
              h: 48,
              text: 'Naše řešení\n\nPředstavte konkrétní přínos a další postup.',
              fontSize: 20,
              align: 'left',
              color: '#1a73e8',
              bg: '#e8f0fe',
            },
          ],
        },
      ],
    };
  }
  return {
    id: uid('slide'),
    kind: 'slide',
    title: 'Prezentace bez názvu',
    starred: false,
    updatedAt: now,
    theme: 'light',
    slides: [
      {
        id: uid('s'),
        notes: '',
        elements: [
          {
            id: uid('el'),
            type: 'text',
            x: 10,
            y: 30,
            w: 80,
            h: 20,
            text: 'Klikněte a přidejte nadpis',
            fontSize: 44,
            bold: true,
            align: 'center',
            color: '#202124',
            bg: 'transparent',
          },
          {
            id: uid('el'),
            type: 'text',
            x: 15,
            y: 54,
            w: 70,
            h: 14,
            text: 'Podnadpis prezentace',
            fontSize: 22,
            align: 'center',
            color: '#5f6368',
            bg: 'transparent',
          },
        ],
      },
    ],
  };
}

export function createFormFromTemplate(template: 'blank' | 'rsvp'): FormItem {
  const now = new Date().toISOString();
  if (template === 'rsvp') {
    return {
      id: uid('form'),
      kind: 'form',
      title: 'Registrace na akci',
      description: 'Potvrďte prosím svou účast a vyberte preferovaný program.',
      accent: '#7627bb',
      starred: false,
      updatedAt: now,
      questions: [
        {
          id: uid('q'),
          type: 'short',
          title: 'Jméno a příjmení',
          required: true,
          options: [],
        },
        {
          id: uid('q'),
          type: 'radio',
          title: 'Zúčastníte se?',
          required: true,
          options: ['Ano, dorazím osobně', 'Připojím se online', 'Bohužel nemohu'],
        },
        {
          id: uid('q'),
          type: 'checkbox',
          title: 'Které workshopy vás zajímají?',
          required: false,
          options: ['Dokumenty a spolupráce', 'Pokročilé vzorce v Tabulkách', 'Efektivní prezentace'],
        },
      ],
      responses: [],
    };
  }
  return {
    id: uid('form'),
    kind: 'form',
    title: 'Formulář bez názvu',
    description: 'Popis formuláře',
    accent: '#7627bb',
    starred: false,
    updatedAt: now,
    questions: [
      {
        id: uid('q'),
        type: 'radio',
        title: 'Otázka bez názvu',
        required: false,
        options: ['Možnost 1', 'Možnost 2'],
      },
    ],
    responses: [],
  };
}
