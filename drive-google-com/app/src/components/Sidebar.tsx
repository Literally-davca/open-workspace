import React, { useEffect, useRef, useState } from 'react';
import {
  Plus,
  Home,
  HardDrive,
  Users,
  Clock,
  Star,
  Trash2,
  Cloud,
  FolderPlus,
  Upload,
  FileText,
  FileSpreadsheet,
  Presentation,
  StickyNote,
  ChevronDown,
  Layers,
  Check,
  X,
} from 'lucide-react';
import { NavSection, Workspace } from '../types/drive';
import { formatBytes } from '../utils/format';

interface SidebarProps {
  open: boolean;
  onClose: () => void;
  workspaces: Workspace[];
  activeWorkspaceId: string;
  onSelectWorkspace: (workspaceId: string) => void;
  onCreateWorkspace: () => void;
  activeSection: NavSection;
  onSelectSection: (section: NavSection) => void;
  onCreateFolder: () => void;
  onCreateDoc: () => void;
  onCreateSheet: () => void;
  onCreateSlide: () => void;
  onCreateNote: () => void;
  onTriggerUpload: () => void;
  newMenuOpen: boolean;
  setNewMenuOpen: (open: boolean) => void;
  usedBytes: number;
  quotaBytes: number;
  trashCount: number;
  starredCount: number;
}

export const Sidebar: React.FC<SidebarProps> = ({
  open,
  onClose,
  workspaces,
  activeWorkspaceId,
  onSelectWorkspace,
  onCreateWorkspace,
  activeSection,
  onSelectSection,
  onCreateFolder,
  onCreateDoc,
  onCreateSheet,
  onCreateSlide,
  onCreateNote,
  onTriggerUpload,
  newMenuOpen,
  setNewMenuOpen,
  usedBytes,
  quotaBytes,
  trashCount,
  starredCount,
}) => {
  const [wsDropdownOpen, setWsDropdownOpen] = useState(false);
  const newMenuRef = useRef<HTMLDivElement>(null);
  const wsMenuRef = useRef<HTMLDivElement>(null);

  const currentWs = workspaces.find((w) => w.id === activeWorkspaceId) ?? workspaces[0];
  const usagePct = Math.min(100, Math.max(2, (usedBytes / quotaBytes) * 100));

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (newMenuRef.current && !newMenuRef.current.contains(e.target as Node)) {
        setNewMenuOpen(false);
      }
      if (wsMenuRef.current && !wsMenuRef.current.contains(e.target as Node)) {
        setWsDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [setNewMenuOpen]);

  const handleNav = (section: NavSection) => {
    onSelectSection(section);
    onClose();
  };

  const runNewAction = (fn: () => void) => {
    setNewMenuOpen(false);
    onClose();
    fn();
  };

  return (
    <>
      <div
        className={`od-sidebar-backdrop ${open ? 'is-open' : ''}`}
        onClick={onClose}
        aria-hidden="true"
      />
      <aside className={`od-sidebar ${open ? 'is-open' : ''}`} aria-label="Hlavní navigace">
        {/* Mobile drawer header */}
        {open && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              marginBottom: 10,
              padding: '0 4px',
            }}
          >
            <span style={{ fontWeight: 700, fontSize: 16 }}>OpenDrive</span>
            <button
              type="button"
              className="od-icon-btn od-icon-btn-sm"
              onClick={onClose}
              aria-label="Zavřít navigaci"
            >
              <X size={18} />
            </button>
          </div>
        )}

        {/* Workspace Switcher */}
        <div className="od-ws-switcher" ref={wsMenuRef}>
          <button
            type="button"
            className="od-ws-trigger"
            onClick={() => setWsDropdownOpen((v) => !v)}
            aria-expanded={wsDropdownOpen}
            aria-label="Přepnout pracovní prostor"
          >
            <span className="od-ws-badge" style={{ background: currentWs.accent }}>
              {currentWs.badge}
            </span>
            <span className="od-ws-meta">
              <span className="od-ws-name">{currentWs.name}</span>
              <span className="od-ws-sub">
                {currentWs.isTeam ? `Tým · ${currentWs.memberCount} členů` : 'Soukromý disk'}
              </span>
            </span>
            <ChevronDown size={16} color="var(--od-ink-secondary)" />
          </button>

          {wsDropdownOpen && (
            <div className="od-ws-dropdown" role="menu">
              {workspaces.map((ws) => (
                <button
                  key={ws.id}
                  type="button"
                  role="menuitem"
                  className={`od-ws-option ${ws.id === activeWorkspaceId ? 'is-active' : ''}`}
                  onClick={() => {
                    onSelectWorkspace(ws.id);
                    setWsDropdownOpen(false);
                    onClose();
                  }}
                >
                  <span className="od-ws-badge" style={{ background: ws.accent }}>
                    {ws.badge}
                  </span>
                  <span className="od-ws-meta">
                    <span className="od-ws-name">{ws.name}</span>
                    <span className="od-ws-sub">
                      {ws.isTeam ? `${ws.memberCount} členů` : 'Osobní'}
                    </span>
                  </span>
                  {ws.id === activeWorkspaceId && <Check size={15} color="var(--od-accent)" />}
                </button>
              ))}
              <div className="od-ws-divider" />
              <button
                type="button"
                role="menuitem"
                className="od-menu-item"
                onClick={() => {
                  setWsDropdownOpen(false);
                  onClose();
                  onCreateWorkspace();
                }}
              >
                <Plus size={16} color="var(--od-accent)" />
                <span>Nový pracovní prostor…</span>
              </button>
            </div>
          )}
        </div>

        {/* + Nový Split Creation Button */}
        <div className="od-new-wrap" ref={newMenuRef}>
          <button
            type="button"
            className="od-new-btn"
            onClick={() => setNewMenuOpen(!newMenuOpen)}
            aria-expanded={newMenuOpen}
            aria-haspopup="menu"
          >
            <Plus size={22} strokeWidth={2.2} color="var(--od-accent)" />
            <span>Nový</span>
          </button>

          {newMenuOpen && (
            <div className="od-new-menu" role="menu">
              <button
                type="button"
                role="menuitem"
                className="od-menu-item"
                onClick={() => runNewAction(onCreateFolder)}
              >
                <FolderPlus size={18} color="var(--od-ink-secondary)" />
                <span>Nová složka</span>
                <span className="od-menu-item-hint">F</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="od-menu-item"
                onClick={() => runNewAction(onTriggerUpload)}
              >
                <Upload size={18} color="var(--od-ink-secondary)" />
                <span>Nahrát soubory</span>
                <span className="od-menu-item-hint">U</span>
              </button>
              <div className="od-menu-sep" />
              <button
                type="button"
                role="menuitem"
                className="od-menu-item"
                onClick={() => runNewAction(onCreateDoc)}
              >
                <FileText size={18} color="var(--od-doc)" />
                <span>Otevřený dokument</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="od-menu-item"
                onClick={() => runNewAction(onCreateSheet)}
              >
                <FileSpreadsheet size={18} color="var(--od-sheet)" />
                <span>Otevřená tabulka</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="od-menu-item"
                onClick={() => runNewAction(onCreateSlide)}
              >
                <Presentation size={18} color="var(--od-slide)" />
                <span>Otevřená prezentace</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="od-menu-item"
                onClick={() => runNewAction(onCreateNote)}
              >
                <StickyNote size={18} color="var(--od-note)" />
                <span>Rychlá poznámka (.md)</span>
              </button>
            </div>
          )}
        </div>

        {/* Navigation Links */}
        <nav aria-label="Sekce disku">
          <ul className="od-nav">
            <li>
              <button
                type="button"
                className={`od-nav-item ${activeSection === 'home' ? 'is-active' : ''}`}
                onClick={() => handleNav('home')}
              >
                <Home size={18} />
                <span>Domovská stránka</span>
              </button>
            </li>
            <li>
              <button
                type="button"
                className={`od-nav-item ${activeSection === 'my-drive' ? 'is-active' : ''}`}
                onClick={() => handleNav('my-drive')}
              >
                <HardDrive size={18} />
                <span>Můj disk</span>
              </button>
            </li>
            <li>
              <button
                type="button"
                className={`od-nav-item ${activeSection === 'workspaces' ? 'is-active' : ''}`}
                onClick={() => handleNav('workspaces')}
              >
                <Layers size={18} />
                <span>Pracovní prostory</span>
                <span className="od-nav-badge">{workspaces.length}</span>
              </button>
            </li>

            <li className="od-nav-sep" role="separator" />

            <li>
              <button
                type="button"
                className={`od-nav-item ${activeSection === 'shared' ? 'is-active' : ''}`}
                onClick={() => handleNav('shared')}
              >
                <Users size={18} />
                <span>Sdíleno se mnou</span>
              </button>
            </li>
            <li>
              <button
                type="button"
                className={`od-nav-item ${activeSection === 'recent' ? 'is-active' : ''}`}
                onClick={() => handleNav('recent')}
              >
                <Clock size={18} />
                <span>Nedávné</span>
              </button>
            </li>
            <li>
              <button
                type="button"
                className={`od-nav-item ${activeSection === 'starred' ? 'is-active' : ''}`}
                onClick={() => handleNav('starred')}
              >
                <Star size={18} />
                <span>S hvězdičkou</span>
                {starredCount > 0 && <span className="od-nav-badge">{starredCount}</span>}
              </button>
            </li>

            <li className="od-nav-sep" role="separator" />

            <li>
              <button
                type="button"
                className={`od-nav-item ${activeSection === 'trash' ? 'is-active' : ''}`}
                onClick={() => handleNav('trash')}
              >
                <Trash2 size={18} />
                <span>Koš</span>
                {trashCount > 0 && <span className="od-nav-badge">{trashCount}</span>}
              </button>
            </li>
            <li>
              <button
                type="button"
                className={`od-nav-item ${activeSection === 'storage' ? 'is-active' : ''}`}
                onClick={() => handleNav('storage')}
              >
                <Cloud size={18} />
                <span>Úložiště</span>
              </button>
            </li>
          </ul>
        </nav>

        {/* Storage Quota Card */}
        <div className="od-storage-card">
          <div className="od-storage-head">
            <span>Místní úložiště</span>
            <span>{Math.round(usagePct)} %</span>
          </div>
          <div className="od-storage-bar" role="progressbar" aria-valuenow={Math.round(usagePct)} aria-valuemin={0} aria-valuemax={100}>
            <div className="od-storage-fill" style={{ width: `${usagePct}%` }} />
          </div>
          <div className="od-storage-caption">
            Využito {formatBytes(usedBytes)} z {formatBytes(quotaBytes)}
          </div>
          <button
            type="button"
            className="od-storage-link"
            onClick={() => handleNav('storage')}
          >
            Spravovat a zálohovat
          </button>
        </div>
      </aside>
    </>
  );
};
