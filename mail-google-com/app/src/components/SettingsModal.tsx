import React, { useRef } from 'react';
import { Download, Keyboard, RotateCcw, Upload, X } from 'lucide-react';
import { DensityMode, ReadingPaneMode, WorkspaceSettings, WorkspaceState } from '../types';
import { downloadFile } from '../utils/storage';

interface SettingsModalProps {
  open: boolean;
  initialTab?: 'general' | 'shortcuts';
  settings: WorkspaceSettings;
  fullState: WorkspaceState;
  onClose: () => void;
  onUpdateSettings: (next: WorkspaceSettings) => void;
  onImportState: (state: WorkspaceState) => void;
  onResetDemo: () => void;
}

const SHORTCUTS: Array<[string, string]> = [
  ['c', 'Napsat novou zprávu'],
  ['/', 'Přejít do vyhledávání'],
  ['j / k', 'Další / předchozí konverzace'],
  ['e', 'Archivovat otevřenou nebo vybrané zprávy'],
  ['s', 'Přidat nebo odebrat hvězdičku'],
  ['#', 'Přesunout do koše'],
  ['Esc', 'Zavřít okno nebo zrušit výběr'],
  ['?', 'Zobrazit přehled klávesových zkratek'],
];

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  initialTab = 'general',
  settings,
  fullState,
  onClose,
  onUpdateSettings,
  onImportState,
  onResetDemo,
}) => {
  const [tab, setTab] = React.useState<'general' | 'shortcuts'>(initialTab);
  const fileRef = useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    if (open) setTab(initialTab);
  }, [open, initialTab]);

  if (!open) return null;

  const handleExportJson = () => {
    downloadFile(
      `openmail-workspace-zaloha-${new Date().toISOString().slice(0, 10)}.json`,
      JSON.stringify(fullState, null, 2),
      'application/json;charset=utf-8'
    );
  };

  const handleImportFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result)) as WorkspaceState;
        if (Array.isArray(parsed.threads) && Array.isArray(parsed.workspaces)) {
          onImportState(parsed);
          onClose();
        }
      } catch {
        // Invalid JSON ignored gracefully
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card"
        role="dialog"
        aria-modal="true"
        aria-label="Nastavení OpenMail Workspace"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <h2 className="modal-title">Nastavení OpenMail</h2>
          <button type="button" className="icon-btn sm" aria-label="Zavřít" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        <div
          style={{
            display: 'flex',
            gap: 8,
            padding: '10px 20px',
            borderBottom: '1px solid var(--color-border-subtle)',
          }}
        >
          <button
            type="button"
            className={`chip ${tab === 'general' ? 'active' : ''}`}
            onClick={() => setTab('general')}
          >
            Vzhled a data
          </button>
          <button
            type="button"
            className={`chip ${tab === 'shortcuts' ? 'active' : ''}`}
            onClick={() => setTab('shortcuts')}
          >
            <Keyboard size={13} /> Klávesové zkratky
          </button>
        </div>

        <div className="modal-body">
          {tab === 'general' ? (
            <>
              <div>
                <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 6 }}>
                  Hustota seznamu zpráv
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {(
                    [
                      ['default', 'Výchozí'],
                      ['comfortable', 'Pohodlná'],
                      ['compact', 'Kompaktní'],
                    ] as Array<[DensityMode, string]>
                  ).map(([val, lbl]) => (
                    <button
                      key={val}
                      type="button"
                      className={`chip ${settings.density === val ? 'active' : ''}`}
                      onClick={() => onUpdateSettings({ ...settings, density: val })}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 6 }}>
                  Podokno čtení (desktop)
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {(
                    [
                      ['right', 'Rozděleno vpravo'],
                      ['bottom', 'Rozděleno dole'],
                      ['none', 'Bez rozdělení'],
                    ] as Array<[ReadingPaneMode, string]>
                  ).map(([val, lbl]) => (
                    <button
                      key={val}
                      type="button"
                      className={`chip ${settings.readingPane === val ? 'active' : ''}`}
                      onClick={() => onUpdateSettings({ ...settings, readingPane: val })}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label
                  style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 500 }}
                >
                  <input
                    type="checkbox"
                    className="checkbox-input"
                    checked={settings.darkMode}
                    onChange={(e) =>
                      onUpdateSettings({ ...settings, darkMode: e.target.checked })
                    }
                  />
                  Tmavý režim rozhraní
                </label>
              </div>

              <div>
                <label
                  htmlFor="settings-signature"
                  style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 6 }}
                >
                  Podpis e-mailu
                </label>
                <textarea
                  id="settings-signature"
                  className="field-textarea"
                  rows={3}
                  value={settings.signature}
                  onChange={(e) => onUpdateSettings({ ...settings, signature: e.target.value })}
                />
              </div>

              <div>
                <label
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    fontSize: 13,
                    fontWeight: 600,
                    marginBottom: 6,
                  }}
                >
                  <input
                    type="checkbox"
                    className="checkbox-input"
                    checked={settings.autoReplyEnabled}
                    onChange={(e) =>
                      onUpdateSettings({ ...settings, autoReplyEnabled: e.target.checked })
                    }
                  />
                  Automatická odpověď v nepřítomnosti
                </label>
                {settings.autoReplyEnabled && (
                  <textarea
                    className="field-textarea"
                    rows={2}
                    value={settings.autoReplyText}
                    onChange={(e) =>
                      onUpdateSettings({ ...settings, autoReplyText: e.target.value })
                    }
                  />
                )}
              </div>

              <div
                style={{
                  borderTop: '1px solid var(--color-border-subtle)',
                  paddingTop: 14,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <div style={{ fontSize: 13, fontWeight: 600 }}>
                  Otevřená přenositelnost dat (bez závislosti na cloudu)
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button type="button" className="btn btn-sm" onClick={handleExportJson}>
                    <Download size={14} /> Exportovat workspace (JSON)
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => fileRef.current?.click()}
                  >
                    <Upload size={14} /> Importovat zálohu
                  </button>
                  <button type="button" className="btn btn-danger btn-sm" onClick={onResetDemo}>
                    <RotateCcw size={14} /> Obnovit ukázková data
                  </button>
                  <input
                    ref={fileRef}
                    type="file"
                    accept="application/json"
                    style={{ display: 'none' }}
                    onChange={handleImportFile}
                  />
                </div>
              </div>
            </>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {SHORTCUTS.map(([key, desc]) => (
                <div
                  key={key}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '8px 10px',
                    borderRadius: 'var(--radius-sm)',
                    background: 'var(--color-canvas)',
                  }}
                >
                  <span style={{ fontSize: 13 }}>{desc}</span>
                  <kbd
                    style={{
                      padding: '2px 8px',
                      borderRadius: 4,
                      border: '1px solid var(--color-border)',
                      background: 'var(--color-surface)',
                      fontSize: 12,
                      fontWeight: 600,
                    }}
                  >
                    {key}
                  </kbd>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="modal-footer">
          <button type="button" className="btn btn-primary" onClick={onClose}>
            Hotovo
          </button>
        </div>
      </div>
    </div>
  );
};
