import React, { useState } from 'react';
import {
  AlertOctagon,
  Calendar,
  CheckSquare,
  Clock,
  FileEdit,
  Inbox,
  Mail,
  PenLine,
  Plus,
  Send,
  Star,
  StickyNote,
  Tag,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { FolderId, LabelDef, WorkspaceApp, WorkspaceProfile } from '../types';

interface SidebarProps {
  collapsed: boolean;
  mobileOpen: boolean;
  activeApp: WorkspaceApp;
  activeFolder: FolderId;
  activeLabelId: string | null;
  labels: LabelDef[];
  counts: {
    inboxUnread: number;
    starred: number;
    snoozed: number;
    drafts: number;
    spam: number;
    trash: number;
  };
  workspace: WorkspaceProfile;
  onSelectFolder: (folder: FolderId) => void;
  onSelectLabel: (labelId: string) => void;
  onSelectApp: (app: WorkspaceApp) => void;
  onCompose: () => void;
  onCreateLabel: (name: string, color: string) => void;
  onCloseMobile: () => void;
}

const LABEL_COLORS = ['#1a73e8', '#188038', '#e37400', '#8430ce', '#d93025', '#00897b'];

export const Sidebar: React.FC<SidebarProps> = ({
  collapsed,
  mobileOpen,
  activeApp,
  activeFolder,
  activeLabelId,
  labels,
  counts,
  workspace,
  onSelectFolder,
  onSelectLabel,
  onSelectApp,
  onCompose,
  onCreateLabel,
  onCloseMobile,
}) => {
  const [creatingLabel, setCreatingLabel] = useState(false);
  const [newLabelName, setNewLabelName] = useState('');
  const [newLabelColor, setNewLabelColor] = useState(LABEL_COLORS[0]);

  const folderItems: Array<{
    id: FolderId;
    label: string;
    icon: React.ReactNode;
    badge?: number;
  }> = [
    { id: 'inbox', label: 'Doručená pošta', icon: <Inbox size={18} />, badge: counts.inboxUnread },
    { id: 'starred', label: 'S hvězdičkou', icon: <Star size={18} />, badge: counts.starred },
    { id: 'snoozed', label: 'Odložené', icon: <Clock size={18} />, badge: counts.snoozed },
    { id: 'sent', label: 'Odeslané', icon: <Send size={18} /> },
    { id: 'drafts', label: 'Koncepty', icon: <FileEdit size={18} />, badge: counts.drafts },
    { id: 'all', label: 'Všechny zprávy', icon: <Mail size={18} /> },
    { id: 'spam', label: 'Spam', icon: <AlertOctagon size={18} />, badge: counts.spam },
    { id: 'trash', label: 'Koš', icon: <Trash2 size={18} />, badge: counts.trash },
  ];

  const storagePercent = Math.min(
    100,
    Math.round((workspace.storageUsedGb / Math.max(1, workspace.storageTotalGb)) * 100)
  );

  const handleLabelSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newLabelName.trim();
    if (!trimmed) return;
    onCreateLabel(trimmed, newLabelColor);
    setNewLabelName('');
    setCreatingLabel(false);
  };

  return (
    <>
      <div
        className={`drawer-backdrop ${mobileOpen ? 'open' : ''}`}
        onClick={onCloseMobile}
        aria-hidden="true"
      />
      <aside
        className={`sidebar ${collapsed ? 'collapsed' : ''} ${mobileOpen ? 'mobile-open' : ''}`}
        aria-label="Navigace pošty a štítků"
      >
        <button
          type="button"
          className="compose-cta"
          onClick={() => {
            onCompose();
            onCloseMobile();
          }}
          title="Nová zpráva (klávesa c)"
        >
          <PenLine size={20} />
          {(!collapsed || mobileOpen) && <span>Nová zpráva</span>}
        </button>

        <nav className="sidebar-nav">
          {folderItems.map((item) => {
            const isActive =
              activeApp === 'mail' && !activeLabelId && activeFolder === item.id;
            return (
              <button
                key={item.id}
                type="button"
                className={`nav-item ${isActive ? 'active' : ''}`}
                title={item.label}
                onClick={() => {
                  onSelectFolder(item.id);
                  onCloseMobile();
                }}
              >
                {item.icon}
                {(!collapsed || mobileOpen) && (
                  <>
                    <span className="nav-item-label">{item.label}</span>
                    {typeof item.badge === 'number' && item.badge > 0 && (
                      <span className="nav-badge">{item.badge}</span>
                    )}
                  </>
                )}
              </button>
            );
          })}
        </nav>

        {(!collapsed || mobileOpen) && (
          <>
            <div className="sidebar-section-header">
              <span>Štítky</span>
              <button
                type="button"
                className="icon-btn sm"
                aria-label="Vytvořit nový štítek"
                title="Nový štítek"
                onClick={() => setCreatingLabel((v) => !v)}
              >
                {creatingLabel ? <X size={15} /> : <Plus size={15} />}
              </button>
            </div>

            {creatingLabel && (
              <form
                onSubmit={handleLabelSubmit}
                style={{
                  padding: '6px 10px 10px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <input
                  type="text"
                  className="field-input"
                  placeholder="Název štítku…"
                  value={newLabelName}
                  onChange={(e) => setNewLabelName(e.target.value)}
                  autoFocus
                />
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <div style={{ display: 'flex', gap: 6 }}>
                    {LABEL_COLORS.map((c) => (
                      <button
                        key={c}
                        type="button"
                        aria-label={`Barva ${c}`}
                        onClick={() => setNewLabelColor(c)}
                        style={{
                          width: 18,
                          height: 18,
                          borderRadius: '50%',
                          background: c,
                          border: newLabelColor === c ? '2px solid var(--color-text)' : '2px solid transparent',
                          padding: 0,
                        }}
                      />
                    ))}
                  </div>
                  <button type="submit" className="btn btn-primary btn-sm">
                    Přidat
                  </button>
                </div>
              </form>
            )}

            <div className="sidebar-nav">
              {labels.map((lbl) => {
                const isActive = activeApp === 'mail' && activeLabelId === lbl.id;
                return (
                  <button
                    key={lbl.id}
                    type="button"
                    className={`nav-item ${isActive ? 'active' : ''}`}
                    onClick={() => {
                      onSelectLabel(lbl.id);
                      onCloseMobile();
                    }}
                  >
                    <Tag size={16} color={lbl.color} />
                    <span className="nav-item-label">{lbl.name}</span>
                  </button>
                );
              })}
            </div>

            <div className="sidebar-apps-block">
              <div className="sidebar-section-header" style={{ paddingTop: 4 }}>
                <span>Open Workspace</span>
              </div>
              <div className="sidebar-nav">
                <button
                  type="button"
                  className={`nav-item ${activeApp === 'calendar' ? 'active' : ''}`}
                  onClick={() => {
                    onSelectApp('calendar');
                    onCloseMobile();
                  }}
                >
                  <Calendar size={18} />
                  <span className="nav-item-label">Kalendář</span>
                </button>
                <button
                  type="button"
                  className={`nav-item ${activeApp === 'tasks' ? 'active' : ''}`}
                  onClick={() => {
                    onSelectApp('tasks');
                    onCloseMobile();
                  }}
                >
                  <CheckSquare size={18} />
                  <span className="nav-item-label">Úkoly</span>
                </button>
                <button
                  type="button"
                  className={`nav-item ${activeApp === 'contacts' ? 'active' : ''}`}
                  onClick={() => {
                    onSelectApp('contacts');
                    onCloseMobile();
                  }}
                >
                  <Users size={18} />
                  <span className="nav-item-label">Kontakty</span>
                </button>
                <button
                  type="button"
                  className={`nav-item ${activeApp === 'notes' ? 'active' : ''}`}
                  onClick={() => {
                    onSelectApp('notes');
                    onCloseMobile();
                  }}
                >
                  <StickyNote size={18} />
                  <span className="nav-item-label">Poznámky</span>
                </button>
              </div>
            </div>

            <div className="sidebar-storage">
              <div className="storage-bar">
                <div className="storage-bar-fill" style={{ width: `${storagePercent}%` }} />
              </div>
              <div className="storage-caption">
                Využito {workspace.storageUsedGb.toFixed(1).replace('.', ',')} GB z{' '}
                {workspace.storageTotalGb} GB ({storagePercent} %)
              </div>
            </div>
          </>
        )}
      </aside>
    </>
  );
};
