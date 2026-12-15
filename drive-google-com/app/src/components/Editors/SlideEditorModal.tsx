import React, { useEffect, useState } from 'react';
import { X, Plus, Trash2, Play, ChevronLeft, ChevronRight, Check } from 'lucide-react';
import { DriveItem, SlidePage } from '../../types/drive';
import { FileTypeIcon } from '../FileIcons';
import { generateId } from '../../utils/format';

interface SlideEditorModalProps {
  item: DriveItem;
  onClose: () => void;
  onSave: (id: string, name: string, slides: SlidePage[]) => void;
}

const SLIDE_ACCENTS = ['#1a73e8', '#188038', '#e37400', '#7b1fa2', '#00897b', '#202124'];

const FALLBACK_SLIDES: SlidePage[] = [
  {
    id: 'sl_init',
    title: 'Nová prezentace',
    subtitle: 'Otevřený formát snímků OpenDrive',
    bullets: ['První bod prezentace'],
    accent: '#1a73e8',
    layout: 'cover',
  },
];

export const SlideEditorModal: React.FC<SlideEditorModalProps> = ({ item, onClose, onSave }) => {
  const [title, setTitle] = useState(item.name);
  const [slides, setSlides] = useState<SlidePage[]>(
    item.slidesContent && item.slidesContent.length > 0 ? item.slidesContent : FALLBACK_SLIDES
  );
  const [activeIdx, setActiveIdx] = useState(0);
  const [presenting, setPresenting] = useState(false);

  const current = slides[activeIdx] ?? slides[0];

  const commit = (nextTitle: string, nextSlides: SlidePage[]) => {
    setSlides(nextSlides);
    onSave(item.id, nextTitle.trim() || item.name, nextSlides);
  };

  const updateCurrent = (patch: Partial<SlidePage>) => {
    const next = slides.map((s, idx) => (idx === activeIdx ? { ...s, ...patch } : s));
    commit(title, next);
  };

  const addSlide = () => {
    const nextSlide: SlidePage = {
      id: generateId('sl'),
      title: `Snímek ${slides.length + 1}`,
      subtitle: 'Podtitulek snímku',
      bullets: ['Klíčový bod 1', 'Klíčový bod 2'],
      accent: SLIDE_ACCENTS[slides.length % SLIDE_ACCENTS.length],
      layout: 'bullets',
    };
    const next = [...slides, nextSlide];
    commit(title, next);
    setActiveIdx(next.length - 1);
  };

  const deleteSlide = (idx: number) => {
    if (slides.length <= 1) return;
    const next = slides.filter((_, i) => i !== idx);
    commit(title, next);
    setActiveIdx(Math.max(0, Math.min(activeIdx, next.length - 1)));
  };

  useEffect(() => {
    if (!presenting) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPresenting(false);
      else if (e.key === 'ArrowRight' || e.key === ' ') {
        setActiveIdx((i) => Math.min(slides.length - 1, i + 1));
      } else if (e.key === 'ArrowLeft') {
        setActiveIdx((i) => Math.max(0, i - 1));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [presenting, slides.length]);

  if (presenting) {
    return (
      <div
        style={{
          position: 'fixed',
          inset: 0,
          background: current.accent,
          color: '#ffffff',
          zIndex: 250,
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          padding: '6vw 8vw',
        }}
      >
        <div style={{ maxWidth: 960 }}>
          <h1 style={{ fontSize: 'clamp(30px, 4.5vw, 56px)', margin: '0 0 14px', letterSpacing: '-0.02em' }}>
            {current.title}
          </h1>
          <p style={{ fontSize: 'clamp(17px, 2vw, 24px)', opacity: 0.9, margin: '0 0 28px' }}>
            {current.subtitle}
          </p>
          <ul style={{ fontSize: 'clamp(16px, 1.8vw, 22px)', lineHeight: 1.7, paddingLeft: 24 }}>
            {current.bullets.filter(Boolean).map((b, i) => (
              <li key={i}>{b}</li>
            ))}
          </ul>
        </div>

        <div
          style={{
            position: 'fixed',
            bottom: 24,
            right: 28,
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            background: 'rgba(0,0,0,0.35)',
            padding: '6px 12px',
            borderRadius: 999,
          }}
        >
          <button
            type="button"
            className="od-icon-btn od-icon-btn-sm"
            style={{ color: '#fff' }}
            onClick={() => setActiveIdx((i) => Math.max(0, i - 1))}
            aria-label="Předchozí snímek"
          >
            <ChevronLeft size={18} />
          </button>
          <span style={{ fontSize: 13, fontVariantNumeric: 'tabular-nums' }}>
            {activeIdx + 1} / {slides.length}
          </span>
          <button
            type="button"
            className="od-icon-btn od-icon-btn-sm"
            style={{ color: '#fff' }}
            onClick={() => setActiveIdx((i) => Math.min(slides.length - 1, i + 1))}
            aria-label="Další snímek"
          >
            <ChevronRight size={18} />
          </button>
          <button
            type="button"
            className="od-btn od-btn-sm"
            style={{ background: '#ffffff', color: '#202124' }}
            onClick={() => setPresenting(false)}
          >
            Ukončit
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="od-modal-overlay" role="dialog" aria-modal="true" aria-label={`Prezentace ${title}`}>
      <div className="od-modal od-modal-xl">
        <div className="od-modal-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flex: 1, minWidth: 0 }}>
            <FileTypeIcon kind="slide" size={22} />
            <input
              type="text"
              value={title}
              onChange={(e) => {
                setTitle(e.target.value);
                commit(e.target.value, slides);
              }}
              aria-label="Název prezentace"
              style={{ border: 'none', background: 'transparent', fontSize: 16, fontWeight: 600, flex: 1, minWidth: 120 }}
            />
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ fontSize: 12, color: 'var(--od-ink-secondary)', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <Check size={14} color="var(--od-success)" />
              {slides.length} snímků
            </span>
            <button type="button" className="od-btn od-btn-secondary od-btn-sm" onClick={addSlide}>
              <Plus size={14} />
              <span>Nový snímek</span>
            </button>
            <button type="button" className="od-btn od-btn-primary od-btn-sm" onClick={() => setPresenting(true)}>
              <Play size={14} />
              <span>Prezentovat</span>
            </button>
            <button type="button" className="od-icon-btn od-icon-btn-sm" onClick={onClose} aria-label="Zavřít prezentaci">
              <X size={19} />
            </button>
          </div>
        </div>

        <div className="od-slide-layout">
          <div className="od-slide-rail">
            {slides.map((s, idx) => (
              <div key={s.id} style={{ position: 'relative' }}>
                <button
                  type="button"
                  className={`od-slide-thumb ${idx === activeIdx ? 'is-active' : ''}`}
                  style={{ background: s.accent, width: '100%' }}
                  onClick={() => setActiveIdx(idx)}
                >
                  <span style={{ fontSize: 10.5, opacity: 0.8 }}>Snímek {idx + 1}</span>
                  <span style={{ fontSize: 12.5, fontWeight: 700, lineHeight: 1.25 }}>{s.title}</span>
                </button>
                {slides.length > 1 && (
                  <button
                    type="button"
                    aria-label={`Smazat snímek ${idx + 1}`}
                    onClick={() => deleteSlide(idx)}
                    style={{
                      position: 'absolute',
                      top: 6,
                      right: 6,
                      width: 22,
                      height: 22,
                      borderRadius: 99,
                      background: 'rgba(0,0,0,0.35)',
                      color: '#fff',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <Trash2 size={12} />
                  </button>
                )}
              </div>
            ))}
          </div>

          <div className="od-slide-stage-wrap">
            <div className="od-slide-canvas" style={{ background: current.accent }}>
              <h2 style={{ fontSize: 'clamp(22px, 3vw, 34px)', margin: '0 0 8px', letterSpacing: '-0.02em' }}>
                {current.title || 'Bez názvu'}
              </h2>
              <p style={{ fontSize: 16, opacity: 0.9, margin: '0 0 18px' }}>{current.subtitle}</p>
              <ul style={{ margin: 0, paddingLeft: 20, lineHeight: 1.65, fontSize: 15 }}>
                {current.bullets.filter(Boolean).map((b, i) => (
                  <li key={i}>{b}</li>
                ))}
              </ul>
            </div>

            <div className="od-panel-card" style={{ display: 'grid', gap: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                <strong style={{ fontSize: 13 }}>Upravit snímek {activeIdx + 1}</strong>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  {SLIDE_ACCENTS.map((hex) => (
                    <button
                      key={hex}
                      type="button"
                      className={`od-color-dot ${current.accent === hex ? 'is-active' : ''}`}
                      style={{ background: hex }}
                      aria-label={`Barva motivu ${hex}`}
                      onClick={() => updateCurrent({ accent: hex })}
                    />
                  ))}
                </div>
              </div>

              <input
                type="text"
                className="od-input"
                value={current.title}
                onChange={(e) => updateCurrent({ title: e.target.value })}
                placeholder="Nadpis snímku"
                aria-label="Nadpis snímku"
              />
              <input
                type="text"
                className="od-input"
                value={current.subtitle}
                onChange={(e) => updateCurrent({ subtitle: e.target.value })}
                placeholder="Podtitulek"
                aria-label="Podtitulek snímku"
              />
              <textarea
                className="od-desc-input"
                value={current.bullets.join('\n')}
                onChange={(e) => updateCurrent({ bullets: e.target.value.split('\n') })}
                placeholder="Každý řádek = jedna odrážka"
                aria-label="Odrážky snímku"
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
