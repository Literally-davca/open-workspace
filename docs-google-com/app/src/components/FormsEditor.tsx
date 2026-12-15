import React, { useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  BarChart3,
  Check,
  Copy,
  Download,
  Eye,
  Plus,
  Send,
  Star,
  Table2,
  Trash2,
  X,
} from 'lucide-react';
import { FormItem, FormQuestion, QuestionType, SheetCell, SheetItem } from '../types';
import { FormsIcon } from './AppIcons';
import { colIndexToLetter } from '../utils/formulas';
import { downloadFile, formatRelativeDate, uid } from '../utils/storage';

interface FormsEditorProps {
  form: FormItem;
  onChange: (updated: FormItem) => void;
  onBack: () => void;
  onExportToSheet: (sheet: SheetItem) => void;
  onNotify: (msg: string) => void;
}

const QUESTION_TYPES: { value: QuestionType; label: string }[] = [
  { value: 'short', label: 'Krátká odpověď' },
  { value: 'paragraph', label: 'Odstavec' },
  { value: 'radio', label: 'Výběr jedné možnosti' },
  { value: 'checkbox', label: 'Zaškrtávací políčka' },
  { value: 'select', label: 'Rozbalovací seznam' },
  { value: 'scale', label: 'Lineární stupnice (1–5)' },
];

const ACCENT_SWATCHES = ['#7627bb', '#1a73e8', '#188038', '#e37400', '#d93025', '#007b83'];

export const FormsEditor: React.FC<FormsEditorProps> = ({
  form,
  onChange,
  onBack,
  onExportToSheet,
  onNotify,
}) => {
  const [tab, setTab] = useState<'questions' | 'preview' | 'responses'>('questions');
  const [draftAnswers, setDraftAnswers] = useState<Record<string, string | string[]>>({});
  const [submittedNotice, setSubmittedNotice] = useState(false);

  const updateQuestion = (qId: string, patch: Partial<FormQuestion>) => {
    onChange({
      ...form,
      updatedAt: new Date().toISOString(),
      questions: form.questions.map((q) => (q.id === qId ? { ...q, ...patch } : q)),
    });
  };

  const addQuestion = () => {
    const q: FormQuestion = {
      id: uid('q'),
      type: 'radio',
      title: 'Nová otázka',
      required: false,
      options: ['Možnost 1', 'Možnost 2'],
    };
    onChange({
      ...form,
      updatedAt: new Date().toISOString(),
      questions: [...form.questions, q],
    });
  };

  const duplicateQuestion = (q: FormQuestion) => {
    const idx = form.questions.findIndex((item) => item.id === q.id);
    const copy: FormQuestion = { ...q, id: uid('q'), options: [...q.options] };
    const next = [...form.questions];
    next.splice(idx + 1, 0, copy);
    onChange({ ...form, updatedAt: new Date().toISOString(), questions: next });
  };

  const deleteQuestion = (qId: string) => {
    onChange({
      ...form,
      updatedAt: new Date().toISOString(),
      questions: form.questions.filter((q) => q.id !== qId),
    });
  };

  const moveQuestion = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= form.questions.length) return;
    const next = [...form.questions];
    const [item] = next.splice(idx, 1);
    next.splice(target, 0, item);
    onChange({ ...form, questions: next });
  };

  const submitPreview = (e: React.FormEvent) => {
    e.preventDefault();
    for (const q of form.questions) {
      if (!q.required) continue;
      const ans = draftAnswers[q.id];
      const empty = Array.isArray(ans) ? ans.length === 0 : !String(ans || '').trim();
      if (empty) {
        onNotify(`Vyplňte prosím povinnou otázku: „${q.title}“`);
        return;
      }
    }
    onChange({
      ...form,
      updatedAt: new Date().toISOString(),
      responses: [
        {
          id: uid('resp'),
          submittedAt: new Date().toISOString(),
          answers: { ...draftAnswers },
        },
        ...form.responses,
      ],
    });
    setDraftAnswers({});
    setSubmittedNotice(true);
    onNotify('Odpověď byla uložena do přehledu odpovědí.');
  };

  const exportResponsesCsv = () => {
    const header = ['Odesláno', ...form.questions.map((q) => q.title)];
    const rows = form.responses.map((r) => [
      new Date(r.submittedAt).toLocaleString('cs-CZ'),
      ...form.questions.map((q) => {
        const a = r.answers[q.id];
        return Array.isArray(a) ? a.join(', ') : String(a || '');
      }),
    ]);
    const csv = [header, ...rows]
      .map((row) => row.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(';'))
      .join('\n');
    downloadFile(`${form.title || 'formular'}-odpovedi.csv`, '\uFEFF' + csv, 'text/csv;charset=utf-8');
    onNotify('Odpovědi formuláře byly exportovány do CSV.');
  };

  const openResponsesInSheets = () => {
    const cells: Record<string, SheetCell> = {
      A1: { raw: 'Odesláno', bold: true, bg: '#f3e8fd', color: '#7627bb' },
    };
    form.questions.forEach((q, idx) => {
      const k = `${colIndexToLetter(idx + 1)}1`;
      cells[k] = { raw: q.title, bold: true, bg: '#f3e8fd', color: '#7627bb' };
    });
    form.responses.forEach((resp, rIdx) => {
      const rowNum = rIdx + 2;
      cells[`A${rowNum}`] = { raw: new Date(resp.submittedAt).toLocaleString('cs-CZ') };
      form.questions.forEach((q, cIdx) => {
        const val = resp.answers[q.id];
        const k = `${colIndexToLetter(cIdx + 1)}${rowNum}`;
        cells[k] = { raw: Array.isArray(val) ? val.join(', ') : String(val || '') };
      });
    });

    const newSheet: SheetItem = {
      id: uid('sheet'),
      kind: 'sheet',
      title: `${form.title} (Odpovědi)`,
      starred: false,
      updatedAt: new Date().toISOString(),
      tabs: [
        {
          id: uid('tab'),
          name: 'Odpovědi formuláře',
          rows: Math.max(20, form.responses.length + 5),
          cols: Math.max(8, form.questions.length + 2),
          cells,
        },
      ],
    };
    onExportToSheet(newSheet);
  };

  return (
    <div className="ow-editor-shell">
      <div className="ow-editor-header">
        <div className="ow-editor-title-group">
          <button className="ow-icon-btn" onClick={onBack} title="Zpět na přehled" aria-label="Zpět na přehled">
            <ArrowLeft size={18} />
          </button>
          <FormsIcon size={28} />
          <input
            className="ow-title-input"
            value={form.title}
            onChange={(e) => onChange({ ...form, title: e.target.value, updatedAt: new Date().toISOString() })}
            aria-label="Název formuláře"
          />
          <button
            className="ow-icon-btn"
            onClick={() => onChange({ ...form, starred: !form.starred })}
            aria-label="Oblíbené"
          >
            <Star size={18} fill={form.starred ? '#f9ab00' : 'none'} color={form.starred ? '#f9ab00' : '#5f6368'} />
          </button>
          <span className="ow-saved-pill ow-hide-mobile">
            <Check size={14} color="#188038" /> Uloženo
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }} title="Barva motivu">
            {ACCENT_SWATCHES.map((hex) => (
              <button
                key={hex}
                onClick={() => onChange({ ...form, accent: hex })}
                aria-label={`Barva ${hex}`}
                style={{
                  width: 18,
                  height: 18,
                  borderRadius: '50%',
                  border: form.accent === hex ? '2px solid #202124' : '1px solid rgba(0,0,0,0.15)',
                  background: hex,
                  padding: 0,
                }}
              />
            ))}
          </div>
          <button
            className="ow-btn ow-btn-sm"
            onClick={() => {
              setSubmittedNotice(false);
              setTab('preview');
            }}
          >
            <Eye size={15} /> Vyplnit
          </button>
        </div>
      </div>

      {/* Forms Mode Tabs */}
      <div className="ow-forms-tabs" role="tablist">
        <button
          role="tab"
          aria-selected={tab === 'questions'}
          className={`ow-forms-tab ${tab === 'questions' ? 'active' : ''}`}
          style={tab === 'questions' ? { color: form.accent, borderBottomColor: form.accent } : undefined}
          onClick={() => setTab('questions')}
        >
          Otázky ({form.questions.length})
        </button>
        <button
          role="tab"
          aria-selected={tab === 'preview'}
          className={`ow-forms-tab ${tab === 'preview' ? 'active' : ''}`}
          style={tab === 'preview' ? { color: form.accent, borderBottomColor: form.accent } : undefined}
          onClick={() => {
            setSubmittedNotice(false);
            setTab('preview');
          }}
        >
          Náhled &amp; Vyplnit
        </button>
        <button
          role="tab"
          aria-selected={tab === 'responses'}
          className={`ow-forms-tab ${tab === 'responses' ? 'active' : ''}`}
          style={tab === 'responses' ? { color: form.accent, borderBottomColor: form.accent } : undefined}
          onClick={() => setTab('responses')}
        >
          Odpovědi ({form.responses.length})
        </button>
      </div>

      <div className="ow-forms-scroll">
        {/* TAB 1: QUESTION BUILDER */}
        {tab === 'questions' && (
          <div className="ow-forms-column">
            <div className="ow-form-card ow-form-hero-card" style={{ borderTopColor: form.accent }}>
              <input
                className="ow-input"
                style={{ fontSize: 24, fontWeight: 500, border: 'none', borderBottom: '1px solid #e8eaed', borderRadius: 0, paddingLeft: 0 }}
                value={form.title}
                onChange={(e) => onChange({ ...form, title: e.target.value })}
                placeholder="Název formuláře"
              />
              <textarea
                className="ow-input"
                rows={2}
                style={{ border: 'none', borderBottom: '1px solid #e8eaed', borderRadius: 0, paddingLeft: 0, marginTop: 8, resize: 'vertical' }}
                value={form.description}
                onChange={(e) => onChange({ ...form, description: e.target.value })}
                placeholder="Popis formuláře…"
              />
            </div>

            {form.questions.map((q, idx) => (
              <div key={q.id} className="ow-form-card">
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', marginBottom: 12 }}>
                  <input
                    className="ow-input"
                    style={{ flex: '1 1 240px', fontWeight: 500 }}
                    value={q.title}
                    onChange={(e) => updateQuestion(q.id, { title: e.target.value })}
                    placeholder="Text otázky"
                  />
                  <select
                    className="ow-input"
                    style={{ width: 'auto', minWidth: 180 }}
                    value={q.type}
                    onChange={(e) => {
                      const nextType = e.target.value as QuestionType;
                      updateQuestion(q.id, {
                        type: nextType,
                        options:
                          ['radio', 'checkbox', 'select'].includes(nextType) && q.options.length === 0
                            ? ['Možnost 1', 'Možnost 2']
                            : nextType === 'scale'
                              ? ['1', '2', '3', '4', '5']
                              : q.options,
                      });
                    }}
                  >
                    {QUESTION_TYPES.map((t) => (
                      <option key={t.value} value={t.value}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                </div>

                {['radio', 'checkbox', 'select'].includes(q.type) && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 12 }}>
                    {q.options.map((opt, oIdx) => (
                      <div key={oIdx} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span style={{ color: '#5f6368', fontSize: 13 }}>
                          {q.type === 'radio' ? '○' : q.type === 'checkbox' ? '☐' : `${oIdx + 1}.`}
                        </span>
                        <input
                          className="ow-input"
                          value={opt}
                          onChange={(e) => {
                            const nextOpts = [...q.options];
                            nextOpts[oIdx] = e.target.value;
                            updateQuestion(q.id, { options: nextOpts });
                          }}
                        />
                        {q.options.length > 1 && (
                          <button
                            className="ow-icon-btn"
                            style={{ width: 28, height: 28 }}
                            onClick={() =>
                              updateQuestion(q.id, {
                                options: q.options.filter((_, i) => i !== oIdx),
                              })
                            }
                            aria-label="Odebrat možnost"
                          >
                            <X size={15} />
                          </button>
                        )}
                      </div>
                    ))}
                    <button
                      className="ow-btn ow-btn-sm"
                      style={{ alignSelf: 'flex-start' }}
                      onClick={() =>
                        updateQuestion(q.id, {
                          options: [...q.options, `Možnost ${q.options.length + 1}`],
                        })
                      }
                    >
                      <Plus size={14} /> Přidat možnost
                    </button>
                  </div>
                )}

                {q.type === 'scale' && (
                  <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
                    <input
                      className="ow-input"
                      style={{ flex: '1 1 160px' }}
                      placeholder="Popisek pro 1 (např. Málo)"
                      value={q.scaleMinLabel || ''}
                      onChange={(e) => updateQuestion(q.id, { scaleMinLabel: e.target.value })}
                    />
                    <input
                      className="ow-input"
                      style={{ flex: '1 1 160px' }}
                      placeholder="Popisek pro 5 (např. Skvělé)"
                      value={q.scaleMaxLabel || ''}
                      onChange={(e) => updateQuestion(q.id, { scaleMaxLabel: e.target.value })}
                    />
                  </div>
                )}

                <div
                  style={{
                    borderTop: '1px solid #e8eaed',
                    paddingTop: 10,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: 8,
                  }}
                >
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={q.required}
                      onChange={(e) => updateQuestion(q.id, { required: e.target.checked })}
                    />
                    Povinná otázka
                  </label>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                    <button className="ow-icon-btn" onClick={() => moveQuestion(idx, -1)} title="Posunout nahoru" aria-label="Nahoru">
                      <ArrowUp size={16} />
                    </button>
                    <button className="ow-icon-btn" onClick={() => moveQuestion(idx, 1)} title="Posunout dolů" aria-label="Dolů">
                      <ArrowDown size={16} />
                    </button>
                    <button className="ow-icon-btn" onClick={() => duplicateQuestion(q)} title="Duplikovat" aria-label="Duplikovat">
                      <Copy size={16} />
                    </button>
                    <button className="ow-icon-btn" onClick={() => deleteQuestion(q.id)} title="Smazat otázku" aria-label="Smazat">
                      <Trash2 size={16} color="#d93025" />
                    </button>
                  </div>
                </div>
              </div>
            ))}

            <button
              className="ow-btn ow-btn-primary ow-btn-pill"
              style={{ alignSelf: 'center', background: form.accent, borderColor: form.accent }}
              onClick={addQuestion}
            >
              <Plus size={16} /> Přidat otázku
            </button>
          </div>
        )}

        {/* TAB 2: LIVE FILLABLE PREVIEW */}
        {tab === 'preview' && (
          <form className="ow-forms-column" onSubmit={submitPreview}>
            <div className="ow-form-card ow-form-hero-card" style={{ borderTopColor: form.accent }}>
              <h1 style={{ margin: '0 0 8px', fontSize: 26, fontWeight: 500 }}>{form.title}</h1>
              {form.description && <p style={{ margin: 0, color: '#5f6368' }}>{form.description}</p>}
            </div>

            {submittedNotice ? (
              <div className="ow-form-card" style={{ textAlign: 'center', padding: '32px 24px' }}>
                <h2 style={{ margin: '0 0 8px', fontSize: 20 }}>Vaše odpověď byla zaznamenána</h2>
                <p style={{ margin: '0 0 18px', color: '#5f6368' }}>
                  Děkujeme za vyplnění formuláře. Výsledky si můžete ihned prohlédnout v záložce Odpovědi.
                </p>
                <div style={{ display: 'flex', justifyContent: 'center', gap: 10, flexWrap: 'wrap' }}>
                  <button type="button" className="ow-btn" onClick={() => setSubmittedNotice(false)}>
                    Odeslat další odpověď
                  </button>
                  <button
                    type="button"
                    className="ow-btn ow-btn-primary"
                    style={{ background: form.accent, borderColor: form.accent }}
                    onClick={() => setTab('responses')}
                  >
                    <BarChart3 size={15} /> Zobrazit odpovědi ({form.responses.length})
                  </button>
                </div>
              </div>
            ) : (
              <>
                {form.questions.map((q) => (
                  <div key={q.id} className="ow-form-card">
                    <div style={{ fontWeight: 500, fontSize: 15, marginBottom: 12 }}>
                      {q.title}
                      {q.required && <span style={{ color: '#d93025', marginLeft: 4 }}>*</span>}
                    </div>

                    {q.type === 'short' && (
                      <input
                        className="ow-input"
                        placeholder="Vaše odpověď"
                        value={String(draftAnswers[q.id] || '')}
                        onChange={(e) => setDraftAnswers((d) => ({ ...d, [q.id]: e.target.value }))}
                      />
                    )}

                    {q.type === 'paragraph' && (
                      <textarea
                        className="ow-input"
                        rows={3}
                        placeholder="Delší odpověď"
                        value={String(draftAnswers[q.id] || '')}
                        onChange={(e) => setDraftAnswers((d) => ({ ...d, [q.id]: e.target.value }))}
                      />
                    )}

                    {q.type === 'radio' && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        {q.options.map((opt) => (
                          <label key={opt} style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer' }}>
                            <input
                              type="radio"
                              name={q.id}
                              checked={draftAnswers[q.id] === opt}
                              onChange={() => setDraftAnswers((d) => ({ ...d, [q.id]: opt }))}
                            />
                            <span>{opt}</span>
                          </label>
                        ))}
                      </div>
                    )}

                    {q.type === 'checkbox' && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        {q.options.map((opt) => {
                          const current = Array.isArray(draftAnswers[q.id])
                            ? (draftAnswers[q.id] as string[])
                            : [];
                          const checked = current.includes(opt);
                          return (
                            <label key={opt} style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer' }}>
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => {
                                  const next = checked
                                    ? current.filter((v) => v !== opt)
                                    : [...current, opt];
                                  setDraftAnswers((d) => ({ ...d, [q.id]: next }));
                                }}
                              />
                              <span>{opt}</span>
                            </label>
                          );
                        })}
                      </div>
                    )}

                    {q.type === 'select' && (
                      <select
                        className="ow-input"
                        value={String(draftAnswers[q.id] || '')}
                        onChange={(e) => setDraftAnswers((d) => ({ ...d, [q.id]: e.target.value }))}
                      >
                        <option value="">Vyberte možnost…</option>
                        {q.options.map((opt) => (
                          <option key={opt} value={opt}>
                            {opt}
                          </option>
                        ))}
                      </select>
                    )}

                    {q.type === 'scale' && (
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
                        {q.scaleMinLabel && <span style={{ fontSize: 12, color: '#5f6368' }}>{q.scaleMinLabel}</span>}
                        <div style={{ display: 'flex', gap: 12 }}>
                          {['1', '2', '3', '4', '5'].map((num) => (
                            <label key={num} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
                              <span style={{ fontSize: 13 }}>{num}</span>
                              <input
                                type="radio"
                                name={q.id}
                                checked={draftAnswers[q.id] === num}
                                onChange={() => setDraftAnswers((d) => ({ ...d, [q.id]: num }))}
                              />
                            </label>
                          ))}
                        </div>
                        {q.scaleMaxLabel && <span style={{ fontSize: 12, color: '#5f6368' }}>{q.scaleMaxLabel}</span>}
                      </div>
                    )}
                  </div>
                ))}

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <button
                    type="submit"
                    className="ow-btn ow-btn-primary"
                    style={{ background: form.accent, borderColor: form.accent }}
                  >
                    <Send size={15} /> Odeslat formulář
                  </button>
                  <button type="button" className="ow-btn" onClick={() => setDraftAnswers({})}>
                    Vymazat odpovědi
                  </button>
                </div>
              </>
            )}
          </form>
        )}

        {/* TAB 3: RESPONSES & ANALYTICS */}
        {tab === 'responses' && (
          <div className="ow-forms-column">
            <div className="ow-form-card" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
              <div>
                <h2 style={{ margin: 0, fontSize: 22, fontWeight: 500 }}>
                  {form.responses.length}{' '}
                  {form.responses.length === 1 ? 'odpověď' : form.responses.length >= 2 && form.responses.length <= 4 ? 'odpovědi' : 'odpovědí'}
                </h2>
                <span style={{ fontSize: 13, color: '#5f6368' }}>Přehled souhrnných výsledků</span>
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button className="ow-btn ow-btn-sm" onClick={openResponsesInSheets} disabled={form.responses.length === 0}>
                  <Table2 size={15} color="#188038" /> Otevřít v Tabulkách
                </button>
                <button className="ow-btn ow-btn-sm" onClick={exportResponsesCsv} disabled={form.responses.length === 0}>
                  <Download size={15} /> Export CSV
                </button>
              </div>
            </div>

            {form.responses.length === 0 ? (
              <div className="ow-form-card" style={{ textAlign: 'center', color: '#5f6368', padding: 32 }}>
                Zatím nebyly odeslány žádné odpovědi. Přepněte na záložku <strong>Náhled &amp; Vyplnit</strong> a odešlete první testovací záznam.
              </div>
            ) : (
              form.questions.map((q) => {
                const isChoice = ['radio', 'checkbox', 'select', 'scale'].includes(q.type);
                const counts: Record<string, number> = {};
                const texts: { text: string; when: string }[] = [];

                form.responses.forEach((r) => {
                  const ans = r.answers[q.id];
                  if (isChoice) {
                    const list = Array.isArray(ans) ? ans : ans ? [ans] : [];
                    list.forEach((v) => {
                      counts[v] = (counts[v] || 0) + 1;
                    });
                  } else if (ans && String(ans).trim()) {
                    texts.push({ text: String(ans), when: formatRelativeDate(r.submittedAt) });
                  }
                });

                const keys = q.type === 'scale' ? ['1', '2', '3', '4', '5'] : q.options;

                return (
                  <div key={q.id} className="ow-form-card">
                    <h3 style={{ margin: '0 0 12px', fontSize: 16, fontWeight: 500 }}>{q.title}</h3>
                    {isChoice ? (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        {keys.map((opt) => {
                          const c = counts[opt] || 0;
                          const pct = form.responses.length ? Math.round((c / form.responses.length) * 100) : 0;
                          return (
                            <div key={opt}>
                              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, marginBottom: 4 }}>
                                <span>{opt}</span>
                                <span style={{ color: '#5f6368' }}>
                                  {c} ({pct} %)
                                </span>
                              </div>
                              <div style={{ height: 10, background: '#f1f3f4', borderRadius: 999, overflow: 'hidden' }}>
                                <div
                                  style={{
                                    width: `${pct}%`,
                                    height: '100%',
                                    background: form.accent,
                                    borderRadius: 999,
                                  }}
                                />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                        {texts.length === 0 ? (
                          <span style={{ fontSize: 13, color: '#5f6368' }}>Bez textových odpovědí.</span>
                        ) : (
                          texts.map((t, i) => (
                            <div
                              key={i}
                              style={{
                                background: '#f8f9fa',
                                borderRadius: 6,
                                padding: '8px 12px',
                                fontSize: 13,
                                display: 'flex',
                                justifyContent: 'space-between',
                                gap: 10,
                              }}
                            >
                              <span>{t.text}</span>
                              <span style={{ fontSize: 11, color: '#5f6368', whiteSpace: 'nowrap' }}>{t.when}</span>
                            </div>
                          ))
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>
    </div>
  );
};
