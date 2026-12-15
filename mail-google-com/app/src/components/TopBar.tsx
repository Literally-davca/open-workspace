import React, { useEffect, useRef, useState } from 'react';
import {
  Menu,
  Moon,
  Search,
  Settings,
  SlidersHorizontal,
  Sun,
  X,
  Paperclip,
  Star,
  MailOpen,
  Keyboard,
} from 'lucide-react';
import { SearchFilter, WorkspaceProfile } from '../types';
import { getInitials } from '../utils/storage';

interface TopBarProps {
  activeWorkspace: WorkspaceProfile;
  workspaces: WorkspaceProfile[];
  search: SearchFilter;
  darkMode: boolean;
  searchInputRef: React.RefObject<HTMLInputElement | null>;
  onToggleSidebar: () => void;
  onSearchChange: (next: SearchFilter) => void;
  onToggleDarkMode: () => void;
  onOpenSettings: () => void;
  onOpenAccountModal: () => void;
  onSwitchWorkspace: (id: string) => void;
  onResetHome: () => void;
  onOpenShortcuts: () => void;
}

const BRAND_ICON_DATA_URI =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='8' fill='%231a73e8'/%3E%3Cpath d='M7 11l9 6 9-6M7 11v10a2 2 0 002 2h14a2 2 0 002-2V11a2 2 0 00-2-2H9a2 2 0 00-2 2z' fill='none' stroke='%23ffffff' stroke-width='2.2' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E";

export const TopBar: React.FC<TopBarProps> = ({
  activeWorkspace,
  workspaces,
  search,
  darkMode,
  searchInputRef,
  onToggleSidebar,
  onSearchChange,
  onToggleDarkMode,
  onOpenSettings,
  onOpenAccountModal,
  onSwitchWorkspace,
  onResetHome,
  onOpenShortcuts,
}) => {
  const [filterOpen, setFilterOpen] = useState(false);
  const [wsMenuOpen, setWsMenuOpen] = useState(false);
  const filterRef = useRef<HTMLDivElement>(null);
  const wsRef = useRef<HTMLDivElement>(null);

  const hasAdvancedFilters =
    Boolean(search.from.trim()) ||
    search.hasAttachment ||
    search.onlyUnread ||
    search.onlyStarred;

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (filterRef.current && !filterRef.current.contains(e.target as Node)) {
        setFilterOpen(false);
      }
      if (wsRef.current && !wsRef.current.contains(e.target as Node)) {
        setWsMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  return (
    <header className="topbar">
      <div className="topbar-left">
        <button
          type="button"
          className="icon-btn"
          aria-label="Přepnout postranní menu"
          title="Hlavní nabídka"
          onClick={onToggleSidebar}
        >
          <Menu size={20} />
        </button>

        <button
          type="button"
          className="brand-btn"
          onClick={onResetHome}
          aria-label="OpenMail Workspace domů"
        >
          <img
            src={BRAND_ICON_DATA_URI}
            alt="OpenMail"
            width={32}
            height={32}
            className="brand-logo"
          />
          <span className="brand-title">
            <span className="brand-name">OpenMail</span>
            <span className="brand-sub">Open Workspace</span>
          </span>
        </button>
      </div>

      <div className="topbar-search-wrap" ref={filterRef}>
        <div className="search-box" role="search">
          <Search size={18} color="var(--color-text-secondary)" style={{ flexShrink: 0 }} />
          <input
            ref={searchInputRef}
            type="text"
            className="search-input"
            aria-label="Hledat v poště a pracovním prostoru"
            placeholder="Hledat v poště (klávesa /)…"
            value={search.query}
            onChange={(e) => onSearchChange({ ...search, query: e.target.value })}
          />
          {(search.query || hasAdvancedFilters) && (
            <button
              type="button"
              className="icon-btn sm"
              aria-label="Vymazat hledání"
              title="Vymazat hledání"
              onClick={() =>
                onSearchChange({
                  query: '',
                  from: '',
                  hasAttachment: false,
                  onlyUnread: false,
                  onlyStarred: false,
                })
              }
            >
              <X size={16} />
            </button>
          )}
          <button
            type="button"
            className={`icon-btn sm ${filterOpen || hasAdvancedFilters ? 'active' : ''}`}
            aria-label="Možnosti vyhledávání"
            title="Filtry vyhledávání"
            onClick={() => setFilterOpen((v) => !v)}
          >
            <SlidersHorizontal size={17} />
            {hasAdvancedFilters && <span className="search-filter-badge" />}
          </button>
        </div>

        {filterOpen && (
          <div className="search-popover" role="dialog" aria-label="Pokročilé filtry vyhledávání">
            <div className="search-filter-row">
              <label className="search-filter-label" htmlFor="filter-from">
                Odesílatel
              </label>
              <input
                id="filter-from"
                type="text"
                className="field-input"
                style={{ flex: 1 }}
                placeholder="Jméno nebo e-mail…"
                value={search.from}
                onChange={(e) => onSearchChange({ ...search, from: e.target.value })}
              />
            </div>

            <div className="search-filter-row">
              <span className="search-filter-label">Rychlé filtry</span>
              <button
                type="button"
                className={`chip ${search.hasAttachment ? 'active' : ''}`}
                onClick={() =>
                  onSearchChange({ ...search, hasAttachment: !search.hasAttachment })
                }
              >
                <Paperclip size={13} /> S přílohou
              </button>
              <button
                type="button"
                className={`chip ${search.onlyUnread ? 'active' : ''}`}
                onClick={() => onSearchChange({ ...search, onlyUnread: !search.onlyUnread })}
              >
                <MailOpen size={13} /> Nepřečtené
              </button>
              <button
                type="button"
                className={`chip ${search.onlyStarred ? 'active' : ''}`}
                onClick={() => onSearchChange({ ...search, onlyStarred: !search.onlyStarred })}
              >
                <Star size={13} /> S hvězdičkou
              </button>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() =>
                  onSearchChange({
                    query: '',
                    from: '',
                    hasAttachment: false,
                    onlyUnread: false,
                    onlyStarred: false,
                  })
                }
              >
                Vymazat filtry
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => setFilterOpen(false)}
              >
                Použít
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="topbar-right">
        <div ref={wsRef} style={{ position: 'relative' }}>
          <button
            type="button"
            className="workspace-pill"
            onClick={() => setWsMenuOpen((v) => !v)}
            title="Přepnout pracovní prostor"
          >
            <span
              className="workspace-pill-dot"
              style={{ background: activeWorkspace.avatarColor }}
            />
            <span className="workspace-pill-text">{activeWorkspace.org}</span>
          </button>

          {wsMenuOpen && (
            <div className="dropdown-menu right" style={{ minWidth: 250 }}>
              <div
                style={{
                  padding: '6px 14px',
                  fontSize: 11,
                  fontWeight: 600,
                  color: 'var(--color-text-secondary)',
                  textTransform: 'uppercase',
                }}
              >
                Pracovní prostory
              </div>
              {workspaces.map((ws) => (
                <button
                  key={ws.id}
                  type="button"
                  className="dropdown-item"
                  onClick={() => {
                    onSwitchWorkspace(ws.id);
                    setWsMenuOpen(false);
                  }}
                >
                  <span
                    className="workspace-pill-dot"
                    style={{ background: ws.avatarColor }}
                  />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div
                      style={{
                        fontWeight: ws.id === activeWorkspace.id ? 600 : 400,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {ws.org}
                    </div>
                    <div
                      style={{
                        fontSize: 11,
                        color: 'var(--color-text-secondary)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}
                    >
                      {ws.email}
                    </div>
                  </div>
                </button>
              ))}
              <div style={{ borderTop: '1px solid var(--color-border-subtle)', margin: '6px 0' }} />
              <button
                type="button"
                className="dropdown-item"
                onClick={() => {
                  setWsMenuOpen(false);
                  onOpenAccountModal();
                }}
              >
                + Připojit další účet / JMAP / IMAP
              </button>
            </div>
          )}
        </div>

        <button
          type="button"
          className="icon-btn hide-mobile"
          aria-label="Klávesové zkratky"
          title="Klávesové zkratky (?)"
          onClick={onOpenShortcuts}
        >
          <Keyboard size={19} />
        </button>

        <button
          type="button"
          className="icon-btn hide-mobile"
          aria-label={darkMode ? 'Přepnout na světlý režim' : 'Přepnout na tmavý režim'}
          title={darkMode ? 'Světlý režim' : 'Tmavý režim'}
          onClick={onToggleDarkMode}
        >
          {darkMode ? <Sun size={19} /> : <Moon size={19} />}
        </button>

        <button
          type="button"
          className="icon-btn"
          aria-label="Nastavení pracovního prostoru"
          title="Nastavení"
          onClick={onOpenSettings}
        >
          <Settings size={19} />
        </button>

        <button
          type="button"
          className="avatar-btn"
          style={{ background: activeWorkspace.avatarColor }}
          aria-label={`Účet ${activeWorkspace.name}`}
          title={`${activeWorkspace.name} (${activeWorkspace.email})`}
          onClick={onOpenAccountModal}
        >
          {getInitials(activeWorkspace.name)}
        </button>
      </div>
    </header>
  );
};
