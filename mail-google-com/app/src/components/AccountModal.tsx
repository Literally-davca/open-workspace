import React, { useState } from 'react';
import { Check, Plus, Server, ShieldCheck, X } from 'lucide-react';
import { WorkspaceProfile } from '../types';
import { getInitials } from '../utils/storage';

interface AccountModalProps {
  open: boolean;
  workspaces: WorkspaceProfile[];
  activeWorkspaceId: string;
  onClose: () => void;
  onSwitchWorkspace: (id: string) => void;
  onAddWorkspace: (ws: Omit<WorkspaceProfile, 'id'>) => void;
}

const AVATAR_COLORS = ['#1a73e8', '#188038', '#8430ce', '#e37400', '#00897b'];

export const AccountModal: React.FC<AccountModalProps> = ({
  open,
  workspaces,
  activeWorkspaceId,
  onClose,
  onSwitchWorkspace,
  onAddWorkspace,
}) => {
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [org, setOrg] = useState('');
  const [protocol, setProtocol] = useState<'local' | 'jmap' | 'imap'>('jmap');
  const [serverUrl, setServerUrl] = useState('');

  if (!open) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !email.trim()) return;
    onAddWorkspace({
      name: name.trim(),
      email: email.trim(),
      org: org.trim() || `${name.trim()} Workspace`,
      protocol,
      serverUrl: serverUrl.trim() || undefined,
      avatarColor: AVATAR_COLORS[workspaces.length % AVATAR_COLORS.length],
      storageUsedGb: 0.1,
      storageTotalGb: 25,
    });
    setName('');
    setEmail('');
    setOrg('');
    setServerUrl('');
    setAdding(false);
    onClose();
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card"
        role="dialog"
        aria-modal="true"
        aria-label="Správa účtů a otevřených pracovních prostorů"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <h2 className="modal-title">Open Workspace účty</h2>
          <button
            type="button"
            className="icon-btn sm"
            aria-label="Zavřít"
            onClick={onClose}
          >
            <X size={18} />
          </button>
        </div>

        <div className="modal-body">
          <div
            style={{
              display: 'flex',
              alignItems: 'flex-start',
              gap: 10,
              padding: 12,
              borderRadius: 'var(--radius-md)',
              background: 'var(--color-primary-soft)',
              color: 'var(--color-text)',
              fontSize: 13,
            }}
          >
            <ShieldCheck size={18} color="var(--color-primary)" style={{ flexShrink: 0, marginTop: 1 }} />
            <div>
              <strong>Otevřený lokální režim:</strong> Všechna data zůstávají ve vašem prohlížeči
              bez závislosti na účtu jednoho poskytovatele. Můžete vytvořit více oddělených pracovních prostorů
              nebo si připravit profil pro vlastní JMAP / IMAP server.
            </div>
          </div>

          {!adding ? (
            <>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {workspaces.map((ws) => {
                  const isActive = ws.id === activeWorkspaceId;
                  return (
                    <button
                      key={ws.id}
                      type="button"
                      className="card-item"
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 12,
                        textAlign: 'left',
                        borderColor: isActive ? 'var(--color-primary)' : undefined,
                        background: isActive ? 'var(--color-primary-soft)' : undefined,
                      }}
                      onClick={() => {
                        onSwitchWorkspace(ws.id);
                        onClose();
                      }}
                    >
                      <div className="msg-avatar" style={{ background: ws.avatarColor }}>
                        {getInitials(ws.name)}
                      </div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontWeight: 600 }}>{ws.org}</div>
                        <div style={{ fontSize: 12, color: 'var(--color-text-secondary)' }}>
                          {ws.name} · {ws.email}
                        </div>
                        <div style={{ fontSize: 11, color: 'var(--color-text-muted)', marginTop: 2 }}>
                          Protokol: {ws.protocol.toUpperCase()}
                          {ws.serverUrl ? ` · ${ws.serverUrl}` : ''}
                        </div>
                      </div>
                      {isActive && <Check size={18} color="var(--color-primary)" />}
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                className="btn"
                style={{ alignSelf: 'flex-start' }}
                onClick={() => setAdding(true)}
              >
                <Plus size={16} /> Přidat nový pracovní prostor / účet
              </button>
            </>
          ) : (
            <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div>
                <label style={{ display: 'block', fontSize: 12, marginBottom: 4, fontWeight: 500 }}>
                  Název pracovního prostoru
                </label>
                <input
                  type="text"
                  className="field-input"
                  placeholder="např. Rodinný mail nebo Projekt Alfa"
                  value={org}
                  onChange={(e) => setOrg(e.target.value)}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 12, marginBottom: 4, fontWeight: 500 }}>
                  Jméno uživatele *
                </label>
                <input
                  type="text"
                  className="field-input"
                  placeholder="např. Jan Svoboda"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 12, marginBottom: 4, fontWeight: 500 }}>
                  E-mailová adresa *
                </label>
                <input
                  type="email"
                  className="field-input"
                  placeholder="jan@moje-domena.cz"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                />
              </div>
              <div style={{ display: 'flex', gap: 10 }}>
                <div style={{ flex: 1 }}>
                  <label style={{ display: 'block', fontSize: 12, marginBottom: 4, fontWeight: 500 }}>
                    Otevřený protokol
                  </label>
                  <select
                    className="field-select"
                    value={protocol}
                    onChange={(e) => setProtocol(e.target.value as 'local' | 'jmap' | 'imap')}
                  >
                    <option value="local">Lokální prohlížeč (offline)</option>
                    <option value="jmap">JMAP (moderní open standard)</option>
                    <option value="imap">IMAP / SMTP</option>
                  </select>
                </div>
                {protocol !== 'local' && (
                  <div style={{ flex: 1.4 }}>
                    <label style={{ display: 'block', fontSize: 12, marginBottom: 4, fontWeight: 500 }}>
                      Adresa serveru
                    </label>
                    <input
                      type="text"
                      className="field-input"
                      placeholder="https://jmap.moje-domena.cz"
                      value={serverUrl}
                      onChange={(e) => setServerUrl(e.target.value)}
                    />
                  </div>
                )}
              </div>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  fontSize: 12,
                  color: 'var(--color-text-secondary)',
                }}
              >
                <Server size={14} /> Poznámka: Ve statickém režimu se nový prostor ukládá lokálně a
                slouží jako připravený profil.
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => setAdding(false)}
                >
                  Zpět
                </button>
                <button type="submit" className="btn btn-primary">
                  Vytvořit prostor
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
