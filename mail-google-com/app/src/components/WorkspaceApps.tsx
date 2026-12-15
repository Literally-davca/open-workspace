import React, { useMemo, useState } from 'react';
import {
  Calendar,
  Check,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  Clock,
  ExternalLink,
  Mail,
  MapPin,
  Pin,
  Plus,
  Search,
  Star,
  StickyNote,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { CalendarEvent, ContactItem, NoteItem, TaskItem, WorkspaceApp } from '../types';
import {
  DAYS_SHORT,
  formatCzechMonthYear,
  formatDayMonth,
  getMonthCalendarGrid,
  toYmd,
} from '../utils/dateFormat';
import { getInitials } from '../utils/storage';

interface WorkspaceAppsProps {
  mode: Exclude<WorkspaceApp, 'mail'>;
  compact?: boolean;
  events: CalendarEvent[];
  tasks: TaskItem[];
  contacts: ContactItem[];
  notes: NoteItem[];
  onClosePanel?: () => void;
  onExpandFull?: () => void;
  onAddEvent: (ev: Omit<CalendarEvent, 'id' | 'workspaceId'>) => void;
  onDeleteEvent: (id: string) => void;
  onAddTask: (task: Omit<TaskItem, 'id' | 'workspaceId' | 'createdAt'>) => void;
  onToggleTask: (id: string) => void;
  onDeleteTask: (id: string) => void;
  onAddContact: (c: Omit<ContactItem, 'id' | 'workspaceId'>) => void;
  onDeleteContact: (id: string) => void;
  onToggleContactStar: (id: string) => void;
  onComposeTo: (email: string) => void;
  onAddNote: (n: Omit<NoteItem, 'id' | 'workspaceId' | 'updatedAt'>) => void;
  onTogglePinNote: (id: string) => void;
  onDeleteNote: (id: string) => void;
  onOpenLinkedThread: (threadId: string) => void;
}

const NOTE_COLORS = ['#ffffff', '#e8f0fe', '#e6f4ea', '#fef7e0', '#fce8e6', '#f3e8fd'];
const EVENT_COLORS = ['#1a73e8', '#188038', '#e37400', '#8430ce', '#d93025'];

export const WorkspaceApps: React.FC<WorkspaceAppsProps> = ({
  mode,
  compact = false,
  events,
  tasks,
  contacts,
  notes,
  onClosePanel,
  onExpandFull,
  onAddEvent,
  onDeleteEvent,
  onAddTask,
  onToggleTask,
  onDeleteTask,
  onAddContact,
  onDeleteContact,
  onToggleContactStar,
  onComposeTo,
  onAddNote,
  onTogglePinNote,
  onDeleteNote,
  onOpenLinkedThread,
}) => {
  // Calendar state
  const today = toYmd(new Date());
  const [viewYear, setViewYear] = useState(() => new Date().getFullYear());
  const [viewMonth, setViewMonth] = useState(() => new Date().getMonth());
  const [selectedDate, setSelectedDate] = useState(today);
  const [eventFormOpen, setEventFormOpen] = useState(false);
  const [evTitle, setEvTitle] = useState('');
  const [evStart, setEvStart] = useState('10:00');
  const [evEnd, setEvEnd] = useState('10:45');
  const [evLocation, setEvLocation] = useState('');
  const [evColor, setEvColor] = useState(EVENT_COLORS[0]);

  // Task state
  const [taskTitle, setTaskTitle] = useState('');
  const [taskDue, setTaskDue] = useState(today);
  const [taskPriority, setTaskPriority] = useState<'normal' | 'high'>('normal');
  const [taskFilter, setTaskFilter] = useState<'active' | 'done' | 'all'>('active');

  // Contact state
  const [contactSearch, setContactSearch] = useState('');
  const [contactFormOpen, setContactFormOpen] = useState(false);
  const [cName, setCName] = useState('');
  const [cEmail, setCEmail] = useState('');
  const [cRole, setCRole] = useState('');
  const [cPhone, setCPhone] = useState('');

  // Notes state
  const [noteTitle, setNoteTitle] = useState('');
  const [noteContent, setNoteContent] = useState('');
  const [noteColor, setNoteColor] = useState(NOTE_COLORS[1]);

  const calendarCells = useMemo(
    () => getMonthCalendarGrid(viewYear, viewMonth),
    [viewYear, viewMonth]
  );

  const eventDates = useMemo(() => new Set(events.map((e) => e.date)), [events]);

  const dayEvents = useMemo(
    () =>
      events
        .filter((e) => e.date === selectedDate)
        .sort((a, b) => a.startTime.localeCompare(b.startTime)),
    [events, selectedDate]
  );

  const upcomingEvents = useMemo(
    () =>
      [...events]
        .filter((e) => e.date >= today)
        .sort((a, b) => `${a.date} ${a.startTime}`.localeCompare(`${b.date} ${b.startTime}`)),
    [events, today]
  );

  const filteredTasks = useMemo(() => {
    return tasks.filter((t) => {
      if (taskFilter === 'active') return !t.completed;
      if (taskFilter === 'done') return t.completed;
      return true;
    });
  }, [tasks, taskFilter]);

  const filteredContacts = useMemo(() => {
    const q = contactSearch.trim().toLowerCase();
    return contacts
      .filter(
        (c) =>
          !q ||
          c.name.toLowerCase().includes(q) ||
          c.email.toLowerCase().includes(q) ||
          (c.company || '').toLowerCase().includes(q)
      )
      .sort((a, b) => Number(Boolean(b.starred)) - Number(Boolean(a.starred)));
  }, [contacts, contactSearch]);

  const sortedNotes = useMemo(
    () =>
      [...notes].sort(
        (a, b) =>
          Number(b.pinned) - Number(a.pinned) || b.updatedAt.localeCompare(a.updatedAt)
      ),
    [notes]
  );

  const titleMeta = {
    calendar: { title: 'Kalendář', icon: <Calendar size={18} color="var(--color-primary)" /> },
    tasks: { title: 'Úkoly', icon: <CheckSquare size={18} color="var(--color-primary)" /> },
    contacts: { title: 'Kontakty', icon: <Users size={18} color="var(--color-primary)" /> },
    notes: { title: 'Poznámky', icon: <StickyNote size={18} color="var(--color-primary)" /> },
  }[mode];

  const prevMonth = () => {
    if (viewMonth === 0) {
      setViewMonth(11);
      setViewYear((y) => y - 1);
    } else {
      setViewMonth((m) => m - 1);
    }
  };

  const nextMonth = () => {
    if (viewMonth === 11) {
      setViewMonth(0);
      setViewYear((y) => y + 1);
    } else {
      setViewMonth((m) => m + 1);
    }
  };

  return (
    <div className="ws-view">
      <div className="ws-view-header">
        <h2 className="ws-view-title">
          {titleMeta.icon}
          <span>{titleMeta.title}</span>
        </h2>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          {compact && onExpandFull && (
            <button
              type="button"
              className="icon-btn sm"
              title="Otevřít na celou obrazovku"
              aria-label="Otevřít na celou obrazovku"
              onClick={onExpandFull}
            >
              <ExternalLink size={15} />
            </button>
          )}
          {compact && onClosePanel && (
            <button
              type="button"
              className="icon-btn sm"
              title="Zavřít postranní panel"
              aria-label="Zavřít panel"
              onClick={onClosePanel}
            >
              <X size={16} />
            </button>
          )}
        </div>
      </div>

      <div className="ws-view-body">
        {/* ==================== CALENDAR ==================== */}
        {mode === 'calendar' && (
          <>
            <div className="card-item">
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  marginBottom: 8,
                }}
              >
                <strong style={{ fontSize: 14 }}>
                  {formatCzechMonthYear(viewYear, viewMonth)}
                </strong>
                <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => {
                      const now = new Date();
                      setViewYear(now.getFullYear());
                      setViewMonth(now.getMonth());
                      setSelectedDate(toYmd(now));
                    }}
                  >
                    Dnes
                  </button>
                  <button
                    type="button"
                    className="icon-btn sm"
                    aria-label="Předchozí měsíc"
                    onClick={prevMonth}
                  >
                    <ChevronLeft size={16} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn sm"
                    aria-label="Další měsíc"
                    onClick={nextMonth}
                  >
                    <ChevronRight size={16} />
                  </button>
                </div>
              </div>

              <div className="calendar-grid">
                {DAYS_SHORT.map((d) => (
                  <div key={d} className="calendar-dow">
                    {d}
                  </div>
                ))}
                {calendarCells.map((cell) => (
                  <button
                    key={cell.date}
                    type="button"
                    className={`calendar-cell ${!cell.inMonth ? 'out-month' : ''} ${
                      cell.date === today ? 'today' : ''
                    } ${cell.date === selectedDate ? 'selected' : ''}`}
                    onClick={() => setSelectedDate(cell.date)}
                  >
                    {cell.day}
                    {eventDates.has(cell.date) && <span className="calendar-dot" />}
                  </button>
                ))}
              </div>
            </div>

            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
              }}
            >
              <strong style={{ fontSize: 13 }}>
                Program pro {formatDayMonth(selectedDate)}
              </strong>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => setEventFormOpen((v) => !v)}
              >
                <Plus size={14} /> Nová událost
              </button>
            </div>

            {eventFormOpen && (
              <form
                className="card-item"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!evTitle.trim()) return;
                  onAddEvent({
                    title: evTitle.trim(),
                    date: selectedDate,
                    startTime: evStart,
                    endTime: evEnd,
                    location: evLocation.trim() || undefined,
                    color: evColor,
                  });
                  setEvTitle('');
                  setEvLocation('');
                  setEventFormOpen(false);
                }}
              >
                <input
                  type="text"
                  className="field-input"
                  aria-label="Název události"
                  placeholder="Název události…"
                  value={evTitle}
                  onChange={(e) => setEvTitle(e.target.value)}
                  required
                />
                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    type="time"
                    className="field-input"
                    aria-label="Začátek události"
                    value={evStart}
                    onChange={(e) => setEvStart(e.target.value)}
                  />
                  <input
                    type="time"
                    className="field-input"
                    aria-label="Konec události"
                    value={evEnd}
                    onChange={(e) => setEvEnd(e.target.value)}
                  />
                </div>
                <input
                  type="text"
                  className="field-input"
                  aria-label="Místo události"
                  placeholder="Místo nebo odkaz na hovor (volitelné)"
                  value={evLocation}
                  onChange={(e) => setEvLocation(e.target.value)}
                />
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <div style={{ display: 'flex', gap: 6 }}>
                    {EVENT_COLORS.map((c) => (
                      <button
                        key={c}
                        type="button"
                        onClick={() => setEvColor(c)}
                        style={{
                          width: 18,
                          height: 18,
                          borderRadius: '50%',
                          background: c,
                          border: evColor === c ? '2px solid var(--color-text)' : '2px solid transparent',
                          padding: 0,
                        }}
                      />
                    ))}
                  </div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => setEventFormOpen(false)}
                    >
                      Zrušit
                    </button>
                    <button type="submit" className="btn btn-primary btn-sm">
                      Uložit
                    </button>
                  </div>
                </div>
              </form>
            )}

            {dayEvents.length === 0 ? (
              <div style={{ fontSize: 13, color: 'var(--color-text-secondary)', padding: '6px 2px' }}>
                Pro tento den nemáte naplánovanou žádnou událost.
              </div>
            ) : (
              dayEvents.map((ev) => (
                <div
                  key={ev.id}
                  className="card-item"
                  style={{ borderLeft: `4px solid ${ev.color}` }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                    <strong>{ev.title}</strong>
                    <button
                      type="button"
                      className="icon-btn sm"
                      aria-label="Smazat událost"
                      onClick={() => onDeleteEvent(ev.id)}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 10,
                      fontSize: 12,
                      color: 'var(--color-text-secondary)',
                      flexWrap: 'wrap',
                    }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      <Clock size={12} /> {ev.startTime}–{ev.endTime}
                    </span>
                    {ev.location && (
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <MapPin size={12} /> {ev.location}
                      </span>
                    )}
                  </div>
                  {ev.linkedThreadId && (
                    <button
                      type="button"
                      className="chip"
                      style={{ alignSelf: 'flex-start', height: 26 }}
                      onClick={() => onOpenLinkedThread(ev.linkedThreadId!)}
                    >
                      <Mail size={12} /> Otevřít související e-mail
                    </button>
                  )}
                </div>
              ))
            )}

            {upcomingEvents.length > 0 && (
              <>
                <div
                  style={{
                    fontSize: 12,
                    fontWeight: 600,
                    color: 'var(--color-text-secondary)',
                    marginTop: 6,
                  }}
                >
                  Nadcházející události
                </div>
                {upcomingEvents.slice(0, 5).map((ev) => (
                  <button
                    key={ev.id}
                    type="button"
                    className="card-item"
                    style={{
                      textAlign: 'left',
                      borderLeft: `3px solid ${ev.color}`,
                      padding: '8px 12px',
                    }}
                    onClick={() => setSelectedDate(ev.date)}
                  >
                    <div style={{ fontSize: 13, fontWeight: 500 }}>{ev.title}</div>
                    <div style={{ fontSize: 11, color: 'var(--color-text-secondary)' }}>
                      {formatDayMonth(ev.date)} · {ev.startTime}–{ev.endTime}
                    </div>
                  </button>
                ))}
              </>
            )}
          </>
        )}

        {/* ==================== TASKS ==================== */}
        {mode === 'tasks' && (
          <>
            <form
              className="card-item"
              onSubmit={(e) => {
                e.preventDefault();
                if (!taskTitle.trim()) return;
                onAddTask({
                  title: taskTitle.trim(),
                  dueDate: taskDue || undefined,
                  completed: false,
                  priority: taskPriority,
                });
                setTaskTitle('');
                setTaskPriority('normal');
              }}
            >
              <input
                type="text"
                className="field-input"
                aria-label="Přidat nový úkol"
                placeholder="Přidat nový úkol…"
                value={taskTitle}
                onChange={(e) => setTaskTitle(e.target.value)}
                required
              />
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <input
                  type="date"
                  className="field-input"
                  aria-label="Termín úkolu"
                  style={{ flex: 1, minWidth: 130 }}
                  value={taskDue}
                  onChange={(e) => setTaskDue(e.target.value)}
                />
                <select
                  className="field-select"
                  style={{ width: 'auto' }}
                  value={taskPriority}
                  onChange={(e) => setTaskPriority(e.target.value as 'normal' | 'high')}
                  aria-label="Priorita úkolu"
                >
                  <option value="normal">Běžná priorita</option>
                  <option value="high">Vysoká priorita</option>
                </select>
                <button type="submit" className="btn btn-primary btn-sm">
                  <Plus size={14} /> Přidat
                </button>
              </div>
            </form>

            <div style={{ display: 'flex', gap: 6 }}>
              {(
                [
                  ['active', `Aktivní (${tasks.filter((t) => !t.completed).length})`],
                  ['done', `Hotové (${tasks.filter((t) => t.completed).length})`],
                  ['all', 'Vše'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  className={`chip ${taskFilter === id ? 'active' : ''}`}
                  onClick={() => setTaskFilter(id)}
                >
                  {label}
                </button>
              ))}
            </div>

            {filteredTasks.length === 0 ? (
              <div style={{ fontSize: 13, color: 'var(--color-text-secondary)' }}>
                Žádné úkoly v tomto filtru.
              </div>
            ) : (
              filteredTasks.map((task) => (
                <div key={task.id} className="card-item">
                  <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
                    <button
                      type="button"
                      aria-label={task.completed ? 'Označit jako nedokončené' : 'Dokončit úkol'}
                      onClick={() => onToggleTask(task.id)}
                      style={{
                        width: 20,
                        height: 20,
                        borderRadius: '50%',
                        border: `2px solid ${
                          task.completed ? 'var(--color-success)' : 'var(--color-text-secondary)'
                        }`,
                        background: task.completed ? 'var(--color-success)' : 'transparent',
                        color: '#ffffff',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        flexShrink: 0,
                        marginTop: 1,
                        padding: 0,
                      }}
                    >
                      {task.completed && <Check size={12} />}
                    </button>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div
                        style={{
                          fontWeight: 500,
                          textDecoration: task.completed ? 'line-through' : 'none',
                          color: task.completed ? 'var(--color-text-secondary)' : 'var(--color-text)',
                        }}
                      >
                        {task.title}
                      </div>
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 8,
                          marginTop: 4,
                          flexWrap: 'wrap',
                        }}
                      >
                        {task.dueDate && (
                          <span style={{ fontSize: 11, color: 'var(--color-text-secondary)' }}>
                            Termín: {formatDayMonth(task.dueDate)}
                          </span>
                        )}
                        {task.priority === 'high' && (
                          <span
                            className="label-tag"
                            style={{
                              background: 'var(--color-danger-soft)',
                              color: 'var(--color-danger)',
                            }}
                          >
                            Důležité
                          </span>
                        )}
                      </div>
                      {task.linkedThreadId && (
                        <button
                          type="button"
                          className="chip"
                          style={{ marginTop: 6, height: 24 }}
                          onClick={() => onOpenLinkedThread(task.linkedThreadId!)}
                        >
                          <Mail size={11} /> Otevřít e-mail
                        </button>
                      )}
                    </div>
                    <button
                      type="button"
                      className="icon-btn sm"
                      aria-label="Smazat úkol"
                      onClick={() => onDeleteTask(task.id)}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
              ))
            )}
          </>
        )}

        {/* ==================== CONTACTS ==================== */}
        {mode === 'contacts' && (
          <>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <div className="search-box" style={{ flex: 1, height: 38 }}>
                <Search size={15} color="var(--color-text-secondary)" />
                <input
                  type="text"
                  className="search-input"
                  aria-label="Hledat v kontaktech"
                  style={{ fontSize: 13 }}
                  placeholder="Hledat v kontaktech…"
                  value={contactSearch}
                  onChange={(e) => setContactSearch(e.target.value)}
                />
              </div>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => setContactFormOpen((v) => !v)}
              >
                <Plus size={14} /> Nový
              </button>
            </div>

            {contactFormOpen && (
              <form
                className="card-item"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!cName.trim() || !cEmail.trim()) return;
                  onAddContact({
                    name: cName.trim(),
                    email: cEmail.trim(),
                    role: cRole.trim() || undefined,
                    phone: cPhone.trim() || undefined,
                    color: EVENT_COLORS[Math.floor(Math.random() * EVENT_COLORS.length)],
                  });
                  setCName('');
                  setCEmail('');
                  setCRole('');
                  setCPhone('');
                  setContactFormOpen(false);
                }}
              >
                <input
                  type="text"
                  className="field-input"
                  aria-label="Jméno a příjmení kontaktu"
                  placeholder="Jméno a příjmení *"
                  value={cName}
                  onChange={(e) => setCName(e.target.value)}
                  required
                />
                <input
                  type="email"
                  className="field-input"
                  aria-label="E-mail kontaktu"
                  placeholder="E-mail *"
                  value={cEmail}
                  onChange={(e) => setCEmail(e.target.value)}
                  required
                />
                <input
                  type="text"
                  className="field-input"
                  aria-label="Pozice nebo firma kontaktu"
                  placeholder="Pozice / firma"
                  value={cRole}
                  onChange={(e) => setCRole(e.target.value)}
                />
                <input
                  type="text"
                  className="field-input"
                  aria-label="Telefon kontaktu"
                  placeholder="Telefon"
                  value={cPhone}
                  onChange={(e) => setCPhone(e.target.value)}
                />
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => setContactFormOpen(false)}
                  >
                    Zrušit
                  </button>
                  <button type="submit" className="btn btn-primary btn-sm">
                    Uložit kontakt
                  </button>
                </div>
              </form>
            )}

            {filteredContacts.map((c) => (
              <div key={c.id} className="card-item">
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <div
                    className="msg-avatar"
                    style={{ width: 34, height: 34, fontSize: 12, background: c.color }}
                  >
                    {getInitials(c.name)}
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 600 }}>{c.name}</div>
                    <div
                      style={{
                        fontSize: 12,
                        color: 'var(--color-text-secondary)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}
                    >
                      {c.email}
                    </div>
                    {(c.role || c.company) && (
                      <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>
                        {[c.role, c.company].filter(Boolean).join(' · ')}
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    className={`star-btn ${c.starred ? 'starred' : ''}`}
                    aria-label="Oblíbený kontakt"
                    onClick={() => onToggleContactStar(c.id)}
                  >
                    <Star size={15} fill={c.starred ? 'currentColor' : 'none'} />
                  </button>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 4 }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => onComposeTo(c.email)}
                  >
                    <Mail size={13} /> Napsat e-mail
                  </button>
                  <button
                    type="button"
                    className="icon-btn sm"
                    aria-label="Smazat kontakt"
                    onClick={() => onDeleteContact(c.id)}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>
            ))}
          </>
        )}

        {/* ==================== NOTES ==================== */}
        {mode === 'notes' && (
          <>
            <form
              className="card-item"
              onSubmit={(e) => {
                e.preventDefault();
                if (!noteTitle.trim() && !noteContent.trim()) return;
                onAddNote({
                  title: noteTitle.trim() || 'Bez názvu',
                  content: noteContent.trim(),
                  color: noteColor,
                  pinned: false,
                });
                setNoteTitle('');
                setNoteContent('');
              }}
            >
              <input
                type="text"
                className="field-input"
                aria-label="Nadpis poznámky"
                placeholder="Nadpis poznámky…"
                value={noteTitle}
                onChange={(e) => setNoteTitle(e.target.value)}
              />
              <textarea
                className="field-textarea"
                aria-label="Obsah poznámky"
                rows={3}
                placeholder="Zapište si rychlou myšlenku nebo checklist…"
                value={noteContent}
                onChange={(e) => setNoteContent(e.target.value)}
              />
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <div style={{ display: 'flex', gap: 6 }}>
                  {NOTE_COLORS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      aria-label={`Barva poznámky ${c}`}
                      onClick={() => setNoteColor(c)}
                      style={{
                        width: 18,
                        height: 18,
                        borderRadius: '50%',
                        background: c,
                        border:
                          noteColor === c
                            ? '2px solid var(--color-primary)'
                            : '1px solid var(--color-border)',
                        padding: 0,
                      }}
                    />
                  ))}
                </div>
                <button type="submit" className="btn btn-primary btn-sm">
                  <Plus size={14} /> Uložit poznámku
                </button>
              </div>
            </form>

            <div className={compact ? '' : 'notes-grid'} style={compact ? { display: 'flex', flexDirection: 'column', gap: 10 } : undefined}>
              {sortedNotes.map((n) => (
                <div key={n.id} className="note-card" style={{ background: n.color }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                    <strong style={{ fontSize: 14 }}>{n.title}</strong>
                    <div style={{ display: 'flex', gap: 2 }}>
                      <button
                        type="button"
                        className="icon-btn sm"
                        style={{ color: n.pinned ? '#1a73e8' : '#5f6368' }}
                        title={n.pinned ? 'Odepnout' : 'Připnout'}
                        aria-label={n.pinned ? 'Odepnout' : 'Připnout'}
                        onClick={() => onTogglePinNote(n.id)}
                      >
                        <Pin size={14} />
                      </button>
                      <button
                        type="button"
                        className="icon-btn sm"
                        style={{ color: '#5f6368' }}
                        aria-label="Smazat poznámku"
                        onClick={() => onDeleteNote(n.id)}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                  <div style={{ whiteSpace: 'pre-wrap', fontSize: 13, lineHeight: 1.5 }}>
                    {n.content}
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
};
