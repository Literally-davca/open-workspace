import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Calendar,
  CheckSquare,
  Mail,
  PenLine,
  StickyNote,
  Users,
} from 'lucide-react';
import { AccountModal } from './components/AccountModal';
import { ComposeModal } from './components/ComposeModal';
import { MailList } from './components/MailList';
import { MailToolbar } from './components/MailToolbar';
import { SettingsModal } from './components/SettingsModal';
import { Sidebar } from './components/Sidebar';
import { ThreadView } from './components/ThreadView';
import { Toast, ToastData } from './components/Toast';
import { TopBar } from './components/TopBar';
import { WorkspaceApps } from './components/WorkspaceApps';
import { WelcomeScreen } from './components/WelcomeScreen';
import { createSeedState } from './data/seedData';
import {
  CalendarEvent,
  ComposeDraft,
  ContactItem,
  EmailThread,
  FolderId,
  InboxCategory,
  NoteItem,
  SearchFilter,
  TaskItem,
  WorkspaceApp,
  WorkspaceProfile,
  WorkspaceState,
} from './types';
import { toYmd } from './utils/dateFormat';
import { clearWorkspaceState, loadWorkspaceState, saveWorkspaceState } from './utils/storage';

const EMPTY_SEARCH: SearchFilter = {
  query: '',
  from: '',
  hasAttachment: false,
  onlyUnread: false,
  onlyStarred: false,
};

export function App() {
  const [state, setState] = useState<WorkspaceState>(() =>
    loadWorkspaceState(createSeedState())
  );
  const [activeApp, setActiveApp] = useState<WorkspaceApp>('mail');
  const [companionApp, setCompanionApp] = useState<Exclude<WorkspaceApp, 'mail'> | null>('tasks');
  const [activeFolder, setActiveFolder] = useState<FolderId>('inbox');
  const [activeLabelId, setActiveLabelId] = useState<string | null>(null);
  const [activeCategory, setActiveCategory] = useState<InboxCategory>('primary');
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [userOpenedThread, setUserOpenedThread] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [search, setSearch] = useState<SearchFilter>(EMPTY_SEARCH);

  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [isCompactViewport, setIsCompactViewport] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth <= 960 : false
  );

  const [composeDraft, setComposeDraft] = useState<ComposeDraft | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<'general' | 'shortcuts'>('general');
  const [accountModalOpen, setAccountModalOpen] = useState(false);
  const [welcomeOpen, setWelcomeOpen] = useState(true);
  const [toast, setToast] = useState<ToastData | null>(null);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const toastTimerRef = useRef<number | null>(null);

  // Sync theme attribute on root element
  useEffect(() => {
    document.documentElement.setAttribute(
      'data-theme',
      state.settings.darkMode ? 'dark' : 'light'
    );
  }, [state.settings.darkMode]);

  // Persist workspace state to localStorage
  useEffect(() => {
    saveWorkspaceState(state);
  }, [state]);

  // Track viewport width for single-pane vs split-pane switching
  useEffect(() => {
    const onResize = () => {
      const compact = window.innerWidth <= 960;
      setIsCompactViewport(compact);
      if (compact && !userOpenedThread) {
        setActiveThreadId(null);
      }
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [userOpenedThread]);

  const showToast = useCallback(
    (message: string, onUndo?: () => void, undoLabel = 'Zpět') => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
      setToast({ id: Date.now(), message, onUndo, undoLabel });
      toastTimerRef.current = window.setTimeout(() => setToast(null), 5000);
    },
    []
  );

  const activeWorkspace = useMemo(
    () =>
      state.workspaces.find((w) => w.id === state.activeWorkspaceId) || state.workspaces[0],
    [state.workspaces, state.activeWorkspaceId]
  );

  const wsThreads = useMemo(
    () => state.threads.filter((t) => t.workspaceId === activeWorkspace.id),
    [state.threads, activeWorkspace.id]
  );

  const wsEvents = useMemo(
    () => state.events.filter((e) => e.workspaceId === activeWorkspace.id),
    [state.events, activeWorkspace.id]
  );

  const wsTasks = useMemo(
    () => state.tasks.filter((t) => t.workspaceId === activeWorkspace.id),
    [state.tasks, activeWorkspace.id]
  );

  const wsContacts = useMemo(
    () => state.contacts.filter((c) => c.workspaceId === activeWorkspace.id),
    [state.contacts, activeWorkspace.id]
  );

  const wsNotes = useMemo(
    () => state.notes.filter((n) => n.workspaceId === activeWorkspace.id),
    [state.notes, activeWorkspace.id]
  );

  const searchActive = Boolean(
    search.query.trim() ||
      search.from.trim() ||
      search.hasAttachment ||
      search.onlyUnread ||
      search.onlyStarred
  );

  const sidebarCounts = useMemo(
    () => ({
      inboxUnread: wsThreads.filter((t) => t.folder === 'inbox' && !t.isRead).length,
      starred: wsThreads.filter((t) => t.isStarred && t.folder !== 'trash' && t.folder !== 'spam')
        .length,
      snoozed: wsThreads.filter((t) => t.folder === 'snoozed').length,
      drafts: wsThreads.filter((t) => t.folder === 'drafts').length,
      spam: wsThreads.filter((t) => t.folder === 'spam').length,
      trash: wsThreads.filter((t) => t.folder === 'trash').length,
    }),
    [wsThreads]
  );

  const categoryUnread = useMemo(() => {
    const res: Record<InboxCategory, number> = {
      primary: 0,
      social: 0,
      promotions: 0,
      updates: 0,
    };
    wsThreads.forEach((t) => {
      if (t.folder === 'inbox' && !t.isRead) {
        res[t.category] = (res[t.category] || 0) + 1;
      }
    });
    return res;
  }, [wsThreads]);

  const visibleThreads = useMemo(() => {
    const q = search.query.trim().toLowerCase();
    const fromQ = search.from.trim().toLowerCase();

    return wsThreads
      .filter((t) => {
        if (searchActive) {
          if (t.folder === 'trash' || t.folder === 'spam') return false;
          if (search.onlyUnread && t.isRead) return false;
          if (search.onlyStarred && !t.isStarred) return false;
          if (
            search.hasAttachment &&
            !t.messages.some((m) => m.attachments && m.attachments.length > 0)
          ) {
            return false;
          }
          if (
            fromQ &&
            !t.messages.some(
              (m) =>
                m.senderName.toLowerCase().includes(fromQ) ||
                m.senderEmail.toLowerCase().includes(fromQ)
            )
          ) {
            return false;
          }
          if (q) {
            const hay = `${t.subject} ${t.messages
              .map((m) => `${m.senderName} ${m.senderEmail} ${m.body}`)
              .join(' ')}`.toLowerCase();
            if (!hay.includes(q)) return false;
          }
          return true;
        }

        if (activeLabelId) {
          return t.labels.includes(activeLabelId) && t.folder !== 'trash' && t.folder !== 'spam';
        }

        if (activeFolder === 'starred') {
          return t.isStarred && t.folder !== 'trash' && t.folder !== 'spam';
        }
        if (activeFolder === 'all') {
          return t.folder !== 'trash' && t.folder !== 'spam';
        }
        if (activeFolder === 'inbox') {
          return t.folder === 'inbox' && t.category === activeCategory;
        }
        return t.folder === activeFolder;
      })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }, [wsThreads, activeFolder, activeLabelId, activeCategory, search, searchActive]);

  // Select first thread automatically on desktop split view when none is active
  const effectiveReadingPane = isCompactViewport ? 'none' : state.settings.readingPane;

  useEffect(() => {
    if (effectiveReadingPane !== 'none' && activeApp === 'mail') {
      if (!activeThreadId || !visibleThreads.some((t) => t.id === activeThreadId)) {
        setActiveThreadId(visibleThreads[0]?.id || null);
      }
    }
  }, [effectiveReadingPane, activeApp, visibleThreads, activeThreadId]);

  const activeThread = useMemo(
    () => wsThreads.find((t) => t.id === activeThreadId) || null,
    [wsThreads, activeThreadId]
  );

  // Thread mutations
  const mutateThreadsWithUndo = useCallback(
    (
      updater: (threads: EmailThread[]) => EmailThread[],
      toastMessage: string
    ) => {
      const prevThreads = state.threads;
      setState((prev) => ({ ...prev, threads: updater(prev.threads) }));
      showToast(toastMessage, () => {
        setState((prev) => ({ ...prev, threads: prevThreads }));
      });
    },
    [state.threads, showToast]
  );

  const openCompose = useCallback(
    (preset?: Partial<ComposeDraft>) => {
      setComposeDraft({
        to: '',
        cc: '',
        bcc: '',
        subject: '',
        body: state.settings.signature ? `\n\n${state.settings.signature}` : '',
        attachments: [],
        minimized: false,
        maximized: false,
        ...preset,
      });
    },
    [state.settings.signature]
  );

  const handleOpenThread = (thread: EmailThread) => {
    if (thread.folder === 'drafts') {
      const msg = thread.messages[thread.messages.length - 1];
      setComposeDraft({
        id: thread.id,
        to: msg?.to.join(', ') || '',
        cc: msg?.cc?.join(', ') || '',
        bcc: msg?.bcc?.join(', ') || '',
        subject: thread.subject,
        body: msg?.body || '',
        attachments: msg?.attachments || [],
        minimized: false,
        maximized: false,
      });
      return;
    }

    setUserOpenedThread(true);
    setActiveThreadId(thread.id);
    if (!thread.isRead) {
      setState((prev) => ({
        ...prev,
        threads: prev.threads.map((t) => (t.id === thread.id ? { ...t, isRead: true } : t)),
      }));
    }
  };

  const handleToggleStar = (id: string) => {
    setState((prev) => ({
      ...prev,
      threads: prev.threads.map((t) =>
        t.id === id ? { ...t, isStarred: !t.isStarred } : t
      ),
    }));
  };

  const handleArchiveIds = useCallback(
    (ids: string[]) => {
      if (ids.length === 0) return;
      mutateThreadsWithUndo(
        (threads) =>
          threads.map((t) =>
            ids.includes(t.id)
              ? { ...t, folder: t.folder === 'sent' ? 'sent' : 'archive', snoozedUntil: undefined }
              : t
          ),
        ids.length === 1 ? 'Konverzace archivována' : `Archivováno zpráv: ${ids.length}`
      );
      setSelectedIds((prev) => prev.filter((id) => !ids.includes(id)));
      if (activeThreadId && ids.includes(activeThreadId) && effectiveReadingPane === 'none') {
        setActiveThreadId(null);
      }
    },
    [mutateThreadsWithUndo, activeThreadId, effectiveReadingPane]
  );

  const handleDeleteIds = useCallback(
    (ids: string[]) => {
      if (ids.length === 0) return;
      const deletingFromTrash = activeFolder === 'trash';
      mutateThreadsWithUndo(
        (threads) =>
          deletingFromTrash
            ? threads.filter((t) => !ids.includes(t.id))
            : threads.map((t) => (ids.includes(t.id) ? { ...t, folder: 'trash' } : t)),
        deletingFromTrash
          ? 'Trvale odstraněno'
          : ids.length === 1
          ? 'Přesunuto do koše'
          : `Přesunuto do koše: ${ids.length}`
      );
      setSelectedIds((prev) => prev.filter((id) => !ids.includes(id)));
      if (activeThreadId && ids.includes(activeThreadId)) {
        setActiveThreadId(null);
      }
    },
    [activeFolder, mutateThreadsWithUndo, activeThreadId]
  );

  const handleSpamIds = useCallback(
    (ids: string[]) => {
      if (ids.length === 0) return;
      mutateThreadsWithUndo(
        (threads) =>
          threads.map((t) => (ids.includes(t.id) ? { ...t, folder: 'spam' } : t)),
        'Označeno jako spam'
      );
      setSelectedIds((prev) => prev.filter((id) => !ids.includes(id)));
      if (activeThreadId && ids.includes(activeThreadId)) {
        setActiveThreadId(null);
      }
    },
    [mutateThreadsWithUndo, activeThreadId]
  );

  const handleSnoozeIds = useCallback(
    (ids: string[]) => {
      if (ids.length === 0) return;
      const tomorrow = new Date();
      tomorrow.setDate(tomorrow.getDate() + 1);
      const ymd = toYmd(tomorrow);
      mutateThreadsWithUndo(
        (threads) =>
          threads.map((t) =>
            ids.includes(t.id) ? { ...t, folder: 'snoozed', snoozedUntil: ymd } : t
          ),
        'Odloženo na zítra'
      );
      setSelectedIds((prev) => prev.filter((id) => !ids.includes(id)));
    },
    [mutateThreadsWithUndo]
  );

  const handleMarkReadIds = (ids: string[], isRead: boolean) => {
    setState((prev) => ({
      ...prev,
      threads: prev.threads.map((t) => (ids.includes(t.id) ? { ...t, isRead } : t)),
    }));
  };

  const handleToggleLabelIds = (ids: string[], labelId: string) => {
    setState((prev) => ({
      ...prev,
      threads: prev.threads.map((t) => {
        if (!ids.includes(t.id)) return t;
        const exists = t.labels.includes(labelId);
        return {
          ...t,
          labels: exists ? t.labels.filter((x) => x !== labelId) : [...t.labels, labelId],
        };
      }),
    }));
  };

  const handleSendCompose = (draft: ComposeDraft) => {
    const nowIso = new Date().toISOString();
    const toList = draft.to
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const ccList = draft.cc
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const newThread: EmailThread = {
      id: draft.id || `thr-${Date.now()}`,
      workspaceId: activeWorkspace.id,
      subject: draft.subject.trim() || '(bez předmětu)',
      folder: 'sent',
      category: 'primary',
      labels: [],
      isRead: true,
      isStarred: false,
      isImportant: false,
      updatedAt: nowIso,
      messages: [
        {
          id: `msg-${Date.now()}`,
          senderName: activeWorkspace.name,
          senderEmail: activeWorkspace.email,
          senderColor: activeWorkspace.avatarColor,
          to: toList,
          cc: ccList.length ? ccList : undefined,
          body: draft.body,
          timestamp: nowIso,
          attachments: draft.attachments.length ? draft.attachments : undefined,
        },
      ],
    };

    const prevThreads = state.threads;
    setState((prev) => ({
      ...prev,
      threads: [
        newThread,
        ...prev.threads.filter((t) => t.id !== draft.id),
      ],
    }));
    setComposeDraft(null);
    showToast('Zpráva byla odeslána', () => {
      setState((prev) => ({ ...prev, threads: prevThreads }));
      setComposeDraft(draft);
    });
  };

  const handleSaveDraftAndClose = (draft: ComposeDraft) => {
    const hasContent = Boolean(draft.to.trim() || draft.subject.trim() || draft.body.trim());
    if (!hasContent) {
      setComposeDraft(null);
      return;
    }
    const nowIso = new Date().toISOString();
    const draftId = draft.id || `draft-${Date.now()}`;
    const draftThread: EmailThread = {
      id: draftId,
      workspaceId: activeWorkspace.id,
      subject: draft.subject.trim() || '(bez předmětu)',
      folder: 'drafts',
      category: 'primary',
      labels: [],
      isRead: true,
      isStarred: false,
      isImportant: false,
      updatedAt: nowIso,
      messages: [
        {
          id: `msg-${Date.now()}`,
          senderName: activeWorkspace.name,
          senderEmail: activeWorkspace.email,
          senderColor: activeWorkspace.avatarColor,
          to: draft.to
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
          body: draft.body,
          timestamp: nowIso,
          attachments: draft.attachments.length ? draft.attachments : undefined,
        },
      ],
    };

    setState((prev) => ({
      ...prev,
      threads: [draftThread, ...prev.threads.filter((t) => t.id !== draftId)],
    }));
    setComposeDraft(null);
    showToast('Koncept uložen do složky Koncepty');
  };

  const handleDiscardDraft = (draftId?: string) => {
    if (draftId) {
      setState((prev) => ({
        ...prev,
        threads: prev.threads.filter((t) => t.id !== draftId),
      }));
    }
    setComposeDraft(null);
    showToast('Koncept zahozen');
  };

  const handleSendReply = (threadId: string, to: string[], cc: string[], body: string) => {
    const nowIso = new Date().toISOString();
    setState((prev) => ({
      ...prev,
      threads: prev.threads.map((t) => {
        if (t.id !== threadId) return t;
        return {
          ...t,
          updatedAt: nowIso,
          messages: [
            ...t.messages,
            {
              id: `msg-${Date.now()}`,
              senderName: activeWorkspace.name,
              senderEmail: activeWorkspace.email,
              senderColor: activeWorkspace.avatarColor,
              to,
              cc: cc.length ? cc : undefined,
              body,
              timestamp: nowIso,
            },
          ],
        };
      }),
    }));
    showToast('Odpověď odeslána');
  };

  const handleCreateTaskFromThread = (thread: EmailThread) => {
    const newTask: TaskItem = {
      id: `tsk-${Date.now()}`,
      workspaceId: activeWorkspace.id,
      title: thread.subject,
      dueDate: toYmd(new Date()),
      completed: false,
      priority: 'normal',
      linkedThreadId: thread.id,
      createdAt: new Date().toISOString(),
    };
    setState((prev) => ({ ...prev, tasks: [newTask, ...prev.tasks] }));
    if (!isCompactViewport) setCompanionApp('tasks');
    showToast('E-mail přidán do Úkolů');
  };

  const handleCreateEventFromThread = (thread: EmailThread) => {
    const newEvent: CalendarEvent = {
      id: `ev-${Date.now()}`,
      workspaceId: activeWorkspace.id,
      title: thread.subject,
      date: toYmd(new Date()),
      startTime: '11:00',
      endTime: '11:30',
      location: 'Open Workspace',
      color: '#1a73e8',
      linkedThreadId: thread.id,
    };
    setState((prev) => ({ ...prev, events: [newEvent, ...prev.events] }));
    if (!isCompactViewport) setCompanionApp('calendar');
    showToast('Událost vytvořena v Kalendáři');
  };

  const handleOpenLinkedThread = (threadId: string) => {
    const target = wsThreads.find((t) => t.id === threadId);
    if (!target) return;
    setActiveApp('mail');
    setActiveLabelId(null);
    setActiveFolder(target.folder === 'inbox' ? 'inbox' : 'all');
    if (target.folder === 'inbox') setActiveCategory(target.category);
    setActiveThreadId(target.id);
  };

  // Global keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (welcomeOpen) return;
      const target = e.target as HTMLElement | null;
      const isTyping =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      if (e.key === 'Escape') {
        setSettingsOpen(false);
        setAccountModalOpen(false);
        setSelectedIds([]);
        if (effectiveReadingPane === 'none') setActiveThreadId(null);
        return;
      }

      if (isTyping || e.ctrlKey || e.metaKey || e.altKey) return;

      if (e.key === 'c') {
        e.preventDefault();
        openCompose();
      } else if (e.key === '/') {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if (e.key === '?') {
        e.preventDefault();
        setSettingsTab('shortcuts');
        setSettingsOpen(true);
      } else if (activeApp === 'mail' && visibleThreads.length > 0) {
        const curIdx = visibleThreads.findIndex((t) => t.id === activeThreadId);
        if (e.key === 'j') {
          e.preventDefault();
          const next = visibleThreads[Math.min(visibleThreads.length - 1, curIdx + 1)];
          if (next) setActiveThreadId(next.id);
        } else if (e.key === 'k') {
          e.preventDefault();
          const prev = visibleThreads[Math.max(0, curIdx - 1)];
          if (prev) setActiveThreadId(prev.id);
        } else if (e.key === 'e') {
          e.preventDefault();
          const ids = selectedIds.length ? selectedIds : activeThreadId ? [activeThreadId] : [];
          handleArchiveIds(ids);
        } else if (e.key === '#') {
          e.preventDefault();
          const ids = selectedIds.length ? selectedIds : activeThreadId ? [activeThreadId] : [];
          handleDeleteIds(ids);
        } else if (e.key === 's' && activeThreadId) {
          e.preventDefault();
          handleToggleStar(activeThreadId);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    welcomeOpen,
    activeApp,
    visibleThreads,
    activeThreadId,
    selectedIds,
    effectiveReadingPane,
    openCompose,
    handleArchiveIds,
    handleDeleteIds,
  ]);

  const allVisibleSelected =
    visibleThreads.length > 0 && visibleThreads.every((t) => selectedIds.includes(t.id));

  const showListPane =
    activeApp === 'mail' && (effectiveReadingPane !== 'none' || !activeThreadId);
  const showReaderPane =
    activeApp === 'mail' && (effectiveReadingPane !== 'none' || Boolean(activeThreadId));

  if (welcomeOpen) {
    return (
      <WelcomeScreen
        workspaces={state.workspaces}
        initialWorkspaceId={activeWorkspace.id}
        onContinue={(workspaceId) => {
          setState((prev) => ({ ...prev, activeWorkspaceId: workspaceId }));
          setWelcomeOpen(false);
        }}
        onCreateAccount={() => {
          setWelcomeOpen(false);
          setAccountModalOpen(true);
        }}
      />
    );
  }

  return (
    <div className={`app-shell density-${state.settings.density}`}>
      <TopBar
        activeWorkspace={activeWorkspace}
        workspaces={state.workspaces}
        search={search}
        darkMode={state.settings.darkMode}
        searchInputRef={searchInputRef}
        onToggleSidebar={() => {
          if (window.innerWidth <= 720) {
            setMobileMenuOpen((v) => !v);
          } else {
            setSidebarCollapsed((v) => !v);
          }
        }}
        onSearchChange={(next) => {
          setSearch(next);
          if (activeApp !== 'mail') setActiveApp('mail');
        }}
        onToggleDarkMode={() =>
          setState((prev) => ({
            ...prev,
            settings: { ...prev.settings, darkMode: !prev.settings.darkMode },
          }))
        }
        onOpenSettings={() => {
          setSettingsTab('general');
          setSettingsOpen(true);
        }}
        onOpenAccountModal={() => setAccountModalOpen(true)}
        onSwitchWorkspace={(id) => {
          setState((prev) => ({ ...prev, activeWorkspaceId: id }));
          setActiveThreadId(null);
          setSelectedIds([]);
          showToast('Pracovní prostor přepnut');
        }}
        onResetHome={() => {
          setActiveApp('mail');
          setActiveFolder('inbox');
          setActiveLabelId(null);
          setActiveCategory('primary');
          setSearch(EMPTY_SEARCH);
          if (effectiveReadingPane === 'none') setActiveThreadId(null);
        }}
        onOpenShortcuts={() => {
          setSettingsTab('shortcuts');
          setSettingsOpen(true);
        }}
      />

      <div className="app-body">
        <Sidebar
          collapsed={sidebarCollapsed}
          mobileOpen={mobileMenuOpen}
          activeApp={activeApp}
          activeFolder={activeFolder}
          activeLabelId={activeLabelId}
          labels={state.labels}
          counts={sidebarCounts}
          workspace={activeWorkspace}
          onSelectFolder={(folder) => {
            setActiveApp('mail');
            setActiveFolder(folder);
            setActiveLabelId(null);
            setSelectedIds([]);
            if (effectiveReadingPane === 'none') setActiveThreadId(null);
          }}
          onSelectLabel={(labelId) => {
            setActiveApp('mail');
            setActiveLabelId(labelId);
            setSelectedIds([]);
            if (effectiveReadingPane === 'none') setActiveThreadId(null);
          }}
          onSelectApp={(app) => {
            setActiveApp(app);
          }}
          onCompose={() => openCompose()}
          onCreateLabel={(name, color) => {
            setState((prev) => ({
              ...prev,
              labels: [...prev.labels, { id: `lbl-${Date.now()}`, name, color }],
            }));
            showToast(`Štítek „${name}“ vytvořen`);
          }}
          onCloseMobile={() => setMobileMenuOpen(false)}
        />

        <main className="main-surface">
          {activeApp === 'mail' ? (
            <>
              {(showListPane || effectiveReadingPane !== 'none') && (
                <MailToolbar
                  totalCount={visibleThreads.length}
                  selectedIds={selectedIds}
                  allVisibleSelected={allVisibleSelected}
                  activeFolder={activeFolder}
                  readingPane={state.settings.readingPane}
                  labels={state.labels}
                  onToggleSelectAll={() =>
                    setSelectedIds(
                      allVisibleSelected ? [] : visibleThreads.map((t) => t.id)
                    )
                  }
                  onQuickSelect={(mode) => {
                    if (mode === 'none') setSelectedIds([]);
                    else if (mode === 'all') setSelectedIds(visibleThreads.map((t) => t.id));
                    else if (mode === 'read')
                      setSelectedIds(visibleThreads.filter((t) => t.isRead).map((t) => t.id));
                    else if (mode === 'unread')
                      setSelectedIds(visibleThreads.filter((t) => !t.isRead).map((t) => t.id));
                    else if (mode === 'starred')
                      setSelectedIds(visibleThreads.filter((t) => t.isStarred).map((t) => t.id));
                  }}
                  onRefresh={() => showToast('Schránka je aktuální')}
                  onBulkArchive={() => handleArchiveIds(selectedIds)}
                  onBulkSpam={() => handleSpamIds(selectedIds)}
                  onBulkDelete={() => handleDeleteIds(selectedIds)}
                  onBulkMarkRead={(isRead) => handleMarkReadIds(selectedIds, isRead)}
                  onBulkSnooze={() => handleSnoozeIds(selectedIds)}
                  onBulkToggleLabel={(lid) => handleToggleLabelIds(selectedIds, lid)}
                  onChangeReadingPane={(mode) =>
                    setState((prev) => ({
                      ...prev,
                      settings: { ...prev.settings, readingPane: mode },
                    }))
                  }
                />
              )}

              <div
                className={`mail-workspace ${
                  effectiveReadingPane === 'right'
                    ? 'split-right'
                    : effectiveReadingPane === 'bottom'
                    ? 'split-bottom'
                    : ''
                }`}
              >
                {showListPane && (
                  <MailList
                    threads={visibleThreads}
                    activeFolder={activeFolder}
                    activeLabelId={activeLabelId}
                    activeCategory={activeCategory}
                    categoryUnread={categoryUnread}
                    selectedIds={selectedIds}
                    activeThreadId={activeThreadId}
                    labels={state.labels}
                    searchActive={searchActive}
                    onChangeCategory={(cat) => {
                      setActiveCategory(cat);
                      setSelectedIds([]);
                    }}
                    onToggleSelect={(id) =>
                      setSelectedIds((prev) =>
                        prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
                      )
                    }
                    onOpenThread={handleOpenThread}
                    onToggleStar={handleToggleStar}
                    onQuickArchive={(id) => handleArchiveIds([id])}
                    onQuickDelete={(id) => handleDeleteIds([id])}
                    onQuickToggleRead={(id) => {
                      const t = wsThreads.find((x) => x.id === id);
                      if (t) handleMarkReadIds([id], !t.isRead);
                    }}
                    onQuickSnooze={(id) => handleSnoozeIds([id])}
                  />
                )}

                {showReaderPane && (
                  <ThreadView
                    thread={activeThread}
                    workspace={activeWorkspace}
                    labels={state.labels}
                    showBackButton={effectiveReadingPane === 'none'}
                    signature={state.settings.signature}
                    onBack={() => {
                      setUserOpenedThread(false);
                      setActiveThreadId(null);
                    }}
                    onToggleStar={handleToggleStar}
                    onArchive={(id) => handleArchiveIds([id])}
                    onDelete={(id) => handleDeleteIds([id])}
                    onMarkSpam={(id) => handleSpamIds([id])}
                    onMarkUnread={(id) => {
                      handleMarkReadIds([id], false);
                      if (effectiveReadingPane === 'none') setActiveThreadId(null);
                      showToast('Označeno jako nepřečtené');
                    }}
                    onToggleLabel={(tid, lid) => handleToggleLabelIds([tid], lid)}
                    onSendReply={handleSendReply}
                    onOpenForward={(thread) => {
                      const last = thread.messages[thread.messages.length - 1];
                      openCompose({
                        subject: `Fwd: ${thread.subject}`,
                        body: `\n\n---------- Přeposlaná zpráva ----------\nOd: ${last?.senderName} <${last?.senderEmail}>\nPředmět: ${thread.subject}\n\n${last?.body || ''}`,
                      });
                    }}
                    onCreateTaskFromThread={handleCreateTaskFromThread}
                    onCreateEventFromThread={handleCreateEventFromThread}
                  />
                )}
              </div>
            </>
          ) : (
            <WorkspaceApps
              mode={activeApp}
              events={wsEvents}
              tasks={wsTasks}
              contacts={wsContacts}
              notes={wsNotes}
              onAddEvent={(ev) => {
                setState((prev) => ({
                  ...prev,
                  events: [{ ...ev, id: `ev-${Date.now()}`, workspaceId: activeWorkspace.id }, ...prev.events],
                }));
                showToast('Událost přidána');
              }}
              onDeleteEvent={(id) =>
                setState((prev) => ({
                  ...prev,
                  events: prev.events.filter((e) => e.id !== id),
                }))
              }
              onAddTask={(task) => {
                setState((prev) => ({
                  ...prev,
                  tasks: [
                    {
                      ...task,
                      id: `tsk-${Date.now()}`,
                      workspaceId: activeWorkspace.id,
                      createdAt: new Date().toISOString(),
                    },
                    ...prev.tasks,
                  ],
                }));
              }}
              onToggleTask={(id) =>
                setState((prev) => ({
                  ...prev,
                  tasks: prev.tasks.map((t) =>
                    t.id === id ? { ...t, completed: !t.completed } : t
                  ),
                }))
              }
              onDeleteTask={(id) =>
                setState((prev) => ({
                  ...prev,
                  tasks: prev.tasks.filter((t) => t.id !== id),
                }))
              }
              onAddContact={(c) => {
                setState((prev) => ({
                  ...prev,
                  contacts: [
                    { ...c, id: `cnt-${Date.now()}`, workspaceId: activeWorkspace.id },
                    ...prev.contacts,
                  ],
                }));
                showToast('Kontakt uložen');
              }}
              onDeleteContact={(id) =>
                setState((prev) => ({
                  ...prev,
                  contacts: prev.contacts.filter((c) => c.id !== id),
                }))
              }
              onToggleContactStar={(id) =>
                setState((prev) => ({
                  ...prev,
                  contacts: prev.contacts.map((c) =>
                    c.id === id ? { ...c, starred: !c.starred } : c
                  ),
                }))
              }
              onComposeTo={(email) => openCompose({ to: email })}
              onAddNote={(n) => {
                setState((prev) => ({
                  ...prev,
                  notes: [
                    {
                      ...n,
                      id: `note-${Date.now()}`,
                      workspaceId: activeWorkspace.id,
                      updatedAt: new Date().toISOString(),
                    },
                    ...prev.notes,
                  ],
                }));
              }}
              onTogglePinNote={(id) =>
                setState((prev) => ({
                  ...prev,
                  notes: prev.notes.map((n) =>
                    n.id === id ? { ...n, pinned: !n.pinned } : n
                  ),
                }))
              }
              onDeleteNote={(id) =>
                setState((prev) => ({
                  ...prev,
                  notes: prev.notes.filter((n) => n.id !== id),
                }))
              }
              onOpenLinkedThread={handleOpenLinkedThread}
            />
          )}
        </main>

        {/* Desktop Side-by-side Companion Panel */}
        {activeApp === 'mail' && companionApp && (
          <aside className="companion-panel" aria-label="Postranní panel pracovního prostoru">
            <WorkspaceApps
              mode={companionApp}
              compact
              events={wsEvents}
              tasks={wsTasks}
              contacts={wsContacts}
              notes={wsNotes}
              onClosePanel={() => setCompanionApp(null)}
              onExpandFull={() => setActiveApp(companionApp)}
              onAddEvent={(ev) => {
                setState((prev) => ({
                  ...prev,
                  events: [{ ...ev, id: `ev-${Date.now()}`, workspaceId: activeWorkspace.id }, ...prev.events],
                }));
                showToast('Událost přidána');
              }}
              onDeleteEvent={(id) =>
                setState((prev) => ({
                  ...prev,
                  events: prev.events.filter((e) => e.id !== id),
                }))
              }
              onAddTask={(task) => {
                setState((prev) => ({
                  ...prev,
                  tasks: [
                    {
                      ...task,
                      id: `tsk-${Date.now()}`,
                      workspaceId: activeWorkspace.id,
                      createdAt: new Date().toISOString(),
                    },
                    ...prev.tasks,
                  ],
                }));
              }}
              onToggleTask={(id) =>
                setState((prev) => ({
                  ...prev,
                  tasks: prev.tasks.map((t) =>
                    t.id === id ? { ...t, completed: !t.completed } : t
                  ),
                }))
              }
              onDeleteTask={(id) =>
                setState((prev) => ({
                  ...prev,
                  tasks: prev.tasks.filter((t) => t.id !== id),
                }))
              }
              onAddContact={(c) => {
                setState((prev) => ({
                  ...prev,
                  contacts: [
                    { ...c, id: `cnt-${Date.now()}`, workspaceId: activeWorkspace.id },
                    ...prev.contacts,
                  ],
                }));
                showToast('Kontakt uložen');
              }}
              onDeleteContact={(id) =>
                setState((prev) => ({
                  ...prev,
                  contacts: prev.contacts.filter((c) => c.id !== id),
                }))
              }
              onToggleContactStar={(id) =>
                setState((prev) => ({
                  ...prev,
                  contacts: prev.contacts.map((c) =>
                    c.id === id ? { ...c, starred: !c.starred } : c
                  ),
                }))
              }
              onComposeTo={(email) => openCompose({ to: email })}
              onAddNote={(n) => {
                setState((prev) => ({
                  ...prev,
                  notes: [
                    {
                      ...n,
                      id: `note-${Date.now()}`,
                      workspaceId: activeWorkspace.id,
                      updatedAt: new Date().toISOString(),
                    },
                    ...prev.notes,
                  ],
                }));
              }}
              onTogglePinNote={(id) =>
                setState((prev) => ({
                  ...prev,
                  notes: prev.notes.map((n) =>
                    n.id === id ? { ...n, pinned: !n.pinned } : n
                  ),
                }))
              }
              onDeleteNote={(id) =>
                setState((prev) => ({
                  ...prev,
                  notes: prev.notes.filter((n) => n.id !== id),
                }))
              }
              onOpenLinkedThread={handleOpenLinkedThread}
            />
          </aside>
        )}

        {/* Right Companion Rail (Desktop) */}
        <nav className="companion-rail" aria-label="Aplikace Open Workspace">
          <button
            type="button"
            className={`rail-btn ${activeApp === 'mail' ? 'active' : ''}`}
            title="Pošta"
            aria-label="Pošta"
            onClick={() => setActiveApp('mail')}
          >
            <Mail size={20} />
          </button>
          <div style={{ width: 24, height: 1, background: 'var(--color-border)' }} />
          {(
            [
              ['calendar', 'Kalendář', <Calendar size={20} key="cal" />],
              ['tasks', 'Úkoly', <CheckSquare size={20} key="tsk" />],
              ['contacts', 'Kontakty', <Users size={20} key="cnt" />],
              ['notes', 'Poznámky', <StickyNote size={20} key="not" />],
            ] as Array<[Exclude<WorkspaceApp, 'mail'>, string, React.ReactNode]>
          ).map(([id, label, icon]) => {
            const isActive =
              activeApp === id || (activeApp === 'mail' && companionApp === id);
            return (
              <button
                key={id}
                type="button"
                className={`rail-btn ${isActive ? 'active' : ''}`}
                title={label}
                aria-label={label}
                onClick={() => {
                  if (activeApp === 'mail') {
                    setCompanionApp((cur) => (cur === id ? null : id));
                  } else {
                    setActiveApp(id);
                  }
                }}
              >
                {icon}
              </button>
            );
          })}
        </nav>
      </div>

      <footer className="workspace-footer">
        <div className="footer-item">Čeština</div>
        <div className="footer-item footer-status">OpenMail</div>
        <ul className="workspace-footer-links">
          <li>
            <button
              type="button"
              onClick={() => {
                setSettingsTab('shortcuts');
                setSettingsOpen(true);
              }}
            >
              Nápověda
            </button>
          </li>
          <li>
            <button
              type="button"
              onClick={() => setAccountModalOpen(true)}
            >
              Ochrana soukromí
            </button>
          </li>
          <li>
            <button
              type="button"
              onClick={() => {
                setSettingsTab('general');
                setSettingsOpen(true);
              }}
            >
              Podmínky
            </button>
          </li>
        </ul>
      </footer>

      {/* Mobile Floating Compose Button */}
      {activeApp === 'mail' && !composeDraft && (
        <button
          type="button"
          className="mobile-fab"
          aria-label="Napsat novou zprávu"
          onClick={() => openCompose()}
        >
          <PenLine size={18} />
          <span>Nová zpráva</span>
        </button>
      )}

      {/* Mobile Bottom Workspace Bar */}
      <nav className="mobile-bottom-nav" aria-label="Mobilní navigace pracovního prostoru">
        {(
          [
            ['mail', 'Pošta', <Mail size={18} key="m" />],
            ['calendar', 'Kalendář', <Calendar size={18} key="c" />],
            ['tasks', 'Úkoly', <CheckSquare size={18} key="t" />],
            ['contacts', 'Kontakty', <Users size={18} key="u" />],
            ['notes', 'Poznámky', <StickyNote size={18} key="n" />],
          ] as Array<[WorkspaceApp, string, React.ReactNode]>
        ).map(([id, label, icon]) => (
          <button
            key={id}
            type="button"
            className={`mobile-nav-btn ${activeApp === id ? 'active' : ''}`}
            onClick={() => setActiveApp(id)}
          >
            {icon}
            <span>{label}</span>
          </button>
        ))}
      </nav>

      {/* Floating Compose Window */}
      <ComposeModal
        draft={composeDraft}
        contacts={wsContacts}
        onChange={setComposeDraft}
        onSend={handleSendCompose}
        onSaveDraftAndClose={handleSaveDraftAndClose}
        onDiscard={handleDiscardDraft}
      />

      {/* Account & Workspace Switcher Modal */}
      <AccountModal
        open={accountModalOpen}
        workspaces={state.workspaces}
        activeWorkspaceId={activeWorkspace.id}
        onClose={() => setAccountModalOpen(false)}
        onSwitchWorkspace={(id) => {
          setState((prev) => ({ ...prev, activeWorkspaceId: id }));
          setActiveThreadId(null);
          setSelectedIds([]);
          showToast('Pracovní prostor přepnut');
        }}
        onAddWorkspace={(ws: Omit<WorkspaceProfile, 'id'>) => {
          const newId = `ws-${Date.now()}`;
          const welcomeThread: EmailThread = {
            id: `thr-welcome-${Date.now()}`,
            workspaceId: newId,
            subject: `Vítejte v prostoru ${ws.org}`,
            folder: 'inbox',
            category: 'primary',
            labels: [],
            isRead: false,
            isStarred: false,
            isImportant: false,
            updatedAt: new Date().toISOString(),
            messages: [
              {
                id: `msg-welcome-${Date.now()}`,
                senderName: 'OpenMail Workspace',
                senderEmail: 'system@openmail.local',
                senderColor: ws.avatarColor,
                to: [ws.email],
                body: `Váš nový otevřený pracovní prostor (${ws.org}) je připraven.\n\nProtokol: ${ws.protocol.toUpperCase()}${ws.serverUrl ? `\nServer: ${ws.serverUrl}` : ''}\n\nMůžete začít psát zprávy, plánovat události v kalendáři a spravovat úkoly.`,
                timestamp: new Date().toISOString(),
              },
            ],
          };
          setState((prev) => ({
            ...prev,
            activeWorkspaceId: newId,
            workspaces: [...prev.workspaces, { ...ws, id: newId }],
            threads: [welcomeThread, ...prev.threads],
          }));
          setActiveThreadId(null);
          showToast(`Vytvořen pracovní prostor „${ws.org}“`);
        }}
      />

      {/* Settings & Keyboard Shortcuts Modal */}
      <SettingsModal
        open={settingsOpen}
        initialTab={settingsTab}
        settings={state.settings}
        fullState={state}
        onClose={() => setSettingsOpen(false)}
        onUpdateSettings={(next) =>
          setState((prev) => ({ ...prev, settings: next }))
        }
        onImportState={(imported) => {
          setState(imported);
          setActiveThreadId(null);
          showToast('Záloha pracovního prostoru byla načtena');
        }}
        onResetDemo={() => {
          clearWorkspaceState();
          setState(createSeedState());
          setActiveThreadId(null);
          setSettingsOpen(false);
          showToast('Ukázková data byla obnovena');
        }}
      />

      {/* Snackbar Toast */}
      <Toast toast={toast} onDismiss={() => setToast(null)} />
    </div>
  );
}

export default App;
