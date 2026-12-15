import React, { useState } from 'react';
import { X, Share2, MessageSquarePlus, Clock, Lock, Globe, Edit3 } from 'lucide-react';
import { DriveItem } from '../types/drive';
import { FileTypeIcon } from './FileIcons';
import { formatBytes, formatDateCs, formatFullDateCs, getKindLabel } from '../utils/format';

interface DetailsDrawerProps {
  item: DriveItem | null;
  folderName: string;
  onClose: () => void;
  onShare: (item: DriveItem) => void;
  onUpdateDescription: (id: string, description: string) => void;
  onAddComment: (id: string, text: string) => void;
}

export const DetailsDrawer: React.FC<DetailsDrawerProps> = ({
  item,
  folderName,
  onClose,
  onShare,
  onUpdateDescription,
  onAddComment,
}) => {
  const [tab, setTab] = useState<'details' | 'activity'>('details');
  const [commentText, setCommentText] = useState('');

  if (!item) {
    return (
      <aside className="od-inspector" aria-label="Podrobnosti položky">
        <div className="od-inspector-head">
          <span className="od-inspector-title">Podrobnosti</span>
          <button type="button" className="od-icon-btn od-icon-btn-sm" onClick={onClose} aria-label="Zavřít panel">
            <X size={18} />
          </button>
        </div>
        <div className="od-empty" style={{ padding: '48px 18px' }}>
          <div style={{ fontSize: 14, fontWeight: 500, color: 'var(--od-ink-primary)' }}>
            Vyberte soubor nebo složku
          </div>
          <div style={{ fontSize: 12.5 }}>
            Kliknutím na libovolnou položku zobrazíte její oprávnění, metadata, komentáře a historii úprav.
          </div>
        </div>
      </aside>
    );
  }

  const handleCommentSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = commentText.trim();
    if (!trimmed) return;
    onAddComment(item.id, trimmed);
    setCommentText('');
  };

  return (
    <aside className="od-inspector" aria-label={`Podrobnosti: ${item.name}`}>
      <div className="od-inspector-head">
        <div className="od-inspector-title-wrap">
          <FileTypeIcon kind={item.kind} folderColor={item.folderColor} size={20} />
          <span className="od-inspector-title" title={item.name}>
            {item.name}
          </span>
        </div>
        <button type="button" className="od-icon-btn od-icon-btn-sm" onClick={onClose} aria-label="Zavřít panel">
          <X size={18} />
        </button>
      </div>

      <div className="od-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'details'}
          className={`od-tab ${tab === 'details' ? 'is-active' : ''}`}
          onClick={() => setTab('details')}
        >
          Podrobnosti
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'activity'}
          className={`od-tab ${tab === 'activity' ? 'is-active' : ''}`}
          onClick={() => setTab('activity')}
        >
          Aktivita ({item.comments.length + item.activity.length})
        </button>
      </div>

      <div className="od-inspector-body">
        {tab === 'details' ? (
          <div className="od-meta-list">
            {/* Access summary */}
            <div
              style={{
                padding: 12,
                borderRadius: 10,
                background: 'var(--od-surface-subtle)',
                border: '1px solid var(--od-border-subtle)',
              }}
            >
              <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 8, color: 'var(--od-ink-secondary)' }}>
                Kdo má přístup
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 10, flexWrap: 'wrap' }}>
                {item.collaborators.map((c) => (
                  <span
                    key={c.id}
                    title={`${c.name} (${c.role})`}
                    style={{
                      width: 28,
                      height: 28,
                      borderRadius: '50%',
                      background: c.avatarColor,
                      color: '#fff',
                      fontSize: 11,
                      fontWeight: 700,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    {c.name
                      .split(' ')
                      .map((p) => p[0])
                      .join('')
                      .slice(0, 2)
                      .toUpperCase()}
                  </span>
                ))}
                <span style={{ fontSize: 12, color: 'var(--od-ink-secondary)', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  {item.shareAccess === 'private' ? (
                    <>
                      <Lock size={13} /> Soukromé
                    </>
                  ) : item.shareAccess === 'link-view' ? (
                    <>
                      <Globe size={13} color="var(--od-accent)" /> Odkaz (čtení)
                    </>
                  ) : (
                    <>
                      <Edit3 size={13} color="var(--od-success)" /> Odkaz (úpravy)
                    </>
                  )}
                </span>
              </div>
              <button
                type="button"
                className="od-btn od-btn-secondary od-btn-sm"
                onClick={() => onShare(item)}
              >
                <Share2 size={14} />
                <span>Spravovat přístup</span>
              </button>
            </div>

            <div className="od-meta-item">
              <label>Typ</label>
              <div>{getKindLabel(item.kind)}</div>
            </div>
            <div className="od-meta-item">
              <label>Velikost</label>
              <div style={{ fontVariantNumeric: 'tabular-nums' }}>
                {item.kind === 'folder' ? '—' : formatBytes(item.size)}
              </div>
            </div>
            <div className="od-meta-item">
              <label>Umístění</label>
              <div>{folderName}</div>
            </div>
            <div className="od-meta-item">
              <label>Vlastník</label>
              <div>{item.owner}</div>
            </div>
            <div className="od-meta-item">
              <label>Naposledy upraveno</label>
              <div>{formatFullDateCs(item.modifiedAt)}</div>
            </div>
            <div className="od-meta-item">
              <label>Vytvořeno</label>
              <div>{formatFullDateCs(item.createdAt)}</div>
            </div>
            <div className="od-meta-item">
              <label htmlFor="od-desc-field">Popis</label>
              <textarea
                id="od-desc-field"
                className="od-desc-input"
                value={item.description ?? ''}
                onChange={(e) => onUpdateDescription(item.id, e.target.value)}
                placeholder="Přidat poznámku nebo popis k položce…"
              />
            </div>
          </div>
        ) : (
          <div>
            <form className="od-comment-box" onSubmit={handleCommentSubmit}>
              <textarea
                className="od-desc-input"
                style={{ minHeight: 58 }}
                value={commentText}
                onChange={(e) => setCommentText(e.target.value)}
                placeholder="Napsat komentář k souboru…"
                aria-label="Nový komentář"
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <button type="submit" className="od-btn od-btn-primary od-btn-sm" disabled={!commentText.trim()}>
                  <MessageSquarePlus size={14} />
                  <span>Přidat komentář</span>
                </button>
              </div>
            </form>

            {item.comments.length > 0 && (
              <div style={{ marginBottom: 16 }}>
                <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--od-ink-secondary)', marginBottom: 8 }}>
                  Komentáře
                </div>
                {item.comments.map((cm) => (
                  <div key={cm.id} className="od-comment-card">
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4, fontSize: 12 }}>
                      <strong style={{ color: 'var(--od-ink-primary)' }}>{cm.author}</strong>
                      <span style={{ color: 'var(--od-ink-muted)' }}>{formatDateCs(cm.createdAt)}</span>
                    </div>
                    <div style={{ fontSize: 13, color: 'var(--od-ink-primary)' }}>{cm.text}</div>
                  </div>
                ))}
              </div>
            )}

            <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--od-ink-secondary)', marginBottom: 8 }}>
              Historie aktivity
            </div>
            {item.activity.length === 0 ? (
              <div style={{ fontSize: 12.5, color: 'var(--od-ink-muted)' }}>
                Zatím nebyla zaznamenána žádná další aktivita.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {item.activity.map((ev) => (
                  <div key={ev.id} style={{ display: 'flex', gap: 8, fontSize: 12.5 }}>
                    <Clock size={14} color="var(--od-ink-muted)" style={{ marginTop: 2, flexShrink: 0 }} />
                    <div>
                      <div>
                        <strong>{ev.actor}</strong> {ev.action}
                      </div>
                      <div style={{ fontSize: 11.5, color: 'var(--od-ink-muted)' }}>
                        {formatDateCs(ev.timestamp)}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </aside>
  );
};
