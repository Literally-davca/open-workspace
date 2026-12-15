export type FolderId =
  | 'inbox'
  | 'starred'
  | 'snoozed'
  | 'sent'
  | 'drafts'
  | 'all'
  | 'spam'
  | 'trash';

export type InboxCategory = 'primary' | 'social' | 'promotions' | 'updates';

export type WorkspaceApp = 'mail' | 'calendar' | 'tasks' | 'contacts' | 'notes';

export type ReadingPaneMode = 'none' | 'right' | 'bottom';

export type DensityMode = 'default' | 'comfortable' | 'compact';

export interface Attachment {
  id: string;
  name: string;
  size: string;
  type: 'pdf' | 'doc' | 'sheet' | 'image' | 'archive' | 'other';
  contentPreview?: string;
}

export interface EmailMessage {
  id: string;
  senderName: string;
  senderEmail: string;
  senderColor: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  body: string;
  timestamp: string; // ISO string
  attachments?: Attachment[];
}

export interface EmailThread {
  id: string;
  workspaceId: string;
  subject: string;
  folder: Exclude<FolderId, 'starred' | 'all'> | 'archive';
  category: InboxCategory;
  labels: string[];
  isRead: boolean;
  isStarred: boolean;
  isImportant: boolean;
  snoozedUntil?: string;
  scheduledFor?: string;
  messages: EmailMessage[];
  updatedAt: string; // ISO string
}

export interface LabelDef {
  id: string;
  name: string;
  color: string;
}

export interface CalendarEvent {
  id: string;
  workspaceId: string;
  title: string;
  date: string; // YYYY-MM-DD
  startTime: string; // HH:MM
  endTime: string; // HH:MM
  location?: string;
  notes?: string;
  color: string;
  linkedThreadId?: string;
}

export interface TaskItem {
  id: string;
  workspaceId: string;
  title: string;
  notes?: string;
  dueDate?: string; // YYYY-MM-DD
  completed: boolean;
  priority: 'normal' | 'high';
  linkedThreadId?: string;
  createdAt: string;
}

export interface ContactItem {
  id: string;
  workspaceId: string;
  name: string;
  email: string;
  role?: string;
  company?: string;
  phone?: string;
  color: string;
  starred?: boolean;
}

export interface NoteItem {
  id: string;
  workspaceId: string;
  title: string;
  content: string;
  color: string;
  pinned: boolean;
  updatedAt: string;
}

export interface WorkspaceProfile {
  id: string;
  name: string;
  email: string;
  org: string;
  protocol: 'local' | 'jmap' | 'imap';
  serverUrl?: string;
  avatarColor: string;
  storageUsedGb: number;
  storageTotalGb: number;
}

export interface WorkspaceSettings {
  density: DensityMode;
  readingPane: ReadingPaneMode;
  darkMode: boolean;
  signature: string;
  autoReplyEnabled: boolean;
  autoReplyText: string;
}

export interface ComposeDraft {
  id?: string; // existing draft thread id
  to: string;
  cc: string;
  bcc: string;
  subject: string;
  body: string;
  attachments: Attachment[];
  minimized: boolean;
  maximized: boolean;
  replyToThreadId?: string;
}

export interface SearchFilter {
  query: string;
  from: string;
  hasAttachment: boolean;
  onlyUnread: boolean;
  onlyStarred: boolean;
}

export interface WorkspaceState {
  version: number;
  activeWorkspaceId: string;
  workspaces: WorkspaceProfile[];
  threads: EmailThread[];
  labels: LabelDef[];
  events: CalendarEvent[];
  tasks: TaskItem[];
  contacts: ContactItem[];
  notes: NoteItem[];
  settings: WorkspaceSettings;
}
