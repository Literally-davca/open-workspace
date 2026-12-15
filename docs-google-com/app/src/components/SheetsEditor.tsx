import React, { useMemo, useState } from 'react';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ArrowLeft,
  Bold,
  Check,
  Download,
  Eraser,
  Italic,
  Plus,
  Star,
  Trash2,
} from 'lucide-react';
import { CellFormat, SheetCell, SheetItem } from '../types';
import { SheetsIcon } from './AppIcons';
import {
  cellKey,
  colIndexToLetter,
  evaluateCell,
  formatCellValue,
} from '../utils/formulas';
import { downloadFile, uid } from '../utils/storage';

interface SheetsEditorProps {
  sheet: SheetItem;
  onChange: (updated: SheetItem) => void;
  onBack: () => void;
  onNotify: (msg: string) => void;
}

export const SheetsEditor: React.FC<SheetsEditorProps> = ({
  sheet,
  onChange,
  onBack,
  onNotify,
}) => {
  const [activeTabId, setActiveTabId] = useState(sheet.tabs[0]?.id || '');
  const [selected, setSelected] = useState<{ row: number; col: number }>({ row: 0, col: 0 });
  const [editing, setEditing] = useState(false);

  const activeTab = useMemo(
    () => sheet.tabs.find((t) => t.id === activeTabId) || sheet.tabs[0],
    [sheet.tabs, activeTabId]
  );

  const selectedKey = cellKey(selected.row, selected.col);
  const activeCell: SheetCell = activeTab?.cells[selectedKey] || { raw: '' };

  const updateTab = (updater: (tab: typeof activeTab) => typeof activeTab) => {
    if (!activeTab) return;
    onChange({
      ...sheet,
      updatedAt: new Date().toISOString(),
      tabs: sheet.tabs.map((t) => (t.id === activeTab.id ? updater(t) : t)),
    });
  };

  const updateCell = (key: string, patch: Partial<SheetCell>) => {
    updateTab((tab) => {
      const prev = tab.cells[key] || { raw: '' };
      const next: SheetCell = { ...prev, ...patch };
      return {
        ...tab,
        cells: { ...tab.cells, [key]: next },
      };
    });
  };

  const addTab = () => {
    const newTab = {
      id: uid('tab'),
      name: `List ${sheet.tabs.length + 1}`,
      rows: 22,
      cols: 10,
      cells: {},
    };
    onChange({
      ...sheet,
      updatedAt: new Date().toISOString(),
      tabs: [...sheet.tabs, newTab],
    });
    setActiveTabId(newTab.id);
    setSelected({ row: 0, col: 0 });
  };

  const renameTab = (tabId: string) => {
    const t = sheet.tabs.find((x) => x.id === tabId);
    if (!t) return;
    const nextName = window.prompt('Nový název listu:', t.name);
    if (nextName && nextName.trim()) {
      onChange({
        ...sheet,
        tabs: sheet.tabs.map((x) => (x.id === tabId ? { ...x, name: nextName.trim() } : x)),
      });
    }
  };

  const deleteTab = (tabId: string) => {
    if (sheet.tabs.length <= 1) return;
    const remaining = sheet.tabs.filter((x) => x.id !== tabId);
    onChange({ ...sheet, tabs: remaining });
    if (activeTabId === tabId) setActiveTabId(remaining[0].id);
  };

  const exportCsv = () => {
    if (!activeTab) return;
    const lines: string[] = [];
    for (let r = 0; r < activeTab.rows; r++) {
      const rowVals: string[] = [];
      let hasData = false;
      for (let c = 0; c < activeTab.cols; c++) {
        const k = cellKey(r, c);
        const val = evaluateCell(k, activeTab.cells);
        const s = String(val ?? '');
        if (s !== '') hasData = true;
        rowVals.push(`"${s.replace(/"/g, '""')}"`);
      }
      if (hasData) lines.push(rowVals.join(';'));
    }
    downloadFile(`${sheet.title || 'tabulka'}-${activeTab.name}.csv`, '\uFEFF' + lines.join('\n'), 'text/csv;charset=utf-8');
    onNotify('Aktivní list byl exportován do CSV.');
  };

  const moveSelection = (dRow: number, dCol: number) => {
    if (!activeTab) return;
    setSelected((prev) => ({
      row: Math.max(0, Math.min(activeTab.rows - 1, prev.row + dRow)),
      col: Math.max(0, Math.min(activeTab.cols - 1, prev.col + dCol)),
    }));
  };

  const handleGridKeyDown = (e: React.KeyboardEvent) => {
    if (editing) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); moveSelection(1, 0); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); moveSelection(-1, 0); }
    else if (e.key === 'ArrowRight' || e.key === 'Tab') { e.preventDefault(); moveSelection(0, 1); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); moveSelection(0, -1); }
    else if (e.key === 'Enter' || e.key === 'F2') { e.preventDefault(); setEditing(true); }
    else if (e.key === 'Backspace' || e.key === 'Delete') {
      e.preventDefault();
      updateCell(selectedKey, { raw: '' });
    } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      updateCell(selectedKey, { raw: e.key });
      setEditing(true);
    }
  };

  // Live numeric stats for current column
  const colStats = useMemo(() => {
    if (!activeTab) return { count: 0, sum: 0, avg: 0 };
    const nums: number[] = [];
    for (let r = 0; r < activeTab.rows; r++) {
      const v = evaluateCell(cellKey(r, selected.col), activeTab.cells);
      if (typeof v === 'number' && Number.isFinite(v)) nums.push(v);
    }
    const sum = nums.reduce((a, b) => a + b, 0);
    return { count: nums.length, sum, avg: nums.length ? sum / nums.length : 0 };
  }, [activeTab, selected.col]);

  if (!activeTab) return null;

  return (
    <div className="ow-editor-shell">
      <div className="ow-editor-header">
        <div className="ow-editor-title-group">
          <button className="ow-icon-btn" onClick={onBack} title="Zpět na přehled" aria-label="Zpět na přehled">
            <ArrowLeft size={18} />
          </button>
          <SheetsIcon size={28} />
          <input
            className="ow-title-input"
            value={sheet.title}
            onChange={(e) => onChange({ ...sheet, title: e.target.value, updatedAt: new Date().toISOString() })}
            aria-label="Název tabulky"
          />
          <button
            className="ow-icon-btn"
            onClick={() => onChange({ ...sheet, starred: !sheet.starred })}
            aria-label="Oblíbené"
          >
            <Star size={18} fill={sheet.starred ? '#f9ab00' : 'none'} color={sheet.starred ? '#f9ab00' : '#5f6368'} />
          </button>
          <span className="ow-saved-pill ow-hide-mobile">
            <Check size={14} color="#188038" /> Uloženo · vzorce aktivní
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button className="ow-btn ow-btn-sm" onClick={exportCsv}>
            <Download size={15} /> Export CSV
          </button>
        </div>
      </div>

      {/* Spreadsheet Toolbar */}
      <div className="ow-toolbar" role="toolbar" aria-label="Nástroje tabulky">
        <button
          className={`ow-tool-btn ${activeCell.bold ? 'active' : ''}`}
          onClick={() => updateCell(selectedKey, { bold: !activeCell.bold })}
          title="Tučné"
          aria-label="Tučné"
        >
          <Bold size={16} />
        </button>
        <button
          className={`ow-tool-btn ${activeCell.italic ? 'active' : ''}`}
          onClick={() => updateCell(selectedKey, { italic: !activeCell.italic })}
          title="Kurzíva"
          aria-label="Kurzíva"
        >
          <Italic size={16} />
        </button>
        <div className="ow-tool-sep" />
        <button
          className={`ow-tool-btn ${activeCell.align === 'left' ? 'active' : ''}`}
          onClick={() => updateCell(selectedKey, { align: 'left' })}
          title="Zarovnat vlevo"
          aria-label="Zarovnat vlevo"
        >
          <AlignLeft size={16} />
        </button>
        <button
          className={`ow-tool-btn ${activeCell.align === 'center' ? 'active' : ''}`}
          onClick={() => updateCell(selectedKey, { align: 'center' })}
          title="Na střed"
          aria-label="Zarovnat na střed"
        >
          <AlignCenter size={16} />
        </button>
        <button
          className={`ow-tool-btn ${activeCell.align === 'right' ? 'active' : ''}`}
          onClick={() => updateCell(selectedKey, { align: 'right' })}
          title="Zarovnat vpravo"
          aria-label="Zarovnat vpravo"
        >
          <AlignRight size={16} />
        </button>
        <div className="ow-tool-sep" />

        <select
          className="ow-tool-select"
          value={activeCell.format || 'general'}
          onChange={(e) => updateCell(selectedKey, { format: e.target.value as CellFormat })}
          aria-label="Formát čísla"
        >
          <option value="general">Obecné</option>
          <option value="number">Číslo (1 234,56)</option>
          <option value="currency">Měna (Kč)</option>
          <option value="percent">Procenta (%)</option>
        </select>

        <label className="ow-tool-btn" title="Výplň buňky" style={{ cursor: 'pointer' }}>
          <span
            style={{
              width: 14,
              height: 14,
              borderRadius: 3,
              border: '1px solid #5f6368',
              background: activeCell.bg || '#ffffff',
            }}
          />
          <span>Výplň</span>
          <input
            type="color"
            value={activeCell.bg || '#ffffff'}
            onChange={(e) => updateCell(selectedKey, { bg: e.target.value })}
            style={{ width: 0, height: 0, opacity: 0, position: 'absolute' }}
          />
        </label>

        <label className="ow-tool-btn" title="Barva textu" style={{ cursor: 'pointer' }}>
          <span style={{ fontWeight: 700, color: activeCell.color || '#202124' }}>A</span>
          <input
            type="color"
            value={activeCell.color || '#202124'}
            onChange={(e) => updateCell(selectedKey, { color: e.target.value })}
            style={{ width: 0, height: 0, opacity: 0, position: 'absolute' }}
          />
        </label>

        <div className="ow-tool-sep" />
        <button
          className="ow-tool-btn"
          onClick={() => updateTab((t) => ({ ...t, rows: t.rows + 5 }))}
        >
          <Plus size={14} /> +5 řádků
        </button>
        <button
          className="ow-tool-btn"
          onClick={() => updateTab((t) => ({ ...t, cols: Math.min(26, t.cols + 2) }))}
        >
          <Plus size={14} /> +2 sloupce
        </button>
        <button
          className="ow-tool-btn"
          onClick={() => updateCell(selectedKey, { raw: '', bg: undefined, color: undefined, bold: false, italic: false })}
          title="Vyčistit buňku"
        >
          <Eraser size={15} /> Vyčistit
        </button>
      </div>

      {/* Formula Bar */}
      <div className="ow-formula-bar">
        <div className="ow-cell-ref-box">{selectedKey}</div>
        <span className="ow-fx-label">fx</span>
        <input
          className="ow-formula-input"
          value={activeCell.raw}
          placeholder="Zadejte hodnotu nebo vzorec, např. =SUM(B2:B6) nebo =IF(D2>=0,&quot;OK&quot;,&quot;Pozor&quot;)"
          onChange={(e) => updateCell(selectedKey, { raw: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              moveSelection(1, 0);
            }
          }}
          aria-label="Řádek vzorců"
        />
      </div>

      {/* Interactive Grid */}
      <div
        className="ow-sheet-grid-wrap"
        tabIndex={0}
        onKeyDown={handleGridKeyDown}
        aria-label="Mřížka tabulky"
      >
        <table className="ow-sheet-table">
          <thead>
            <tr>
              <th className="ow-sheet-corner" />
              {Array.from({ length: activeTab.cols }).map((_, c) => (
                <th key={c} className={`ow-sheet-th ${selected.col === c ? 'selected' : ''}`}>
                  {colIndexToLetter(c)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: activeTab.rows }).map((_, r) => (
              <tr key={r}>
                <td className={`ow-sheet-row-head ${selected.row === r ? 'selected' : ''}`}>
                  {r + 1}
                </td>
                {Array.from({ length: activeTab.cols }).map((__, c) => {
                  const k = cellKey(r, c);
                  const cell = activeTab.cells[k];
                  const isActive = selected.row === r && selected.col === c;
                  const evaluated = evaluateCell(k, activeTab.cells);
                  const display = formatCellValue(evaluated, cell?.format);

                  return (
                    <td
                      key={k}
                      className={`ow-sheet-cell ${isActive ? 'active' : ''}`}
                      style={{
                        fontWeight: cell?.bold ? 600 : 400,
                        fontStyle: cell?.italic ? 'italic' : 'normal',
                        textAlign:
                          cell?.align || (typeof evaluated === 'number' ? 'right' : 'left'),
                        background: cell?.bg || undefined,
                        color: cell?.color || undefined,
                      }}
                      onClick={() => {
                        setSelected({ row: r, col: c });
                        setEditing(false);
                      }}
                      onDoubleClick={() => {
                        setSelected({ row: r, col: c });
                        setEditing(true);
                      }}
                    >
                      {isActive && editing ? (
                        <input
                          autoFocus
                          className="ow-sheet-cell-input"
                          value={cell?.raw || ''}
                          onChange={(e) => updateCell(k, { raw: e.target.value })}
                          onBlur={() => setEditing(false)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              setEditing(false);
                              moveSelection(1, 0);
                            } else if (e.key === 'Tab') {
                              e.preventDefault();
                              setEditing(false);
                              moveSelection(0, 1);
                            } else if (e.key === 'Escape') {
                              setEditing(false);
                            }
                          }}
                        />
                      ) : (
                        display
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Bottom Sheet Tabs & Live Column Stats */}
      <div className="ow-sheet-tabs-bar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button className="ow-tool-btn" onClick={addTab} title="Přidat nový list">
            <Plus size={15} /> Nový list
          </button>
          {sheet.tabs.map((t) => (
            <div key={t.id} style={{ display: 'inline-flex', alignItems: 'center' }}>
              <button
                className={`ow-sheet-tab ${t.id === activeTab.id ? 'active' : ''}`}
                onClick={() => {
                  setActiveTabId(t.id);
                  setSelected({ row: 0, col: 0 });
                }}
                onDoubleClick={() => renameTab(t.id)}
                title="Dvojklikem přejmenujete list"
              >
                {t.name}
              </button>
              {sheet.tabs.length > 1 && t.id === activeTab.id && (
                <button
                  className="ow-icon-btn"
                  style={{ width: 24, height: 24 }}
                  onClick={() => deleteTab(t.id)}
                  title="Smazat list"
                  aria-label="Smazat list"
                >
                  <Trash2 size={13} />
                </button>
              )}
            </div>
          ))}
        </div>

        <div style={{ fontSize: 12, color: '#5f6368', whiteSpace: 'nowrap' }}>
          Sloupec {colIndexToLetter(selected.col)}: Počet čísel <strong>{colStats.count}</strong> · Součet{' '}
          <strong>{formatCellValue(colStats.sum, 'number')}</strong> · Průměr{' '}
          <strong>{formatCellValue(colStats.avg, 'number')}</strong>
        </div>
      </div>
    </div>
  );
};
