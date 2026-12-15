import React, { useMemo, useState } from 'react';
import {
  ArrowRight,
  Copy,
  LayoutGrid,
  List as ListIcon,
  Plus,
  Star,
  Trash2,
} from 'lucide-react';
import {
  AnyWorkspaceFile,
  AppModule,
  FileKind,
  KeepNote,
  TaskItem,
  WorkspaceData,
} from '../types';
import {
  DocsIcon,
  FormsIcon,
  KeepIcon,
  SheetsIcon,
  SlidesIcon,
  TasksIcon,
} from './AppIcons';
import { formatRelativeDate, formatShortDue } from '../utils/storage';

interface HomeHubProps {
  workspace: WorkspaceData;
  filterModule: AppModule;
  searchQuery: string;
  onOpenFile: (file: AnyWorkspaceFile) => void;
  onCreateTemplate: (kind: FileKind, template: string) => void;
  onToggleStar: (file: AnyWorkspaceFile) => void;
  onDuplicateFile: (file: AnyWorkspaceFile) => void;
  onDeleteFile: (file: AnyWorkspaceFile) => void;
  onNavigateModule: (mod: AppModule) => void;
}

const FILE_KIND_LABELS: Record<FileKind, string> = {
  doc: 'Dokument',
  sheet: 'Tabulka',
  slide: 'Prezentace',
  form: 'Formulář',
};

function stripHtml(html: string): string {
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

export const HomeHub: React.FC<HomeHubProps> = ({
  workspace,
  filterModule,
  searchQuery,
  onOpenFile,
  onCreateTemplate,
  onToggleStar,
  onDuplicateFile,
  onDeleteFile,
  onNavigateModule,
}) => {
  const [kindFilter, setKindFilter] = useState<'all' | FileKind | 'starred'>('all');
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');

  const effectiveFilter: 'all' | FileKind | 'starred' =
    filterModule === 'docs'
      ? 'doc'
      : filterModule === 'sheets'
        ? 'sheet'
        : filterModule === 'slides'
          ? 'slide'
          : filterModule === 'forms'
            ? 'form'
            : kindFilter;

  const allFiles: AnyWorkspaceFile[] = useMemo(() => {
    const combined: AnyWorkspaceFile[] = [
      ...workspace.docs,
      ...workspace.sheets,
      ...workspace.slides,
      ...workspace.forms,
    ];
    return combined.sort(
      (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
    );
  }, [workspace]);

  const filteredFiles = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allFiles.filter((f) => {
      if (effectiveFilter === 'starred' && !f.starred) return false;
      if (effectiveFilter !== 'all' && effectiveFilter !== 'starred' && f.kind !== effectiveFilter) {
        return false;
      }
      if (!q) return true;
      return f.title.toLowerCase().includes(q) || FILE_KIND_LABELS[f.kind].toLowerCase().includes(q);
    });
  }, [allFiles, effectiveFilter, searchQuery]);

  const templates = useMemo(() => {
    const list: { kind: FileKind; template: string; title: string; subtitle: string }[] = [
      { kind: 'doc', template: 'blank', title: 'Prázdný dokument', subtitle: 'Dokumenty' },
      { kind: 'doc', template: 'meeting', title: 'Zápis ze schůzky', subtitle: 'Dokumenty' },
      { kind: 'sheet', template: 'blank', title: 'Prázdná tabulka', subtitle: 'Tabulky' },
      { kind: 'sheet', template: 'budget', title: 'Měsíční rozpočet', subtitle: 'Tabulky' },
      { kind: 'slide', template: 'blank', title: 'Prázdná prezentace', subtitle: 'Prezentace' },
      { kind: 'slide', template: 'pitch', title: 'Firemní přehled', subtitle: 'Prezentace' },
      { kind: 'form', template: 'blank', title: 'Prázdný formulář', subtitle: 'Formuláře' },
      { kind: 'form', template: 'rsvp', title: 'Registrace na akci', subtitle: 'Formuláře' },
    ];
    if (filterModule === 'docs') return list.filter((t) => t.kind === 'doc');
    if (filterModule === 'sheets') return list.filter((t) => t.kind === 'sheet');
    if (filterModule === 'slides') return list.filter((t) => t.kind === 'slide');
    if (filterModule === 'forms') return list.filter((t) => t.kind === 'form');
    return list;
  }, [filterModule]);

  const renderIcon = (kind: FileKind, size = 22) => {
    switch (kind) {
      case 'doc': return <DocsIcon size={size} />;
      case 'sheet': return <SheetsIcon size={size} />;
      case 'slide': return <SlidesIcon size={size} />;
      case 'form': return <FormsIcon size={size} />;
    }
  };

  const renderPreview = (file: AnyWorkspaceFile) => {
    if (file.kind === 'doc') {
      const excerpt = stripHtml(file.content).slice(0, 170);
      return (
        <div style={{ background: '#ffffff', height: '100%', padding: 10, borderRadius: 4, border: '1px solid #e8eaed', fontSize: 10, lineHeight: 1.45, color: '#3c4043' }}>
          <div style={{ fontWeight: 700, fontSize: 11, color: '#202124', marginBottom: 4 }}>{file.title}</div>
          <div>{excerpt || 'Prázdný dokument…'}</div>
        </div>
      );
    }
    if (file.kind === 'sheet') {
      const tab = file.tabs[0];
      return (
        <div style={{ background: '#ffffff', height: '100%', borderRadius: 4, border: '1px solid #e8eaed', padding: 6 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 2 }}>
            {['A1', 'B1', 'C1', 'A2', 'B2', 'C2', 'A3', 'B3', 'C3'].map((k) => (
              <div
                key={k}
                style={{
                  background: k.endsWith('1') ? '#e6f4ea' : '#f8f9fa',
                  color: k.endsWith('1') ? '#188038' : '#3c4043',
                  padding: '3px 4px',
                  fontSize: 9,
                  fontWeight: k.endsWith('1') ? 600 : 400,
                  overflow: 'hidden',
                  whiteSpace: 'nowrap',
                  textOverflow: 'ellipsis',
                  borderRadius: 2,
                }}
              >
                {tab?.cells[k]?.raw || '—'}
              </div>
            ))}
          </div>
          <div style={{ marginTop: 8, fontSize: 10, color: '#5f6368' }}>
            {file.tabs.length} {file.tabs.length === 1 ? 'list' : 'listy'} · aktivní vzorce
          </div>
        </div>
      );
    }
    if (file.kind === 'slide') {
      const first = file.slides[0];
      const mainTitle = first?.elements.find((e) => e.type === 'text')?.text || file.title;
      const bg =
        file.theme === 'dark'
          ? '#1e222a'
          : file.theme === 'blue'
            ? '#1a73e8'
            : file.theme === 'sand'
              ? '#fdf7ee'
              : '#ffffff';
      const fg = file.theme === 'dark' || file.theme === 'blue' ? '#ffffff' : '#202124';
      return (
        <div
          style={{
            background: bg,
            color: fg,
            height: '100%',
            borderRadius: 4,
            border: '1px solid #e8eaed',
            padding: 12,
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'center',
          }}
        >
          <div style={{ fontWeight: 700, fontSize: 12, marginBottom: 4 }}>
            {mainTitle}
          </div>
          <div style={{ fontSize: 10, opacity: 0.78 }}>{file.slides.length} snímků</div>
        </div>
      );
    }
    return (
      <div style={{ background: '#ffffff', height: '100%', borderRadius: 4, border: '1px solid #e8eaed', borderTop: `5px solid ${file.accent}`, padding: 10 }}>
        <div style={{ fontWeight: 600, fontSize: 11, color: '#202124', marginBottom: 4 }}>{file.title}</div>
        <div style={{ fontSize: 10, color: '#5f6368' }}>
          {file.questions.length} otázek · {file.responses.length} odpovědí
        </div>
      </div>
    );
  };

  const pinnedNotes: KeepNote[] = workspace.notes.filter((n) => !n.archived).slice(0, 3);
  const upcomingTasks: TaskItem[] = workspace.tasks.filter((t) => !t.completed).slice(0, 4);

  return (
    <div style={{ width: '100%' }}>
      {/* Template Gallery Band */}
      <section className="ow-template-band" aria-label="Začít nový soubor">
        <div className="ow-template-inner">
          <div className="ow-section-head">
            <h1 className="ow-hero-heading">
              Začít nový soubor
            </h1>
            <span style={{ fontSize: 12, color: '#5f6368' }}>
              Vše se ukládá automaticky v prohlížeči
            </span>
          </div>

          <div className="ow-template-grid">
            {templates.map((tpl) => (
              <button
                key={`${tpl.kind}-${tpl.template}`}
                className="ow-template-card"
                onClick={() => onCreateTemplate(tpl.kind, tpl.template)}
              >
                <div className="ow-template-thumb">
                  {tpl.template === 'blank' ? (
                    <div style={{ position: 'relative' }}>
                      {renderIcon(tpl.kind, 40)}
                      <span
                        style={{
                          position: 'absolute',
                          right: -6,
                          bottom: -4,
                          width: 20,
                          height: 20,
                          borderRadius: '50%',
                          background: '#ffffff',
                          border: '1px solid #dadce0',
                          display: 'grid',
                          placeItems: 'center',
                        }}
                      >
                        <Plus size={12} color="#202124" />
                      </span>
                    </div>
                  ) : (
                    renderIcon(tpl.kind, 38)
                  )}
                </div>
                <div className="ow-template-meta">
                  <span className="ow-template-name">{tpl.title}</span>
                  <span className="ow-template-type">{tpl.subtitle}</span>
                </div>
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* Recent Files + Keep & Tasks Overview */}
      <div className="ow-home-wrap">
        <section aria-label="Poslední soubory">
          <div className="ow-filter-bar" style={{ marginBottom: 16 }}>
            <h2 className="ow-section-title">
              {filterModule === 'home' ? 'Poslední soubory' : FILE_KIND_LABELS[effectiveFilter as FileKind] || 'Soubory'}
            </h2>

            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              {filterModule === 'home' && (
                <div className="ow-filter-pills">
                  {(
                    [
                      ['all', 'Vše'],
                      ['doc', 'Dokumenty'],
                      ['sheet', 'Tabulky'],
                      ['slide', 'Prezentace'],
                      ['form', 'Formuláře'],
                      ['starred', 'S hvězdičkou'],
                    ] as const
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      className={`ow-pill ${kindFilter === val ? 'active' : ''}`}
                      onClick={() => setKindFilter(val)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}

              <div style={{ display: 'flex', gap: 4 }}>
                <button
                  className={`ow-icon-btn ${viewMode === 'grid' ? 'active' : ''}`}
                  onClick={() => setViewMode('grid')}
                  title="Zobrazení mřížky"
                  aria-label="Zobrazení mřížky"
                >
                  <LayoutGrid size={17} />
                </button>
                <button
                  className={`ow-icon-btn ${viewMode === 'list' ? 'active' : ''}`}
                  onClick={() => setViewMode('list')}
                  title="Seznamové zobrazení"
                  aria-label="Seznamové zobrazení"
                >
                  <ListIcon size={17} />
                </button>
              </div>
            </div>
          </div>

          {filteredFiles.length === 0 ? (
            <div
              style={{
                background: '#ffffff',
                border: '1px solid #dadce0',
                borderRadius: 8,
                padding: 36,
                textAlign: 'center',
                color: '#5f6368',
              }}
            >
              Žádné soubory nenalezeny. Vytvořte nový dokument, tabulku, prezentaci nebo formulář výše.
            </div>
          ) : viewMode === 'grid' ? (
            <div className="ow-files-grid">
              {filteredFiles.map((file) => (
                <article
                  key={file.id}
                  className="ow-file-card"
                  onClick={() => onOpenFile(file)}
                >
                  <div className="ow-file-preview">{renderPreview(file)}</div>
                  <div className="ow-file-footer">
                    <div className="ow-file-title-wrap">
                      {renderIcon(file.kind, 22)}
                      <div style={{ minWidth: 0 }}>
                        <div className="ow-file-title">{file.title}</div>
                        <div className="ow-file-sub">
                          {FILE_KIND_LABELS[file.kind]} · {formatRelativeDate(file.updatedAt)}
                        </div>
                      </div>
                    </div>
                    <div
                      className="ow-file-actions"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        className="ow-icon-btn"
                        style={{ width: 28, height: 28 }}
                        onClick={() => onToggleStar(file)}
                        title="Oblíbené"
                        aria-label="Oblíbené"
                      >
                        <Star
                          size={15}
                          fill={file.starred ? '#f9ab00' : 'none'}
                          color={file.starred ? '#f9ab00' : '#5f6368'}
                        />
                      </button>
                      <button
                        className="ow-icon-btn"
                        style={{ width: 28, height: 28 }}
                        onClick={() => onDuplicateFile(file)}
                        title="Vytvořit kopii"
                        aria-label="Duplikovat"
                      >
                        <Copy size={14} />
                      </button>
                      <button
                        className="ow-icon-btn"
                        style={{ width: 28, height: 28 }}
                        onClick={() => onDeleteFile(file)}
                        title="Smazat"
                        aria-label="Smazat"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          ) : (
            <div className="ow-files-list">
              {filteredFiles.map((file) => (
                <div
                  key={file.id}
                  className="ow-list-row"
                  onClick={() => onOpenFile(file)}
                >
                  {renderIcon(file.kind, 22)}
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="ow-file-title">{file.title}</div>
                  </div>
                  <span className="ow-badge-chip ow-hide-mobile">{FILE_KIND_LABELS[file.kind]}</span>
                  <span style={{ fontSize: 12, color: '#5f6368', whiteSpace: 'nowrap' }}>
                    {formatRelativeDate(file.updatedAt)}
                  </span>
                  <div
                    className="ow-file-actions"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      className="ow-icon-btn"
                      style={{ width: 28, height: 28 }}
                      onClick={() => onToggleStar(file)}
                      aria-label="Oblíbené"
                    >
                      <Star
                        size={15}
                        fill={file.starred ? '#f9ab00' : 'none'}
                        color={file.starred ? '#f9ab00' : '#5f6368'}
                      />
                    </button>
                    <button
                      className="ow-icon-btn"
                      style={{ width: 28, height: 28 }}
                      onClick={() => onDeleteFile(file)}
                      aria-label="Smazat"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Keep & Tasks Live Summary Row on Home */}
        {filterModule === 'home' && (
          <div className="ow-quick-summary-grid" role="region" aria-label="Přehled poznámek a úkolů">
            <div className="ow-summary-box">
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600 }}>
                  <KeepIcon size={22} /> Keep Poznámky
                </div>
                <button className="ow-btn ow-btn-sm" onClick={() => onNavigateModule('keep')}>
                  Otevřít Keep <ArrowRight size={14} />
                </button>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 }}>
                {pinnedNotes.map((n) => (
                  <div
                    key={n.id}
                    className={`ow-keep-card keep-bg-${n.color}`}
                    style={{ padding: '10px 12px', cursor: 'pointer', minWidth: 0, maxWidth: '100%' }}
                    onClick={() => onNavigateModule('keep')}
                  >
                    <div style={{ fontWeight: 600, fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {n.title || 'Poznámka'}
                    </div>
                    <div style={{ fontSize: 12, color: '#3c4043', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {n.isChecklist
                        ? `${n.checklist.filter((c) => c.done).length}/${n.checklist.length} splněno · ${n.checklist[0]?.text || ''}`
                        : n.body}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="ow-summary-box">
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600 }}>
                  <TasksIcon size={22} /> Nadcházející úkoly
                </div>
                <button className="ow-btn ow-btn-sm" onClick={() => onNavigateModule('tasks')}>
                  Otevřít Úkoly <ArrowRight size={14} />
                </button>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {upcomingTasks.length === 0 ? (
                  <div style={{ color: '#5f6368', fontSize: 13 }}>Všechny úkoly jsou hotové!</div>
                ) : (
                  upcomingTasks.map((t) => {
                    const due = formatShortDue(t.dueDate);
                    return (
                      <div
                        key={t.id}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          padding: '8px 10px',
                          background: '#f9fbfd',
                          borderRadius: 6,
                          border: '1px solid #e8eaed',
                          cursor: 'pointer',
                        }}
                        onClick={() => onNavigateModule('tasks')}
                      >
                        <span style={{ fontSize: 13, fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {t.title}
                        </span>
                        {due.label && (
                          <span
                            className="ow-badge-chip"
                            style={{
                              background: due.overdue ? '#fce8e6' : '#e8f0fe',
                              color: due.overdue ? '#c5221f' : '#1a73e8',
                              flexShrink: 0,
                            }}
                          >
                            {due.label}
                          </span>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
