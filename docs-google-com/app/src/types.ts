export type AppModule =
  | 'home'
  | 'docs'
  | 'sheets'
  | 'slides'
  | 'forms'
  | 'keep'
  | 'tasks';

export type FileKind = 'doc' | 'sheet' | 'slide' | 'form';

export interface DocComment {
  id: string;
  author: string;
  text: string;
  createdAt: string;
  resolved: boolean;
}

export interface DocItem {
  id: string;
  kind: 'doc';
  title: string;
  content: string; // sanitized rich HTML
  starred: boolean;
  updatedAt: string;
  comments: DocComment[];
}

export type CellFormat = 'general' | 'number' | 'currency' | 'percent';

export interface SheetCell {
  raw: string;
  bold?: boolean;
  italic?: boolean;
  align?: 'left' | 'center' | 'right';
  bg?: string;
  color?: string;
  format?: CellFormat;
}

export interface SheetTab {
  id: string;
  name: string;
  rows: number;
  cols: number;
  cells: Record<string, SheetCell>; // key like "A1"
}

export interface SheetItem {
  id: string;
  kind: 'sheet';
  title: string;
  starred: boolean;
  updatedAt: string;
  tabs: SheetTab[];
}

export type SlideThemeId = 'light' | 'dark' | 'blue' | 'sand';

export interface SlideElement {
  id: string;
  type: 'text' | 'rect' | 'rounded' | 'circle';
  x: number; // percentage 0..100
  y: number; // percentage 0..100
  w: number; // percentage 5..100
  h: number; // percentage 5..100
  text: string;
  fontSize: number; // px relative to 960x540 stage
  bold?: boolean;
  italic?: boolean;
  align?: 'left' | 'center' | 'right';
  color: string;
  bg: string;
}

export interface SlidePage {
  id: string;
  notes: string;
  elements: SlideElement[];
}

export interface SlideDeckItem {
  id: string;
  kind: 'slide';
  title: string;
  starred: boolean;
  updatedAt: string;
  theme: SlideThemeId;
  slides: SlidePage[];
}

export type QuestionType =
  | 'short'
  | 'paragraph'
  | 'radio'
  | 'checkbox'
  | 'select'
  | 'scale';

export interface FormQuestion {
  id: string;
  type: QuestionType;
  title: string;
  required: boolean;
  options: string[];
  scaleMinLabel?: string;
  scaleMaxLabel?: string;
}

export interface FormResponse {
  id: string;
  submittedAt: string;
  answers: Record<string, string | string[]>;
}

export interface FormItem {
  id: string;
  kind: 'form';
  title: string;
  description: string;
  accent: string;
  starred: boolean;
  updatedAt: string;
  questions: FormQuestion[];
  responses: FormResponse[];
}

export type KeepColorId =
  | 'default'
  | 'yellow'
  | 'coral'
  | 'mint'
  | 'blue'
  | 'lavender'
  | 'gray';

export interface KeepChecklistItem {
  id: string;
  text: string;
  done: boolean;
}

export interface KeepNote {
  id: string;
  title: string;
  body: string;
  isChecklist: boolean;
  checklist: KeepChecklistItem[];
  color: KeepColorId;
  labels: string[];
  pinned: boolean;
  archived: boolean;
  updatedAt: string;
}

export interface TaskSubitem {
  id: string;
  title: string;
  done: boolean;
}

export interface TaskItem {
  id: string;
  listId: string;
  title: string;
  notes: string;
  dueDate: string; // YYYY-MM-DD or ''
  starred: boolean;
  completed: boolean;
  subtasks: TaskSubitem[];
  createdAt: string;
}

export interface TaskList {
  id: string;
  name: string;
}

export interface WorkspaceData {
  docs: DocItem[];
  sheets: SheetItem[];
  slides: SlideDeckItem[];
  forms: FormItem[];
  notes: KeepNote[];
  taskLists: TaskList[];
  tasks: TaskItem[];
}

export type AnyWorkspaceFile = DocItem | SheetItem | SlideDeckItem | FormItem;
