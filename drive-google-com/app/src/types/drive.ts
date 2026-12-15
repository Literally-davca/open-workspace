export type ItemKind =
  | 'folder'
  | 'doc'
  | 'sheet'
  | 'slide'
  | 'note'
  | 'image'
  | 'pdf'
  | 'code'
  | 'audio'
  | 'video'
  | 'file';

export type ShareAccess = 'private' | 'link-view' | 'link-edit';

export type CollaboratorRole = 'owner' | 'editor' | 'commenter' | 'viewer';

export interface Collaborator {
  id: string;
  name: string;
  email: string;
  role: CollaboratorRole;
  avatarColor: string;
}

export interface CommentEntry {
  id: string;
  author: string;
  authorInitials: string;
  text: string;
  createdAt: number;
}

export interface ActivityEntry {
  id: string;
  actor: string;
  action: string;
  timestamp: number;
}

export interface SlidePage {
  id: string;
  title: string;
  subtitle: string;
  bullets: string[];
  accent: string;
  layout: 'cover' | 'bullets' | 'split';
}

export interface SheetContent {
  columns: string[];
  rows: string[][];
}

export interface DriveItem {
  id: string;
  workspaceId: string;
  parentId: string | null;
  name: string;
  kind: ItemKind;
  mimeType: string;
  size: number;
  createdAt: number;
  modifiedAt: number;
  lastOpenedAt?: number;
  owner: string;
  ownerEmail: string;
  starred: boolean;
  trashed: boolean;
  trashedAt?: number;
  sharedWithMe?: boolean;
  folderColor?: string;
  description?: string;
  shareAccess: ShareAccess;
  shareSlug: string;
  collaborators: Collaborator[];
  comments: CommentEntry[];
  activity: ActivityEntry[];
  // Inline open-format contents
  docContent?: string;
  sheetContent?: SheetContent;
  slidesContent?: SlidePage[];
  textContent?: string;
  // IndexedDB blob reference for uploaded files
  blobKey?: string;
}

export interface Workspace {
  id: string;
  name: string;
  description: string;
  accent: string;
  badge: string;
  isTeam: boolean;
  memberCount: number;
}

export type NavSection =
  | 'home'
  | 'my-drive'
  | 'workspaces'
  | 'shared'
  | 'recent'
  | 'starred'
  | 'trash'
  | 'storage';

export type ViewMode = 'list' | 'grid';

export type SortField = 'name' | 'modifiedAt' | 'size';
export type SortDirection = 'asc' | 'desc';

export type TypeFilter = 'all' | 'folder' | 'doc' | 'sheet' | 'slide' | 'note' | 'media' | 'pdf';
export type ModifiedFilter = 'all' | 'today' | 'week' | 'month';
export type OwnerFilter = 'all' | 'me' | 'others';

export interface ToastMessage {
  id: string;
  text: string;
  undoLabel?: string;
  onUndo?: () => void;
}

export const FOLDER_COLORS = [
  { id: 'slate', label: 'Výchozí břidlicová', hex: '#5f6368' },
  { id: 'blue', label: 'Kobaltová modrá', hex: '#1a73e8' },
  { id: 'teal', label: 'Otevřená tyrkysová', hex: '#00897b' },
  { id: 'green', label: 'Lesní zelená', hex: '#188038' },
  { id: 'amber', label: 'Okrová žlutá', hex: '#e37400' },
  { id: 'coral', label: 'Cihlově červená', hex: '#d93025' },
  { id: 'plum', label: 'Švestková fialová', hex: '#7b1fa2' },
] as const;
