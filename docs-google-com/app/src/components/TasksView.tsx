import React, { useMemo, useState } from 'react';
import {
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  ListTodo,
  Plus,
  Star,
  Trash2,
} from 'lucide-react';
import { TaskItem, TaskList } from '../types';
import { TasksIcon } from './AppIcons';
import { formatShortDue, uid } from '../utils/storage';

interface TasksViewProps {
  lists: TaskList[];
  tasks: TaskItem[];
  searchQuery: string;
  onChangeLists: (lists: TaskList[]) => void;
  onChangeTasks: (tasks: TaskItem[]) => void;
  onNotify: (msg: string) => void;
}

export const TasksView: React.FC<TasksViewProps> = ({
  lists,
  tasks,
  searchQuery,
  onChangeLists,
  onChangeTasks,
  onNotify,
}) => {
  const [selectedView, setSelectedView] = useState<string>(lists[0]?.id || 'ALL');
  const [newTaskTitle, setNewTaskTitle] = useState('');
  const [newTaskNotes, setNewTaskNotes] = useState('');
  const [newTaskDue, setNewTaskDue] = useState('');
  const [showCompleted, setShowCompleted] = useState(true);
  const [subtaskDrafts, setSubtaskDrafts] = useState<Record<string, string>>({});

  const visibleTasks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return tasks.filter((t) => {
      if (selectedView === 'STARRED' && !t.starred) return false;
      else if (selectedView !== 'ALL' && selectedView !== 'STARRED' && t.listId !== selectedView) {
        return false;
      }
      if (!q) return true;
      return (
        t.title.toLowerCase().includes(q) ||
        t.notes.toLowerCase().includes(q) ||
        t.subtasks.some((s) => s.title.toLowerCase().includes(q))
      );
    });
  }, [tasks, selectedView, searchQuery]);

  const activeTasks = visibleTasks.filter((t) => !t.completed);
  const completedTasks = visibleTasks.filter((t) => t.completed);

  const activeListTitle =
    selectedView === 'ALL'
      ? 'Všechny úkoly'
      : selectedView === 'STARRED'
        ? 'S hvězdičkou'
        : lists.find((l) => l.id === selectedView)?.name || 'Úkoly';

  const addTask = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTaskTitle.trim()) return;
    const targetListId =
      selectedView === 'ALL' || selectedView === 'STARRED'
        ? lists[0]?.id || 'list-my'
        : selectedView;
    const item: TaskItem = {
      id: uid('task'),
      listId: targetListId,
      title: newTaskTitle.trim(),
      notes: newTaskNotes.trim(),
      dueDate: newTaskDue,
      starred: selectedView === 'STARRED',
      completed: false,
      subtasks: [],
      createdAt: new Date().toISOString(),
    };
    onChangeTasks([item, ...tasks]);
    setNewTaskTitle('');
    setNewTaskNotes('');
    setNewTaskDue('');
    onNotify('Úkol byl přidán.');
  };

  const updateTask = (id: string, patch: Partial<TaskItem>) => {
    onChangeTasks(tasks.map((t) => (t.id === id ? { ...t, ...patch } : t)));
  };

  const deleteTask = (id: string) => {
    onChangeTasks(tasks.filter((t) => t.id !== id));
  };

  const addSubtask = (taskId: string) => {
    const txt = (subtaskDrafts[taskId] || '').trim();
    if (!txt) return;
    const task = tasks.find((t) => t.id === taskId);
    if (!task) return;
    updateTask(taskId, {
      subtasks: [...task.subtasks, { id: uid('st'), title: txt, done: false }],
    });
    setSubtaskDrafts((d) => ({ ...d, [taskId]: '' }));
  };

  const createList = () => {
    const name = window.prompt('Název nového seznamu úkolů:');
    if (!name || !name.trim()) return;
    const list: TaskList = { id: uid('list'), name: name.trim() };
    onChangeLists([...lists, list]);
    setSelectedView(list.id);
    onNotify(`Seznam „${list.name}“ byl vytvořen.`);
  };

  return (
    <div className="ow-tasks-wrap">
      {/* Left Lists Sidebar */}
      <aside className="ow-tasks-sidebar" aria-label="Seznamy úkolů">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '4px 8px 10px' }}>
          <TasksIcon size={26} />
          <strong style={{ fontSize: 16 }}>Úkoly</strong>
        </div>

        <button
          className={`ow-nav-item ${selectedView === 'ALL' ? 'active' : ''}`}
          onClick={() => setSelectedView('ALL')}
        >
          <ListTodo size={17} />
          <span>Všechny úkoly</span>
          <span className="ow-nav-badge">{tasks.filter((t) => !t.completed).length}</span>
        </button>

        <button
          className={`ow-nav-item ${selectedView === 'STARRED' ? 'active' : ''}`}
          onClick={() => setSelectedView('STARRED')}
        >
          <Star size={17} />
          <span>S hvězdičkou</span>
          <span className="ow-nav-badge">{tasks.filter((t) => !t.completed && t.starred).length}</span>
        </button>

        <div className="ow-nav-divider" />
        <div className="ow-nav-section-label">Moje seznamy</div>

        {lists.map((l) => (
          <button
            key={l.id}
            className={`ow-nav-item ${selectedView === l.id ? 'active' : ''}`}
            onClick={() => setSelectedView(l.id)}
          >
            <CheckCircle2 size={16} />
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{l.name}</span>
            <span className="ow-nav-badge">
              {tasks.filter((t) => t.listId === l.id && !t.completed).length}
            </span>
          </button>
        ))}

        <button className="ow-nav-item" onClick={createList} style={{ color: '#1a73e8', marginTop: 4 }}>
          <Plus size={16} />
          <span>Nový seznam</span>
        </button>
      </aside>

      {/* Main Tasks Card */}
      <section className="ow-tasks-panel">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
          <h1 style={{ margin: 0, fontSize: 22, fontWeight: 500 }}>{activeListTitle}</h1>
          <span style={{ fontSize: 13, color: '#5f6368' }}>
            {activeTasks.length} aktivních · {completedTasks.length} dokončených
          </span>
        </div>

        {/* Add Task Form */}
        <form
          onSubmit={addTask}
          style={{
            background: '#f9fbfd',
            border: '1px solid #e8eaed',
            borderRadius: 8,
            padding: 12,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <input
              className="ow-input"
              style={{ flex: '1 1 220px' }}
              placeholder="Přidat nový úkol…"
              value={newTaskTitle}
              onChange={(e) => setNewTaskTitle(e.target.value)}
            />
            <input
              type="date"
              className="ow-input"
              style={{ width: 158 }}
              value={newTaskDue}
              onChange={(e) => setNewTaskDue(e.target.value)}
              aria-label="Termín úkolu"
            />
            <button type="submit" className="ow-btn ow-btn-primary">
              <Plus size={16} /> Přidat
            </button>
          </div>
          <input
            className="ow-input"
            placeholder="Podrobnosti nebo poznámka k úkolu (nepovinné)"
            value={newTaskNotes}
            onChange={(e) => setNewTaskNotes(e.target.value)}
          />
        </form>

        {/* Active Tasks */}
        <div>
          {activeTasks.length === 0 ? (
            <div style={{ textAlign: 'center', padding: 28, color: '#5f6368' }}>
              Všechny úkoly v tomto seznamu jsou hotové!
            </div>
          ) : (
            activeTasks.map((t) => {
              const due = formatShortDue(t.dueDate);
              return (
                <div key={t.id} className="ow-task-row">
                  <button
                    className="ow-icon-btn"
                    style={{ width: 28, height: 28, marginTop: 2 }}
                    onClick={() => updateTask(t.id, { completed: true })}
                    title="Označit jako dokončené"
                    aria-label="Dokončit úkol"
                  >
                    <Circle size={19} color="#5f6368" />
                  </button>

                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 500, fontSize: 15 }}>{t.title}</div>
                    {t.notes && (
                      <div style={{ fontSize: 13, color: '#5f6368', marginTop: 2 }}>{t.notes}</div>
                    )}
                    <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginTop: 6 }}>
                      {due.label && (
                        <span
                          className="ow-badge-chip"
                          style={{
                            background: due.overdue ? '#fce8e6' : due.today ? '#e8f0fe' : '#f1f3f4',
                            color: due.overdue ? '#c5221f' : due.today ? '#1a73e8' : '#3c4043',
                          }}
                        >
                          <Calendar size={12} /> {due.label}
                        </span>
                      )}
                      {selectedView === 'ALL' && (
                        <span className="ow-badge-chip">
                          {lists.find((l) => l.id === t.listId)?.name}
                        </span>
                      )}
                    </div>

                    {/* Subtasks */}
                    {t.subtasks.length > 0 && (
                      <div style={{ marginTop: 8, paddingLeft: 6, display: 'flex', flexDirection: 'column', gap: 5 }}>
                        {t.subtasks.map((st) => (
                          <label
                            key={st.id}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 8,
                              fontSize: 13,
                              cursor: 'pointer',
                              textDecoration: st.done ? 'line-through' : 'none',
                              color: st.done ? '#5f6368' : '#202124',
                            }}
                          >
                            <input
                              type="checkbox"
                              checked={st.done}
                              onChange={() =>
                                updateTask(t.id, {
                                  subtasks: t.subtasks.map((s) =>
                                    s.id === st.id ? { ...s, done: !s.done } : s
                                  ),
                                })
                              }
                            />
                            <span>{st.title}</span>
                          </label>
                        ))}
                      </div>
                    )}

                    <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
                      <input
                        className="ow-input"
                        style={{ height: 28, fontSize: 12, padding: '2px 8px', maxWidth: 260 }}
                        placeholder="+ Přidat dílčí úkol…"
                        value={subtaskDrafts[t.id] || ''}
                        onChange={(e) => setSubtaskDrafts((d) => ({ ...d, [t.id]: e.target.value }))}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            addSubtask(t.id);
                          }
                        }}
                      />
                    </div>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
                    <button
                      className="ow-icon-btn"
                      style={{ width: 30, height: 30 }}
                      onClick={() => updateTask(t.id, { starred: !t.starred })}
                      title="Hvězdička"
                      aria-label="Hvězdička"
                    >
                      <Star size={16} fill={t.starred ? '#f9ab00' : 'none'} color={t.starred ? '#f9ab00' : '#5f6368'} />
                    </button>
                    <button
                      className="ow-icon-btn"
                      style={{ width: 30, height: 30 }}
                      onClick={() => deleteTask(t.id)}
                      title="Smazat úkol"
                      aria-label="Smazat úkol"
                    >
                      <Trash2 size={15} color="#5f6368" />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Completed Section */}
        {completedTasks.length > 0 && (
          <div style={{ borderTop: '1px solid #e8eaed', paddingTop: 10 }}>
            <button
              onClick={() => setShowCompleted((v) => !v)}
              style={{
                border: 'none',
                background: 'transparent',
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                fontWeight: 500,
                color: '#5f6368',
                padding: '4px 0',
              }}
            >
              {showCompleted ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
              Dokončené ({completedTasks.length})
            </button>

            {showCompleted &&
              completedTasks.map((t) => (
                <div key={t.id} className="ow-task-row" style={{ opacity: 0.72 }}>
                  <button
                    className="ow-icon-btn"
                    style={{ width: 28, height: 28 }}
                    onClick={() => updateTask(t.id, { completed: false })}
                    title="Vrátit mezi aktivní"
                    aria-label="Obnovit úkol"
                  >
                    <CheckCircle2 size={19} color="#1a73e8" />
                  </button>
                  <div style={{ flex: 1, textDecoration: 'line-through', color: '#5f6368' }}>
                    {t.title}
                  </div>
                  <button
                    className="ow-icon-btn"
                    style={{ width: 28, height: 28 }}
                    onClick={() => deleteTask(t.id)}
                    aria-label="Smazat dokončený úkol"
                  >
                    <Trash2 size={15} />
                  </button>
                </div>
              ))}
          </div>
        )}
      </section>
    </div>
  );
};
