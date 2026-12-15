import React, { useEffect, useRef, useState } from 'react';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Bold,
  Check,
  ChevronLeft,
  ChevronRight,
  Circle,
  Copy,
  Play,
  Plus,
  Square,
  Star,
  Trash2,
  Type,
  X,
} from 'lucide-react';
import { SlideDeckItem, SlideElement, SlideThemeId } from '../types';
import { SlidesIcon } from './AppIcons';
import { uid } from '../utils/storage';

interface SlidesEditorProps {
  deck: SlideDeckItem;
  onChange: (updated: SlideDeckItem) => void;
  onBack: () => void;
  onNotify: (msg: string) => void;
}

const SLIDE_THEMES: Record<SlideThemeId, { label: string; bg: string; text: string; muted: string; accentBg: string }> = {
  light: {
    label: 'Světlý',
    bg: '#ffffff',
    text: '#202124',
    muted: '#5f6368',
    accentBg: '#e8f0fe',
  },
  dark: {
    label: 'Tmavý',
    bg: '#1e222a',
    text: '#f8f9fa',
    muted: '#bdc1c6',
    accentBg: '#2d3748',
  },
  blue: {
    label: 'Modrý',
    bg: 'linear-gradient(135deg, #174ea6 0%, #1a73e8 100%)',
    text: '#ffffff',
    muted: '#d2e3fc',
    accentBg: '#ffffff',
  },
  sand: {
    label: 'Teplý',
    bg: '#fdf7ee',
    text: '#2d241e',
    muted: '#6f5e53',
    accentBg: '#f6e4cb',
  },
};

export const SlidesEditor: React.FC<SlidesEditorProps> = ({
  deck,
  onChange,
  onBack,
  onNotify,
}) => {
  const [activeSlideIndex, setActiveSlideIndex] = useState(0);
  const [selectedElId, setSelectedElId] = useState<string | null>(null);
  const [presenting, setPresenting] = useState(false);
  const stageRef = useRef<HTMLDivElement>(null);

  const safeIndex = Math.min(activeSlideIndex, Math.max(0, deck.slides.length - 1));
  const activeSlide = deck.slides[safeIndex];
  const selectedEl = activeSlide?.elements.find((el) => el.id === selectedElId) || null;
  const theme = SLIDE_THEMES[deck.theme] || SLIDE_THEMES.light;

  useEffect(() => {
    if (!presenting) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPresenting(false);
      else if (e.key === 'ArrowRight' || e.key === ' ') {
        e.preventDefault();
        setActiveSlideIndex((i) => Math.min(deck.slides.length - 1, i + 1));
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setActiveSlideIndex((i) => Math.max(0, i - 1));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [presenting, deck.slides.length]);

  const updateSlide = (updater: (slide: typeof activeSlide) => typeof activeSlide) => {
    if (!activeSlide) return;
    onChange({
      ...deck,
      updatedAt: new Date().toISOString(),
      slides: deck.slides.map((s, idx) => (idx === safeIndex ? updater(s) : s)),
    });
  };

  const updateElement = (elId: string, patch: Partial<SlideElement>) => {
    updateSlide((s) => ({
      ...s,
      elements: s.elements.map((el) => (el.id === elId ? { ...el, ...patch } : el)),
    }));
  };

  const addSlide = () => {
    const newSlide = {
      id: uid('slide'),
      notes: '',
      elements: [
        {
          id: uid('el'),
          type: 'text' as const,
          x: 8,
          y: 12,
          w: 84,
          h: 16,
          text: 'Nadpis nového snímku',
          fontSize: 36,
          bold: true,
          align: 'left' as const,
          color: theme.text,
          bg: 'transparent',
        },
        {
          id: uid('el'),
          type: 'text' as const,
          x: 8,
          y: 34,
          w: 84,
          h: 44,
          text: '• Hlavní bod číslo jedna\n• Hlavní bod číslo dva\n• Shrnutí nebo další krok',
          fontSize: 22,
          align: 'left' as const,
          color: theme.muted,
          bg: 'transparent',
        },
      ],
    };
    const nextSlides = [...deck.slides];
    nextSlides.splice(safeIndex + 1, 0, newSlide);
    onChange({ ...deck, updatedAt: new Date().toISOString(), slides: nextSlides });
    setActiveSlideIndex(safeIndex + 1);
    setSelectedElId(null);
  };

  const duplicateSlide = () => {
    if (!activeSlide) return;
    const copy = {
      ...activeSlide,
      id: uid('slide'),
      elements: activeSlide.elements.map((e) => ({ ...e, id: uid('el') })),
    };
    const nextSlides = [...deck.slides];
    nextSlides.splice(safeIndex + 1, 0, copy);
    onChange({ ...deck, updatedAt: new Date().toISOString(), slides: nextSlides });
    setActiveSlideIndex(safeIndex + 1);
  };

  const deleteSlide = () => {
    if (deck.slides.length <= 1) {
      onNotify('Prezentace musí obsahovat alespoň jeden snímek.');
      return;
    }
    const nextSlides = deck.slides.filter((_, idx) => idx !== safeIndex);
    onChange({ ...deck, updatedAt: new Date().toISOString(), slides: nextSlides });
    setActiveSlideIndex(Math.max(0, safeIndex - 1));
    setSelectedElId(null);
  };

  const moveSlide = (dir: -1 | 1) => {
    const target = safeIndex + dir;
    if (target < 0 || target >= deck.slides.length) return;
    const next = [...deck.slides];
    const [item] = next.splice(safeIndex, 1);
    next.splice(target, 0, item);
    onChange({ ...deck, slides: next });
    setActiveSlideIndex(target);
  };

  const addElement = (type: SlideElement['type']) => {
    const el: SlideElement = {
      id: uid('el'),
      type,
      x: 20,
      y: 30,
      w: type === 'circle' ? 22 : 34,
      h: type === 'circle' ? 38 : 22,
      text: type === 'text' ? 'Nové textové pole' : 'Tvar',
      fontSize: type === 'text' ? 24 : 18,
      bold: type !== 'text',
      align: 'center',
      color: type === 'text' ? theme.text : '#1a73e8',
      bg: type === 'text' ? 'transparent' : theme.accentBg,
    };
    updateSlide((s) => ({ ...s, elements: [...s.elements, el] }));
    setSelectedElId(el.id);
  };

  const deleteSelectedElement = () => {
    if (!selectedElId) return;
    updateSlide((s) => ({
      ...s,
      elements: s.elements.filter((el) => el.id !== selectedElId),
    }));
    setSelectedElId(null);
  };

  const startDrag = (e: React.PointerEvent, el: SlideElement) => {
    if ((e.target as HTMLElement).tagName === 'TEXTAREA') return;
    e.stopPropagation();
    setSelectedElId(el.id);
    const stage = stageRef.current;
    if (!stage) return;
    const rect = stage.getBoundingClientRect();
    const startX = e.clientX;
    const startY = e.clientY;
    const origX = el.x;
    const origY = el.y;

    const onMove = (mv: PointerEvent) => {
      const dx = ((mv.clientX - startX) / rect.width) * 100;
      const dy = ((mv.clientY - startY) / rect.height) * 100;
      updateElement(el.id, {
        x: Math.max(0, Math.min(100 - el.w, Math.round((origX + dx) * 10) / 10)),
        y: Math.max(0, Math.min(100 - el.h, Math.round((origY + dy) * 10) / 10)),
      });
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  if (!activeSlide) return null;

  return (
    <div className="ow-editor-shell">
      <div className="ow-editor-header">
        <div className="ow-editor-title-group">
          <button className="ow-icon-btn" onClick={onBack} title="Zpět na přehled" aria-label="Zpět na přehled">
            <ArrowLeft size={18} />
          </button>
          <SlidesIcon size={28} />
          <input
            className="ow-title-input"
            value={deck.title}
            onChange={(e) => onChange({ ...deck, title: e.target.value, updatedAt: new Date().toISOString() })}
            aria-label="Název prezentace"
          />
          <button
            className="ow-icon-btn"
            onClick={() => onChange({ ...deck, starred: !deck.starred })}
            aria-label="Oblíbené"
          >
            <Star size={18} fill={deck.starred ? '#f9ab00' : 'none'} color={deck.starred ? '#f9ab00' : '#5f6368'} />
          </button>
          <span className="ow-saved-pill ow-hide-mobile">
            <Check size={14} color="#188038" /> Uloženo · {deck.slides.length} snímků
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button className="ow-btn ow-btn-primary ow-btn-sm ow-btn-pill" onClick={() => setPresenting(true)}>
            <Play size={15} /> Prezentovat
          </button>
        </div>
      </div>

      {/* Slides Toolbar */}
      <div className="ow-toolbar" role="toolbar" aria-label="Nástroje prezentace">
        <button className="ow-tool-btn" onClick={addSlide} title="Přidat nový snímek">
          <Plus size={16} /> Nový snímek
        </button>
        <button className="ow-tool-btn" onClick={duplicateSlide} title="Duplikovat snímek" aria-label="Duplikovat snímek">
          <Copy size={15} />
        </button>
        <button className="ow-tool-btn" onClick={() => moveSlide(-1)} title="Posunout nahoru" aria-label="Posunout snímek nahoru">
          <ArrowUp size={15} />
        </button>
        <button className="ow-tool-btn" onClick={() => moveSlide(1)} title="Posunout dolů" aria-label="Posunout snímek dolů">
          <ArrowDown size={15} />
        </button>
        <button className="ow-tool-btn" onClick={deleteSlide} title="Smazat snímek" aria-label="Smazat snímek">
          <Trash2 size={15} />
        </button>

        <div className="ow-tool-sep" />
        <button className="ow-tool-btn" onClick={() => addElement('text')}>
          <Type size={15} /> Text
        </button>
        <button className="ow-tool-btn" onClick={() => addElement('rounded')}>
          <Square size={15} /> Karta
        </button>
        <button className="ow-tool-btn" onClick={() => addElement('circle')}>
          <Circle size={15} /> Kruh
        </button>

        <div className="ow-tool-sep" />
        <select
          className="ow-tool-select"
          value={deck.theme}
          onChange={(e) => onChange({ ...deck, theme: e.target.value as SlideThemeId })}
          aria-label="Motiv prezentace"
        >
          {Object.entries(SLIDE_THEMES).map(([id, t]) => (
            <option key={id} value={id}>
              Motiv: {t.label}
            </option>
          ))}
        </select>

        {selectedEl && (
          <>
            <div className="ow-tool-sep" />
            <select
              className="ow-tool-select"
              value={selectedEl.fontSize}
              onChange={(e) => updateElement(selectedEl.id, { fontSize: Number(e.target.value) })}
              aria-label="Velikost písma prvku"
            >
              {[14, 16, 18, 22, 26, 32, 40, 48].map((sz) => (
                <option key={sz} value={sz}>
                  {sz} px
                </option>
              ))}
            </select>
            <button
              className={`ow-tool-btn ${selectedEl.bold ? 'active' : ''}`}
              onClick={() => updateElement(selectedEl.id, { bold: !selectedEl.bold })}
              aria-label="Tučné"
            >
              <Bold size={15} />
            </button>
            <button
              className={`ow-tool-btn ${selectedEl.align === 'left' ? 'active' : ''}`}
              onClick={() => updateElement(selectedEl.id, { align: 'left' })}
              aria-label="Zarovnat vlevo"
            >
              <AlignLeft size={15} />
            </button>
            <button
              className={`ow-tool-btn ${selectedEl.align === 'center' ? 'active' : ''}`}
              onClick={() => updateElement(selectedEl.id, { align: 'center' })}
              aria-label="Na střed"
            >
              <AlignCenter size={15} />
            </button>
            <button
              className={`ow-tool-btn ${selectedEl.align === 'right' ? 'active' : ''}`}
              onClick={() => updateElement(selectedEl.id, { align: 'right' })}
              aria-label="Zarovnat vpravo"
            >
              <AlignRight size={15} />
            </button>
            <label className="ow-tool-btn" title="Barva textu">
              <span style={{ fontWeight: 700, color: selectedEl.color }}>A</span>
              <input
                type="color"
                value={selectedEl.color}
                onChange={(e) => updateElement(selectedEl.id, { color: e.target.value })}
                style={{ width: 0, height: 0, opacity: 0, position: 'absolute' }}
              />
            </label>
            <label className="ow-tool-btn" title="Pozadí prvku">
              <span
                style={{
                  width: 14,
                  height: 14,
                  borderRadius: 3,
                  border: '1px solid #5f6368',
                  background: selectedEl.bg === 'transparent' ? '#ffffff' : selectedEl.bg,
                }}
              />
              <input
                type="color"
                value={selectedEl.bg === 'transparent' ? '#e8f0fe' : selectedEl.bg}
                onChange={(e) => updateElement(selectedEl.id, { bg: e.target.value })}
                style={{ width: 0, height: 0, opacity: 0, position: 'absolute' }}
              />
            </label>
            <button className="ow-tool-btn" onClick={deleteSelectedElement} title="Odstranit prvek">
              <Trash2 size={15} color="#d93025" />
            </button>
          </>
        )}
      </div>

      {/* Filmstrip + Stage */}
      <div className="ow-slides-workspace">
        <aside className="ow-filmstrip" aria-label="Přehled snímků">
          {deck.slides.map((s, idx) => (
            <div
              key={s.id}
              className={`ow-thumb-card ${idx === safeIndex ? 'active' : ''}`}
              onClick={() => {
                setActiveSlideIndex(idx);
                setSelectedElId(null);
              }}
            >
              <span className="ow-thumb-num">{idx + 1}</span>
              <div className="ow-thumb-box" style={{ background: theme.bg }}>
                {s.elements.map((el) => (
                  <div
                    key={el.id}
                    style={{
                      position: 'absolute',
                      left: `${el.x}%`,
                      top: `${el.y}%`,
                      width: `${el.w}%`,
                      height: `${el.h}%`,
                      background: el.bg,
                      color: el.color,
                      borderRadius: el.type === 'circle' ? '999px' : el.type === 'rounded' ? '3px' : '0',
                      fontSize: Math.max(4, el.fontSize * 0.16),
                      fontWeight: el.bold ? 700 : 400,
                      textAlign: el.align || 'left',
                      overflow: 'hidden',
                      padding: 2,
                      lineHeight: 1.2,
                    }}
                  >
                    {el.text}
                  </div>
                ))}
              </div>
            </div>
          ))}
        </aside>

        <div className="ow-slides-stage-col">
          <div className="ow-slide-canvas-outer" onClick={() => setSelectedElId(null)}>
            <div
              ref={stageRef}
              className="ow-slide-stage"
              style={{ background: theme.bg }}
            >
              {activeSlide.elements.map((el) => {
                const isSelected = el.id === selectedElId;
                return (
                  <div
                    key={el.id}
                    className={`ow-slide-el ${isSelected ? 'selected' : ''}`}
                    style={{
                      left: `${el.x}%`,
                      top: `${el.y}%`,
                      width: `${el.w}%`,
                      height: `${el.h}%`,
                      background: el.bg,
                      color: el.color,
                      borderRadius: el.type === 'circle' ? '999px' : el.type === 'rounded' ? '12px' : '4px',
                      justifyContent:
                        el.align === 'center' ? 'center' : el.align === 'right' ? 'flex-end' : 'flex-start',
                    }}
                    onPointerDown={(e) => startDrag(e, el)}
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedElId(el.id);
                    }}
                  >
                    {isSelected ? (
                      <textarea
                        value={el.text}
                        onChange={(e) => updateElement(el.id, { text: e.target.value })}
                        style={{
                          width: '100%',
                          height: '100%',
                          border: 'none',
                          outline: 'none',
                          resize: 'none',
                          background: 'transparent',
                          color: el.color,
                          fontSize: `${Math.max(12, el.fontSize * 0.85)}px`,
                          fontWeight: el.bold ? 700 : 400,
                          textAlign: el.align || 'left',
                          lineHeight: 1.25,
                        }}
                      />
                    ) : (
                      <div
                        style={{
                          width: '100%',
                          whiteSpace: 'pre-wrap',
                          fontSize: `${Math.max(12, el.fontSize * 0.85)}px`,
                          fontWeight: el.bold ? 700 : 400,
                          textAlign: el.align || 'left',
                          lineHeight: 1.25,
                        }}
                      >
                        {el.text}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          <div className="ow-slide-notes-bar">
            <textarea
              className="ow-slide-notes-input"
              placeholder="Poznámky lektora k tomuto snímku…"
              value={activeSlide.notes}
              onChange={(e) => updateSlide((s) => ({ ...s, notes: e.target.value }))}
            />
          </div>
        </div>
      </div>

      {/* Fullscreen Presentation Mode */}
      {presenting && (
        <div className="ow-present-overlay" role="dialog" aria-label="Režim prezentace">
          <div
            className="ow-slide-stage"
            style={{ background: theme.bg, maxWidth: '1100px', width: '92vw' }}
          >
            {activeSlide.elements.map((el) => (
              <div
                key={el.id}
                style={{
                  position: 'absolute',
                  left: `${el.x}%`,
                  top: `${el.y}%`,
                  width: `${el.w}%`,
                  height: `${el.h}%`,
                  background: el.bg,
                  color: el.color,
                  borderRadius: el.type === 'circle' ? '999px' : el.type === 'rounded' ? '14px' : '4px',
                  padding: '12px 16px',
                  display: 'flex',
                  alignItems: 'center',
                  whiteSpace: 'pre-wrap',
                  fontSize: `${el.fontSize}px`,
                  fontWeight: el.bold ? 700 : 400,
                  textAlign: el.align || 'left',
                  lineHeight: 1.25,
                }}
              >
                <div style={{ width: '100%' }}>{el.text}</div>
              </div>
            ))}
          </div>

          <div
            style={{
              marginTop: 18,
              display: 'flex',
              alignItems: 'center',
              gap: 12,
              background: 'rgba(255,255,255,0.12)',
              padding: '8px 16px',
              borderRadius: 999,
              color: '#ffffff',
            }}
          >
            <button
              className="ow-icon-btn"
              style={{ color: '#ffffff' }}
              onClick={() => setActiveSlideIndex((i) => Math.max(0, i - 1))}
              disabled={safeIndex === 0}
              aria-label="Předchozí snímek"
            >
              <ChevronLeft size={20} />
            </button>
            <span style={{ fontSize: 14, fontWeight: 500 }}>
              {safeIndex + 1} / {deck.slides.length}
            </span>
            <button
              className="ow-icon-btn"
              style={{ color: '#ffffff' }}
              onClick={() => setActiveSlideIndex((i) => Math.min(deck.slides.length - 1, i + 1))}
              disabled={safeIndex === deck.slides.length - 1}
              aria-label="Další snímek"
            >
              <ChevronRight size={20} />
            </button>
            <button
              className="ow-icon-btn"
              style={{ color: '#ffffff' }}
              onClick={() => setPresenting(false)}
              aria-label="Ukončit prezentaci"
            >
              <X size={20} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
