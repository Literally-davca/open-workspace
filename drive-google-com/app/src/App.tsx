import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronRight,
  LayoutGrid,
  List as ListIcon,
  Info,
  Plus,
  Upload,
  FolderPlus,
  FileText,
  FileSpreadsheet,
  Presentation,
  Trash2,
  RotateCcw,
  Star,
  FolderInput,
  Download,
  Layers,
  X,
} from 'lucide-react';
import {
  DriveItem,
  ModifiedFilter,
  NavSection,
  OwnerFilter,
  SheetContent,
  SlidePage,
  SortDirection,
  SortField,
  ToastMessage,
  TypeFilter,
  ViewMode,
  Workspace,
} from './types/drive';
import {
  exportWorkspaceBundle,
  loadPersistedState,
  loadTheme,
  parseWorkspaceBackup,
  savePersistedState,
  saveTheme,
} from './storage/driveStore';
import { clearAllBlobs, deleteBlob, getBlob, saveBlob } from './storage/blobStore';
import { createSeedItems, createSeedWorkspaces } from './data/seedData';
import {
  csvToSheet,
  detectKindFromFile,
  generateId,
  generateSlug,
  sheetToCsv,
  triggerDownload,
} from './utils/format';
import { TopBar } from './components/TopBar';
import { Sidebar } from './components/Sidebar';
import { FileList } from './components/FileList';
import { ContextMenu } from './components/ContextMenu';
import { DetailsDrawer } from './components/DetailsDrawer';
import { StorageView } from './components/StorageView';
import { DocEditorModal } from './components/Editors/DocEditorModal';
import { SheetEditorModal } from './components/Editors/SheetEditorModal';
import { SlideEditorModal } from './components/Editors/SlideEditorModal';
import { FilePreviewModal } from './components/Editors/FilePreviewModal';
import { ShareModal } from './components/Modals/ShareModal';
import {
  BackupModal,
  CreateWorkspaceModal,
  MoveModal,
  NameModal,
  ShortcutsModal,
} from './components/Modals/ActionModals';
import { ToastStack } from './components/Toast';

const QUOTA_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB local workspace quota

export function App() {
  const initial = useMemo(() => loadPersistedState(), []);
  const [workspaces, setWorkspaces] = useState<Workspace[]>(initial.workspaces);
  const [items, setItems] = useState<DriveItem[]>(initial.items);
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string>(initial.activeWorkspaceId);

  const [activeSection, setActiveSection] = useState<NavSection>('my-drive');
  const [currentFolderId, setCurrentFolderId] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<ViewMode>('list');
  const [sortField, setSortField] = useState<SortField>('name');
  const [sortDirection, setSortDirection] = useState<SortDirection>('asc');

  const [searchQuery, setSearchQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<TypeFilter>('all');
  const [ownerFilter, setOwnerFilter] = useState<OwnerFilter>('all');
  const [modifiedFilter, setModifiedFilter] = useState<ModifiedFilter>('all');

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [inspectorOpen, setInspectorOpen] = useState<boolean>(false);
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(false);
  const [newMenuOpen, setNewMenuOpen] = useState<boolean>(false);
  const [theme, setTheme] = useState<'light' | 'dark'>(() => loadTheme());
  const [isDraggingFiles, setIsDraggingFiles] = useState<boolean>(false);
  const [dropCrumbId, setDropCrumbId] = useState<string | null>(null);

  // Modals & Popovers
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; item: DriveItem } | null>(null);
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [sharingItemId, setSharingItemId] = useState<string | null>(null);
  const [creatingFolder, setCreatingFolder] = useState<boolean>(false);
  const [renamingItem, setRenamingItem] = useState<DriveItem | null>(null);
  const [movingIds, setMovingIds] = useState<string[] | null>(null);
  const [creatingWorkspace, setCreatingWorkspace] = useState<boolean>(false);
  const [shortcutsOpen, setShortcutsOpen] = useState<boolean>(false);
  const [backupOpen, setBackupOpen] = useState<boolean>(false);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  // Persist state
  useEffect(() => {
    savePersistedState({
      version: 1,
      workspaces,
      items,
      activeWorkspaceId,
    });
  }, [workspaces, items, activeWorkspaceId]);

  // Apply theme
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    saveTheme(theme);
  }, [theme]);

  const pushToast = useCallback((text: string, onUndo?: () => void, undoLabel = 'Zpět') => {
    const id = generateId('toast');
    setToasts((prev) => [...prev.slice(-2), { id, text, onUndo, undoLabel }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4500);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const activeWorkspace = useMemo(
    () => workspaces.find((w) => w.id === activeWorkspaceId) ?? workspaces[0],
    [workspaces, activeWorkspaceId]
  );

  const itemsById = useMemo(() => {
    const map = new Map<string, DriveItem>();
    for (const item of items) map.set(item.id, item);
    return map;
  }, [items]);

  // Breadcrumb trail
  const breadcrumbs = useMemo(() => {
    const trail: DriveItem[] = [];
    let cursor = currentFolderId;
    const guard = new Set<string>();
    while (cursor && !guard.has(cursor)) {
      guard.add(cursor);
      const folder = itemsById.get(cursor);
      if (!folder) break;
      trail.unshift(folder);
      cursor = folder.parentId;
    }
    return trail;
  }, [currentFolderId, itemsById]);

  // Section display title
  const rootLabel = useMemo(() => {
    switch (activeSection) {
      case 'home':
        return 'Domovská stránka';
      case 'my-drive':
        return activeWorkspace.isTeam ? activeWorkspace.name : 'Můj disk';
      case 'workspaces':
        return 'Pracovní prostory';
      case 'shared':
        return 'Sdíleno se mnou';
      case 'recent':
        return 'Nedávné';
      case 'starred':
        return 'S hvězdičkou';
      case 'trash':
        return 'Koš';
      case 'storage':
        return 'Úložiště a záloha';
    }
  }, [activeSection, activeWorkspace]);

  // Compute visible items
  const visibleItems = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    const now = Date.now();
    const dayMs = 24 * 3600 * 1000;

    let list = items.filter((item) => {
      if (activeSection === 'trash') {
        return item.trashed;
      }
      if (item.trashed) return false;

      if (query) {
        if (item.workspaceId !== activeWorkspaceId && !item.sharedWithMe) return false;
      } else {
        if (activeSection === 'my-drive') {
          if (item.workspaceId !== activeWorkspaceId || item.sharedWithMe) return false;
          if (item.parentId !== currentFolderId) return false;
        } else if (activeSection === 'home') {
          if (item.workspaceId !== activeWorkspaceId && !item.sharedWithMe) return false;
        } else if (activeSection === 'shared') {
          if (!item.sharedWithMe && item.collaborators.length <= 1 && item.shareAccess === 'private') {
            return false;
          }
        } else if (activeSection === 'recent') {
          if (item.kind === 'folder') return false;
        } else if (activeSection === 'starred') {
          if (!item.starred) return false;
        }
      }

      if (query) {
        const inName = item.name.toLowerCase().includes(query);
        const inDesc = (item.description ?? '').toLowerCase().includes(query);
        const inDoc = (item.docContent ?? '').toLowerCase().includes(query);
        if (!inName && !inDesc && !inDoc) return false;
      }

      if (typeFilter !== 'all') {
        if (typeFilter === 'media') {
          if (!['image', 'audio', 'video'].includes(item.kind)) return false;
        } else if (item.kind !== typeFilter) {
          return false;
        }
      }

      if (ownerFilter === 'me' && item.owner !== 'Já') return false;
      if (ownerFilter === 'others' && item.owner === 'Já') return false;

      if (modifiedFilter === 'today' && now - item.modifiedAt > dayMs) return false;
      if (modifiedFilter === 'week' && now - item.modifiedAt > 7 * dayMs) return false;
      if (modifiedFilter === 'month' && now - item.modifiedAt > 30 * dayMs) return false;

      return true;
    });

    list = [...list].sort((a, b) => {
      if (activeSection === 'recent' || activeSection === 'home') {
        return b.modifiedAt - a.modifiedAt;
      }
      if (a.kind === 'folder' && b.kind !== 'folder') return -1;
      if (a.kind !== 'folder' && b.kind === 'folder') return 1;

      let cmp = 0;
      if (sortField === 'name') {
        cmp = a.name.localeCompare(b.name, 'cs');
      } else if (sortField === 'modifiedAt') {
        cmp = a.modifiedAt - b.modifiedAt;
      } else {
        cmp = a.size - b.size;
      }
      return sortDirection === 'asc' ? cmp : -cmp;
    });

    if (activeSection === 'home' && !query) {
      return list.slice(0, 14);
    }

    return list;
  }, [
    items,
    activeSection,
    activeWorkspaceId,
    currentFolderId,
    searchQuery,
    typeFilter,
    ownerFilter,
    modifiedFilter,
    sortField,
    sortDirection,
  ]);

  const totalUsedBytes = useMemo(
    () => items.reduce((sum, i) => sum + (i.kind === 'folder' ? 0 : i.size || 0), 0),
    [items]
  );

  const trashCount = useMemo(() => items.filter((i) => i.trashed).length, [items]);
  const starredCount = useMemo(() => items.filter((i) => !i.trashed && i.starred).length, [items]);

  const workspaceFolders = useMemo(
    () => items.filter((i) => !i.trashed && i.kind === 'folder' && i.workspaceId === activeWorkspaceId),
    [items, activeWorkspaceId]
  );

  const primarySelectedItem = useMemo(() => {
    const firstId = Array.from(selectedIds)[0];
    return firstId ? itemsById.get(firstId) ?? null : null;
  }, [selectedIds, itemsById]);

  const editingItem = editingItemId ? itemsById.get(editingItemId) ?? null : null;
  const sharingItem = sharingItemId ? itemsById.get(sharingItemId) ?? null : null;

  // ==================== MUTATIONS ====================
  const handleSelectSection = (section: NavSection) => {
    setActiveSection(section);
    setCurrentFolderId(null);
    setSelectedIds(new Set());
  };

  const handleSelectWorkspace = (wsId: string) => {
    setActiveWorkspaceId(wsId);
    setActiveSection('my-drive');
    setCurrentFolderId(null);
    setSelectedIds(new Set());
    const ws = workspaces.find((w) => w.id === wsId);
    if (ws) pushToast(`Přepnuto na prostor „${ws.name}“`);
  };

  const handleCreateFolderConfirm = (name: string, color?: string) => {
    const now = Date.now();
    const newFolder: DriveItem = {
      id: generateId('fld'),
      workspaceId: activeWorkspaceId,
      parentId: activeSection === 'my-drive' ? currentFolderId : null,
      name,
      kind: 'folder',
      mimeType: 'application/vnd.opendrive.folder',
      size: 0,
      createdAt: now,
      modifiedAt: now,
      owner: 'Já',
      ownerEmail: 'ja@opendrive.local',
      starred: false,
      trashed: false,
      folderColor: color || '#5f6368',
      shareAccess: 'private',
      shareSlug: generateSlug(),
      collaborators: [
        { id: 'c1', name: 'Já (Vlastník)', email: 'ja@opendrive.local', role: 'owner', avatarColor: '#1a73e8' },
      ],
      comments: [],
      activity: [{ id: generateId('act'), actor: 'Já', action: `vytvořil(a) složku ${name}`, timestamp: now }],
    };
    setItems((prev) => [newFolder, ...prev]);
    setCreatingFolder(false);
    if (activeSection !== 'my-drive') {
      setActiveSection('my-drive');
      setCurrentFolderId(null);
    }
    pushToast(`Složka „${name}“ byla vytvořena`);
  };

  const createOpenFile = (kind: 'doc' | 'sheet' | 'slide' | 'note') => {
    const now = Date.now();
    const defaults: Record<typeof kind, { name: string; mime: string; size: number }> = {
      doc: { name: 'Nový dokument', mime: 'text/markdown', size: 512 },
      sheet: { name: 'Nová tabulka', mime: 'text/csv', size: 640 },
      slide: { name: 'Nová prezentace', mime: 'application/vnd.opendrive.slides', size: 1024 },
      note: { name: 'Nová poznámka.md', mime: 'text/markdown', size: 320 },
    };
    const info = defaults[kind];
    const id = generateId(kind);
    const created: DriveItem = {
      id,
      workspaceId: activeWorkspaceId,
      parentId: activeSection === 'my-drive' ? currentFolderId : null,
      name: info.name,
      kind,
      mimeType: info.mime,
      size: info.size,
      createdAt: now,
      modifiedAt: now,
      lastOpenedAt: now,
      owner: 'Já',
      ownerEmail: 'ja@opendrive.local',
      starred: false,
      trashed: false,
      shareAccess: 'private',
      shareSlug: generateSlug(),
      collaborators: [
        { id: 'c1', name: 'Já (Vlastník)', email: 'ja@opendrive.local', role: 'owner', avatarColor: '#1a73e8' },
      ],
      comments: [],
      activity: [{ id: generateId('act'), actor: 'Já', action: `vytvořil(a) soubor ${info.name}`, timestamp: now }],
      ...(kind === 'doc' || kind === 'note'
        ? {
            docContent: `# ${info.name}\n\nZačněte psát svůj obsah zde…\n\n- První bod\n- Druhý bod`,
          }
        : {}),
      ...(kind === 'sheet'
        ? {
            sheetContent: {
              columns: ['A', 'B', 'C', 'D', 'E', 'F'],
              rows: [
                ['Položka', 'Počet', 'Cena (Kč)', 'Celkem', '', ''],
                ['Ukázková položka', '2', '500', '=B2*C2', '', ''],
                ['Součet', '', '', '=SUM(D2:D2)', '', ''],
                ...Array.from({ length: 7 }, () => ['', '', '', '', '', '']),
              ],
            },
          }
        : {}),
      ...(kind === 'slide'
        ? {
            slidesContent: [
              {
                id: generateId('sl'),
                title: info.name,
                subtitle: 'Otevřená prezentace v OpenDrive',
                bullets: ['Přidejte klíčové myšlenky pro váš tým'],
                accent: '#1a73e8',
                layout: 'cover',
              },
            ],
          }
        : {}),
    };

    setItems((prev) => [created, ...prev]);
    setEditingItemId(id);
    pushToast(`Vytvořeno: ${info.name}`);
  };

  const handleUploadFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    if (files.length === 0) return;

    const createdItems: DriveItem[] = [];
    const now = Date.now();

    for (const file of files) {
      const kind = detectKindFromFile(file);
      const id = generateId('upl');
      const blobKey = `blob_${id}`;
      await saveBlob(blobKey, file);

      let docContent: string | undefined;
      let sheetContent: SheetContent | undefined;
      let textContent: string | undefined;

      if (kind === 'note') {
        docContent = await file.text();
      } else if (kind === 'sheet' && file.name.toLowerCase().endsWith('.csv')) {
        sheetContent = csvToSheet(await file.text());
      } else if (kind === 'code') {
        textContent = await file.text();
      }

      createdItems.push({
        id,
        workspaceId: activeWorkspaceId,
        parentId: activeSection === 'my-drive' ? currentFolderId : null,
        name: file.name,
        kind,
        mimeType: file.type || 'application/octet-stream',
        size: file.size,
        createdAt: now,
        modifiedAt: now,
        owner: 'Já',
        ownerEmail: 'ja@opendrive.local',
        starred: false,
        trashed: false,
        shareAccess: 'private',
        shareSlug: generateSlug(),
        collaborators: [
          { id: 'c1', name: 'Já (Vlastník)', email: 'ja@opendrive.local', role: 'owner', avatarColor: '#1a73e8' },
        ],
        comments: [],
        activity: [{ id: generateId('act'), actor: 'Já', action: `nahrál(a) soubor ${file.name}`, timestamp: now }],
        docContent,
        sheetContent,
        textContent,
        blobKey,
      });
    }

    setItems((prev) => [...createdItems, ...prev]);
    if (activeSection !== 'my-drive') {
      setActiveSection('my-drive');
      setCurrentFolderId(null);
    }
    pushToast(
      createdItems.length === 1
        ? `Nahrán soubor „${createdItems[0].name}“`
        : `Nahráno ${createdItems.length} souborů`
    );
  };

  const handleOpenItem = (item: DriveItem) => {
    if (item.trashed) {
      pushToast('Položka je v koši — nejprve ji obnovte');
      return;
    }
    if (item.kind === 'folder') {
      setActiveSection('my-drive');
      setCurrentFolderId(item.id);
      setSelectedIds(new Set());
      setSearchQuery('');
      return;
    }
    setItems((prev) =>
      prev.map((i) => (i.id === item.id ? { ...i, lastOpenedAt: Date.now() } : i))
    );
    setEditingItemId(item.id);
  };

  const handleToggleStar = (id: string) => {
    setItems((prev) =>
      prev.map((i) => (i.id === id ? { ...i, starred: !i.starred } : i))
    );
  };

  const handleTrashItems = (ids: string[]) => {
    if (ids.length === 0) return;
    const now = Date.now();
    setItems((prev) =>
      prev.map((i) =>
        ids.includes(i.id)
          ? {
              ...i,
              trashed: true,
              trashedAt: now,
              activity: [
                { id: generateId('act'), actor: 'Já', action: 'přesunul(a) položku do koše', timestamp: now },
                ...i.activity,
              ],
            }
          : i
      )
    );
    setSelectedIds(new Set());
    pushToast(
      ids.length === 1 ? 'Přesunuto do koše' : `Přesunuto do koše (${ids.length})`,
      () => {
        setItems((prev) => prev.map((i) => (ids.includes(i.id) ? { ...i, trashed: false } : i)));
      },
      'Vrátit'
    );
  };

  const handleRestoreItems = (ids: string[]) => {
    setItems((prev) => prev.map((i) => (ids.includes(i.id) ? { ...i, trashed: false } : i)));
    setSelectedIds(new Set());
    pushToast(ids.length === 1 ? 'Položka byla obnovena' : `Obnoveno položek: ${ids.length}`);
  };

  const handlePermanentDelete = async (ids: string[]) => {
    for (const id of ids) {
      const target = itemsById.get(id);
      if (target?.blobKey) await deleteBlob(target.blobKey);
    }
    setItems((prev) => prev.filter((i) => !ids.includes(i.id)));
    setSelectedIds(new Set());
    pushToast('Trvale odstraněno');
  };

  const handleEmptyTrash = async () => {
    const trashedIds = items.filter((i) => i.trashed).map((i) => i.id);
    if (trashedIds.length === 0) return;
    await handlePermanentDelete(trashedIds);
    pushToast('Koš byl vyprázdněn');
  };

  const handleRenameConfirm = (nextName: string) => {
    if (!renamingItem) return;
    const now = Date.now();
    setItems((prev) =>
      prev.map((i) =>
        i.id === renamingItem.id
          ? {
              ...i,
              name: nextName,
              modifiedAt: now,
              activity: [
                { id: generateId('act'), actor: 'Já', action: `přejmenoval(a) na „${nextName}“`, timestamp: now },
                ...i.activity,
              ],
            }
          : i
      )
    );
    setRenamingItem(null);
    pushToast(`Přejmenováno na „${nextName}“`);
  };

  const handleMoveItems = (ids: string[], targetFolderId: string | null) => {
    const validIds = ids.filter((id) => id !== targetFolderId);
    if (validIds.length === 0) return;
    const now = Date.now();
    setItems((prev) =>
      prev.map((i) => (validIds.includes(i.id) ? { ...i, parentId: targetFolderId, modifiedAt: now } : i))
    );
    setMovingIds(null);
    setSelectedIds(new Set());
    const targetName = targetFolderId ? itemsById.get(targetFolderId)?.name ?? 'složky' : rootLabel;
    pushToast(`Přesunuto (${validIds.length}) do „${targetName}“`);
  };

  const handleDuplicate = (item: DriveItem) => {
    const now = Date.now();
    const copy: DriveItem = {
      ...item,
      id: generateId('copy'),
      name: `Kopie — ${item.name}`,
      createdAt: now,
      modifiedAt: now,
      shareSlug: generateSlug(),
      activity: [{ id: generateId('act'), actor: 'Já', action: 'vytvořil(a) kopii souboru', timestamp: now }],
    };
    setItems((prev) => [copy, ...prev]);
    pushToast(`Vytvořena kopie „${copy.name}“`);
  };

  const handleDownload = async (item: DriveItem) => {
    if (item.kind === 'folder') return;
    if (item.blobKey) {
      const blob = await getBlob(item.blobKey);
      if (blob) {
        triggerDownload(item.name, blob);
        pushToast(`Stahování: ${item.name}`);
        return;
      }
    }
    if (item.kind === 'doc' || item.kind === 'note') {
      const base = item.name.endsWith('.md') ? item.name : `${item.name}.md`;
      triggerDownload(base, item.docContent ?? '', 'text/markdown;charset=utf-8');
    } else if (item.kind === 'sheet' && item.sheetContent) {
      const base = item.name.endsWith('.csv') ? item.name : `${item.name}.csv`;
      triggerDownload(base, sheetToCsv(item.sheetContent), 'text/csv;charset=utf-8');
    } else if (item.kind === 'slide' && item.slidesContent) {
      triggerDownload(
        `${item.name}.json`,
        JSON.stringify(item.slidesContent, null, 2),
        'application/json;charset=utf-8'
      );
    } else {
      triggerDownload(item.name, item.textContent ?? '', 'text/plain;charset=utf-8');
    }
    pushToast(`Staženo: ${item.name}`);
  };

  const handleCopyLink = (item: DriveItem) => {
    const url = `${window.location.origin}${window.location.pathname}#share/${item.shareSlug}`;
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(url).catch(() => {});
    }
    pushToast('Odkaz pro sdílení byl zkopírován do schránky');
  };

  const handleSaveDoc = (id: string, name: string, docContent: string) => {
    const now = Date.now();
    setItems((prev) =>
      prev.map((i) =>
        i.id === id ? { ...i, name, docContent, size: new Blob([docContent]).size, modifiedAt: now } : i
      )
    );
  };

  const handleSaveSheet = (id: string, name: string, sheetContent: SheetContent) => {
    const now = Date.now();
    const csvSize = new Blob([sheetToCsv(sheetContent)]).size;
    setItems((prev) =>
      prev.map((i) =>
        i.id === id ? { ...i, name, sheetContent, size: Math.max(512, csvSize), modifiedAt: now } : i
      )
    );
  };

  const handleSaveSlides = (id: string, name: string, slidesContent: SlidePage[]) => {
    const now = Date.now();
    const bytes = new Blob([JSON.stringify(slidesContent)]).size;
    setItems((prev) =>
      prev.map((i) =>
        i.id === id ? { ...i, name, slidesContent, size: Math.max(1024, bytes), modifiedAt: now } : i
      )
    );
  };

  const handleSaveText = (id: string, textContent: string) => {
    const now = Date.now();
    setItems((prev) =>
      prev.map((i) =>
        i.id === id ? { ...i, textContent, size: new Blob([textContent]).size, modifiedAt: now } : i
      )
    );
  };

  const handleExportBackup = () => {
    const json = exportWorkspaceBundle({
      version: 1,
      workspaces,
      items,
      activeWorkspaceId,
    });
    const stamp = new Date().toISOString().slice(0, 10);
    triggerDownload(`opendrive-zaloha-${stamp}.json`, json, 'application/json;charset=utf-8');
    pushToast('Kompletní záloha prostoru byla stažena');
  };

  const handleImportBackup = async (file: File) => {
    const text = await file.text();
    const parsed = parseWorkspaceBackup(text);
    if (!parsed) {
      pushToast('Soubor nemá platný formát zálohy OpenDrive');
      return;
    }
    setWorkspaces(parsed.workspaces);
    setItems(parsed.items);
    setActiveWorkspaceId(parsed.activeWorkspaceId);
    setActiveSection('my-drive');
    setCurrentFolderId(null);
    setSelectedIds(new Set());
    pushToast('Záloha byla úspěšně obnovena');
  };

  const handleResetDemo = async () => {
    await clearAllBlobs();
    const freshWs = createSeedWorkspaces();
    setWorkspaces(freshWs);
    setItems(createSeedItems());
    setActiveWorkspaceId(freshWs[0].id);
    setActiveSection('my-drive');
    setCurrentFolderId(null);
    setSelectedIds(new Set());
    pushToast('Výchozí ukázková data byla obnovena');
  };

  const handleCreateWorkspace = (name: string, description: string, accent: string, isTeam: boolean) => {
    const badge = name
      .split(/\s+/)
      .map((p) => p[0])
      .join('')
      .slice(0, 2)
      .toUpperCase();
    const ws: Workspace = {
      id: generateId('ws'),
      name,
      description,
      accent,
      badge: badge || 'WS',
      isTeam,
      memberCount: isTeam ? 3 : 1,
    };
    setWorkspaces((prev) => [...prev, ws]);
    setActiveWorkspaceId(ws.id);
    setActiveSection('my-drive');
    setCurrentFolderId(null);
    setCreatingWorkspace(false);
    pushToast(`Vytvořen pracovní prostor „${name}“`);
  };

  const handleToggleSort = (field: SortField) => {
    if (sortField === field) {
      setSortDirection((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortField(field);
      setSortDirection(field === 'modifiedAt' ? 'desc' : 'asc');
    }
  };

  const handleSelectItem = (id: string, multi: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(multi ? prev : []);
      if (multi && prev.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const handleToggleSelectAll = () => {
    if (visibleItems.length > 0 && visibleItems.every((i) => selectedIds.has(i.id))) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(visibleItems.map((i) => i.id)));
    }
  };

  // Global keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      const inInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
      if (e.key === 'Escape') {
        setContextMenu(null);
        setNewMenuOpen(false);
        setEditingItemId(null);
        setSharingItemId(null);
        setCreatingFolder(false);
        setRenamingItem(null);
        setMovingIds(null);
        setCreatingWorkspace(false);
        setShortcutsOpen(false);
        setBackupOpen(false);
        if (!inInput) setSelectedIds(new Set());
        return;
      }
      if (inInput || editingItemId || sharingItemId || creatingFolder || renamingItem || movingIds) {
        return;
      }
      if (e.key === '/') {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if (e.key === '?' || (e.shiftKey && e.key === '/')) {
        e.preventDefault();
        setShortcutsOpen(true);
      } else if (e.key.toLowerCase() === 'n') {
        e.preventDefault();
        setNewMenuOpen((v) => !v);
      } else if (e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setCreatingFolder(true);
      } else if (e.key.toLowerCase() === 'v') {
        e.preventDefault();
        setViewMode((v) => (v === 'list' ? 'grid' : 'list'));
      } else if (e.key.toLowerCase() === 'i') {
        e.preventDefault();
        setInspectorOpen((v) => !v);
      } else if (e.key === 'Delete' && selectedIds.size > 0 && activeSection !== 'trash') {
        e.preventDefault();
        handleTrashItems(Array.from(selectedIds));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    editingItemId,
    sharingItemId,
    creatingFolder,
    renamingItem,
    movingIds,
    selectedIds,
    activeSection,
  ]);

  // Viewport file drop handling
  const onWindowDragOver = (e: React.DragEvent) => {
    if (e.dataTransfer.types.includes('Files')) {
      e.preventDefault();
      if (!isDraggingFiles) setIsDraggingFiles(true);
    }
  };

  const onWindowDragLeave = (e: React.DragEvent) => {
    if (e.currentTarget === e.target) setIsDraggingFiles(false);
  };

  const onWindowDrop = (e: React.DragEvent) => {
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      e.preventDefault();
      setIsDraggingFiles(false);
      handleUploadFiles(e.dataTransfer.files);
    }
  };

  const hasActiveFilters = typeFilter !== 'all' || ownerFilter !== 'all' || modifiedFilter !== 'all';

  const getItemFolderName = (item: DriveItem): string => {
    if (!item.parentId) return workspaces.find((w) => w.id === item.workspaceId)?.name ?? 'Můj disk';
    return itemsById.get(item.parentId)?.name ?? 'Můj disk';
  };

  return (
    <div
      className="od-shell"
      onDragOver={onWindowDragOver}
      onDragLeave={onWindowDragLeave}
      onDrop={onWindowDrop}
    >
      <TopBar
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        searchInputRef={searchInputRef}
        theme={theme}
        onToggleTheme={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
        onToggleSidebar={() => setSidebarOpen((v) => !v)}
        onOpenShortcuts={() => setShortcutsOpen(true)}
        onOpenBackup={() => setBackupOpen(true)}
        onGoHome={() => handleSelectSection('my-drive')}
        activeWorkspaceName={activeWorkspace.name}
      />

      <div className="od-body">
        <Sidebar
          open={sidebarOpen}
          onClose={() => setSidebarOpen(false)}
          workspaces={workspaces}
          activeWorkspaceId={activeWorkspaceId}
          onSelectWorkspace={handleSelectWorkspace}
          onCreateWorkspace={() => setCreatingWorkspace(true)}
          activeSection={activeSection}
          onSelectSection={handleSelectSection}
          onCreateFolder={() => setCreatingFolder(true)}
          onCreateDoc={() => createOpenFile('doc')}
          onCreateSheet={() => createOpenFile('sheet')}
          onCreateSlide={() => createOpenFile('slide')}
          onCreateNote={() => createOpenFile('note')}
          onTriggerUpload={() => fileInputRef.current?.click()}
          newMenuOpen={newMenuOpen}
          setNewMenuOpen={setNewMenuOpen}
          usedBytes={totalUsedBytes}
          quotaBytes={QUOTA_BYTES}
          trashCount={trashCount}
          starredCount={starredCount}
        />

        <main className="od-main" role="main">
          {/* Header & Breadcrumbs */}
          <div className="od-main-header">
            <div className="od-breadcrumbs" aria-label="Cesta">
              {breadcrumbs.length === 0 ? (
                <h1 className="od-page-heading">
                  <button
                    type="button"
                    className={`od-crumb od-crumb-heading ${dropCrumbId === '__root__' ? 'is-drop-target' : ''}`}
                    onClick={() => {
                      setCurrentFolderId(null);
                      setSearchQuery('');
                    }}
                    onDragOver={(e) => {
                      if (e.dataTransfer.types.includes('application/x-opendrive-ids')) {
                        e.preventDefault();
                        setDropCrumbId('__root__');
                      }
                    }}
                    onDragLeave={() => setDropCrumbId(null)}
                    onDrop={(e) => {
                      const raw = e.dataTransfer.getData('application/x-opendrive-ids');
                      setDropCrumbId(null);
                      if (raw) {
                        e.preventDefault();
                        handleMoveItems(JSON.parse(raw), null);
                      }
                    }}
                  >
                    {searchQuery ? `Výsledky pro „${searchQuery}“` : rootLabel}
                  </button>
                </h1>
              ) : (
                <button
                  type="button"
                  className={`od-crumb ${dropCrumbId === '__root__' ? 'is-drop-target' : ''}`}
                  onClick={() => {
                    setCurrentFolderId(null);
                    setSearchQuery('');
                  }}
                  onDragOver={(e) => {
                    if (e.dataTransfer.types.includes('application/x-opendrive-ids')) {
                      e.preventDefault();
                      setDropCrumbId('__root__');
                    }
                  }}
                  onDragLeave={() => setDropCrumbId(null)}
                  onDrop={(e) => {
                    const raw = e.dataTransfer.getData('application/x-opendrive-ids');
                    setDropCrumbId(null);
                    if (raw) {
                      e.preventDefault();
                      handleMoveItems(JSON.parse(raw), null);
                    }
                  }}
                >
                  {searchQuery ? `Výsledky pro „${searchQuery}“` : rootLabel}
                </button>
              )}

              {!searchQuery &&
                activeSection === 'my-drive' &&
                breadcrumbs.map((folder, idx) => {
                  const isLast = idx === breadcrumbs.length - 1;
                  const btn = (
                    <button
                      type="button"
                      className={`od-crumb ${isLast ? 'od-crumb-heading' : ''} ${dropCrumbId === folder.id ? 'is-drop-target' : ''}`}
                      onClick={() => setCurrentFolderId(folder.id)}
                      onDragOver={(e) => {
                        if (e.dataTransfer.types.includes('application/x-opendrive-ids')) {
                          e.preventDefault();
                          setDropCrumbId(folder.id);
                        }
                      }}
                      onDragLeave={() => setDropCrumbId(null)}
                      onDrop={(e) => {
                        const raw = e.dataTransfer.getData('application/x-opendrive-ids');
                        setDropCrumbId(null);
                        if (raw) {
                          e.preventDefault();
                          handleMoveItems(JSON.parse(raw), folder.id);
                        }
                      }}
                    >
                      {folder.name}
                    </button>
                  );
                  return (
                    <React.Fragment key={folder.id}>
                      <ChevronRight size={18} className="od-crumb-sep" aria-hidden="true" />
                      {isLast ? <h1 className="od-page-heading">{btn}</h1> : btn}
                    </React.Fragment>
                  );
                })}
            </div>

            {activeSection !== 'storage' && activeSection !== 'workspaces' && (
              <div className="od-toolbar-right">
                <div className="od-segmented" role="group" aria-label="Zobrazení">
                  <button
                    type="button"
                    className={`od-seg-btn ${viewMode === 'list' ? 'is-active' : ''}`}
                    onClick={() => setViewMode('list')}
                    title="Seznam (V)"
                    aria-label="Zobrazit jako seznam"
                  >
                    <ListIcon size={15} />
                  </button>
                  <button
                    type="button"
                    className={`od-seg-btn ${viewMode === 'grid' ? 'is-active' : ''}`}
                    onClick={() => setViewMode('grid')}
                    title="Mřížka (V)"
                    aria-label="Zobrazit jako mřížku"
                  >
                    <LayoutGrid size={15} />
                  </button>
                </div>

                <button
                  type="button"
                  className={`od-icon-btn ${inspectorOpen ? 'is-active' : ''}`}
                  onClick={() => setInspectorOpen((v) => !v)}
                  title="Zobrazit podrobnosti (I)"
                  aria-label="Podrobnosti a aktivita"
                >
                  <Info size={19} />
                </button>
              </div>
            )}
          </div>

          {/* Filter Chips Bar */}
          {activeSection !== 'storage' && activeSection !== 'workspaces' && (
            <div className="od-filter-row">
              <select
                className={`od-chip-select ${typeFilter !== 'all' ? 'is-filtered' : ''}`}
                value={typeFilter}
                onChange={(e) => setTypeFilter(e.target.value as TypeFilter)}
                aria-label="Filtrovat podle typu"
              >
                <option value="all">Typ</option>
                <option value="folder">Složky</option>
                <option value="doc">Dokumenty</option>
                <option value="sheet">Tabulky</option>
                <option value="slide">Prezentace</option>
                <option value="note">Poznámky (.md)</option>
                <option value="pdf">PDF</option>
                <option value="media">Obrázky a média</option>
              </select>

              <select
                className={`od-chip-select ${ownerFilter !== 'all' ? 'is-filtered' : ''}`}
                value={ownerFilter}
                onChange={(e) => setOwnerFilter(e.target.value as OwnerFilter)}
                aria-label="Filtrovat podle vlastníka"
              >
                <option value="all">Lidé</option>
                <option value="me">Vlastním já</option>
                <option value="others">Od ostatních</option>
              </select>

              <select
                className={`od-chip-select ${modifiedFilter !== 'all' ? 'is-filtered' : ''}`}
                value={modifiedFilter}
                onChange={(e) => setModifiedFilter(e.target.value as ModifiedFilter)}
                aria-label="Filtrovat podle data úpravy"
              >
                <option value="all">Upraveno</option>
                <option value="today">Dnes</option>
                <option value="week">Posledních 7 dní</option>
                <option value="month">Posledních 30 dní</option>
              </select>

              {hasActiveFilters && (
                <button
                  type="button"
                  className="od-chip-clear"
                  onClick={() => {
                    setTypeFilter('all');
                    setOwnerFilter('all');
                    setModifiedFilter('all');
                  }}
                >
                  Vymazat filtry
                </button>
              )}

              <span className="od-count-label">
                {visibleItems.length}{' '}
                {visibleItems.length === 1
                  ? 'položka'
                  : visibleItems.length >= 2 && visibleItems.length <= 4
                    ? 'položky'
                    : 'položek'}
              </span>
            </div>
          )}

          {/* Trash Banner */}
          {activeSection === 'trash' && trashCount > 0 && (
            <div className="od-banner">
              <span>Položky v koši můžete kdykoliv obnovit, nebo koš úplně vyprázdnit.</span>
              <button type="button" className="od-btn od-btn-secondary od-btn-sm" onClick={handleEmptyTrash}>
                <Trash2 size={14} color="var(--od-danger)" />
                <span>Vyprázdnit koš</span>
              </button>
            </div>
          )}

          {/* Multi-select Bulk Bar */}
          {selectedIds.size > 0 && activeSection !== 'storage' && activeSection !== 'workspaces' && (
            <div className="od-bulk-bar">
              <button
                type="button"
                className="od-icon-btn od-icon-btn-sm"
                onClick={() => setSelectedIds(new Set())}
                aria-label="Zrušit výběr"
              >
                <X size={15} />
              </button>
              <span className="od-bulk-count">Vybráno: {selectedIds.size}</span>

              {activeSection === 'trash' ? (
                <>
                  <button
                    type="button"
                    className="od-bulk-btn"
                    onClick={() => handleRestoreItems(Array.from(selectedIds))}
                  >
                    <RotateCcw size={14} />
                    <span>Obnovit</span>
                  </button>
                  <button
                    type="button"
                    className="od-bulk-btn is-danger"
                    onClick={() => handlePermanentDelete(Array.from(selectedIds))}
                  >
                    <Trash2 size={14} />
                    <span>Smazat natrvalo</span>
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="od-bulk-btn"
                    onClick={() => setMovingIds(Array.from(selectedIds))}
                  >
                    <FolderInput size={14} />
                    <span>Přesunout</span>
                  </button>
                  <button
                    type="button"
                    className="od-bulk-btn"
                    onClick={() => Array.from(selectedIds).forEach(handleToggleStar)}
                  >
                    <Star size={14} />
                    <span>Hvězdička</span>
                  </button>
                  {selectedIds.size === 1 && primarySelectedItem && primarySelectedItem.kind !== 'folder' && (
                    <button
                      type="button"
                      className="od-bulk-btn"
                      onClick={() => handleDownload(primarySelectedItem)}
                    >
                      <Download size={14} />
                      <span>Stáhnout</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="od-bulk-btn is-danger"
                    onClick={() => handleTrashItems(Array.from(selectedIds))}
                  >
                    <Trash2 size={14} />
                    <span>Do koše</span>
                  </button>
                </>
              )}
            </div>
          )}

          {/* Main Scrollable Content */}
          <section className="od-content-scroll" aria-label="Obsah pracovního prostoru">
            <div className="od-content-inner">
            {activeSection === 'storage' ? (
              <StorageView
                items={items}
                quotaBytes={QUOTA_BYTES}
                onExportBackup={handleExportBackup}
                onImportBackup={handleImportBackup}
                onResetDemo={handleResetDemo}
                onOpenItem={handleOpenItem}
                onTrashItem={(id) => handleTrashItems([id])}
              />
            ) : activeSection === 'workspaces' ? (
              <div>
                <div className="od-home-hero">
                  <div>
                    <h2 className="od-home-title">Otevřené pracovní prostory</h2>
                    <p className="od-home-sub">
                      Oddělte osobní disk od týmových projektů nebo sdílené znalostní báze. Každý
                      prostor má vlastní složkovou strukturu.
                    </p>
                  </div>
                  <button
                    type="button"
                    className="od-btn od-btn-primary"
                    onClick={() => setCreatingWorkspace(true)}
                  >
                    <Plus size={16} />
                    <span>Nový pracovní prostor</span>
                  </button>
                </div>

                <div className="od-ws-grid">
                  {workspaces.map((ws) => {
                    const count = items.filter((i) => !i.trashed && i.workspaceId === ws.id).length;
                    const isCurrent = ws.id === activeWorkspaceId;
                    return (
                      <div key={ws.id} className={`od-ws-card ${isCurrent ? 'is-current' : ''}`}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                          <span
                            className="od-ws-badge"
                            style={{ background: ws.accent, width: 38, height: 38, fontSize: 14 }}
                          >
                            {ws.badge}
                          </span>
                          <div>
                            <div style={{ fontWeight: 700, fontSize: 15 }}>{ws.name}</div>
                            <div style={{ fontSize: 12, color: 'var(--od-ink-secondary)' }}>
                              {ws.isTeam ? `Týmový prostor · ${ws.memberCount} členů` : 'Soukromý prostor'}
                            </div>
                          </div>
                        </div>
                        <p style={{ margin: 0, fontSize: 13, color: 'var(--od-ink-secondary)' }}>
                          {ws.description}
                        </p>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 'auto' }}>
                          <span style={{ fontSize: 12, color: 'var(--od-ink-tertiary)', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                            <Layers size={14} /> {count} položek
                          </span>
                          <button
                            type="button"
                            className={`od-btn od-btn-sm ${isCurrent ? 'od-btn-secondary' : 'od-btn-primary'}`}
                            onClick={() => handleSelectWorkspace(ws.id)}
                          >
                            {isCurrent ? 'Otevřít disk' : 'Přepnout sem'}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : (
              <>
                {activeSection === 'home' && !searchQuery && (
                  <div className="od-home-hero">
                    <div>
                      <h2 className="od-home-title">Vítejte v OpenDrive — {activeWorkspace.name}</h2>
                      <p className="od-home-sub">
                        Rychlý přístup k nedávným dokumentům, tabulkám a složkám. Přetáhněte sem libovolný soubor.
                      </p>
                    </div>
                    <div className="od-quick-actions">
                      <button type="button" className="od-pill-action" onClick={() => setCreatingFolder(true)}>
                        <FolderPlus size={15} color="var(--od-ink-secondary)" />
                        <span>Složka</span>
                      </button>
                      <button type="button" className="od-pill-action" onClick={() => createOpenFile('doc')}>
                        <FileText size={15} color="var(--od-doc)" />
                        <span>Dokument</span>
                      </button>
                      <button type="button" className="od-pill-action" onClick={() => createOpenFile('sheet')}>
                        <FileSpreadsheet size={15} color="var(--od-sheet)" />
                        <span>Tabulka</span>
                      </button>
                      <button type="button" className="od-pill-action" onClick={() => createOpenFile('slide')}>
                        <Presentation size={15} color="var(--od-slide)" />
                        <span>Prezentace</span>
                      </button>
                      <button
                        type="button"
                        className="od-pill-action"
                        onClick={() => fileInputRef.current?.click()}
                      >
                        <Upload size={15} color="var(--od-accent)" />
                        <span>Nahrát</span>
                      </button>
                    </div>
                  </div>
                )}

                <FileList
                  items={visibleItems}
                  viewMode={viewMode}
                  selectedIds={selectedIds}
                  isTrashView={activeSection === 'trash'}
                  sortField={sortField}
                  sortDirection={sortDirection}
                  onToggleSort={handleToggleSort}
                  onSelectItem={handleSelectItem}
                  onToggleSelectAll={handleToggleSelectAll}
                  onOpenItem={handleOpenItem}
                  onToggleStar={handleToggleStar}
                  onShareItem={(item) => setSharingItemId(item.id)}
                  onDownloadItem={handleDownload}
                  onRenameItem={(item) => setRenamingItem(item)}
                  onRestoreItem={(id) => handleRestoreItems([id])}
                  onPermanentDelete={(id) => handlePermanentDelete([id])}
                  onOpenContextMenu={(e, item) => {
                    e.preventDefault();
                    setSelectedIds(new Set([item.id]));
                    setContextMenu({ x: e.clientX, y: e.clientY, item });
                  }}
                  onMoveItemsToFolder={(ids, folderId) => handleMoveItems(ids, folderId)}
                />
              </>
            )}
            </div>
          </section>

          <footer className="od-workspace-footer" role="contentinfo">
            <button
              type="button"
              className="od-footer-brand"
              onClick={() => setBackupOpen(true)}
            >
              OpenDrive · Otevřený prostor
            </button>
            <form className="od-footer-lang-form" onSubmit={(e) => e.preventDefault()}>
              <select
                className="od-footer-lang-select"
                defaultValue="cs"
                aria-label="Jazyk rozhraní"
                onChange={() => pushToast('Rozhraní běží v češtině (cs-CZ)')}
              >
                <option value="cs">Čeština</option>
              </select>
            </form>
            <ul className="od-footer-links">
              <li>
                <button type="button" className="od-footer-link" onClick={() => setShortcutsOpen(true)}>
                  Nápověda
                </button>
              </li>
              <li>
                <button type="button" className="od-footer-link" onClick={() => setBackupOpen(true)}>
                  Ochrana soukromí
                </button>
              </li>
              <li>
                <button
                  type="button"
                  className="od-footer-link"
                  onClick={() => handleSelectSection('storage')}
                >
                  Úložiště
                </button>
              </li>
            </ul>
          </footer>
        </main>

        {inspectorOpen && (
          <DetailsDrawer
            item={primarySelectedItem}
            folderName={primarySelectedItem ? getItemFolderName(primarySelectedItem) : activeWorkspace.name}
            onClose={() => setInspectorOpen(false)}
            onShare={(item) => setSharingItemId(item.id)}
            onUpdateDescription={(id, description) => {
              setItems((prev) => prev.map((i) => (i.id === id ? { ...i, description } : i)));
            }}
            onAddComment={(id, text) => {
              const now = Date.now();
              setItems((prev) =>
                prev.map((i) =>
                  i.id === id
                    ? {
                        ...i,
                        comments: [
                          { id: generateId('cm'), author: 'Já', authorInitials: 'JÁ', text, createdAt: now },
                          ...i.comments,
                        ],
                        activity: [
                          { id: generateId('act'), actor: 'Já', action: 'přidal(a) komentář', timestamp: now },
                          ...i.activity,
                        ],
                      }
                    : i
                )
              );
              pushToast('Komentář byl přidán');
            }}
          />
        )}
      </div>

      {/* Mobile Floating + Nový button */}
      <button
        type="button"
        className="od-mobile-fab"
        onClick={() => {
          setSidebarOpen(true);
          setNewMenuOpen(true);
        }}
        aria-label="Vytvořit novou položku"
      >
        <Plus size={20} />
        <span>Nový</span>
      </button>

      {/* Hidden File Upload Input */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        style={{ display: 'none' }}
        onChange={(e) => {
          if (e.target.files) handleUploadFiles(e.target.files);
          e.target.value = '';
        }}
      />

      {/* Drag-and-drop Upload Overlay */}
      {isDraggingFiles && (
        <div className="od-drop-overlay" aria-hidden="true">
          <Upload size={42} color="var(--od-accent)" />
          <div style={{ fontSize: 18, fontWeight: 700, color: 'var(--od-ink-primary)' }}>
            Pusťte soubory pro nahrání do „{activeWorkspace.name}“
          </div>
          <div style={{ fontSize: 13.5, color: 'var(--od-ink-secondary)' }}>
            Soubory se bezpečně uloží do lokálního prostoru prohlížeče
          </div>
        </div>
      )}

      {/* Floating Context Menu */}
      {contextMenu && (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          item={contextMenu.item}
          onClose={() => setContextMenu(null)}
          onOpen={handleOpenItem}
          onShare={(item) => setSharingItemId(item.id)}
          onCopyLink={handleCopyLink}
          onDownload={handleDownload}
          onRename={(item) => setRenamingItem(item)}
          onToggleStar={handleToggleStar}
          onMove={(item) => setMovingIds([item.id])}
          onDuplicate={handleDuplicate}
          onShowDetails={(item) => {
            setSelectedIds(new Set([item.id]));
            setInspectorOpen(true);
          }}
          onChangeFolderColor={(id, hex) => {
            setItems((prev) => prev.map((i) => (i.id === id ? { ...i, folderColor: hex } : i)));
            pushToast('Barva složky byla změněna');
          }}
          onTrash={(id) => handleTrashItems([id])}
          onRestore={(id) => handleRestoreItems([id])}
          onPermanentDelete={(id) => handlePermanentDelete([id])}
        />
      )}

      {/* In-browser Editors & Previews */}
      {editingItem && (editingItem.kind === 'doc' || editingItem.kind === 'note') && (
        <DocEditorModal
          item={editingItem}
          onClose={() => setEditingItemId(null)}
          onSave={handleSaveDoc}
        />
      )}
      {editingItem && editingItem.kind === 'sheet' && (
        <SheetEditorModal
          item={editingItem}
          onClose={() => setEditingItemId(null)}
          onSave={handleSaveSheet}
        />
      )}
      {editingItem && editingItem.kind === 'slide' && (
        <SlideEditorModal
          item={editingItem}
          onClose={() => setEditingItemId(null)}
          onSave={handleSaveSlides}
        />
      )}
      {editingItem &&
        !['doc', 'note', 'sheet', 'slide', 'folder'].includes(editingItem.kind) && (
          <FilePreviewModal
            item={editingItem}
            onClose={() => setEditingItemId(null)}
            onDownload={handleDownload}
            onShare={(item) => setSharingItemId(item.id)}
            onSaveText={handleSaveText}
          />
        )}

      {/* Share Modal */}
      {sharingItem && (
        <ShareModal
          item={sharingItem}
          onClose={() => setSharingItemId(null)}
          onUpdateShare={(id, shareAccess, collaborators) => {
            setItems((prev) =>
              prev.map((i) =>
                i.id === id ? { ...i, shareAccess, collaborators, modifiedAt: Date.now() } : i
              )
            );
          }}
          onCopyLink={handleCopyLink}
        />
      )}

      {/* Create Folder Modal */}
      {creatingFolder && (
        <NameModal
          title="Nová složka"
          label="Název složky"
          initialValue="Nová složka"
          confirmLabel="Vytvořit"
          showColorPicker
          initialColor="#1a73e8"
          onClose={() => setCreatingFolder(false)}
          onConfirm={handleCreateFolderConfirm}
        />
      )}

      {/* Rename Modal */}
      {renamingItem && (
        <NameModal
          title="Přejmenovat položku"
          label="Nový název"
          initialValue={renamingItem.name}
          confirmLabel="Uložit"
          onClose={() => setRenamingItem(null)}
          onConfirm={handleRenameConfirm}
        />
      )}

      {/* Move Modal */}
      {movingIds && (
        <MoveModal
          movingIds={movingIds}
          folders={workspaceFolders}
          workspaceName={activeWorkspace.name}
          onClose={() => setMovingIds(null)}
          onMove={(targetFolderId) => handleMoveItems(movingIds, targetFolderId)}
        />
      )}

      {/* Create Workspace Modal */}
      {creatingWorkspace && (
        <CreateWorkspaceModal
          onClose={() => setCreatingWorkspace(false)}
          onCreate={handleCreateWorkspace}
        />
      )}

      {/* Keyboard Shortcuts Modal */}
      {shortcutsOpen && <ShortcutsModal onClose={() => setShortcutsOpen(false)} />}

      {/* Backup & Data Portability Modal */}
      {backupOpen && (
        <BackupModal
          onClose={() => setBackupOpen(false)}
          onExport={handleExportBackup}
          onImport={handleImportBackup}
          onReset={handleResetDemo}
        />
      )}

      {/* Snackbars */}
      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}

export default App;
