import React, { useRef, useState } from 'react';
import {
  Bold,
  Italic,
  List,
  Maximize2,
  Minimize2,
  Minus,
  Paperclip,
  Quote,
  Send,
  Trash2,
  X,
} from 'lucide-react';
import { Attachment, ComposeDraft, ContactItem } from '../types';

interface ComposeModalProps {
  draft: ComposeDraft | null;
  contacts: ContactItem[];
  onChange: (next: ComposeDraft) => void;
  onSend: (draft: ComposeDraft) => void;
  onSaveDraftAndClose: (draft: ComposeDraft) => void;
  onDiscard: (draftId?: string) => void;
}

export const ComposeModal: React.FC<ComposeModalProps> = ({
  draft,
  contacts,
  onChange,
  onSend,
  onSaveDraftAndClose,
  onDiscard,
}) => {
  const [showCc, setShowCc] = useState(Boolean(draft?.cc));
  const [showBcc, setShowBcc] = useState(Boolean(draft?.bcc));
  const [showSuggestions, setShowSuggestions] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);

  if (!draft) return null;

  const lastToken = draft.to.split(',').pop()?.trim().toLowerCase() || '';
  const matchingContacts = lastToken
    ? contacts.filter(
        (c) =>
          c.name.toLowerCase().includes(lastToken) ||
          c.email.toLowerCase().includes(lastToken)
      )
    : contacts.slice(0, 4);

  const insertRecipient = (email: string) => {
    const parts = draft.to.split(',');
    parts[parts.length - 1] = ` ${email}`;
    const nextTo = parts
      .map((p) => p.trim())
      .filter(Boolean)
      .join(', ');
    onChange({ ...draft, to: `${nextTo}, ` });
    setShowSuggestions(false);
  };

  const applySnippet = (prefix: string, suffix = '') => {
    const el = bodyRef.current;
    if (!el) {
      onChange({ ...draft, body: `${draft.body}${prefix}${suffix}` });
      return;
    }
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const selected = draft.body.slice(start, end) || 'text';
    const next =
      draft.body.slice(0, start) + prefix + selected + suffix + draft.body.slice(end);
    onChange({ ...draft, body: next });
    setTimeout(() => {
      el.focus();
      el.setSelectionRange(start + prefix.length, start + prefix.length + selected.length);
    }, 0);
  };

  const handleFilePick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    const added: Attachment[] = Array.from(files).map((file) => {
      const kb = Math.max(1, Math.round(file.size / 1024));
      return {
        id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        name: file.name,
        size: kb >= 1024 ? `${(kb / 1024).toFixed(1)} MB` : `${kb} KB`,
        type: file.name.endsWith('.pdf')
          ? 'pdf'
          : /\.(png|jpg|jpeg|webp|gif)$/i.test(file.name)
          ? 'image'
          : 'other',
        contentPreview: `Přiložený soubor: ${file.name} (${kb} KB)`,
      };
    });
    onChange({ ...draft, attachments: [...draft.attachments, ...added] });
    e.target.value = '';
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft.to.trim()) return;
    onSend(draft);
  };

  return (
    <section
      className={`compose-dock ${draft.maximized ? 'maximized' : ''}`}
      aria-label="Nová zpráva"
      style={draft.minimized ? { height: 46 } : undefined}
    >
      <div
        className="compose-header"
        onClick={() => draft.minimized && onChange({ ...draft, minimized: false })}
        style={{ cursor: draft.minimized ? 'pointer' : 'default' }}
      >
        <span
          style={{
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {draft.subject.trim() ? draft.subject : 'Nová zpráva'}
        </span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
          <button
            type="button"
            className="icon-btn sm"
            title={draft.minimized ? 'Obnovit' : 'Minimalizovat'}
            aria-label="Minimalizovat"
            onClick={(e) => {
              e.stopPropagation();
              onChange({ ...draft, minimized: !draft.minimized, maximized: false });
            }}
          >
            <Minus size={15} />
          </button>
          <button
            type="button"
            className="icon-btn sm hide-mobile"
            title={draft.maximized ? 'Zmenšit okno' : 'Zvětšit na střed'}
            aria-label="Změnit velikost"
            onClick={(e) => {
              e.stopPropagation();
              onChange({ ...draft, maximized: !draft.maximized, minimized: false });
            }}
          >
            {draft.maximized ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </button>
          <button
            type="button"
            className="icon-btn sm"
            title="Uložit jako koncept a zavřít"
            aria-label="Uložit a zavřít"
            onClick={(e) => {
              e.stopPropagation();
              onSaveDraftAndClose(draft);
            }}
          >
            <X size={16} />
          </button>
        </div>
      </div>

      {!draft.minimized && (
        <form
          onSubmit={handleSubmit}
          style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}
        >
          <div className="compose-fields">
            <div className="compose-row" style={{ position: 'relative' }}>
              <label htmlFor="compose-to">Komu</label>
              <input
                id="compose-to"
                type="text"
                placeholder="prijemce@domena.cz"
                value={draft.to}
                onFocus={() => setShowSuggestions(true)}
                onBlur={() => setTimeout(() => setShowSuggestions(false), 160)}
                onChange={(e) => {
                  onChange({ ...draft, to: e.target.value });
                  setShowSuggestions(true);
                }}
                required
              />
              <div style={{ display: 'flex', gap: 6, fontSize: 12 }}>
                {!showCc && (
                  <button
                    type="button"
                    className="btn-ghost"
                    style={{ border: 'none', fontSize: 12, color: 'var(--color-text-secondary)' }}
                    onClick={() => setShowCc(true)}
                  >
                    Kopie
                  </button>
                )}
                {!showBcc && (
                  <button
                    type="button"
                    className="btn-ghost"
                    style={{ border: 'none', fontSize: 12, color: 'var(--color-text-secondary)' }}
                    onClick={() => setShowBcc(true)}
                  >
                    Skrytá
                  </button>
                )}
              </div>

              {showSuggestions && matchingContacts.length > 0 && (
                <div className="dropdown-menu" style={{ top: '100%', left: 52, right: 0 }}>
                  {matchingContacts.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      className="dropdown-item"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        insertRecipient(c.email);
                      }}
                    >
                      <strong>{c.name}</strong>
                      <span style={{ color: 'var(--color-text-secondary)', fontSize: 12 }}>
                        &lt;{c.email}&gt;
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {showCc && (
              <div className="compose-row">
                <label htmlFor="compose-cc">Kopie</label>
                <input
                  id="compose-cc"
                  type="text"
                  placeholder="kopie@domena.cz"
                  value={draft.cc}
                  onChange={(e) => onChange({ ...draft, cc: e.target.value })}
                />
              </div>
            )}

            {showBcc && (
              <div className="compose-row">
                <label htmlFor="compose-bcc">Skrytá</label>
                <input
                  id="compose-bcc"
                  type="text"
                  placeholder="skryta@domena.cz"
                  value={draft.bcc}
                  onChange={(e) => onChange({ ...draft, bcc: e.target.value })}
                />
              </div>
            )}

            <div className="compose-row">
              <label htmlFor="compose-subject">Předmět</label>
              <input
                id="compose-subject"
                type="text"
                placeholder="Předmět zprávy"
                value={draft.subject}
                onChange={(e) => onChange({ ...draft, subject: e.target.value })}
              />
            </div>
          </div>

          <div className="compose-format-bar">
            <button
              type="button"
              className="icon-btn sm"
              title="Tučné"
              aria-label="Tučné"
              onClick={() => applySnippet('**', '**')}
            >
              <Bold size={15} />
            </button>
            <button
              type="button"
              className="icon-btn sm"
              title="Kurzíva"
              aria-label="Kurzíva"
              onClick={() => applySnippet('_', '_')}
            >
              <Italic size={15} />
            </button>
            <button
              type="button"
              className="icon-btn sm"
              title="Odrážkový seznam"
              aria-label="Seznam"
              onClick={() => applySnippet('\n• ')}
            >
              <List size={15} />
            </button>
            <button
              type="button"
              className="icon-btn sm"
              title="Citace"
              aria-label="Citace"
              onClick={() => applySnippet('\n> ')}
            >
              <Quote size={15} />
            </button>
            <div className="toolbar-divider" />
            <button
              type="button"
              className="icon-btn sm"
              title="Přiložit soubor"
              aria-label="Přiložit soubor"
              onClick={() => fileInputRef.current?.click()}
            >
              <Paperclip size={15} />
            </button>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              style={{ display: 'none' }}
              onChange={handleFilePick}
            />
          </div>

          <textarea
            ref={bodyRef}
            className="compose-body"
            placeholder="Napište zprávu…"
            value={draft.body}
            onChange={(e) => onChange({ ...draft, body: e.target.value })}
          />

          {draft.attachments.length > 0 && (
            <div
              style={{
                padding: '6px 14px',
                display: 'flex',
                flexWrap: 'wrap',
                gap: 6,
                borderTop: '1px solid var(--color-border-subtle)',
              }}
            >
              {draft.attachments.map((att) => (
                <span key={att.id} className="chip" style={{ height: 26 }}>
                  <Paperclip size={12} /> {att.name} ({att.size})
                  <button
                    type="button"
                    aria-label={`Odebrat ${att.name}`}
                    onClick={() =>
                      onChange({
                        ...draft,
                        attachments: draft.attachments.filter((a) => a.id !== att.id),
                      })
                    }
                    style={{
                      border: 'none',
                      background: 'transparent',
                      padding: 0,
                      display: 'inline-flex',
                    }}
                  >
                    <X size={12} />
                  </button>
                </span>
              ))}
            </div>
          )}

          <div className="compose-footer">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <button type="submit" className="btn btn-primary">
                <Send size={15} /> Odeslat
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => onSaveDraftAndClose(draft)}
              >
                Uložit koncept
              </button>
            </div>
            <button
              type="button"
              className="icon-btn sm"
              title="Zahodit koncept"
              aria-label="Zahodit koncept"
              onClick={() => onDiscard(draft.id)}
            >
              <Trash2 size={16} />
            </button>
          </div>
        </form>
      )}
    </section>
  );
};
