import React, { useEffect, useRef, useState } from 'react';
import {
  AlertOctagon,
  Archive,
  ChevronDown,
  Clock,
  Columns2,
  LayoutList,
  Mail,
  MailOpen,
  RefreshCw,
  Rows2,
  Tag,
  Trash2,
} from 'lucide-react';
import { FolderId, LabelDef, ReadingPaneMode } from '../types';

interface MailToolbarProps {
  totalCount: number;
  selectedIds: string[];
  allVisibleSelected: boolean;
  activeFolder: FolderId;
  readingPane: ReadingPaneMode;
  labels: LabelDef[];
  onToggleSelectAll: () => void;
  onQuickSelect: (mode: 'all' | 'none' | 'read' | 'unread' | 'starred') => void;
  onRefresh: () => void;
  onBulkArchive: () => void;
  onBulkSpam: () => void;
  onBulkDelete: () => void;
  onBulkMarkRead: (isRead: boolean) => void;
  onBulkSnooze: () => void;
  onBulkToggleLabel: (labelId: string) => void;
  onChangeReadingPane: (mode: ReadingPaneMode) => void;
}

export const MailToolbar: React.FC<MailToolbarProps> = ({
  totalCount,
  selectedIds,
  allVisibleSelected,
  activeFolder,
  readingPane,
  labels,
  onToggleSelectAll,
  onQuickSelect,
  onRefresh,
  onBulkArchive,
  onBulkSpam,
  onBulkDelete,
  onBulkMarkRead,
  onBulkSnooze,
  onBulkToggleLabel,
  onChangeReadingPane,
}) => {
  const [selectMenuOpen, setSelectMenuOpen] = useState(false);
  const [labelMenuOpen, setLabelMenuOpen] = useState(false);
  const [splitMenuOpen, setSplitMenuOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setSelectMenuOpen(false);
        setLabelMenuOpen(false);
        setSplitMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  const hasSelection = selectedIds.length > 0;

  return (
    <div className="mail-toolbar" ref={rootRef}>
      <div className="toolbar-group">
        <div className="select-group">
          <label
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              padding: '6px 4px 6px 8px',
              cursor: 'pointer',
            }}
            title="Vybrat vše"
          >
            <input
              type="checkbox"
              className="checkbox-input"
              checked={totalCount > 0 && allVisibleSelected}
              onChange={onToggleSelectAll}
              aria-label="Vybrat všechny zprávy"
            />
          </label>
          <button
            type="button"
            className="icon-btn sm"
            style={{ width: 24, height: 30, borderRadius: 4 }}
            aria-label="Možnosti výběru"
            onClick={() => setSelectMenuOpen((v) => !v)}
          >
            <ChevronDown size={15} />
          </button>

          {selectMenuOpen && (
            <div className="dropdown-menu">
              <button
                type="button"
                className="dropdown-item"
                onClick={() => {
                  onQuickSelect('all');
                  setSelectMenuOpen(false);
                }}
              >
                Vše
              </button>
              <button
                type="button"
                className="dropdown-item"
                onClick={() => {
                  onQuickSelect('none');
                  setSelectMenuOpen(false);
                }}
              >
                Nic
              </button>
              <button
                type="button"
                className="dropdown-item"
                onClick={() => {
                  onQuickSelect('unread');
                  setSelectMenuOpen(false);
                }}
              >
                Nepřečtené
              </button>
              <button
                type="button"
                className="dropdown-item"
                onClick={() => {
                  onQuickSelect('read');
                  setSelectMenuOpen(false);
                }}
              >
                Přečtené
              </button>
              <button
                type="button"
                className="dropdown-item"
                onClick={() => {
                  onQuickSelect('starred');
                  setSelectMenuOpen(false);
                }}
              >
                S hvězdičkou
              </button>
            </div>
          )}
        </div>

        {!hasSelection ? (
          <button
            type="button"
            className="icon-btn sm"
            aria-label="Obnovit poštu"
            title="Zkontrolovat nové zprávy"
            onClick={onRefresh}
          >
            <RefreshCw size={17} />
          </button>
        ) : (
          <>
            <span className="toolbar-count">Vybráno: {selectedIds.length}</span>
            <button
              type="button"
              className="icon-btn sm"
              aria-label="Archivovat"
              title="Archivovat (e)"
              onClick={onBulkArchive}
            >
              <Archive size={17} />
            </button>
            {activeFolder !== 'spam' && (
              <button
                type="button"
                className="icon-btn sm"
                aria-label="Nahlásit spam"
                title="Přesunout do spamu"
                onClick={onBulkSpam}
              >
                <AlertOctagon size={17} />
              </button>
            )}
            <button
              type="button"
              className="icon-btn sm"
              aria-label="Smazat"
              title={activeFolder === 'trash' ? 'Trvale odstranit' : 'Přesunout do koše (#)'}
              onClick={onBulkDelete}
            >
              <Trash2 size={17} />
            </button>
            <div className="toolbar-divider" />
            <button
              type="button"
              className="icon-btn sm"
              aria-label="Označit jako přečtené"
              title="Označit jako přečtené"
              onClick={() => onBulkMarkRead(true)}
            >
              <MailOpen size={17} />
            </button>
            <button
              type="button"
              className="icon-btn sm"
              aria-label="Označit jako nepřečtené"
              title="Označit jako nepřečtené"
              onClick={() => onBulkMarkRead(false)}
            >
              <Mail size={17} />
            </button>
            <button
              type="button"
              className="icon-btn sm"
              aria-label="Odložit na zítra"
              title="Odložit na zítra"
              onClick={onBulkSnooze}
            >
              <Clock size={17} />
            </button>

            <div style={{ position: 'relative' }}>
              <button
                type="button"
                className="icon-btn sm"
                aria-label="Štítky"
                title="Přiřadit štítek"
                onClick={() => setLabelMenuOpen((v) => !v)}
              >
                <Tag size={17} />
              </button>
              {labelMenuOpen && (
                <div className="dropdown-menu">
                  <div
                    style={{
                      padding: '6px 14px',
                      fontSize: 11,
                      fontWeight: 600,
                      color: 'var(--color-text-secondary)',
                    }}
                  >
                    Přiřadit / odebrat štítek
                  </div>
                  {labels.map((lbl) => (
                    <button
                      key={lbl.id}
                      type="button"
                      className="dropdown-item"
                      onClick={() => {
                        onBulkToggleLabel(lbl.id);
                        setLabelMenuOpen(false);
                      }}
                    >
                      <span className="label-dot" style={{ background: lbl.color }} />
                      {lbl.name}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </>
        )}
      </div>

      <div className="toolbar-group">
        <span className="toolbar-count">
          {totalCount === 0 ? '0 zpráv' : `1–${totalCount} z ${totalCount}`}
        </span>

        <div style={{ position: 'relative' }} className="hide-mobile">
          <button
            type="button"
            className="icon-btn sm"
            aria-label="Rozložení podokna čtení"
            title="Podokno čtení"
            onClick={() => setSplitMenuOpen((v) => !v)}
          >
            {readingPane === 'right' ? (
              <Columns2 size={17} />
            ) : readingPane === 'bottom' ? (
              <Rows2 size={17} />
            ) : (
              <LayoutList size={17} />
            )}
          </button>

          {splitMenuOpen && (
            <div className="dropdown-menu right">
              <button
                type="button"
                className="dropdown-item"
                onClick={() => {
                  onChangeReadingPane('none');
                  setSplitMenuOpen(false);
                }}
              >
                <LayoutList size={15} /> Bez rozdělení
              </button>
              <button
                type="button"
                className="dropdown-item"
                onClick={() => {
                  onChangeReadingPane('right');
                  setSplitMenuOpen(false);
                }}
              >
                <Columns2 size={15} /> Náhled vpravo
              </button>
              <button
                type="button"
                className="dropdown-item"
                onClick={() => {
                  onChangeReadingPane('bottom');
                  setSplitMenuOpen(false);
                }}
              >
                <Rows2 size={15} /> Náhled dole
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
