import React from 'react';
import {
  Archive,
  Bell,
  Clock,
  Inbox,
  Mail,
  MailOpen,
  Paperclip,
  Star,
  Tag,
  Trash2,
  Users,
} from 'lucide-react';
import { EmailThread, FolderId, InboxCategory, LabelDef } from '../types';
import { formatDayMonth, formatListDate } from '../utils/dateFormat';

interface MailListProps {
  threads: EmailThread[];
  activeFolder: FolderId;
  activeLabelId: string | null;
  activeCategory: InboxCategory;
  categoryUnread: Record<InboxCategory, number>;
  selectedIds: string[];
  activeThreadId: string | null;
  labels: LabelDef[];
  searchActive: boolean;
  onChangeCategory: (cat: InboxCategory) => void;
  onToggleSelect: (id: string) => void;
  onOpenThread: (thread: EmailThread) => void;
  onToggleStar: (id: string) => void;
  onQuickArchive: (id: string) => void;
  onQuickDelete: (id: string) => void;
  onQuickToggleRead: (id: string) => void;
  onQuickSnooze: (id: string) => void;
}

const CATEGORIES: Array<{ id: InboxCategory; label: string; icon: React.ReactNode }> = [
  { id: 'primary', label: 'Primární', icon: <Inbox size={16} /> },
  { id: 'social', label: 'Sociální', icon: <Users size={16} /> },
  { id: 'promotions', label: 'Promo akce', icon: <Tag size={16} /> },
  { id: 'updates', label: 'Aktualizace', icon: <Bell size={16} /> },
];

export const MailList: React.FC<MailListProps> = ({
  threads,
  activeFolder,
  activeLabelId,
  activeCategory,
  categoryUnread,
  selectedIds,
  activeThreadId,
  labels,
  searchActive,
  onChangeCategory,
  onToggleSelect,
  onOpenThread,
  onToggleStar,
  onQuickArchive,
  onQuickDelete,
  onQuickToggleRead,
  onQuickSnooze,
}) => {
  const showCategoryTabs = activeFolder === 'inbox' && !activeLabelId && !searchActive;
  const labelMap = new Map(labels.map((l) => [l.id, l]));

  return (
    <section className="mail-list-pane" aria-label="Seznam e-mailů">
      {showCategoryTabs && (
        <div className="category-tabs" role="tablist" aria-label="Kategorie doručené pošty">
          {CATEGORIES.map((cat) => {
            const unread = categoryUnread[cat.id] || 0;
            return (
              <button
                key={cat.id}
                type="button"
                role="tab"
                aria-selected={activeCategory === cat.id}
                className={`category-tab ${activeCategory === cat.id ? 'active' : ''}`}
                onClick={() => onChangeCategory(cat.id)}
              >
                {cat.icon}
                <span>{cat.label}</span>
                {unread > 0 && <span className="cat-pill">{unread}</span>}
              </button>
            );
          })}
        </div>
      )}

      {threads.length === 0 ? (
        <div className="empty-state">
          <div className="empty-state-icon">
            <Inbox size={26} />
          </div>
          <div style={{ fontSize: 16, fontWeight: 500, color: 'var(--color-text)' }}>
            {searchActive ? 'Žádné zprávy neodpovídají hledání' : 'Tato složka je prázdná'}
          </div>
          <div style={{ fontSize: 13, maxWidth: 320 }}>
            {searchActive
              ? 'Zkuste upravit hledaný výraz nebo vypnout některý z pokročilých filtrů.'
              : 'Všechny zprávy v této složce jsou vyřízené.'}
          </div>
        </div>
      ) : (
        <div className="mail-rows" role="list">
          {threads.map((thread) => {
            const lastMsg = thread.messages[thread.messages.length - 1];
            const firstMsg = thread.messages[0];
            const isSelected = selectedIds.includes(thread.id);
            const isActive = activeThreadId === thread.id;
            const hasAttachments = thread.messages.some(
              (m) => m.attachments && m.attachments.length > 0
            );
            const senderDisplay =
              thread.folder === 'drafts'
                ? 'Koncept'
                : thread.folder === 'sent'
                ? `Komu: ${firstMsg?.to?.[0] || '—'}`
                : lastMsg?.senderName || 'Neznámý';

            const snippet = (lastMsg?.body || '').replace(/\s+/g, ' ').trim();

            return (
              <div
                key={thread.id}
                role="listitem"
                tabIndex={0}
                className={`mail-row ${!thread.isRead ? 'unread' : ''} ${
                  isSelected ? 'selected' : ''
                } ${isActive ? 'active-thread' : ''}`}
                onClick={() => onOpenThread(thread)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onOpenThread(thread);
                  }
                }}
              >
                <div className="row-top-line" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <div
                    className="row-controls"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <input
                      type="checkbox"
                      className="checkbox-input"
                      checked={isSelected}
                      onChange={() => onToggleSelect(thread.id)}
                      aria-label={`Vybrat konverzaci ${thread.subject}`}
                    />
                    <button
                      type="button"
                      className={`star-btn ${thread.isStarred ? 'starred' : ''}`}
                      aria-label={thread.isStarred ? 'Odebrat hvězdičku' : 'Přidat hvězdičku'}
                      onClick={() => onToggleStar(thread.id)}
                    >
                      <Star size={16} fill={thread.isStarred ? 'currentColor' : 'none'} />
                    </button>
                  </div>

                  <div
                    className="row-sender"
                    style={
                      thread.folder === 'drafts'
                        ? { color: 'var(--color-danger)', fontWeight: 600 }
                        : undefined
                    }
                  >
                    {senderDisplay}
                    {thread.messages.length > 1 && (
                      <span className="row-msg-count">{thread.messages.length}</span>
                    )}
                  </div>
                </div>

                <div className="row-content">
                  <span className="row-subject">{thread.subject || '(bez předmětu)'}</span>
                  <span className="row-snippet">— {snippet}</span>
                  {thread.labels.length > 0 && (
                    <span className="row-labels">
                      {thread.labels.slice(0, 2).map((lid) => {
                        const lbl = labelMap.get(lid);
                        if (!lbl) return null;
                        return (
                          <span
                            key={lid}
                            className="label-tag"
                            style={{
                              background: `${lbl.color}1c`,
                              color: lbl.color,
                            }}
                          >
                            {lbl.name}
                          </span>
                        );
                      })}
                    </span>
                  )}
                </div>

                <div className="row-meta" onClick={(e) => e.stopPropagation()}>
                  {thread.snoozedUntil && thread.folder === 'snoozed' && (
                    <span
                      className="label-tag"
                      style={{
                        background: 'var(--color-primary-soft)',
                        color: 'var(--color-primary)',
                      }}
                    >
                      <Clock size={11} /> {formatDayMonth(thread.snoozedUntil)}
                    </span>
                  )}
                  {hasAttachments && (
                    <Paperclip
                      size={14}
                      color="var(--color-text-secondary)"
                      aria-label="Obsahuje přílohu"
                    />
                  )}

                  <span className="row-date">{formatListDate(thread.updatedAt)}</span>

                  <div className="row-hover-actions">
                    <button
                      type="button"
                      className="icon-btn sm"
                      title="Archivovat"
                      aria-label="Archivovat"
                      onClick={() => onQuickArchive(thread.id)}
                    >
                      <Archive size={15} />
                    </button>
                    <button
                      type="button"
                      className="icon-btn sm"
                      title="Smazat"
                      aria-label="Smazat"
                      onClick={() => onQuickDelete(thread.id)}
                    >
                      <Trash2 size={15} />
                    </button>
                    <button
                      type="button"
                      className="icon-btn sm"
                      title={thread.isRead ? 'Označit jako nepřečtené' : 'Označit jako přečtené'}
                      aria-label={thread.isRead ? 'Označit jako nepřečtené' : 'Označit jako přečtené'}
                      onClick={() => onQuickToggleRead(thread.id)}
                    >
                      {thread.isRead ? <Mail size={15} /> : <MailOpen size={15} />}
                    </button>
                    <button
                      type="button"
                      className="icon-btn sm"
                      title="Odložit na zítra"
                      aria-label="Odložit na zítra"
                      onClick={() => onQuickSnooze(thread.id)}
                    >
                      <Clock size={15} />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
};
