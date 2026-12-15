import React, { useState } from 'react';
import { X, Link2, UserPlus, Lock, Globe, Edit3, Trash2, Check } from 'lucide-react';
import { CollaboratorRole, DriveItem, ShareAccess } from '../../types/drive';
import { generateId } from '../../utils/format';

interface ShareModalProps {
  item: DriveItem;
  onClose: () => void;
  onUpdateShare: (
    id: string,
    access: ShareAccess,
    collaborators: DriveItem['collaborators']
  ) => void;
  onCopyLink: (item: DriveItem) => void;
}

const AVATAR_PALETTE = ['#1a73e8', '#188038', '#e37400', '#7b1fa2', '#00897b', '#c5221f'];

export const ShareModal: React.FC<ShareModalProps> = ({
  item,
  onClose,
  onUpdateShare,
  onCopyLink,
}) => {
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<CollaboratorRole>('editor');
  const [access, setAccess] = useState<ShareAccess>(item.shareAccess);
  const [collaborators, setCollaborators] = useState(item.collaborators);
  const [copied, setCopied] = useState(false);

  const handleInvite = (e: React.FormEvent) => {
    e.preventDefault();
    const email = inviteEmail.trim().toLowerCase();
    if (!email || !email.includes('@')) return;
    if (collaborators.some((c) => c.email.toLowerCase() === email)) {
      setInviteEmail('');
      return;
    }
    const nameGuess = email
      .split('@')[0]
      .replace(/[._-]+/g, ' ')
      .replace(/\b\w/g, (m) => m.toUpperCase());
    const next = [
      ...collaborators,
      {
        id: generateId('col'),
        name: nameGuess,
        email,
        role: inviteRole,
        avatarColor: AVATAR_PALETTE[collaborators.length % AVATAR_PALETTE.length],
      },
    ];
    setCollaborators(next);
    onUpdateShare(item.id, access, next);
    setInviteEmail('');
  };

  const handleRoleChange = (colId: string, nextRole: CollaboratorRole) => {
    const next = collaborators.map((c) => (c.id === colId ? { ...c, role: nextRole } : c));
    setCollaborators(next);
    onUpdateShare(item.id, access, next);
  };

  const handleRemove = (colId: string) => {
    const next = collaborators.filter((c) => c.id !== colId);
    setCollaborators(next);
    onUpdateShare(item.id, access, next);
  };

  const handleAccessChange = (nextAccess: ShareAccess) => {
    setAccess(nextAccess);
    onUpdateShare(item.id, nextAccess, collaborators);
  };

  const handleCopy = () => {
    onCopyLink({ ...item, shareAccess: access });
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div className="od-modal-overlay" role="dialog" aria-modal="true" aria-label={`Sdílet ${item.name}`}>
      <div className="od-modal" style={{ maxWidth: 520 }}>
        <div className="od-modal-head">
          <h2 className="od-modal-title" style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            Sdílet „{item.name}“
          </h2>
          <button type="button" className="od-icon-btn od-icon-btn-sm" onClick={onClose} aria-label="Zavřít">
            <X size={18} />
          </button>
        </div>

        <div className="od-modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          <form onSubmit={handleInvite} style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <input
              type="email"
              className="od-input"
              style={{ flex: 1, minWidth: 200 }}
              value={inviteEmail}
              onChange={(e) => setInviteEmail(e.target.value)}
              placeholder="Přidat lidi podle e-mailu (např. jana@tym.cz)…"
              aria-label="E-mail spolupracovníka"
            />
            <select
              className="od-chip-select"
              style={{ height: 40 }}
              value={inviteRole}
              onChange={(e) => setInviteRole(e.target.value as CollaboratorRole)}
              aria-label="Role pozvaného"
            >
              <option value="editor">Editor</option>
              <option value="commenter">Komentátor</option>
              <option value="viewer">Čtenář</option>
            </select>
            <button type="submit" className="od-btn od-btn-primary" style={{ height: 40 }}>
              <UserPlus size={15} />
              <span>Přidat</span>
            </button>
          </form>

          <div>
            <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 10 }}>Lidé s přístupem</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {collaborators.map((c) => (
                <div
                  key={c.id}
                  style={{ display: 'flex', alignItems: 'center', gap: 10, justifyContent: 'space-between' }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                    <span
                      style={{
                        width: 34,
                        height: 34,
                        borderRadius: '50%',
                        background: c.avatarColor,
                        color: '#fff',
                        fontSize: 12,
                        fontWeight: 700,
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        flexShrink: 0,
                      }}
                    >
                      {c.name
                        .split(' ')
                        .map((p) => p[0])
                        .join('')
                        .slice(0, 2)
                        .toUpperCase()}
                    </span>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 600, fontSize: 13.5, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {c.name}
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--od-ink-secondary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {c.email}
                      </div>
                    </div>
                  </div>

                  {c.role === 'owner' ? (
                    <span style={{ fontSize: 12.5, color: 'var(--od-ink-secondary)', fontWeight: 500 }}>
                      Vlastník
                    </span>
                  ) : (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                      <select
                        className="od-chip-select"
                        value={c.role}
                        onChange={(e) => handleRoleChange(c.id, e.target.value as CollaboratorRole)}
                        aria-label={`Role pro ${c.name}`}
                      >
                        <option value="editor">Editor</option>
                        <option value="commenter">Komentátor</option>
                        <option value="viewer">Čtenář</option>
                      </select>
                      <button
                        type="button"
                        className="od-icon-btn od-icon-btn-sm"
                        onClick={() => handleRemove(c.id)}
                        title="Odebrat přístup"
                        aria-label={`Odebrat ${c.name}`}
                      >
                        <Trash2 size={14} color="var(--od-danger)" />
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>

          <div
            style={{
              padding: 14,
              borderRadius: 12,
              background: 'var(--od-surface-subtle)',
              border: '1px solid var(--od-border-subtle)',
            }}
          >
            <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 10 }}>Obecný přístup</div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <span
                style={{
                  width: 34,
                  height: 34,
                  borderRadius: '50%',
                  background: 'var(--od-surface)',
                  border: '1px solid var(--od-border)',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                }}
              >
                {access === 'private' ? (
                  <Lock size={16} color="var(--od-ink-secondary)" />
                ) : access === 'link-view' ? (
                  <Globe size={16} color="var(--od-accent)" />
                ) : (
                  <Edit3 size={16} color="var(--od-success)" />
                )}
              </span>

              <select
                className="od-chip-select"
                style={{ flex: 1, minWidth: 210, height: 36 }}
                value={access}
                onChange={(e) => handleAccessChange(e.target.value as ShareAccess)}
                aria-label="Úroveň obecného přístupu"
              >
                <option value="private">Omezeno — pouze přidaní lidé</option>
                <option value="link-view">Kdokoli s odkazem může zobrazit</option>
                <option value="link-edit">Kdokoli s odkazem může upravovat</option>
              </select>
            </div>
          </div>
        </div>

        <div className="od-modal-foot" style={{ justifyContent: 'space-between' }}>
          <button type="button" className="od-btn od-btn-secondary" onClick={handleCopy}>
            {copied ? <Check size={15} color="var(--od-success)" /> : <Link2 size={15} />}
            <span>{copied ? 'Odkaz zkopírován' : 'Kopírovat odkaz'}</span>
          </button>
          <button type="button" className="od-btn od-btn-primary" onClick={onClose}>
            Hotovo
          </button>
        </div>
      </div>
    </div>
  );
};
