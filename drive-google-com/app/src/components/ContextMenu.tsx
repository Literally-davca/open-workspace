import React, { useEffect, useRef } from 'react';
import {
  Eye,
  Share2,
  Link2,
  Download,
  Pencil,
  Star,
  FolderInput,
  Copy,
  Info,
  Trash2,
  RotateCcw,
} from 'lucide-react';
import { DriveItem, FOLDER_COLORS } from '../types/drive';

interface ContextMenuProps {
  x: number;
  y: number;
  item: DriveItem;
  onClose: () => void;
  onOpen: (item: DriveItem) => void;
  onShare: (item: DriveItem) => void;
  onCopyLink: (item: DriveItem) => void;
  onDownload: (item: DriveItem) => void;
  onRename: (item: DriveItem) => void;
  onToggleStar: (id: string) => void;
  onMove: (item: DriveItem) => void;
  onDuplicate: (item: DriveItem) => void;
  onShowDetails: (item: DriveItem) => void;
  onChangeFolderColor: (id: string, hex: string) => void;
  onTrash: (id: string) => void;
  onRestore: (id: string) => void;
  onPermanentDelete: (id: string) => void;
}

export const ContextMenu: React.FC<ContextMenuProps> = ({
  x,
  y,
  item,
  onClose,
  onOpen,
  onShare,
  onCopyLink,
  onDownload,
  onRename,
  onToggleStar,
  onMove,
  onDuplicate,
  onShowDetails,
  onChangeFolderColor,
  onTrash,
  onRestore,
  onPermanentDelete,
}) => {
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  const clampedX = Math.min(x, window.innerWidth - 248);
  const clampedY = Math.min(y, window.innerHeight - (item.trashed ? 140 : 410));

  const act = (fn: () => void) => {
    onClose();
    fn();
  };

  return (
    <div
      ref={menuRef}
      className="od-context-menu"
      style={{ left: Math.max(8, clampedX), top: Math.max(8, clampedY) }}
      role="menu"
    >
      {item.trashed ? (
        <>
          <button type="button" role="menuitem" className="od-menu-item" onClick={() => act(() => onRestore(item.id))}>
            <RotateCcw size={16} />
            <span>Obnovit z koše</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="od-menu-item is-danger"
            onClick={() => act(() => onPermanentDelete(item.id))}
          >
            <Trash2 size={16} />
            <span>Smazat natrvalo</span>
          </button>
        </>
      ) : (
        <>
          <button type="button" role="menuitem" className="od-menu-item" onClick={() => act(() => onOpen(item))}>
            <Eye size={16} />
            <span>{item.kind === 'folder' ? 'Otevřít složku' : 'Otevřít / Náhled'}</span>
          </button>
          <button type="button" role="menuitem" className="od-menu-item" onClick={() => act(() => onShare(item))}>
            <Share2 size={16} />
            <span>Sdílet a oprávnění</span>
          </button>
          <button type="button" role="menuitem" className="od-menu-item" onClick={() => act(() => onCopyLink(item))}>
            <Link2 size={16} />
            <span>Kopírovat odkaz</span>
          </button>
          {item.kind !== 'folder' && (
            <button type="button" role="menuitem" className="od-menu-item" onClick={() => act(() => onDownload(item))}>
              <Download size={16} />
              <span>Stáhnout soubor</span>
            </button>
          )}
          <div className="od-menu-sep" />
          <button type="button" role="menuitem" className="od-menu-item" onClick={() => act(() => onRename(item))}>
            <Pencil size={16} />
            <span>Přejmenovat</span>
          </button>
          <button type="button" role="menuitem" className="od-menu-item" onClick={() => act(() => onToggleStar(item.id))}>
            <Star size={16} fill={item.starred ? '#fbbc04' : 'none'} color={item.starred ? '#fbbc04' : 'currentColor'} />
            <span>{item.starred ? 'Odebrat z hvězdiček' : 'Přidat s hvězdičkou'}</span>
          </button>
          <button type="button" role="menuitem" className="od-menu-item" onClick={() => act(() => onMove(item))}>
            <FolderInput size={16} />
            <span>Přesunout do…</span>
          </button>
          {item.kind !== 'folder' && (
            <button type="button" role="menuitem" className="od-menu-item" onClick={() => act(() => onDuplicate(item))}>
              <Copy size={16} />
              <span>Vytvořit kopii</span>
            </button>
          )}
          <button type="button" role="menuitem" className="od-menu-item" onClick={() => act(() => onShowDetails(item))}>
            <Info size={16} />
            <span>Podrobnosti a aktivita</span>
          </button>

          {item.kind === 'folder' && (
            <>
              <div className="od-menu-sep" />
              <div style={{ padding: '4px 12px 2px', fontSize: 11.5, color: 'var(--od-ink-tertiary)', fontWeight: 600 }}>
                Barva složky
              </div>
              <div className="od-color-dots">
                {FOLDER_COLORS.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    className={`od-color-dot ${(item.folderColor || '#5f6368') === c.hex ? 'is-active' : ''}`}
                    style={{ background: c.hex }}
                    title={c.label}
                    aria-label={c.label}
                    onClick={() => act(() => onChangeFolderColor(item.id, c.hex))}
                  />
                ))}
              </div>
            </>
          )}

          <div className="od-menu-sep" />
          <button
            type="button"
            role="menuitem"
            className="od-menu-item is-danger"
            onClick={() => act(() => onTrash(item.id))}
          >
            <Trash2 size={16} />
            <span>Přesunout do koše</span>
          </button>
        </>
      )}
    </div>
  );
};
