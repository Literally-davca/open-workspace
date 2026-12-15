import React, { useState } from 'react';
import {
  CheckCircle2,
  Circle,
  ExternalLink,
  FilePlus2,
  Plus,
  X,
} from 'lucide-react';
import { KeepNote, TaskItem } from '../types';
import { KeepIcon, TasksIcon } from './AppIcons';
import { formatShortDue, uid } from '../utils/storage';

interface CompanionPanelProps {
  mode: 'keep' | 'tasks';
  notes: KeepNote[];
  tasks: TaskItem[];
  defaultListId: string;
  canInsertToDoc: boolean;
  onInsertToDoc: (text: string) => void;
  onChangeNotes: (notes: KeepNote[]) => void;
  onChangeTasks: (tasks: TaskItem[]) => void;
  onOpenFullApp: (target: 'keep' | 'tasks') => void;
  onClose: () => void;
}

export const CompanionPanel: React.FC<CompanionPanelProps> = ({
  mode,
  notes,
  tasks,
  defaultListId,
  canInsertToDoc,
  onInsertToDoc,
  onChangeNotes,
  onChangeTasks,
  onOpenFullApp,
  onClose,
}) => {
  const [quickNote, setQuickNote] = useState('');
  const [quickTask, setQuickTask] = useState('');

  const addQuickNote = (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickNote.trim()) return;
    const n: KeepNote = {
      id: uid('note'),
      title: '',
      body: quickNote.trim(),
      isChecklist: false,
      checklist: [],
      color: 'yellow',
      labels: [],
      pinned: false,
      archived: false,
      updatedAt: new Date().toISOString(),
    };
    onChangeNotes([n, ...notes]);
    setQuickNote('');
  };

  const addQuickTask = (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickTask.trim()) return;
    const t: TaskItem = {
      id: uid('task'),
      listId: defaultListId,
      title: quickTask.trim(),
      notes: '',
      dueDate: '',
      starred: false,
      completed: false,
      subtasks: [],
      createdAt: new Date().toISOString(),
    };
    onChangeTasks([t, ...tasks]);
    setQuickTask('');
  };

  const activeNotes = notes.filter((n) => !n.archived);
  const activeTasks = tasks.filter((t) => !t.completed);

  return (
    <aside className="ow-companion-drawer" aria-label={mode === 'keep' ? 'Rychlý panel Keep' : 'Rychlý panel Úkoly'}>
      <div className="ow-companion-header">
        <div className="ow-companion-title">
          {mode === 'keep' ? <KeepIcon size={22} /> : <TasksIcon size={22} />}
          <span>{mode === 'keep' ? 'Keep Poznámky' : 'Úkoly'}</span>
        </div>
        <div style={{ display: 'flex', gap: 4 }}>
          <button
            className="ow-icon-btn"
            style={{ width: 30, height: 30 }}
            onClick={() => onOpenFullApp(mode)}
            title="Otevřít na celou obrazovku"
            aria-label="Otevřít na celou obrazovku"
          >
            <ExternalLink size={15} />
          </button>
          <button
            className="ow-icon-btn"
            style={{ width: 30, height: 30 }}
            onClick={onClose}
            title="Zavřít panel"
            aria-label="Zavřít panel"
          >
            <X size={16} />
          </button>
        </div>
      </div>

      <div className="ow-companion-body">
        {mode === 'keep' ? (
          <>
            <form onSubmit={addQuickNote} style={{ display: 'flex', gap: 6 }}>
              <input
                className="ow-input"
                placeholder="Rychlá poznámka…"
                value={quickNote}
                onChange={(e) => setQuickNote(e.target.value)}
              />
              <button type="submit" className="ow-btn ow-btn-primary ow-btn-sm" aria-label="Přidat poznámku">
                <Plus size={15} />
              </button>
            </form>

            {activeNotes.map((note) => {
              const snippet = note.isChecklist
                ? note.checklist.map((c) => `${c.done ? '✓' : '☐'} ${c.text}`).join('\n')
                : note.body;
              return (
                <div key={note.id} className={`ow-keep-card keep-bg-${note.color}`} style={{ padding: 12 }}>
                  {note.title && <div style={{ fontWeight: 600, fontSize: 13 }}>{note.title}</div>}
                  <div style={{ fontSize: 12, whiteSpace: 'pre-wrap', color: '#202124' }}>
                    {snippet}
                  </div>
                  {canInsertToDoc && (
                    <button
                      className="ow-btn ow-btn-sm"
                      style={{ marginTop: 4, alignSelf: 'flex-start', height: 26, fontSize: 12 }}
                      onClick={() =>
                        onInsertToDoc([note.title, snippet].filter(Boolean).join('\n'))
                      }
                    >
                      <FilePlus2 size={13} /> Vložit do dokumentu
                    </button>
                  )}
                </div>
              );
            })}
          </>
        ) : (
          <>
            <form onSubmit={addQuickTask} style={{ display: 'flex', gap: 6 }}>
              <input
                className="ow-input"
                placeholder="Přidat úkol…"
                value={quickTask}
                onChange={(e) => setQuickTask(e.target.value)}
              />
              <button type="submit" className="ow-btn ow-btn-primary ow-btn-sm" aria-label="Přidat úkol">
                <Plus size={15} />
              </button>
            </form>

            {activeTasks.length === 0 && (
              <div style={{ fontSize: 13, color: '#5f6368', padding: 12, textAlign: 'center' }}>
                Žádné otevřené úkoly.
              </div>
            )}

            {activeTasks.map((task) => {
              const due = formatShortDue(task.dueDate);
              return (
                <div
                  key={task.id}
                  style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: 8,
                    padding: '8px 6px',
                    borderBottom: '1px solid #f1f3f4',
                  }}
                >
                  <button
                    className="ow-icon-btn"
                    style={{ width: 24, height: 24 }}
                    onClick={() =>
                      onChangeTasks(
                        tasks.map((t) => (t.id === task.id ? { ...t, completed: true } : t))
                      )
                    }
                    aria-label="Dokončit úkol"
                  >
                    <Circle size={16} color="#5f6368" />
                  </button>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 500 }}>{task.title}</div>
                    {due.label && (
                      <span
                        className="ow-badge-chip"
                        style={{
                          marginTop: 4,
                          background: due.overdue ? '#fce8e6' : '#e8f0fe',
                          color: due.overdue ? '#c5221f' : '#1a73e8',
                        }}
                      >
                        {due.label}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}

            {tasks.some((t) => t.completed) && (
              <div style={{ fontSize: 12, color: '#5f6368', marginTop: 6, display: 'flex', alignItems: 'center', gap: 5 }}>
                <CheckCircle2 size={14} color="#188038" />
                {tasks.filter((t) => t.completed).length} dokončených úkolů
              </div>
            )}
          </>
        )}
      </div>
    </aside>
  );
};
