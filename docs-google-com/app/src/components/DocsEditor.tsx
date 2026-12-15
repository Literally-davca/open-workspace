import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  ArrowLeft,
  Bold,
  Check,
  CheckCircle2,
  Download,
  Heading1,
  Heading2,
  Highlighter,
  Italic,
  Link as LinkIcon,
  List,
  ListOrdered,
  MessageSquare,
  Minus,
  Printer,
  Quote,
  Redo2,
  RemoveFormatting,
  Star,
  Strikethrough,
  Table as TableIcon,
  Underline,
  Undo2,
} from 'lucide-react';
import { DocItem } from '../types';
import { DocsIcon } from './AppIcons';
import { downloadFile, formatRelativeDate, uid } from '../utils/storage';

interface DocsEditorProps {
  doc: DocItem;
  onChange: (updated: DocItem) => void;
  onBack: () => void;
  onNotify: (msg: string) => void;
  insertPayload?: { id: string; text: string } | null;
  onConsumeInsert?: () => void;
}

interface OutlineHeading {
  level: number;
  text: string;
  index: number;
}

function htmlToMarkdown(html: string): string {
  const div = document.createElement('div');
  div.innerHTML = html;
  const walk = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent || '';
    if (node.nodeType !== Node.ELEMENT_NODE) return '';
    const el = node as HTMLElement;
    const tag = el.tagName.toLowerCase();
    const inner = Array.from(el.childNodes).map(walk).join('');
    switch (tag) {
      case 'h1': return `# ${inner.trim()}\n\n`;
      case 'h2': return `## ${inner.trim()}\n\n`;
      case 'h3': return `### ${inner.trim()}\n\n`;
      case 'p': return `${inner.trim()}\n\n`;
      case 'strong':
      case 'b': return `**${inner}**`;
      case 'em':
      case 'i': return `*${inner}*`;
      case 'blockquote': return `> ${inner.trim()}\n\n`;
      case 'li': return `- ${inner.trim()}\n`;
      case 'ul':
      case 'ol': return `${inner}\n`;
      case 'hr': return `---\n\n`;
      case 'br': return `\n`;
      default: return inner;
    }
  };
  return walk(div).replace(/\n{3,}/g, '\n\n').trim();
}

export const DocsEditor: React.FC<DocsEditorProps> = ({
  doc,
  onChange,
  onBack,
  onNotify,
  insertPayload,
  onConsumeInsert,
}) => {
  const editorRef = useRef<HTMLDivElement>(null);
  const [showComments, setShowComments] = useState(true);
  const [newComment, setNewComment] = useState('');
  const [exportOpen, setExportOpen] = useState(false);

  // Sync editor innerHTML only when switching documents
  useEffect(() => {
    if (editorRef.current && editorRef.current.innerHTML !== doc.content) {
      editorRef.current.innerHTML = doc.content;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc.id]);

  // Support inserting text from Keep companion drawer
  useEffect(() => {
    if (insertPayload && editorRef.current) {
      const p = document.createElement('p');
      p.textContent = insertPayload.text;
      editorRef.current.appendChild(p);
      handleInput();
      onConsumeInsert?.();
      onNotify('Poznámka byla vložena do dokumentu.');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [insertPayload?.id]);

  const handleInput = () => {
    if (!editorRef.current) return;
    onChange({
      ...doc,
      content: editorRef.current.innerHTML,
      updatedAt: new Date().toISOString(),
    });
  };

  const exec = (command: string, value?: string) => {
    editorRef.current?.focus();
    document.execCommand(command, false, value);
    handleInput();
  };

  const insertTable = () => {
    const html = `
      <table>
        <thead>
          <tr><th>Sloupec 1</th><th>Sloupec 2</th><th>Sloupec 3</th></tr>
        </thead>
        <tbody>
          <tr><td>Hodnota A</td><td>Hodnota B</td><td>Hodnota C</td></tr>
          <tr><td>Hodnota D</td><td>Hodnota E</td><td>Hodnota F</td></tr>
        </tbody>
      </table><p><br></p>
    `;
    exec('insertHTML', html);
  };

  const insertLink = () => {
    const url = window.prompt('Zadejte webovou adresu odkazu (https://...):', 'https://');
    if (url && url.trim()) {
      exec('createLink', url.trim());
    }
  };

  const { wordCount, charCount, headings } = useMemo(() => {
    const parser = new DOMParser();
    const parsed = parser.parseFromString(doc.content || '', 'text/html');
    const plain = (parsed.body.textContent || '').trim();
    const words = plain ? plain.split(/\s+/).length : 0;
    const found: OutlineHeading[] = [];
    parsed.body.querySelectorAll('h1, h2, h3').forEach((el, idx) => {
      const txt = (el.textContent || '').trim();
      if (txt) {
        found.push({
          level: Number(el.tagName[1]),
          text: txt,
          index: idx,
        });
      }
    });
    return { wordCount: words, charCount: plain.length, headings: found };
  }, [doc.content]);

  const scrollToHeading = (idx: number) => {
    const els = editorRef.current?.querySelectorAll('h1, h2, h3');
    if (els && els[idx]) {
      els[idx].scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  };

  const addComment = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newComment.trim()) return;
    onChange({
      ...doc,
      comments: [
        {
          id: uid('cmt'),
          author: 'Vy',
          text: newComment.trim(),
          createdAt: new Date().toISOString(),
          resolved: false,
        },
        ...doc.comments,
      ],
      updatedAt: new Date().toISOString(),
    });
    setNewComment('');
  };

  const toggleResolveComment = (id: string) => {
    onChange({
      ...doc,
      comments: doc.comments.map((c) => (c.id === id ? { ...c, resolved: !c.resolved } : c)),
    });
  };

  const exportHtml = () => {
    const full = `<!doctype html><html lang="cs"><head><meta charset="utf-8"><title>${doc.title}</title><style>body{font-family:Arial,sans-serif;max-width:800px;margin:40px auto;line-height:1.6;color:#202124;padding:0 20px}table{border-collapse:collapse;width:100%}th,td{border:1px solid #dadce0;padding:8px}</style></head><body>${doc.content}</body></html>`;
    downloadFile(`${doc.title || 'dokument'}.html`, full, 'text/html;charset=utf-8');
    setExportOpen(false);
    onNotify('Dokument exportován do HTML.');
  };

  const exportMd = () => {
    downloadFile(`${doc.title || 'dokument'}.md`, htmlToMarkdown(doc.content), 'text/markdown;charset=utf-8');
    setExportOpen(false);
    onNotify('Dokument exportován do Markdownu.');
  };

  return (
    <div className="ow-editor-shell">
      <div className="ow-editor-header">
        <div className="ow-editor-title-group">
          <button className="ow-icon-btn" onClick={onBack} title="Zpět na přehled" aria-label="Zpět na přehled">
            <ArrowLeft size={18} />
          </button>
          <DocsIcon size={28} />
          <input
            className="ow-title-input"
            value={doc.title}
            onChange={(e) => onChange({ ...doc, title: e.target.value, updatedAt: new Date().toISOString() })}
            aria-label="Název dokumentu"
          />
          <button
            className="ow-icon-btn"
            onClick={() => onChange({ ...doc, starred: !doc.starred })}
            title={doc.starred ? 'Odebrat z oblíbených' : 'Přidat do oblíbených'}
            aria-label="Oblíbené"
          >
            <Star size={18} fill={doc.starred ? '#f9ab00' : 'none'} color={doc.starred ? '#f9ab00' : '#5f6368'} />
          </button>
          <span className="ow-saved-pill ow-hide-mobile">
            <Check size={14} color="#188038" /> Uloženo · {wordCount} slov ({charCount} znaků)
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button
            className={`ow-btn ow-btn-sm ${showComments ? 'ow-btn-primary' : ''}`}
            onClick={() => setShowComments((v) => !v)}
          >
            <MessageSquare size={15} />
            <span className="ow-hide-mobile">Komentáře ({doc.comments.filter((c) => !c.resolved).length})</span>
          </button>
          <div className="ow-menu-anchor">
            <button className="ow-btn ow-btn-sm" onClick={() => setExportOpen((v) => !v)}>
              <Download size={15} />
              <span>Export</span>
            </button>
            {exportOpen && (
              <div className="ow-dropdown">
                <button className="ow-dropdown-item" onClick={exportHtml}>
                  <Download size={15} /> Stáhnout jako HTML
                </button>
                <button className="ow-dropdown-item" onClick={exportMd}>
                  <Download size={15} /> Stáhnout jako Markdown (.md)
                </button>
                <button
                  className="ow-dropdown-item"
                  onClick={() => {
                    setExportOpen(false);
                    window.print();
                  }}
                >
                  <Printer size={15} /> Tisk / Uložit jako PDF
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Rich Formatting Toolbar */}
      <div className="ow-toolbar" role="toolbar" aria-label="Formátování dokumentu">
        <button className="ow-tool-btn" onClick={() => exec('undo')} title="Zpět" aria-label="Zpět">
          <Undo2 size={16} />
        </button>
        <button className="ow-tool-btn" onClick={() => exec('redo')} title="Znovu" aria-label="Znovu">
          <Redo2 size={16} />
        </button>
        <div className="ow-tool-sep" />

        <select
          className="ow-tool-select"
          aria-label="Styl odstavce"
          defaultValue="P"
          onChange={(e) => exec('formatBlock', e.target.value)}
        >
          <option value="P">Normální text</option>
          <option value="H1">Nadpis 1</option>
          <option value="H2">Nadpis 2</option>
          <option value="H3">Nadpis 3</option>
          <option value="BLOCKQUOTE">Citace</option>
        </select>

        <select
          className="ow-tool-select"
          aria-label="Velikost písma"
          defaultValue="3"
          onChange={(e) => exec('fontSize', e.target.value)}
        >
          <option value="2">Malé</option>
          <option value="3">Normální</option>
          <option value="4">Střední</option>
          <option value="5">Velké</option>
          <option value="6">Nadpisové</option>
        </select>

        <div className="ow-tool-sep" />
        <button className="ow-tool-btn" onClick={() => exec('bold')} title="Tučné" aria-label="Tučné">
          <Bold size={16} />
        </button>
        <button className="ow-tool-btn" onClick={() => exec('italic')} title="Kurzíva" aria-label="Kurzíva">
          <Italic size={16} />
        </button>
        <button className="ow-tool-btn" onClick={() => exec('underline')} title="Podtržené" aria-label="Podtržené">
          <Underline size={16} />
        </button>
        <button className="ow-tool-btn" onClick={() => exec('strikeThrough')} title="Přeškrtnuté" aria-label="Přeškrtnuté">
          <Strikethrough size={16} />
        </button>

        <label className="ow-tool-btn" title="Barva textu" style={{ cursor: 'pointer' }}>
          <span style={{ fontWeight: 700, borderBottom: '2px solid #1a73e8', lineHeight: 1 }}>A</span>
          <input
            type="color"
            defaultValue="#202124"
            onChange={(e) => exec('foreColor', e.target.value)}
            style={{ width: 0, height: 0, opacity: 0, position: 'absolute' }}
            aria-label="Barva textu"
          />
        </label>

        <label className="ow-tool-btn" title="Zvýraznění textu" style={{ cursor: 'pointer' }}>
          <Highlighter size={16} />
          <input
            type="color"
            defaultValue="#fff475"
            onChange={(e) => exec('hiliteColor', e.target.value)}
            style={{ width: 0, height: 0, opacity: 0, position: 'absolute' }}
            aria-label="Barva zvýraznění"
          />
        </label>

        <div className="ow-tool-sep" />
        <button className="ow-tool-btn" onClick={() => exec('justifyLeft')} title="Zarovnat vlevo" aria-label="Zarovnat vlevo">
          <AlignLeft size={16} />
        </button>
        <button className="ow-tool-btn" onClick={() => exec('justifyCenter')} title="Zarovnat na střed" aria-label="Zarovnat na střed">
          <AlignCenter size={16} />
        </button>
        <button className="ow-tool-btn" onClick={() => exec('justifyRight')} title="Zarovnat vpravo" aria-label="Zarovnat vpravo">
          <AlignRight size={16} />
        </button>
        <button className="ow-tool-btn" onClick={() => exec('justifyFull')} title="Do bloku" aria-label="Do bloku">
          <AlignJustify size={16} />
        </button>

        <div className="ow-tool-sep" />
        <button className="ow-tool-btn" onClick={() => exec('insertUnorderedList')} title="Odrážkový seznam" aria-label="Odrážkový seznam">
          <List size={16} />
        </button>
        <button className="ow-tool-btn" onClick={() => exec('insertOrderedList')} title="Číslovaný seznam" aria-label="Číslovaný seznam">
          <ListOrdered size={16} />
        </button>
        <button className="ow-tool-btn" onClick={() => exec('formatBlock', 'H1')} title="Nadpis 1" aria-label="Nadpis 1">
          <Heading1 size={16} />
        </button>
        <button className="ow-tool-btn" onClick={() => exec('formatBlock', 'H2')} title="Nadpis 2" aria-label="Nadpis 2">
          <Heading2 size={16} />
        </button>
        <button className="ow-tool-btn" onClick={() => exec('formatBlock', 'BLOCKQUOTE')} title="Citace" aria-label="Citace">
          <Quote size={16} />
        </button>

        <div className="ow-tool-sep" />
        <button className="ow-tool-btn" onClick={insertLink} title="Vložit odkaz" aria-label="Vložit odkaz">
          <LinkIcon size={16} />
        </button>
        <button className="ow-tool-btn" onClick={insertTable} title="Vložit tabulku" aria-label="Vložit tabulku">
          <TableIcon size={16} />
        </button>
        <button className="ow-tool-btn" onClick={() => exec('insertHorizontalRule')} title="Oddělovací čára" aria-label="Oddělovací čára">
          <Minus size={16} />
        </button>
        <button className="ow-tool-btn" onClick={() => exec('removeFormat')} title="Vymazat formátování" aria-label="Vymazat formátování">
          <RemoveFormatting size={16} />
        </button>
      </div>

      {/* Main Docs Canvas with Outline + Comments */}
      <div className="ow-docs-workspace">
        <aside className="ow-docs-outline" aria-label="Osnova dokumentu">
          <div style={{ fontSize: 12, fontWeight: 600, color: '#5f6368', marginBottom: 10, textTransform: 'uppercase' }}>
            Osnova dokumentu
          </div>
          {headings.length === 0 ? (
            <p style={{ fontSize: 12, color: '#5f6368', margin: 0 }}>
              Přidejte Nadpis 1 nebo 2 pro zobrazení navigace dokumentem.
            </p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              {headings.map((h) => (
                <button
                  key={`${h.index}-${h.text}`}
                  onClick={() => scrollToHeading(h.index)}
                  style={{
                    border: 'none',
                    background: 'transparent',
                    textAlign: 'left',
                    padding: '5px 8px',
                    paddingLeft: (h.level - 1) * 12 + 8,
                    borderRadius: 6,
                    fontSize: h.level === 1 ? 13 : 12,
                    fontWeight: h.level === 1 ? 600 : 400,
                    color: '#202124',
                  }}
                >
                  {h.text}
                </button>
              ))}
            </div>
          )}
        </aside>

        <div className="ow-docs-scroll">
          <div
            ref={editorRef}
            className="ow-docs-paper"
            contentEditable
            suppressContentEditableWarning
            onInput={handleInput}
            aria-label="Obsah dokumentu"
          />
        </div>

        {showComments && (
          <aside className="ow-docs-comments" aria-label="Komentáře dokumentu">
            <div style={{ fontWeight: 600, fontSize: 14 }}>Komentáře</div>
            <form onSubmit={addComment} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <textarea
                className="ow-input"
                rows={2}
                placeholder="Přidat komentář k dokumentu…"
                value={newComment}
                onChange={(e) => setNewComment(e.target.value)}
              />
              <button type="submit" className="ow-btn ow-btn-primary ow-btn-sm">
                Odeslat komentář
              </button>
            </form>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {doc.comments.length === 0 && (
                <div style={{ fontSize: 13, color: '#5f6368' }}>Zatím bez komentářů.</div>
              )}
              {doc.comments.map((c) => (
                <div
                  key={c.id}
                  style={{
                    border: '1px solid #e8eaed',
                    borderRadius: 8,
                    padding: 10,
                    background: c.resolved ? '#f8f9fa' : '#ffffff',
                    opacity: c.resolved ? 0.7 : 1,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                    <strong style={{ fontSize: 13 }}>{c.author}</strong>
                    <button
                      className="ow-icon-btn"
                      style={{ width: 26, height: 26 }}
                      onClick={() => toggleResolveComment(c.id)}
                      title={c.resolved ? 'Znovu otevřít' : 'Vyřešit komentář'}
                    >
                      <CheckCircle2 size={15} color={c.resolved ? '#188038' : '#5f6368'} />
                    </button>
                  </div>
                  <div style={{ fontSize: 13, color: '#202124', marginBottom: 4 }}>{c.text}</div>
                  <div style={{ fontSize: 11, color: '#5f6368' }}>{formatRelativeDate(c.createdAt)}</div>
                </div>
              ))}
            </div>
          </aside>
        )}
      </div>
    </div>
  );
};
