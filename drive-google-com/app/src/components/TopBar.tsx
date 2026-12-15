import React, { useRef } from 'react';
import {
  Menu,
  Search,
  X,
  Sun,
  Moon,
  Keyboard,
  HardDriveDownload,
  SlidersHorizontal,
} from 'lucide-react';
import { BrandLogo } from './BrandLogo';

interface TopBarProps {
  searchQuery: string;
  onSearchChange: (value: string) => void;
  searchInputRef: React.RefObject<HTMLInputElement | null>;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  onToggleSidebar: () => void;
  onOpenShortcuts: () => void;
  onOpenBackup: () => void;
  onGoHome: () => void;
  activeWorkspaceName: string;
}

export const TopBar: React.FC<TopBarProps> = ({
  searchQuery,
  onSearchChange,
  searchInputRef,
  theme,
  onToggleTheme,
  onToggleSidebar,
  onOpenShortcuts,
  onOpenBackup,
  onGoHome,
  activeWorkspaceName,
}) => {
  const clearBtnRef = useRef<HTMLButtonElement>(null);

  return (
    <header className="od-topbar" role="banner">
      <div className="od-topbar-left">
        <button
          type="button"
          className="od-menu-btn"
          onClick={onToggleSidebar}
          aria-label="Otevřít navigaci"
        >
          <Menu size={21} />
        </button>

        <button
          type="button"
          className="od-brand"
          onClick={onGoHome}
          aria-label="OpenDrive — Domovská stránka"
        >
          <BrandLogo size={30} />
          <span className="od-brand-title">OpenDrive</span>
          <span className="od-brand-tag">Open</span>
        </button>
      </div>

      <form
        className="od-search-wrap"
        role="search"
        onSubmit={(e) => e.preventDefault()}
      >
        <div className="od-search-box">
          <Search size={18} className="od-search-icon" aria-hidden="true" />
          <input
            ref={searchInputRef}
            type="search"
            name="q"
            className="od-search-input"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder={`Hledat v prostoru „${activeWorkspaceName}“…`}
            aria-label="Hledat soubory a složky"
          />
          {searchQuery ? (
            <button
              ref={clearBtnRef}
              type="button"
              className="od-icon-btn od-icon-btn-sm"
              onClick={() => onSearchChange('')}
              aria-label="Vymazat hledání"
            >
              <X size={16} />
            </button>
          ) : (
            <span className="od-search-kbd" aria-hidden="true">
              /
            </span>
          )}
        </div>
      </form>

      <div className="od-topbar-actions">
        <button
          type="button"
          className="od-icon-btn od-kbd-btn"
          onClick={onOpenShortcuts}
          title="Klávesové zkratky (?)"
          aria-label="Klávesové zkratky"
        >
          <Keyboard size={19} />
        </button>
        <button
          type="button"
          className="od-icon-btn"
          onClick={onOpenBackup}
          title="Záloha a přenos dat (JSON)"
          aria-label="Záloha a přenos dat"
        >
          <HardDriveDownload size={19} />
        </button>
        <button
          type="button"
          className="od-icon-btn"
          onClick={onToggleTheme}
          title={theme === 'light' ? 'Přepnout na tmavý režim' : 'Přepnout na světlý režim'}
          aria-label="Přepnout barevný režim"
        >
          {theme === 'light' ? <Moon size={19} /> : <Sun size={19} />}
        </button>

        <button
          type="button"
          className="od-avatar-btn"
          onClick={onOpenBackup}
          title="Místní účet — OpenDrive Workspace"
          aria-label="Účet a nastavení prostoru"
        >
          <span className="od-avatar-circle" aria-hidden="true">
            OP
          </span>
          <span className="od-avatar-name">Místní účet</span>
          <SlidersHorizontal size={13} color="var(--od-ink-secondary)" className="od-avatar-name" />
        </button>
      </div>
    </header>
  );
};
