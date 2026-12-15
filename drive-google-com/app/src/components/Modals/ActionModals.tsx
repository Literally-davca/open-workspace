import React, { useState } from 'react';
import { X, Folder, Check, Download, Upload, RotateCcw } from 'lucide-react';
import { DriveItem, FOLDER_COLORS } from '../../types/drive';

/* ==================== TEXT PROMPT MODAL (Create Folder / Rename) ==================== */
interface NameModalProps {
  title: string;
  label: string;
  initialValue: string;
  confirmLabel: string;
  showColorPicker?: boolean;
  initialColor?: string;
  onClose: () => void;
  onConfirm: (name: string, color?: string) => void;
}

export const NameModal: React.FC<NameModalProps> = ({
  title,
  label,
  initialValue,
  confirmLabel,
  showColorPicker,
  initialColor = '#5f6368',
  onClose,
  onConfirm,
}) => {
  const [value, setValue] = useState(initialValue);
  const [color, setColor] = useState(initialColor);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = value.trim();
    if (!trimmed) return;
    onConfirm(trimmed, color);
  };

  return (
    <div className="od-modal-overlay" role="dialog" aria-modal="true" aria-label={title}>
      <form className="od-modal" onSubmit={handleSubmit}>
        <div className="od-modal-head">
          <h2 className="od-modal-title">{title}</h2>
          <button type="button" className="od-icon-btn od-icon-btn-sm" onClick={onClose} aria-label="Zavřít">
            <X size={18} />
          </button>
        </div>
        <div className="od-modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div>
            <label htmlFor="od-name-input" style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 6 }}>
              {label}
            </label>
            <input
              id="od-name-input"
              autoFocus
              type="text"
              className="od-input"
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
          </div>
          {showColorPicker && (
            <div>
              <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 8 }}>Barva složky</div>
              <div style={{ display: 'flex', gap: 8 }}>
                {FOLDER_COLORS.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    className={`od-color-dot ${color === c.hex ? 'is-active' : ''}`}
                    style={{ background: c.hex, width: 24, height: 24 }}
                    title={c.label}
                    aria-label={c.label}
                    onClick={() => setColor(c.hex)}
                  />
                ))}
              </div>
            </div>
          )}
        </div>
        <div className="od-modal-foot">
          <button type="button" className="od-btn od-btn-secondary" onClick={onClose}>
            Zrušit
          </button>
          <button type="submit" className="od-btn od-btn-primary" disabled={!value.trim()}>
            {confirmLabel}
          </button>
        </div>
      </form>
    </div>
  );
};

/* ==================== MOVE TO FOLDER MODAL ==================== */
interface MoveModalProps {
  movingIds: string[];
  folders: DriveItem[];
  workspaceName: string;
  onClose: () => void;
  onMove: (targetFolderId: string | null) => void;
}

export const MoveModal: React.FC<MoveModalProps> = ({
  movingIds,
  folders,
  workspaceName,
  onClose,
  onMove,
}) => {
  const [selectedTarget, setSelectedTarget] = useState<string | null>(null);
  const availableFolders = folders.filter((f) => !movingIds.includes(f.id));

  return (
    <div className="od-modal-overlay" role="dialog" aria-modal="true" aria-label="Přesunout položky">
      <div className="od-modal">
        <div className="od-modal-head">
          <h2 className="od-modal-title">Přesunout ({movingIds.length})</h2>
          <button type="button" className="od-icon-btn od-icon-btn-sm" onClick={onClose} aria-label="Zavřít">
            <X size={18} />
          </button>
        </div>

        <div className="od-modal-body">
          <div style={{ fontSize: 13, color: 'var(--od-ink-secondary)', marginBottom: 10 }}>
            Vyberte cílovou složku v prostoru <strong>{workspaceName}</strong>:
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <button
              type="button"
              className={`od-ws-option ${selectedTarget === null ? 'is-active' : ''}`}
              onClick={() => setSelectedTarget(null)}
            >
              <Folder size={18} color="var(--od-accent)" />
              <span style={{ flex: 1, fontWeight: 500 }}>Kořen disku ({workspaceName})</span>
              {selectedTarget === null && <Check size={15} color="var(--od-accent)" />}
            </button>
            {availableFolders.map((f) => (
              <button
                key={f.id}
                type="button"
                className={`od-ws-option ${selectedTarget === f.id ? 'is-active' : ''}`}
                onClick={() => setSelectedTarget(f.id)}
              >
                <Folder size={18} fill={f.folderColor || '#5f6368'} color={f.folderColor || '#5f6368'} />
                <span style={{ flex: 1, fontWeight: 500 }}>{f.name}</span>
                {selectedTarget === f.id && <Check size={15} color="var(--od-accent)" />}
              </button>
            ))}
          </div>
        </div>

        <div className="od-modal-foot">
          <button type="button" className="od-btn od-btn-secondary" onClick={onClose}>
            Zrušit
          </button>
          <button type="button" className="od-btn od-btn-primary" onClick={() => onMove(selectedTarget)}>
            Přesunout sem
          </button>
        </div>
      </div>
    </div>
  );
};

/* ==================== CREATE WORKSPACE MODAL ==================== */
interface CreateWorkspaceModalProps {
  onClose: () => void;
  onCreate: (name: string, description: string, accent: string, isTeam: boolean) => void;
}

export const CreateWorkspaceModal: React.FC<CreateWorkspaceModalProps> = ({ onClose, onCreate }) => {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [accent, setAccent] = useState('#1a73e8');
  const [isTeam, setIsTeam] = useState(true);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    onCreate(name.trim(), description.trim() || 'Otevřený sdílený pracovní prostor.', accent, isTeam);
  };

  return (
    <div className="od-modal-overlay" role="dialog" aria-modal="true" aria-label="Nový pracovní prostor">
      <form className="od-modal" onSubmit={handleSubmit}>
        <div className="od-modal-head">
          <h2 className="od-modal-title">Nový pracovní prostor</h2>
          <button type="button" className="od-icon-btn od-icon-btn-sm" onClick={onClose} aria-label="Zavřít">
            <X size={18} />
          </button>
        </div>
        <div className="od-modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div>
            <label htmlFor="od-ws-name" style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 6 }}>
              Název prostoru
            </label>
            <input
              id="od-ws-name"
              autoFocus
              type="text"
              className="od-input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Např. Marketing, Klientské zakázky, Rodina…"
            />
          </div>
          <div>
            <label htmlFor="od-ws-desc" style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 6 }}>
              Popis
            </label>
            <textarea
              id="od-ws-desc"
              className="od-desc-input"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="K čemu tento prostor slouží?"
            />
          </div>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13.5, cursor: 'pointer' }}>
            <input
              type="checkbox"
              className="od-checkbox"
              checked={isTeam}
              onChange={(e) => setIsTeam(e.target.checked)}
            />
            <span>Týmový sdílený prostor (pro více spolupracovníků)</span>
          </label>
          <div>
            <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 8 }}>Barva prostoru</div>
            <div style={{ display: 'flex', gap: 8 }}>
              {['#1a73e8', '#188038', '#00897b', '#e37400', '#7b1fa2', '#d93025'].map((hex) => (
                <button
                  key={hex}
                  type="button"
                  className={`od-color-dot ${accent === hex ? 'is-active' : ''}`}
                  style={{ background: hex, width: 24, height: 24 }}
                  aria-label={`Barva ${hex}`}
                  onClick={() => setAccent(hex)}
                />
              ))}
            </div>
          </div>
        </div>
        <div className="od-modal-foot">
          <button type="button" className="od-btn od-btn-secondary" onClick={onClose}>
            Zrušit
          </button>
          <button type="submit" className="od-btn od-btn-primary" disabled={!name.trim()}>
            Vytvořit prostor
          </button>
        </div>
      </form>
    </div>
  );
};

/* ==================== SHORTCUTS MODAL ==================== */
export const ShortcutsModal: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const rows = [
    ['/', 'Zaostřit vyhledávání'],
    ['N', 'Otevřít nabídku + Nový'],
    ['F', 'Vytvořit novou složku'],
    ['V', 'Přepnout zobrazení (Seznam / Mřížka)'],
    ['I', 'Zobrazit nebo skrýt panel Podrobností'],
    ['Delete', 'Přesunout vybrané položky do koše'],
    ['Esc', 'Zavřít okno nebo zrušit výběr'],
  ];

  return (
    <div className="od-modal-overlay" role="dialog" aria-modal="true" aria-label="Klávesové zkratky">
      <div className="od-modal">
        <div className="od-modal-head">
          <h2 className="od-modal-title">Klávesové zkratky</h2>
          <button type="button" className="od-icon-btn od-icon-btn-sm" onClick={onClose} aria-label="Zavřít">
            <X size={18} />
          </button>
        </div>
        <div className="od-modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {rows.map(([key, desc]) => (
            <div
              key={key}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                paddingBottom: 8,
                borderBottom: '1px solid var(--od-border-subtle)',
              }}
            >
              <span>{desc}</span>
              <kbd
                style={{
                  fontFamily: 'var(--od-font-mono)',
                  fontSize: 12,
                  padding: '3px 8px',
                  borderRadius: 6,
                  background: 'var(--od-surface-subtle)',
                  border: '1px solid var(--od-border)',
                }}
              >
                {key}
              </kbd>
            </div>
          ))}
        </div>
        <div className="od-modal-foot">
          <button type="button" className="od-btn od-btn-primary" onClick={onClose}>
            Rozumím
          </button>
        </div>
      </div>
    </div>
  );
};

/* ==================== BACKUP & PORTABILITY MODAL ==================== */
export const BackupModal: React.FC<{
  onClose: () => void;
  onExport: () => void;
  onImport: (file: File) => void;
  onReset: () => void;
}> = ({ onClose, onExport, onImport, onReset }) => {
  return (
    <div className="od-modal-overlay" role="dialog" aria-modal="true" aria-label="Záloha a přenos dat">
      <div className="od-modal">
        <div className="od-modal-head">
          <h2 className="od-modal-title">Otevřený pracovní prostor — Záloha dat</h2>
          <button type="button" className="od-icon-btn od-icon-btn-sm" onClick={onClose} aria-label="Zavřít">
            <X size={18} />
          </button>
        </div>
        <div className="od-modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <p style={{ margin: 0, fontSize: 13.5, color: 'var(--od-ink-secondary)' }}>
            OpenDrive ukládá vaše dokumenty, tabulky, prezentace i nahrané soubory lokálně přímo ve vašem
            prohlížeči (IndexedDB + LocalStorage) bez posílání dat cizím serverům.
          </p>
          <button type="button" className="od-btn od-btn-primary" onClick={onExport}>
            <Download size={16} />
            <span>Stáhnout kompletní zálohu (.json)</span>
          </button>
          <label className="od-btn od-btn-secondary" style={{ cursor: 'pointer' }}>
            <Upload size={16} />
            <span>Načíst zálohu ze souboru (.json)</span>
            <input
              type="file"
              accept="application/json,.json"
              style={{ display: 'none' }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) {
                  onImport(f);
                  onClose();
                }
                e.target.value = '';
              }}
            />
          </label>
          <div className="od-menu-sep" />
          <button
            type="button"
            className="od-btn od-btn-secondary"
            onClick={() => {
              onReset();
              onClose();
            }}
          >
            <RotateCcw size={15} />
            <span>Obnovit výchozí ukázkový obsah</span>
          </button>
        </div>
        <div className="od-modal-foot">
          <button type="button" className="od-btn od-btn-secondary" onClick={onClose}>
            Zavřít
          </button>
        </div>
      </div>
    </div>
  );
};
