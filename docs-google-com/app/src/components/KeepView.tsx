import React, { useMemo, useState } from 'react';
import {
  Archive,
  CheckSquare,
  Pin,
  Plus,
  Square,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import { KeepColorId, KeepNote } from '../types';
import { KeepIcon } from './AppIcons';
import { uid } from '../utils/storage';

interface KeepViewProps {
  notes: KeepNote[];
  searchQuery: string;
  onChange: (notes: KeepNote[]) => void;
  onNotify: (msg: string) => void;
}

const KEEP_COLORS: { id: KeepColorId; label: string; hex: string }[] = [
  { id: 'default', label: 'Bílá', hex: '#ffffff' },
  { id: 'yellow', label: 'Žlutá', hex: '#fff475' },
  { id: 'coral', label: 'Korálová', hex: '#f28b82' },
  { id: 'mint', label: 'Mátová', hex: '#ccff90' },
  { id: 'blue', label: 'Modrá', hex: '#cbf0f8' },
  { id: 'lavender', label: 'Levandulová', hex: '#d7aefb' },
  { id: 'gray', label: 'Šedá', hex: '#e8eaed' },
];

export const KeepView: React.FC<KeepViewProps> = ({
  notes,
  searchQuery,
  onChange,
  onNotify,
}) => {
  const [composerOpen, setComposerOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [isChecklist, setIsChecklist] = useState(false);
  const [checklistDraft, setChecklistDraft] = useState<string[]>(['']);
  const [color, setColor] = useState<KeepColorId>('default');
  const [labelInput, setLabelInput] = useState('');
  const [pinned, setPinned] = useState(false);

  const [activeLabel, setActiveLabel] = useState<string>('ALL');
  const [showArchived, setShowArchived] = useState(false);
  const [editingNote, setEditingNote] = useState<KeepNote | null>(null);

  const allLabels = useMemo(() => {
    const set = new Set<string>();
    notes.forEach((n) => n.labels.forEach((l) => set.add(l)));
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'cs'));
  }, [notes]);

  const filteredNotes = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return notes.filter((n) => {
      if (n.archived !== showArchived) return false;
      if (activeLabel !== 'ALL' && !n.labels.includes(activeLabel)) return false;
      if (!q) return true;
      return (
        n.title.toLowerCase().includes(q) ||
        n.body.toLowerCase().includes(q) ||
        n.labels.some((l) => l.toLowerCase().includes(q)) ||
        n.checklist.some((c) => c.text.toLowerCase().includes(q))
      );
    });
  }, [notes, showArchived, activeLabel, searchQuery]);

  const pinnedNotes = filteredNotes.filter((n) => n.pinned);
  const otherNotes = filteredNotes.filter((n) => !n.pinned);

  const resetComposer = () => {
    setComposerOpen(false);
    setTitle('');
    setBody('');
    setIsChecklist(false);
    setChecklistDraft(['']);
    setColor('default');
    setLabelInput('');
    setPinned(false);
  };

  const createNote = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanedChecklist = checklistDraft
      .map((t) => t.trim())
      .filter(Boolean)
      .map((text) => ({ id: uid('ck'), text, done: false }));

    if (!title.trim() && !body.trim() && cleanedChecklist.length === 0) {
      resetComposer();
      return;
    }

    const labels = labelInput
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const newNote: KeepNote = {
      id: uid('note'),
      title: title.trim(),
      body: body.trim(),
      isChecklist,
      checklist: cleanedChecklist,
      color,
      labels,
      pinned,
      archived: false,
      updatedAt: new Date().toISOString(),
    };
    onChange([newNote, ...notes]);
    resetComposer();
    onNotify('Poznámka byla vytvořena.');
  };

  const updateNote = (id: string, patch: Partial<KeepNote>) => {
    onChange(
      notes.map((n) =>
        n.id === id ? { ...n, ...patch, updatedAt: new Date().toISOString() } : n
      )
    );
  };

  const deleteNote = (id: string) => {
    onChange(notes.filter((n) => n.id !== id));
    if (editingNote?.id === id) setEditingNote(null);
    onNotify('Poznámka byla odstraněna.');
  };

  const toggleChecklistItem = (note: KeepNote, itemId: string) => {
    updateNote(note.id, {
      checklist: note.checklist.map((c) => (c.id === itemId ? { ...c, done: !c.done } : c)),
    });
  };

  const renderNoteCard = (note: KeepNote) => (
    <article key={note.id} className={`ow-keep-card keep-bg-${note.color}`}>
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 6 }}>
        <div
          onClick={() => setEditingNote(note)}
          style={{ fontWeight: 600, fontSize: 15, cursor: 'pointer', flex: 1, minHeight: 20 }}
        >
          {note.title || (note.isChecklist ? 'Seznam' : 'Poznámka')}
        </div>
        <button
          className="ow-icon-btn"
          style={{ width: 28, height: 28 }}
          onClick={() => updateNote(note.id, { pinned: !note.pinned })}
          title={note.pinned ? 'Odepnout' : 'Připnout'}
          aria-label="Připnout poznámku"
        >
          <Pin size={15} fill={note.pinned ? '#202124' : 'none'} />
        </button>
      </div>

      {note.isChecklist ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {note.checklist.map((item) => (
            <button
              key={item.id}
              onClick={() => toggleChecklistItem(note, item.id)}
              style={{
                border: 'none',
                background: 'transparent',
                padding: 0,
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                textAlign: 'left',
                textDecoration: item.done ? 'line-through' : 'none',
                color: item.done ? '#5f6368' : '#202124',
                fontSize: 13,
              }}
            >
              {item.done ? <CheckSquare size={15} /> : <Square size={15} />}
              <span>{item.text}</span>
            </button>
          ))}
        </div>
      ) : (
        <div
          onClick={() => setEditingNote(note)}
          style={{
            whiteSpace: 'pre-wrap',
            fontSize: 14,
            color: '#202124',
            cursor: 'pointer',
            lineHeight: 1.5,
          }}
        >
          {note.body}
        </div>
      )}

      {note.labels.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 4 }}>
          {note.labels.map((l) => (
            <span key={l} className="ow-badge-chip">
              {l}
            </span>
          ))}
        </div>
      )}

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 6, paddingTop: 6, borderTop: '1px solid rgba(0,0,0,0.06)' }}>
        <div style={{ display: 'flex', gap: 4 }}>
          {KEEP_COLORS.map((c) => (
            <button
              key={c.id}
              onClick={() => updateNote(note.id, { color: c.id })}
              title={`Barva: ${c.label}`}
              aria-label={`Barva ${c.label}`}
              style={{
                width: 15,
                height: 15,
                borderRadius: '50%',
                border: note.color === c.id ? '2px solid #202124' : '1px solid rgba(0,0,0,0.2)',
                background: c.hex,
                padding: 0,
              }}
            />
          ))}
        </div>
        <div style={{ display: 'flex', gap: 2 }}>
          <button
            className="ow-icon-btn"
            style={{ width: 28, height: 28 }}
            onClick={() => updateNote(note.id, { archived: !note.archived, pinned: false })}
            title={note.archived ? 'Obnovit z archivu' : 'Archivovat'}
            aria-label="Archivovat"
          >
            <Archive size={14} />
          </button>
          <button
            className="ow-icon-btn"
            style={{ width: 28, height: 28 }}
            onClick={() => deleteNote(note.id)}
            title="Smazat"
            aria-label="Smazat"
          >
            <Trash2 size={14} />
          </button>
        </div>
      </div>
    </article>
  );

  return (
    <div className="ow-keep-wrap">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <KeepIcon size={30} />
          <div>
            <h1 style={{ margin: 0, fontSize: 22, fontWeight: 500 }}>Keep Poznámky</h1>
            <div style={{ fontSize: 13, color: '#5f6368' }}>Rychlé poznámky, seznamy a barevné štítky</div>
          </div>
        </div>

        <div className="ow-filter-pills">
          <button
            className={`ow-pill ${!showArchived && activeLabel === 'ALL' ? 'active' : ''}`}
            onClick={() => {
              setShowArchived(false);
              setActiveLabel('ALL');
            }}
          >
            Všechny poznámky
          </button>
          {allLabels.map((lbl) => (
            <button
              key={lbl}
              className={`ow-pill ${!showArchived && activeLabel === lbl ? 'active' : ''}`}
              onClick={() => {
                setShowArchived(false);
                setActiveLabel(lbl);
              }}
            >
              <Tag size={12} style={{ marginRight: 4, verticalAlign: -1 }} />
              {lbl}
            </button>
          ))}
          <button
            className={`ow-pill ${showArchived ? 'active' : ''}`}
            onClick={() => setShowArchived((v) => !v)}
          >
            <Archive size={12} style={{ marginRight: 4, verticalAlign: -1 }} />
            Archiv
          </button>
        </div>
      </div>

      {/* Note Composer */}
      {!showArchived && (
        <form className={`ow-keep-composer keep-bg-${color}`} onSubmit={createNote}>
          {!composerOpen ? (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <input
                style={{ border: 'none', background: 'transparent', outline: 'none', flex: 1, fontSize: 15 }}
                placeholder="Napište poznámku…"
                onFocus={() => setComposerOpen(true)}
                readOnly
              />
              <button
                type="button"
                className="ow-icon-btn"
                title="Nový zaškrtávací seznam"
                onClick={() => {
                  setIsChecklist(true);
                  setComposerOpen(true);
                }}
              >
                <CheckSquare size={18} />
              </button>
            </div>
          ) : (
            <>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <input
                  style={{ border: 'none', background: 'transparent', outline: 'none', flex: 1, fontWeight: 600, fontSize: 15 }}
                  placeholder="Název poznámky"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                />
                <button
                  type="button"
                  className="ow-icon-btn"
                  onClick={() => setPinned((p) => !p)}
                  title="Připnout"
                >
                  <Pin size={16} fill={pinned ? '#202124' : 'none'} />
                </button>
              </div>

              {isChecklist ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {checklistDraft.map((item, idx) => (
                    <div key={idx} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <Square size={15} color="#5f6368" />
                      <input
                        style={{ border: 'none', borderBottom: '1px solid rgba(0,0,0,0.12)', background: 'transparent', outline: 'none', flex: 1, padding: '4px 0' }}
                        placeholder={`Položka ${idx + 1}`}
                        value={item}
                        onChange={(e) => {
                          const next = [...checklistDraft];
                          next[idx] = e.target.value;
                          setChecklistDraft(next);
                        }}
                      />
                    </div>
                  ))}
                  <button
                    type="button"
                    className="ow-btn ow-btn-sm"
                    style={{ alignSelf: 'flex-start' }}
                    onClick={() => setChecklistDraft((d) => [...d, ''])}
                  >
                    <Plus size={14} /> Přidat položku
                  </button>
                </div>
              ) : (
                <textarea
                  rows={3}
                  style={{ border: 'none', background: 'transparent', outline: 'none', resize: 'vertical', fontSize: 14 }}
                  placeholder="Napište poznámku…"
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                  autoFocus
                />
              )}

              <input
                style={{ border: 'none', borderTop: '1px solid rgba(0,0,0,0.08)', background: 'transparent', outline: 'none', paddingTop: 8, fontSize: 12 }}
                placeholder="Štítky oddělené čárkou (např. Práce, Nápady)"
                value={labelInput}
                onChange={(e) => setLabelInput(e.target.value)}
              />

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <button
                    type="button"
                    className={`ow-tool-btn ${isChecklist ? 'active' : ''}`}
                    onClick={() => setIsChecklist((v) => !v)}
                  >
                    <CheckSquare size={15} /> Seznam
                  </button>
                  {KEEP_COLORS.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => setColor(c.id)}
                      style={{
                        width: 18,
                        height: 18,
                        borderRadius: '50%',
                        border: color === c.id ? '2px solid #202124' : '1px solid rgba(0,0,0,0.2)',
                        background: c.hex,
                        padding: 0,
                      }}
                      aria-label={`Barva ${c.label}`}
                    />
                  ))}
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button type="button" className="ow-btn ow-btn-sm" onClick={resetComposer}>
                    Zrušit
                  </button>
                  <button type="submit" className="ow-btn ow-btn-primary ow-btn-sm">
                    Uložit
                  </button>
                </div>
              </div>
            </>
          )}
        </form>
      )}

      {/* Pinned & Other Notes Grids */}
      {pinnedNotes.length > 0 && (
        <section>
          <div className="ow-nav-section-label" style={{ paddingLeft: 0, marginBottom: 8 }}>
            Připnuté
          </div>
          <div className="ow-keep-grid">{pinnedNotes.map(renderNoteCard)}</div>
        </section>
      )}

      <section>
        {pinnedNotes.length > 0 && otherNotes.length > 0 && (
          <div className="ow-nav-section-label" style={{ paddingLeft: 0, marginBottom: 8 }}>
            Ostatní
          </div>
        )}
        {filteredNotes.length === 0 ? (
          <div style={{ textAlign: 'center', padding: 40, color: '#5f6368' }}>
            Žádné poznámky neodpovídají zvolenému filtru.
          </div>
        ) : (
          <div className="ow-keep-grid">{otherNotes.map(renderNoteCard)}</div>
        )}
      </section>

      {/* Edit Note Modal */}
      {editingNote && (
        <div className="ow-modal-backdrop" onClick={() => setEditingNote(null)}>
          <div
            className={`ow-modal keep-bg-${editingNote.color}`}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <input
                className="ow-input"
                style={{ fontWeight: 600, fontSize: 17, background: 'rgba(255,255,255,0.6)' }}
                value={editingNote.title}
                onChange={(e) => setEditingNote({ ...editingNote, title: e.target.value })}
                placeholder="Název"
              />
              <button className="ow-icon-btn" onClick={() => setEditingNote(null)} aria-label="Zavřít">
                <X size={18} />
              </button>
            </div>

            {editingNote.isChecklist ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {editingNote.checklist.map((item, i) => (
                  <div key={item.id} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <input
                      type="checkbox"
                      checked={item.done}
                      onChange={() =>
                        setEditingNote({
                          ...editingNote,
                          checklist: editingNote.checklist.map((c) =>
                            c.id === item.id ? { ...c, done: !c.done } : c
                          ),
                        })
                      }
                    />
                    <input
                      className="ow-input"
                      style={{ background: 'rgba(255,255,255,0.65)' }}
                      value={item.text}
                      onChange={(e) => {
                        const next = [...editingNote.checklist];
                        next[i] = { ...next[i], text: e.target.value };
                        setEditingNote({ ...editingNote, checklist: next });
                      }}
                    />
                  </div>
                ))}
                <button
                  className="ow-btn ow-btn-sm"
                  style={{ alignSelf: 'flex-start' }}
                  onClick={() =>
                    setEditingNote({
                      ...editingNote,
                      checklist: [...editingNote.checklist, { id: uid('ck'), text: '', done: false }],
                    })
                  }
                >
                  <Plus size={14} /> Přidat položku
                </button>
              </div>
            ) : (
              <textarea
                className="ow-input"
                rows={6}
                style={{ background: 'rgba(255,255,255,0.65)' }}
                value={editingNote.body}
                onChange={(e) => setEditingNote({ ...editingNote, body: e.target.value })}
              />
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button className="ow-btn ow-btn-sm" onClick={() => deleteNote(editingNote.id)}>
                <Trash2 size={14} /> Smazat
              </button>
              <button
                className="ow-btn ow-btn-primary ow-btn-sm"
                onClick={() => {
                  updateNote(editingNote.id, editingNote);
                  setEditingNote(null);
                  onNotify('Poznámka uložena.');
                }}
              >
                Hotovo
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
