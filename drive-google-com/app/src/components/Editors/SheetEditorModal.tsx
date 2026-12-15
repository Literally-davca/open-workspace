import React, { useState } from 'react';
import { X, Download, Plus, Check } from 'lucide-react';
import { DriveItem, SheetContent } from '../../types/drive';
import { FileTypeIcon } from '../FileIcons';
import {
  colIndexToLetter,
  evaluateSheetCell,
  sheetToCsv,
  triggerDownload,
} from '../../utils/format';

interface SheetEditorModalProps {
  item: DriveItem;
  onClose: () => void;
  onSave: (id: string, name: string, sheet: SheetContent) => void;
}

const DEFAULT_SHEET: SheetContent = {
  columns: ['A', 'B', 'C', 'D', 'E', 'F'],
  rows: Array.from({ length: 10 }, () => ['', '', '', '', '', '']),
};

export const SheetEditorModal: React.FC<SheetEditorModalProps> = ({ item, onClose, onSave }) => {
  const [title, setTitle] = useState(item.name);
  const [sheet, setSheet] = useState<SheetContent>(item.sheetContent ?? DEFAULT_SHEET);
  const [activeCell, setActiveCell] = useState<{ r: number; c: number }>({ r: 0, c: 0 });
  const [editingCell, setEditingCell] = useState<boolean>(false);

  const commit = (nextTitle: string, nextSheet: SheetContent) => {
    setSheet(nextSheet);
    onSave(item.id, nextTitle.trim() || item.name, nextSheet);
  };

  const updateCell = (r: number, c: number, value: string) => {
    const nextRows = sheet.rows.map((row, ri) =>
      ri === r ? row.map((cell, ci) => (ci === c ? value : cell)) : row
    );
    commit(title, { ...sheet, rows: nextRows });
  };

  const addRow = () => {
    const nextRows = [...sheet.rows, new Array(sheet.columns.length).fill('')];
    commit(title, { ...sheet, rows: nextRows });
  };

  const addColumn = () => {
    const nextCol = colIndexToLetter(sheet.columns.length);
    const nextCols = [...sheet.columns, nextCol];
    const nextRows = sheet.rows.map((r) => [...r, '']);
    commit(title, { columns: nextCols, rows: nextRows });
  };

  const activeRaw = sheet.rows[activeCell.r]?.[activeCell.c] ?? '';
  const activeRef = `${sheet.columns[activeCell.c] ?? 'A'}${activeCell.r + 1}`;

  const handleExportCsv = () => {
    const base = title.replace(/\.csv$/i, '');
    triggerDownload(`${base}.csv`, sheetToCsv(sheet), 'text/csv;charset=utf-8');
  };

  return (
    <div className="od-modal-overlay" role="dialog" aria-modal="true" aria-label={`Editor tabulky ${title}`}>
      <div className="od-modal od-modal-xl">
        <div className="od-modal-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flex: 1, minWidth: 0 }}>
            <FileTypeIcon kind="sheet" size={22} />
            <input
              type="text"
              value={title}
              onChange={(e) => {
                setTitle(e.target.value);
                commit(e.target.value, sheet);
              }}
              aria-label="Název tabulky"
              style={{
                border: 'none',
                background: 'transparent',
                fontSize: 16,
                fontWeight: 600,
                flex: 1,
                minWidth: 120,
              }}
            />
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
            <span style={{ fontSize: 12, color: 'var(--od-ink-secondary)', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <Check size={14} color="var(--od-success)" />
              Automaticky uloženo
            </span>
            <button type="button" className="od-btn od-btn-secondary od-btn-sm" onClick={addRow}>
              <Plus size={14} />
              <span>Řádek</span>
            </button>
            <button type="button" className="od-btn od-btn-secondary od-btn-sm" onClick={addColumn}>
              <Plus size={14} />
              <span>Sloupec</span>
            </button>
            <button type="button" className="od-btn od-btn-primary od-btn-sm" onClick={handleExportCsv}>
              <Download size={14} />
              <span>Export .csv</span>
            </button>
            <button type="button" className="od-icon-btn od-icon-btn-sm" onClick={onClose} aria-label="Zavřít tabulku">
              <X size={19} />
            </button>
          </div>
        </div>

        <div className="od-formula-bar">
          <span className="od-cell-badge">{activeRef}</span>
          <span style={{ fontFamily: 'var(--od-font-mono)', fontSize: 12.5, color: 'var(--od-ink-tertiary)', fontWeight: 700 }}>
            fx
          </span>
          <input
            type="text"
            className="od-input"
            style={{ height: 32, fontFamily: 'var(--od-font-mono)', fontSize: 13 }}
            value={activeRaw}
            onChange={(e) => updateCell(activeCell.r, activeCell.c, e.target.value)}
            placeholder="Hodnota nebo vzorec (např. =SUM(E2:E6), =AVG(C2:C5), =C2*D2)"
            aria-label="Řádek vzorců"
          />
        </div>

        <div className="od-sheet-scroll">
          <table className="od-sheet-table">
            <thead>
              <tr>
                <th className="od-sheet-row-num">#</th>
                {sheet.columns.map((col) => (
                  <th key={col}>{col}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {sheet.rows.map((row, ri) => (
                <tr key={ri}>
                  <td className="od-sheet-row-num">{ri + 1}</td>
                  {row.map((cell, ci) => {
                    const isActive = activeCell.r === ri && activeCell.c === ci;
                    const displayValue = cell.startsWith('=')
                      ? evaluateSheetCell(cell, sheet.rows)
                      : cell;
                    const isHeaderRow = ri === 0;

                    return (
                      <td
                        key={ci}
                        className={`od-sheet-cell ${isActive ? 'is-active' : ''}`}
                        style={
                          isHeaderRow
                            ? { background: 'var(--od-surface-subtle)', fontWeight: 600 }
                            : undefined
                        }
                        onClick={() => {
                          setActiveCell({ r: ri, c: ci });
                          setEditingCell(false);
                        }}
                        onDoubleClick={() => {
                          setActiveCell({ r: ri, c: ci });
                          setEditingCell(true);
                        }}
                      >
                        {isActive && editingCell ? (
                          <input
                            autoFocus
                            className="od-sheet-cell-input"
                            value={cell}
                            onChange={(e) => updateCell(ri, ci, e.target.value)}
                            onBlur={() => setEditingCell(false)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                setEditingCell(false);
                                setActiveCell({ r: Math.min(sheet.rows.length - 1, ri + 1), c: ci });
                              } else if (e.key === 'Escape') {
                                setEditingCell(false);
                              }
                            }}
                          />
                        ) : (
                          <div className="od-sheet-cell-display" title={cell}>
                            {displayValue}
                          </div>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
