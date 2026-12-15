import React, { useMemo, useRef, useState } from 'react';
import {
  X,
  Download,
  Heading1,
  Heading2,
  Bold,
  Italic,
  List,
  CheckSquare,
  Quote,
  Code,
  Columns2,
  Eye,
  Edit3,
  Check,
} from 'lucide-react';
import { DriveItem } from '../../types/drive';
import { FileTypeIcon } from '../FileIcons';
import { triggerDownload } from '../../utils/format';

interface DocEditorModalProps {
  item: DriveItem;
  onClose: () => void;
  onSave: (id: string, name: string, content: string) => void;
}

function renderMarkdownSafe(md: string): React.ReactNode[] {
  const lines = md.split('\n');
  const nodes: React.ReactNode[] = [];

  const renderInline = (text: string, keyPrefix: string): React.ReactNode => {
    const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/g);
    return parts.map((part, idx) => {
      if (part.startsWith('**') && part.endsWith('**')) {
        return <strong key={`${keyPrefix}_${idx}`}>{part.slice(2, -2)}</strong>;
      }
      if (part.startsWith('`') && part.endsWith('`')) {
        return <code key={`${keyPrefix}_${idx}`}>{part.slice(1, -1)}</code>;
      }
      if (part.startsWith('*') && part.endsWith('*') && part.length > 2) {
        return <em key={`${keyPrefix}_${idx}`}>{part.slice(1, -1)}</em>;
      }
      return <React.Fragment key={`${keyPrefix}_${idx}`}>{part}</React.Fragment>;
    });
  };

  lines.forEach((line, i) => {
    const key = `ln_${i}`;
    if (line.startsWith('# ')) {
      nodes.push(<h1 key={key}>{renderInline(line.slice(2), key)}</h1>);
    } else if (line.startsWith('## ')) {
      nodes.push(<h2 key={key}>{renderInline(line.slice(3), key)}</h2>);
    } else if (line.startsWith('### ')) {
      nodes.push(
        <h3 key={key} style={{ fontSize: 15.5, margin: '14px 0 6px' }}>
          {renderInline(line.slice(4), key)}
        </h3>
      );
    } else if (line.startsWith('> ')) {
      nodes.push(<blockquote key={key}>{renderInline(line.slice(2), key)}</blockquote>);
    } else if (/^- \[x\] /i.test(line)) {
      nodes.push(
        <div key={key} style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '4px 0' }}>
          <input type="checkbox" checked readOnly style={{ accentColor: 'var(--od-accent)' }} />
          <span style={{ textDecoration: 'line-through', color: 'var(--od-ink-secondary)' }}>
            {renderInline(line.slice(6), key)}
          </span>
        </div>
      );
    } else if (/^- \[ \] /.test(line)) {
      nodes.push(
        <div key={key} style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '4px 0' }}>
          <input type="checkbox" checked={false} readOnly />
          <span>{renderInline(line.slice(6), key)}</span>
        </div>
      );
    } else if (line.startsWith('- ') || line.startsWith('* ')) {
      nodes.push(
        <div key={key} style={{ display: 'flex', gap: 8, margin: '4px 0 4px 8px' }}>
          <span style={{ color: 'var(--od-accent)' }}>•</span>
          <span>{renderInline(line.slice(2), key)}</span>
        </div>
      );
    } else if (/^\d+\.\s/.test(line)) {
      const m = /^(\d+\.)\s(.*)$/.exec(line);
      nodes.push(
        <div key={key} style={{ display: 'flex', gap: 8, margin: '4px 0 4px 8px' }}>
          <strong style={{ color: 'var(--od-ink-secondary)' }}>{m?.[1]}</strong>
          <span>{renderInline(m?.[2] ?? line, key)}</span>
        </div>
      );
    } else if (line.trim() === '---') {
      nodes.push(<hr key={key} style={{ border: 'none', borderTop: '1px solid var(--od-border)', margin: '14px 0' }} />);
    } else if (line.trim() === '') {
      nodes.push(<div key={key} style={{ height: 6 }} />);
    } else {
      nodes.push(<p key={key}>{renderInline(line, key)}</p>);
    }
  });

  return nodes;
}

export const DocEditorModal: React.FC<DocEditorModalProps> = ({ item, onClose, onSave }) => {
  const [title, setTitle] = useState(item.name);
  const [content, setContent] = useState(item.docContent ?? '');
  const [mode, setMode] = useState<'split' | 'edit' | 'preview'>('split');
  const [savedNotice, setSavedNotice] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const wordCount = useMemo(() => {
    const trimmed = content.trim();
    return trimmed ? trimmed.split(/\s+/).length : 0;
  }, [content]);

  const commitSave = (nextTitle = title, nextContent = content) => {
    onSave(item.id, nextTitle.trim() || item.name, nextContent);
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 1400);
  };

  const insertSnippet = (before: string, after = '', placeholder = 'text') => {
    const el = textareaRef.current;
    if (!el) {
      const updated = `${content}\n${before}${placeholder}${after}`;
      setContent(updated);
      commitSave(title, updated);
      return;
    }
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const selected = content.slice(start, end) || placeholder;
    const updated = content.slice(0, start) + before + selected + after + content.slice(end);
    setContent(updated);
    commitSave(title, updated);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + before.length, start + before.length + selected.length);
    });
  };

  const handleExportMd = () => {
    const base = title.replace(/\.(md|txt)$/i, '');
    triggerDownload(`${base}.md`, content, 'text/markdown;charset=utf-8');
  };

  return (
    <div className="od-modal-overlay" role="dialog" aria-modal="true" aria-label={`Editor dokumentu ${title}`}>
      <div className="od-modal od-modal-xl">
        <div className="od-modal-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flex: 1, minWidth: 0 }}>
            <FileTypeIcon kind={item.kind} size={22} />
            <input
              type="text"
              value={title}
              onChange={(e) => {
                setTitle(e.target.value);
                commitSave(e.target.value, content);
              }}
              aria-label="Název dokumentu"
              style={{
                border: '1px solid transparent',
                borderRadius: 6,
                padding: '4px 8px',
                fontSize: 16,
                fontWeight: 600,
                background: 'transparent',
                flex: 1,
                minWidth: 120,
              }}
            />
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
            <span style={{ fontSize: 12, color: 'var(--od-ink-secondary)', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <Check size={14} color="var(--od-success)" />
              {savedNotice ? 'Uloženo' : `${wordCount} slov`}
            </span>
            <button type="button" className="od-btn od-btn-secondary od-btn-sm" onClick={handleExportMd}>
              <Download size={14} />
              <span>Export .md</span>
            </button>
            <button type="button" className="od-icon-btn od-icon-btn-sm" onClick={onClose} aria-label="Zavřít editor">
              <X size={19} />
            </button>
          </div>
        </div>

        <div className="od-editor-toolbar">
          <button type="button" className="od-tool-btn" onClick={() => insertSnippet('# ', '', 'Nadpis')} title="Nadpis 1">
            <Heading1 size={15} />
          </button>
          <button type="button" className="od-tool-btn" onClick={() => insertSnippet('## ', '', 'Podnadpis')} title="Nadpis 2">
            <Heading2 size={15} />
          </button>
          <button type="button" className="od-tool-btn" onClick={() => insertSnippet('**', '**', 'tučně')} title="Tučně">
            <Bold size={15} />
          </button>
          <button type="button" className="od-tool-btn" onClick={() => insertSnippet('*', '*', 'kurzíva')} title="Kurzíva">
            <Italic size={15} />
          </button>
          <button type="button" className="od-tool-btn" onClick={() => insertSnippet('- ', '', 'Položka seznamu')} title="Seznam">
            <List size={15} />
          </button>
          <button type="button" className="od-tool-btn" onClick={() => insertSnippet('- [ ] ', '', 'Úkol')} title="Zaškrtávací úkol">
            <CheckSquare size={15} />
          </button>
          <button type="button" className="od-tool-btn" onClick={() => insertSnippet('> ', '', 'Citace')} title="Citace">
            <Quote size={15} />
          </button>
          <button type="button" className="od-tool-btn" onClick={() => insertSnippet('`', '`', 'kód')} title="Kód">
            <Code size={15} />
          </button>

          <div style={{ marginLeft: 'auto', display: 'inline-flex', gap: 4 }}>
            <button
              type="button"
              className={`od-tool-btn ${mode === 'edit' ? 'is-active' : ''}`}
              onClick={() => setMode('edit')}
            >
              <Edit3 size={14} />
              <span>Editor</span>
            </button>
            <button
              type="button"
              className={`od-tool-btn ${mode === 'split' ? 'is-active' : ''}`}
              onClick={() => setMode('split')}
            >
              <Columns2 size={14} />
              <span>Rozděleně</span>
            </button>
            <button
              type="button"
              className={`od-tool-btn ${mode === 'preview' ? 'is-active' : ''}`}
              onClick={() => setMode('preview')}
            >
              <Eye size={14} />
              <span>Náhled</span>
            </button>
          </div>
        </div>

        <div className={`od-doc-workspace ${mode !== 'split' ? 'is-single' : ''}`}>
          {(mode === 'edit' || mode === 'split') && (
            <textarea
              ref={textareaRef}
              className="od-doc-textarea"
              value={content}
              onChange={(e) => {
                setContent(e.target.value);
                commitSave(title, e.target.value);
              }}
              placeholder="Začněte psát dokument v otevřeném formátu Markdown…"
              aria-label="Obsah dokumentu"
            />
          )}
          {(mode === 'preview' || mode === 'split') && (
            <div className="od-doc-preview">{renderMarkdownSafe(content)}</div>
          )}
        </div>
      </div>
    </div>
  );
};
