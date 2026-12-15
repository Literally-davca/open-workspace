import React, { useState } from 'react';
import {
  Star,
  Share2,
  Download,
  Pencil,
  MoreVertical,
  ArrowUp,
  ArrowDown,
  Users,
  Link2,
  FolderOpen,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import { DriveItem, SortDirection, SortField, ViewMode } from '../types/drive';
import { FileTypeIcon } from './FileIcons';
import { evaluateSheetCell, formatBytes, formatDateCs, getKindLabel } from '../utils/format';

interface FileListProps {
  items: DriveItem[];
  viewMode: ViewMode;
  selectedIds: Set<string>;
  isTrashView: boolean;
  sortField: SortField;
  sortDirection: SortDirection;
  onToggleSort: (field: SortField) => void;
  onSelectItem: (id: string, multi: boolean) => void;
  onToggleSelectAll: () => void;
  onOpenItem: (item: DriveItem) => void;
  onToggleStar: (id: string) => void;
  onShareItem: (item: DriveItem) => void;
  onDownloadItem: (item: DriveItem) => void;
  onRenameItem: (item: DriveItem) => void;
  onRestoreItem: (id: string) => void;
  onPermanentDelete: (id: string) => void;
  onOpenContextMenu: (e: React.MouseEvent, item: DriveItem) => void;
  onMoveItemsToFolder: (itemIds: string[], targetFolderId: string) => void;
}

export const FileList: React.FC<FileListProps> = ({
  items,
  viewMode,
  selectedIds,
  isTrashView,
  sortField,
  sortDirection,
  onToggleSort,
  onSelectItem,
  onToggleSelectAll,
  onOpenItem,
  onToggleStar,
  onShareItem,
  onDownloadItem,
  onRenameItem,
  onRestoreItem,
  onPermanentDelete,
  onOpenContextMenu,
  onMoveItemsToFolder,
}) => {
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);

  const folders = items.filter((i) => i.kind === 'folder');
  const files = items.filter((i) => i.kind !== 'folder');
  const allSelected = items.length > 0 && items.every((i) => selectedIds.has(i.id));

  const handleDragStart = (e: React.DragEvent, item: DriveItem) => {
    if (isTrashView) return;
    const ids = selectedIds.has(item.id) ? Array.from(selectedIds) : [item.id];
    e.dataTransfer.setData('application/x-opendrive-ids', JSON.stringify(ids));
    e.dataTransfer.effectAllowed = 'move';
  };

  const handleDragOverFolder = (e: React.DragEvent, folderId: string) => {
    if (isTrashView) return;
    if (e.dataTransfer.types.includes('application/x-opendrive-ids')) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      if (dropTargetId !== folderId) setDropTargetId(folderId);
    }
  };

  const handleDropOnFolder = (e: React.DragEvent, folderId: string) => {
    if (isTrashView) return;
    const raw = e.dataTransfer.getData('application/x-opendrive-ids');
    setDropTargetId(null);
    if (!raw) return;
    e.preventDefault();
    try {
      const ids = JSON.parse(raw) as string[];
      if (Array.isArray(ids) && ids.length > 0) {
        onMoveItemsToFolder(ids, folderId);
      }
    } catch {
      // ignore invalid drag payload
    }
  };

  const renderSortIcon = (field: SortField) => {
    if (sortField !== field) return null;
    return sortDirection === 'asc' ? <ArrowUp size={13} /> : <ArrowDown size={13} />;
  };

  if (items.length === 0) {
    return (
      <div className="od-empty">
        <div className="od-empty-icon">
          <FolderOpen size={28} />
        </div>
        <div style={{ fontSize: 16, fontWeight: 600, color: 'var(--od-ink-primary)' }}>
          {isTrashView ? 'Koš je prázdný' : 'Zatím tu nic není'}
        </div>
        <div style={{ maxWidth: 360, fontSize: 13.5 }}>
          {isTrashView
            ? 'Smazané soubory a složky se zobrazí zde. Kdykoliv je můžete obnovit.'
            : 'Přetáhněte sem soubory z počítače nebo klikněte na tlačítko + Nový a vytvořte složku, dokument, tabulku či prezentaci.'}
        </div>
      </div>
    );
  }

  if (viewMode === 'grid') {
    return (
      <div>
        {folders.length > 0 && (
          <>
            <div className="od-section-label">Složky ({folders.length})</div>
            <div className="od-folder-grid">
              {folders.map((folder) => {
                const selected = selectedIds.has(folder.id);
                const isDropTarget = dropTargetId === folder.id;
                return (
                  <div
                    key={folder.id}
                    className={`od-folder-card ${selected ? 'is-selected' : ''} ${
                      isDropTarget ? 'is-drop-target' : ''
                    }`}
                    draggable={!isTrashView}
                    onDragStart={(e) => handleDragStart(e, folder)}
                    onDragOver={(e) => handleDragOverFolder(e, folder.id)}
                    onDragLeave={() => setDropTargetId((cur) => (cur === folder.id ? null : cur))}
                    onDrop={(e) => handleDropOnFolder(e, folder.id)}
                    onClick={(e) => onSelectItem(folder.id, e.ctrlKey || e.metaKey)}
                    onDoubleClick={() => onOpenItem(folder)}
                    onContextMenu={(e) => onOpenContextMenu(e, folder)}
                  >
                    <FileTypeIcon kind="folder" folderColor={folder.folderColor} size={20} />
                    <span className="od-folder-card-name" title={folder.name}>
                      {folder.name}
                    </span>
                    {folder.starred && (
                      <Star size={14} fill="#fbbc04" color="#fbbc04" style={{ flexShrink: 0 }} />
                    )}
                    <button
                      type="button"
                      className="od-icon-btn od-icon-btn-sm"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenContextMenu(e, folder);
                      }}
                      aria-label={`Další akce pro ${folder.name}`}
                    >
                      <MoreVertical size={16} />
                    </button>
                  </div>
                );
              })}
            </div>
          </>
        )}

        {files.length > 0 && (
          <>
            <div className="od-section-label">Soubory ({files.length})</div>
            <div className="od-file-grid">
              {files.map((item) => {
                const selected = selectedIds.has(item.id);
                return (
                  <div
                    key={item.id}
                    className={`od-file-card ${selected ? 'is-selected' : ''}`}
                    draggable={!isTrashView}
                    onDragStart={(e) => handleDragStart(e, item)}
                    onClick={(e) => onSelectItem(item.id, e.ctrlKey || e.metaKey)}
                    onDoubleClick={() => onOpenItem(item)}
                    onContextMenu={(e) => onOpenContextMenu(e, item)}
                  >
                    <div className="od-file-card-head">
                      <FileTypeIcon kind={item.kind} size={18} />
                      <span className="od-file-card-title" title={item.name}>
                        {item.name}
                      </span>
                      <button
                        type="button"
                        className="od-icon-btn od-icon-btn-sm"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenContextMenu(e, item);
                        }}
                        aria-label={`Další akce pro ${item.name}`}
                      >
                        <MoreVertical size={15} />
                      </button>
                    </div>

                    <div className="od-file-preview-box">
                      {item.kind === 'doc' || item.kind === 'note' ? (
                        <div className="od-preview-doc">
                          {(item.docContent ?? '').replace(/^#+\s*/gm, '').slice(0, 260) || 'Prázdný dokument'}
                        </div>
                      ) : item.kind === 'sheet' && item.sheetContent ? (
                        <table className="od-preview-sheet">
                          <tbody>
                            {item.sheetContent.rows.slice(0, 5).map((r, ri) => (
                              <tr key={ri}>
                                {r.slice(0, 3).map((cell, ci) => (
                                  <td key={ci}>
                                    {cell.startsWith('=')
                                      ? evaluateSheetCell(cell, item.sheetContent!.rows)
                                      : cell}
                                  </td>
                                ))}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      ) : item.kind === 'slide' && item.slidesContent?.[0] ? (
                        <div
                          className="od-preview-slide"
                          style={{ background: item.slidesContent[0].accent }}
                        >
                          <div className="od-preview-slide-title">
                            {item.slidesContent[0].title}
                          </div>
                          <div className="od-preview-slide-sub">
                            {item.slidesContent[0].subtitle}
                          </div>
                        </div>
                      ) : item.kind === 'code' && item.textContent ? (
                        <pre
                          style={{
                            margin: 0,
                            fontSize: 10,
                            fontFamily: 'var(--od-font-mono)',
                            color: 'var(--od-ink-secondary)',
                            overflow: 'hidden',
                            whiteSpace: 'pre-wrap',
                          }}
                        >
                          {item.textContent.slice(0, 220)}
                        </pre>
                      ) : (
                        <div className="od-preview-center">
                          <FileTypeIcon kind={item.kind} size={30} />
                          <span>{getKindLabel(item.kind)}</span>
                        </div>
                      )}
                    </div>

                    <div className="od-file-card-foot">
                      <span>{formatDateCs(item.modifiedAt)}</span>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        {item.shareAccess !== 'private' && (
                          <Link2 size={13} color="var(--od-accent)" aria-label="Sdíleno odkazem" />
                        )}
                        {item.starred && (
                          <Star size={13} fill="#fbbc04" color="#fbbc04" aria-label="S hvězdičkou" />
                        )}
                        <span>{formatBytes(item.size)}</span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>
    );
  }

  // LIST VIEW
  return (
    <table className="od-table" role="grid">
      <thead>
        <tr>
          <th className="od-col-check">
            <input
              type="checkbox"
              className="od-checkbox"
              checked={allSelected}
              onChange={onToggleSelectAll}
              aria-label="Vybrat vše"
            />
          </th>
          <th className="od-col-name">
            <button type="button" className="od-th-sort" onClick={() => onToggleSort('name')}>
              <span>Název</span>
              {renderSortIcon('name')}
            </button>
          </th>
          <th className="od-col-owner">Vlastník</th>
          <th className="od-col-modified">
            <button type="button" className="od-th-sort" onClick={() => onToggleSort('modifiedAt')}>
              <span>
                <span className="od-modified-long">Naposledy u</span>
                <span className="od-modified-short">U</span>praveno
              </span>
              {renderSortIcon('modifiedAt')}
            </button>
          </th>
          <th className="od-col-size">
            <button type="button" className="od-th-sort" onClick={() => onToggleSort('size')}>
              <span>Velikost</span>
              {renderSortIcon('size')}
            </button>
          </th>
          <th className="od-col-actions" aria-label="Akce" />
        </tr>
      </thead>
      <tbody>
        {items.map((item) => {
          const selected = selectedIds.has(item.id);
          const isFolder = item.kind === 'folder';
          const isDropTarget = isFolder && dropTargetId === item.id;

          return (
            <tr
              key={item.id}
              className={`od-row ${selected ? 'is-selected' : ''} ${
                isDropTarget ? 'is-drop-target' : ''
              }`}
              draggable={!isTrashView}
              onDragStart={(e) => handleDragStart(e, item)}
              onDragOver={isFolder ? (e) => handleDragOverFolder(e, item.id) : undefined}
              onDragLeave={
                isFolder
                  ? () => setDropTargetId((cur) => (cur === item.id ? null : cur))
                  : undefined
              }
              onDrop={isFolder ? (e) => handleDropOnFolder(e, item.id) : undefined}
              onClick={(e) => onSelectItem(item.id, e.ctrlKey || e.metaKey)}
              onDoubleClick={() => onOpenItem(item)}
              onContextMenu={(e) => onOpenContextMenu(e, item)}
            >
              <td className="od-col-check" onClick={(e) => e.stopPropagation()}>
                <input
                  type="checkbox"
                  className="od-checkbox"
                  checked={selected}
                  onChange={() => onSelectItem(item.id, true)}
                  aria-label={`Vybrat ${item.name}`}
                />
              </td>
              <td className="od-col-name">
                <div className="od-name-cell">
                  <FileTypeIcon kind={item.kind} folderColor={item.folderColor} size={19} />
                  <span className="od-name-text" title={item.name}>
                    {item.name}
                  </span>
                  {item.collaborators.length > 1 && (
                    <span className="od-share-pill" title="Sdíleno s více lidmi">
                      <Users size={13} />
                    </span>
                  )}
                  {item.shareAccess !== 'private' && (
                    <span className="od-share-pill" title="Sdíleno odkazem">
                      <Link2 size={13} color="var(--od-accent)" />
                    </span>
                  )}
                  {item.starred && (
                    <Star size={14} fill="#fbbc04" color="#fbbc04" style={{ flexShrink: 0 }} />
                  )}
                </div>
              </td>
              <td className="od-col-owner">{item.owner}</td>
              <td className="od-col-modified">{formatDateCs(item.modifiedAt)}</td>
              <td className="od-col-size">{isFolder ? '—' : formatBytes(item.size)}</td>
              <td className="od-col-actions" onClick={(e) => e.stopPropagation()}>
                <div className="od-row-actions">
                  {isTrashView ? (
                    <>
                      <button
                        type="button"
                        className="od-icon-btn od-icon-btn-sm od-desktop-only-action"
                        onClick={() => onRestoreItem(item.id)}
                        title="Obnovit z koše"
                        aria-label="Obnovit"
                      >
                        <RotateCcw size={15} />
                      </button>
                      <button
                        type="button"
                        className="od-icon-btn od-icon-btn-sm od-desktop-only-action"
                        onClick={() => onPermanentDelete(item.id)}
                        title="Smazat natrvalo"
                        aria-label="Smazat natrvalo"
                      >
                        <Trash2 size={15} color="var(--od-danger)" />
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="od-icon-btn od-icon-btn-sm od-desktop-only-action"
                        onClick={() => onShareItem(item)}
                        title="Sdílet"
                        aria-label="Sdílet"
                      >
                        <Share2 size={15} />
                      </button>
                      {!isFolder && (
                        <button
                          type="button"
                          className="od-icon-btn od-icon-btn-sm od-desktop-only-action"
                          onClick={() => onDownloadItem(item)}
                          title="Stáhnout"
                          aria-label="Stáhnout"
                        >
                          <Download size={15} />
                        </button>
                      )}
                      <button
                        type="button"
                        className="od-icon-btn od-icon-btn-sm od-desktop-only-action"
                        onClick={() => onRenameItem(item)}
                        title="Přejmenovat"
                        aria-label="Přejmenovat"
                      >
                        <Pencil size={15} />
                      </button>
                      <button
                        type="button"
                        className="od-icon-btn od-icon-btn-sm od-desktop-only-action"
                        onClick={() => onToggleStar(item.id)}
                        title={item.starred ? 'Odebrat hvězdičku' : 'Přidat hvězdičku'}
                        aria-label="Hvězdička"
                      >
                        <Star
                          size={15}
                          fill={item.starred ? '#fbbc04' : 'none'}
                          color={item.starred ? '#fbbc04' : 'currentColor'}
                        />
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    className="od-icon-btn od-icon-btn-sm"
                    onClick={(e) => onOpenContextMenu(e, item)}
                    title="Další akce"
                    aria-label="Další akce"
                  >
                    <MoreVertical size={16} />
                  </button>
                </div>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
};
