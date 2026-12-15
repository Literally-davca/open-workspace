import React, { useEffect, useState } from 'react';
import {
  AlertOctagon,
  Archive,
  ArrowLeft,
  CalendarPlus,
  CheckSquare,
  Download,
  FileText,
  Forward,
  Mail,
  Paperclip,
  Printer,
  Reply,
  ReplyAll,
  Send,
  Star,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import { Attachment, EmailThread, LabelDef, WorkspaceProfile } from '../types';
import { formatFullDate } from '../utils/dateFormat';
import { downloadFile, exportThreadAsEml, getInitials } from '../utils/storage';

interface ThreadViewProps {
  thread: EmailThread | null;
  workspace: WorkspaceProfile;
  labels: LabelDef[];
  showBackButton: boolean;
  signature: string;
  onBack: () => void;
  onToggleStar: (id: string) => void;
  onArchive: (id: string) => void;
  onDelete: (id: string) => void;
  onMarkSpam: (id: string) => void;
  onMarkUnread: (id: string) => void;
  onToggleLabel: (threadId: string, labelId: string) => void;
  onSendReply: (
    threadId: string,
    to: string[],
    cc: string[],
    body: string
  ) => void;
  onOpenForward: (thread: EmailThread) => void;
  onCreateTaskFromThread: (thread: EmailThread) => void;
  onCreateEventFromThread: (thread: EmailThread) => void;
}

export const ThreadView: React.FC<ThreadViewProps> = ({
  thread,
  workspace,
  labels,
  showBackButton,
  signature,
  onBack,
  onToggleStar,
  onArchive,
  onDelete,
  onMarkSpam,
  onMarkUnread,
  onToggleLabel,
  onSendReply,
  onOpenForward,
  onCreateTaskFromThread,
  onCreateEventFromThread,
}) => {
  const [expandedIds, setExpandedIds] = useState<string[]>([]);
  const [replyMode, setReplyMode] = useState<'none' | 'reply' | 'replyAll'>('none');
  const [replyBody, setReplyBody] = useState('');
  const [labelMenuOpen, setLabelMenuOpen] = useState(false);
  const [previewAttachment, setPreviewAttachment] = useState<Attachment | null>(null);

  useEffect(() => {
    if (!thread) {
      setExpandedIds([]);
      setReplyMode('none');
      setReplyBody('');
      setPreviewAttachment(null);
      return;
    }
    const lastId = thread.messages[thread.messages.length - 1]?.id;
    setExpandedIds(lastId ? [lastId] : []);
    setReplyMode('none');
    setReplyBody('');
    setPreviewAttachment(null);
  }, [thread?.id, thread?.messages.length]);

  if (!thread) {
    return (
      <div className="mail-reader-pane">
        <div className="empty-state">
          <div className="empty-state-icon">
            <Mail size={26} />
          </div>
          <div style={{ fontSize: 16, fontWeight: 500, color: 'var(--color-text)' }}>
            Vyberte konverzaci ke čtení
          </div>
          <div style={{ fontSize: 13, maxWidth: 320 }}>
            Klikněte na libovolný e-mail v seznamu nebo stiskněte klávesu <strong>c</strong> pro
            napsání nové zprávy.
          </div>
        </div>
      </div>
    );
  }

  const labelMap = new Map(labels.map((l) => [l.id, l]));
  const latestMsg = thread.messages[thread.messages.length - 1];

  const toggleExpand = (msgId: string) => {
    setExpandedIds((prev) =>
      prev.includes(msgId) ? prev.filter((x) => x !== msgId) : [...prev, msgId]
    );
  };

  const openInlineReply = (mode: 'reply' | 'replyAll') => {
    setReplyMode(mode);
    setReplyBody(signature ? `\n\n${signature}` : '');
  };

  const handleSubmitReply = (e: React.FormEvent) => {
    e.preventDefault();
    const text = replyBody.trim();
    if (!text || !latestMsg) return;

    const replyTo =
      latestMsg.senderEmail === workspace.email
        ? latestMsg.to
        : [latestMsg.senderEmail];

    const ccList =
      replyMode === 'replyAll'
        ? Array.from(
            new Set([
              ...latestMsg.to.filter((addr) => addr !== workspace.email && !replyTo.includes(addr)),
              ...(latestMsg.cc || []).filter((addr) => addr !== workspace.email),
            ])
          )
        : [];

    onSendReply(thread.id, replyTo, ccList, text);
    setReplyMode('none');
    setReplyBody('');
  };

  return (
    <div className="mail-reader-pane">
      <div className="thread-header-bar">
        <div className="toolbar-group">
          {showBackButton && (
            <button
              type="button"
              className="icon-btn sm"
              aria-label="Zpět na seznam zpráv"
              title="Zpět"
              onClick={onBack}
            >
              <ArrowLeft size={18} />
            </button>
          )}
          <button
            type="button"
            className="icon-btn sm"
            aria-label="Archivovat"
            title="Archivovat (e)"
            onClick={() => onArchive(thread.id)}
          >
            <Archive size={17} />
          </button>
          {thread.folder !== 'spam' && (
            <button
              type="button"
              className="icon-btn sm"
              aria-label="Nahlásit spam"
              title="Spam"
              onClick={() => onMarkSpam(thread.id)}
            >
              <AlertOctagon size={17} />
            </button>
          )}
          <button
            type="button"
            className="icon-btn sm"
            aria-label="Smazat"
            title="Smazat (#)"
            onClick={() => onDelete(thread.id)}
          >
            <Trash2 size={17} />
          </button>
          <div className="toolbar-divider" />
          <button
            type="button"
            className="icon-btn sm"
            aria-label="Označit jako nepřečtené"
            title="Označit jako nepřečtené"
            onClick={() => onMarkUnread(thread.id)}
          >
            <Mail size={17} />
          </button>

          <div style={{ position: 'relative' }}>
            <button
              type="button"
              className="icon-btn sm"
              aria-label="Štítky konverzace"
              title="Štítky"
              onClick={() => setLabelMenuOpen((v) => !v)}
            >
              <Tag size={17} />
            </button>
            {labelMenuOpen && (
              <div className="dropdown-menu">
                {labels.map((lbl) => {
                  const hasLbl = thread.labels.includes(lbl.id);
                  return (
                    <button
                      key={lbl.id}
                      type="button"
                      className="dropdown-item"
                      onClick={() => {
                        onToggleLabel(thread.id, lbl.id);
                        setLabelMenuOpen(false);
                      }}
                    >
                      <span className="label-dot" style={{ background: lbl.color }} />
                      <span style={{ flex: 1 }}>{lbl.name}</span>
                      {hasLbl && <span style={{ color: 'var(--color-primary)', fontWeight: 700 }}>✓</span>}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        <div className="toolbar-group">
          <button
            type="button"
            className="chip"
            title="Převést zprávu na úkol v Open Workspace"
            onClick={() => onCreateTaskFromThread(thread)}
          >
            <CheckSquare size={14} /> Do úkolů
          </button>
          <button
            type="button"
            className="chip"
            title="Vytvořit událost v kalendáři z této zprávy"
            onClick={() => onCreateEventFromThread(thread)}
          >
            <CalendarPlus size={14} /> Do kalendáře
          </button>
          <button
            type="button"
            className="icon-btn sm"
            title="Exportovat otevřený soubor .eml"
            aria-label="Stáhnout jako .eml"
            onClick={() => exportThreadAsEml(thread)}
          >
            <Download size={17} />
          </button>
          <button
            type="button"
            className="icon-btn sm hide-mobile"
            title="Tisknout konverzaci"
            aria-label="Tisknout"
            onClick={() => window.print()}
          >
            <Printer size={17} />
          </button>
        </div>
      </div>

      <div className="thread-scroll">
        <div className="thread-subject-row">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, flex: 1, minWidth: 0 }}>
            <h1 className="thread-subject">{thread.subject || '(bez předmětu)'}</h1>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
              <span
                className="label-tag"
                style={{
                  background: 'var(--color-surface-subtle)',
                  color: 'var(--color-text-secondary)',
                }}
              >
                {thread.folder === 'inbox'
                  ? 'Doručená pošta'
                  : thread.folder === 'archive'
                  ? 'Archivováno'
                  : thread.folder === 'sent'
                  ? 'Odeslané'
                  : thread.folder === 'drafts'
                  ? 'Koncepty'
                  : thread.folder === 'snoozed'
                  ? 'Odložené'
                  : thread.folder === 'spam'
                  ? 'Spam'
                  : 'Koš'}
              </span>
              {thread.labels.map((lid) => {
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
                    <button
                      type="button"
                      aria-label={`Odebrat štítek ${lbl.name}`}
                      onClick={() => onToggleLabel(thread.id, lid)}
                      style={{
                        border: 'none',
                        background: 'transparent',
                        color: 'inherit',
                        padding: 0,
                        display: 'inline-flex',
                      }}
                    >
                      <X size={11} />
                    </button>
                  </span>
                );
              })}
            </div>
          </div>

          <button
            type="button"
            className={`star-btn ${thread.isStarred ? 'starred' : ''}`}
            aria-label={thread.isStarred ? 'Odebrat hvězdičku' : 'Přidat hvězdičku'}
            onClick={() => onToggleStar(thread.id)}
          >
            <Star size={20} fill={thread.isStarred ? 'currentColor' : 'none'} />
          </button>
        </div>

        {thread.messages.map((msg) => {
          const isExpanded = expandedIds.includes(msg.id);
          return (
            <article key={msg.id} className="message-card">
              <div
                className="message-card-head"
                onClick={() => toggleExpand(msg.id)}
              >
                <div className="msg-avatar" style={{ background: msg.senderColor }}>
                  {getInitials(msg.senderName)}
                </div>
                <div className="msg-head-info">
                  <div className="msg-sender-line">
                    <span className="msg-sender-name">{msg.senderName}</span>
                    <span className="msg-sender-email">&lt;{msg.senderEmail}&gt;</span>
                  </div>
                  <div className="msg-to-line">
                    {isExpanded
                      ? `Komu: ${msg.to.join(', ')}${msg.cc?.length ? ` · Kopie: ${msg.cc.join(', ')}` : ''}`
                      : msg.body.replace(/\s+/g, ' ').slice(0, 96)}
                  </div>
                </div>
                <div
                  style={{
                    fontSize: 12,
                    color: 'var(--color-text-secondary)',
                    whiteSpace: 'nowrap',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                  }}
                >
                  {msg.attachments && msg.attachments.length > 0 && <Paperclip size={13} />}
                  <span>{formatFullDate(msg.timestamp)}</span>
                </div>
              </div>

              {isExpanded && (
                <>
                  <div className="message-body">{msg.body}</div>

                  {msg.attachments && msg.attachments.length > 0 && (
                    <div className="attachments-grid">
                      {msg.attachments.map((att) => (
                        <button
                          key={att.id}
                          type="button"
                          className="attachment-chip"
                          onClick={() => setPreviewAttachment(att)}
                        >
                          <FileText size={16} color="var(--color-primary)" />
                          <span
                            style={{
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                              fontWeight: 500,
                            }}
                          >
                            {att.name}
                          </span>
                          <span style={{ color: 'var(--color-text-secondary)' }}>({att.size})</span>
                        </button>
                      ))}
                    </div>
                  )}
                </>
              )}
            </article>
          );
        })}

        {previewAttachment && (
          <div
            className="card-item"
            style={{
              background: 'var(--color-canvas)',
              marginBottom: 14,
              borderColor: 'var(--color-primary)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <strong style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <FileText size={16} color="var(--color-primary)" />
                Náhled přílohy: {previewAttachment.name}
              </strong>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() =>
                    downloadFile(
                      previewAttachment.name.endsWith('.txt')
                        ? previewAttachment.name
                        : `${previewAttachment.name}.txt`,
                      previewAttachment.contentPreview || `Příloha ${previewAttachment.name}`,
                      'text/plain;charset=utf-8'
                    )
                  }
                >
                  <Download size={13} /> Stáhnout
                </button>
                <button
                  type="button"
                  className="icon-btn sm"
                  aria-label="Zavřít náhled přílohy"
                  onClick={() => setPreviewAttachment(null)}
                >
                  <X size={15} />
                </button>
              </div>
            </div>
            <pre
              style={{
                margin: 0,
                fontFamily: 'inherit',
                fontSize: 13,
                whiteSpace: 'pre-wrap',
                color: 'var(--color-text-secondary)',
              }}
            >
              {previewAttachment.contentPreview || 'Ukázková příloha připravená ke stažení.'}
            </pre>
          </div>
        )}

        {replyMode === 'none' ? (
          <div className="reply-actions-row">
            <button type="button" className="btn" onClick={() => openInlineReply('reply')}>
              <Reply size={16} /> Odpovědět
            </button>
            <button type="button" className="btn" onClick={() => openInlineReply('replyAll')}>
              <ReplyAll size={16} /> Odpovědět všem
            </button>
            <button type="button" className="btn" onClick={() => onOpenForward(thread)}>
              <Forward size={16} /> Přeposlat
            </button>
          </div>
        ) : (
          <form className="inline-reply-box" onSubmit={handleSubmitReply}>
            <div className="inline-reply-header">
              <span>
                {replyMode === 'replyAll' ? 'Odpovědět všem' : 'Odpovědět'} →{' '}
                <strong>
                  {latestMsg?.senderEmail === workspace.email
                    ? latestMsg.to.join(', ')
                    : latestMsg?.senderEmail}
                </strong>
              </span>
              <button
                type="button"
                className="icon-btn sm"
                aria-label="Zavřít odpověď"
                onClick={() => setReplyMode('none')}
              >
                <X size={15} />
              </button>
            </div>
            <textarea
              className="inline-reply-textarea"
              placeholder="Napište svou odpověď…"
              value={replyBody}
              onChange={(e) => setReplyBody(e.target.value)}
              autoFocus
            />
            <div className="inline-reply-footer">
              <button type="submit" className="btn btn-primary">
                <Send size={15} /> Odeslat odpověď
              </button>
              <button
                type="button"
                className="icon-btn sm"
                title="Zahodit odpověď"
                aria-label="Zahodit odpověď"
                onClick={() => setReplyMode('none')}
              >
                <Trash2 size={16} />
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
