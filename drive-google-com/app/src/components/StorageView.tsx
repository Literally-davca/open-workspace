import React, { useRef } from 'react';
import { Download, Upload, RotateCcw, Trash2, ShieldCheck } from 'lucide-react';
import { DriveItem } from '../types/drive';
import { FileTypeIcon } from './FileIcons';
import { formatBytes, formatDateCs } from '../utils/format';

interface StorageViewProps {
  items: DriveItem[];
  quotaBytes: number;
  onExportBackup: () => void;
  onImportBackup: (file: File) => void;
  onResetDemo: () => void;
  onOpenItem: (item: DriveItem) => void;
  onTrashItem: (id: string) => void;
}

export const StorageView: React.FC<StorageViewProps> = ({
  items,
  quotaBytes,
  onExportBackup,
  onImportBackup,
  onResetDemo,
  onOpenItem,
  onTrashItem,
}) => {
  const importRef = useRef<HTMLInputElement>(null);

  const activeFiles = items.filter((i) => i.kind !== 'folder');
  const totalUsed = activeFiles.reduce((acc, i) => acc + (i.size || 0), 0);

  const docsBytes = activeFiles
    .filter((i) => i.kind === 'doc' || i.kind === 'note')
    .reduce((a, b) => a + b.size, 0);
  const sheetsBytes = activeFiles
    .filter((i) => i.kind === 'sheet')
    .reduce((a, b) => a + b.size, 0);
  const slidesBytes = activeFiles
    .filter((i) => i.kind === 'slide')
    .reduce((a, b) => a + b.size, 0);
  const mediaBytes = activeFiles
    .filter((i) => ['image', 'pdf', 'audio', 'video', 'code', 'file'].includes(i.kind))
    .reduce((a, b) => a + b.size, 0);

  const pct = (val: number) => (totalUsed > 0 ? Math.max(val > 0 ? 4 : 0, (val / totalUsed) * 100) : 0);

  const largestFiles = [...activeFiles]
    .filter((i) => !i.trashed)
    .sort((a, b) => b.size - a.size)
    .slice(0, 12);

  return (
    <div>
      <div className="od-storage-overview">
        <div className="od-panel-card">
          <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--od-ink-secondary)' }}>
            Využití lokálního prostoru
          </div>
          <div style={{ fontSize: 28, fontWeight: 700, marginTop: 4, fontVariantNumeric: 'tabular-nums' }}>
            {formatBytes(totalUsed)}{' '}
            <span style={{ fontSize: 14, fontWeight: 400, color: 'var(--od-ink-secondary)' }}>
              z {formatBytes(quotaBytes)}
            </span>
          </div>

          <div className="od-stacked-bar">
            <div style={{ width: `${pct(docsBytes)}%`, background: 'var(--od-doc)' }} />
            <div style={{ width: `${pct(sheetsBytes)}%`, background: 'var(--od-sheet)' }} />
            <div style={{ width: `${pct(slidesBytes)}%`, background: 'var(--od-slide)' }} />
            <div style={{ width: `${pct(mediaBytes)}%`, background: 'var(--od-pdf)' }} />
          </div>

          <div className="od-legend">
            <span className="od-legend-item">
              <span className="od-legend-swatch" style={{ background: 'var(--od-doc)' }} />
              Dokumenty & Poznámky ({formatBytes(docsBytes)})
            </span>
            <span className="od-legend-item">
              <span className="od-legend-swatch" style={{ background: 'var(--od-sheet)' }} />
              Tabulky ({formatBytes(sheetsBytes)})
            </span>
            <span className="od-legend-item">
              <span className="od-legend-swatch" style={{ background: 'var(--od-slide)' }} />
              Prezentace ({formatBytes(slidesBytes)})
            </span>
            <span className="od-legend-item">
              <span className="od-legend-swatch" style={{ background: 'var(--od-pdf)' }} />
              Média & ostatní ({formatBytes(mediaBytes)})
            </span>
          </div>
        </div>

        <div className="od-panel-card">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
            <ShieldCheck size={18} color="var(--od-success)" />
            <strong style={{ fontSize: 15 }}>Otevřená přenositelnost dat</strong>
          </div>
          <p style={{ margin: '0 0 14px', fontSize: 13, color: 'var(--od-ink-secondary)' }}>
            Váš pracovní prostor není zamčený v cizím cloudu. Kdykoliv si můžete stáhnout kompletní
            JSON zálohu všech prostorů, složek, dokumentů a tabulek nebo ji obnovit na jiném zařízení.
          </p>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            <button type="button" className="od-btn od-btn-primary od-btn-sm" onClick={onExportBackup}>
              <Download size={14} />
              <span>Exportovat zálohu (.json)</span>
            </button>
            <button
              type="button"
              className="od-btn od-btn-secondary od-btn-sm"
              onClick={() => importRef.current?.click()}
            >
              <Upload size={14} />
              <span>Obnovit ze zálohy</span>
            </button>
            <button type="button" className="od-btn od-btn-secondary od-btn-sm" onClick={onResetDemo}>
              <RotateCcw size={14} />
              <span>Obnovit ukázková data</span>
            </button>
            <input
              ref={importRef}
              type="file"
              accept="application/json,.json"
              style={{ display: 'none' }}
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) onImportBackup(file);
                e.target.value = '';
              }}
            />
          </div>
        </div>
      </div>

      <div className="od-section-label">Největší soubory v pracovních prostorech</div>
      <table className="od-table">
        <thead>
          <tr>
            <th className="od-col-name">Soubor</th>
            <th className="od-col-modified">Upraveno</th>
            <th className="od-col-size">Velikost</th>
            <th className="od-col-actions" aria-label="Akce" />
          </tr>
        </thead>
        <tbody>
          {largestFiles.map((file) => (
            <tr key={file.id} className="od-row" onClick={() => onOpenItem(file)}>
              <td className="od-col-name">
                <div className="od-name-cell">
                  <FileTypeIcon kind={file.kind} size={18} />
                  <span className="od-name-text">{file.name}</span>
                </div>
              </td>
              <td className="od-col-modified">{formatDateCs(file.modifiedAt)}</td>
              <td className="od-col-size">{formatBytes(file.size)}</td>
              <td className="od-col-actions" onClick={(e) => e.stopPropagation()}>
                <button
                  type="button"
                  className="od-icon-btn od-icon-btn-sm"
                  title="Přesunout do koše"
                  aria-label="Přesunout do koše"
                  onClick={() => onTrashItem(file.id)}
                >
                  <Trash2 size={15} color="var(--od-danger)" />
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};
