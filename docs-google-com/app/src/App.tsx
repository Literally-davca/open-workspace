import React, { useEffect, useRef, useState } from 'react';
import {
  Download,
  Grip,
  Home,
  Menu,
  Plus,
  Search,
  Upload,
  X,
} from 'lucide-react';
import {
  AnyWorkspaceFile,
  AppModule,
  DocItem,
  FileKind,
  FormItem,
  SheetItem,
  SlideDeckItem,
  WorkspaceData,
} from './types';
import {
  DocsIcon,
  FormsIcon,
  KeepIcon,
  SheetsIcon,
  SlidesIcon,
  TasksIcon,
  WorkspaceLogoIcon,
} from './components/AppIcons';
import { HomeHub } from './components/HomeHub';
import { DocsEditor } from './components/DocsEditor';
import { SheetsEditor } from './components/SheetsEditor';
import { SlidesEditor } from './components/SlidesEditor';
import { FormsEditor } from './components/FormsEditor';
import { KeepView } from './components/KeepView';
import { TasksView } from './components/TasksView';
import { CompanionPanel } from './components/CompanionPanel';
import {
  createDocFromTemplate,
  createFormFromTemplate,
  createSheetFromTemplate,
  createSlideDeckFromTemplate,
  downloadFile,
  loadWorkspace,
  saveWorkspace,
  uid,
} from './utils/storage';

export function App() {
  const [workspace, setWorkspace] = useState<WorkspaceData>(() => loadWorkspace());
  const [activeModule, setActiveModule] = useState<AppModule>('home');
  const [returnModule, setReturnModule] = useState<AppModule>('home');
  const [openFileRef, setOpenFileRef] = useState<{ kind: FileKind; id: string } | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [navOpen, setNavOpen] = useState(false);
  const [appLauncherOpen, setAppLauncherOpen] = useState(false);
  const [newMenuOpen, setNewMenuOpen] = useState(false);
  const [companion, setCompanion] = useState<'keep' | 'tasks' | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [docInsertPayload, setDocInsertPayload] = useState<{ id: string; text: string } | null>(null);
  const importInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    saveWorkspace(workspace);
  }, [workspace]);

  const notify = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 2800);
  };

  const navigateModule = (mod: AppModule) => {
    setActiveModule(mod);
    setOpenFileRef(null);
    setNavOpen(false);
    setAppLauncherOpen(false);
  };

  const openFile = (file: AnyWorkspaceFile) => {
    setReturnModule(activeModule);
    setOpenFileRef({ kind: file.kind, id: file.id });
    setActiveModule(
      file.kind === 'doc'
        ? 'docs'
        : file.kind === 'sheet'
          ? 'sheets'
          : file.kind === 'slide'
            ? 'slides'
            : 'forms'
    );
    setNavOpen(false);
  };

  const closeEditor = () => {
    setOpenFileRef(null);
    setActiveModule(returnModule);
  };

  const createFromTemplate = (kind: FileKind, template: string) => {
    setNewMenuOpen(false);
    if (kind === 'doc') {
      const item = createDocFromTemplate(template as 'blank' | 'meeting' | 'proposal');
      setWorkspace((w) => ({ ...w, docs: [item, ...w.docs] }));
      openFile(item);
      notify('Vytvořen nový dokument.');
    } else if (kind === 'sheet') {
      const item = createSheetFromTemplate(template as 'blank' | 'budget' | 'tracker');
      setWorkspace((w) => ({ ...w, sheets: [item, ...w.sheets] }));
      openFile(item);
      notify('Vytvořena nová tabulka.');
    } else if (kind === 'slide') {
      const item = createSlideDeckFromTemplate(template as 'blank' | 'pitch');
      setWorkspace((w) => ({ ...w, slides: [item, ...w.slides] }));
      openFile(item);
      notify('Vytvořena nová prezentace.');
    } else {
      const item = createFormFromTemplate(template as 'blank' | 'rsvp');
      setWorkspace((w) => ({ ...w, forms: [item, ...w.forms] }));
      openFile(item);
      notify('Vytvořen nový formulář.');
    }
  };

  const toggleStar = (file: AnyWorkspaceFile) => {
    setWorkspace((w) => {
      if (file.kind === 'doc') {
        return { ...w, docs: w.docs.map((d) => (d.id === file.id ? { ...d, starred: !d.starred } : d)) };
      }
      if (file.kind === 'sheet') {
        return { ...w, sheets: w.sheets.map((s) => (s.id === file.id ? { ...s, starred: !s.starred } : s)) };
      }
      if (file.kind === 'slide') {
        return { ...w, slides: w.slides.map((s) => (s.id === file.id ? { ...s, starred: !s.starred } : s)) };
      }
      return { ...w, forms: w.forms.map((f) => (f.id === file.id ? { ...f, starred: !f.starred } : f)) };
    });
  };

  const duplicateFile = (file: AnyWorkspaceFile) => {
    const now = new Date().toISOString();
    setWorkspace((w) => {
      if (file.kind === 'doc') {
        const copy: DocItem = { ...file, id: uid('doc'), title: `${file.title} (kopie)`, updatedAt: now };
        return { ...w, docs: [copy, ...w.docs] };
      }
      if (file.kind === 'sheet') {
        const copy: SheetItem = { ...file, id: uid('sheet'), title: `${file.title} (kopie)`, updatedAt: now };
        return { ...w, sheets: [copy, ...w.sheets] };
      }
      if (file.kind === 'slide') {
        const copy: SlideDeckItem = { ...file, id: uid('slide'), title: `${file.title} (kopie)`, updatedAt: now };
        return { ...w, slides: [copy, ...w.slides] };
      }
      const copy: FormItem = { ...file, id: uid('form'), title: `${file.title} (kopie)`, updatedAt: now };
      return { ...w, forms: [copy, ...w.forms] };
    });
    notify('Kopie souboru byla vytvořena.');
  };

  const deleteFile = (file: AnyWorkspaceFile) => {
    setWorkspace((w) => ({
      ...w,
      docs: file.kind === 'doc' ? w.docs.filter((d) => d.id !== file.id) : w.docs,
      sheets: file.kind === 'sheet' ? w.sheets.filter((s) => s.id !== file.id) : w.sheets,
      slides: file.kind === 'slide' ? w.slides.filter((s) => s.id !== file.id) : w.slides,
      forms: file.kind === 'form' ? w.forms.filter((f) => f.id !== file.id) : w.forms,
    }));
    if (openFileRef?.id === file.id) setOpenFileRef(null);
    notify(`Soubor „${file.title}“ byl smazán.`);
  };

  const exportBackup = () => {
    downloadFile(
      `openworkspace-zaloha-${new Date().toISOString().slice(0, 10)}.json`,
      JSON.stringify(workspace, null, 2),
      'application/json;charset=utf-8'
    );
    notify('Záloha celého pracovního prostoru stažena.');
  };

  const importBackup = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result)) as WorkspaceData;
        if (parsed && Array.isArray(parsed.docs) && Array.isArray(parsed.sheets)) {
          setWorkspace(parsed);
          setOpenFileRef(null);
          notify('Záloha byla úspěšně obnovena.');
        } else {
          notify('Neplatný formát souboru zálohy.');
        }
      } catch {
        notify('Soubor se nepodařilo načíst.');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const activeDoc = openFileRef?.kind === 'doc' ? workspace.docs.find((d) => d.id === openFileRef.id) : undefined;
  const activeSheet = openFileRef?.kind === 'sheet' ? workspace.sheets.find((s) => s.id === openFileRef.id) : undefined;
  const activeSlide = openFileRef?.kind === 'slide' ? workspace.slides.find((s) => s.id === openFileRef.id) : undefined;
  const activeForm = openFileRef?.kind === 'form' ? workspace.forms.find((f) => f.id === openFileRef.id) : undefined;

  const isEditorOpen = Boolean(activeDoc || activeSheet || activeSlide || activeForm);
  const openTasksCount = workspace.tasks.filter((t) => !t.completed).length;

  return (
    <div className="ow-shell">
      {/* Unified Top Workspace Header */}
      <header className="ow-topbar">
        <div className="ow-topbar-left">
          <button
            className="ow-icon-btn"
            onClick={() => setNavOpen((v) => !v)}
            title="Hlavní nabídka"
            aria-label="Hlavní nabídka"
          >
            <Menu size={20} />
          </button>
          <button className="ow-brand-btn" onClick={() => navigateModule('home')}>
            <WorkspaceLogoIcon size={26} />
            <span className="ow-brand-text">OpenWorkspace</span>
          </button>
        </div>

        <form
          className="ow-search-wrap"
          role="search"
          onSubmit={(e) => e.preventDefault()}
        >
          <Search size={18} className="ow-search-icon" />
          <input
            className="ow-search-input"
            placeholder="Hledat v dokumentech, tabulkách, poznámkách i úkolech…"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            aria-label="Vyhledávání v pracovním prostoru"
          />
          {searchQuery && (
            <button
              type="button"
              className="ow-search-clear"
              onClick={() => setSearchQuery('')}
              aria-label="Vymazat hledání"
            >
              <X size={15} />
            </button>
          )}
        </form>

        <div className="ow-topbar-right">
          {/* Quick "+ Nový" menu */}
          <div className="ow-menu-anchor">
            <button
              className="ow-btn ow-btn-primary ow-btn-pill ow-btn-sm"
              onClick={() => {
                setNewMenuOpen((v) => !v);
                setAppLauncherOpen(false);
              }}
            >
              <Plus size={16} />
              <span className="ow-hide-mobile">Nový</span>
            </button>
            {newMenuOpen && (
              <div className="ow-dropdown">
                <button className="ow-dropdown-item" onClick={() => createFromTemplate('doc', 'blank')}>
                  <DocsIcon size={20} /> Nový dokument
                </button>
                <button className="ow-dropdown-item" onClick={() => createFromTemplate('sheet', 'blank')}>
                  <SheetsIcon size={20} /> Nová tabulka
                </button>
                <button className="ow-dropdown-item" onClick={() => createFromTemplate('slide', 'blank')}>
                  <SlidesIcon size={20} /> Nová prezentace
                </button>
                <button className="ow-dropdown-item" onClick={() => createFromTemplate('form', 'blank')}>
                  <FormsIcon size={20} /> Nový formulář
                </button>
                <div className="ow-nav-divider" />
                <button
                  className="ow-dropdown-item"
                  onClick={() => {
                    setNewMenuOpen(false);
                    navigateModule('keep');
                  }}
                >
                  <KeepIcon size={20} /> Nová poznámka Keep
                </button>
                <button
                  className="ow-dropdown-item"
                  onClick={() => {
                    setNewMenuOpen(false);
                    navigateModule('tasks');
                  }}
                >
                  <TasksIcon size={20} /> Nový úkol
                </button>
              </div>
            )}
          </div>

          <button
            className="ow-icon-btn ow-hide-mobile"
            onClick={exportBackup}
            title="Exportovat zálohu (JSON)"
            aria-label="Exportovat zálohu"
          >
            <Download size={18} />
          </button>
          <button
            className="ow-icon-btn ow-hide-mobile"
            onClick={() => importInputRef.current?.click()}
            title="Importovat zálohu (JSON)"
            aria-label="Importovat zálohu"
          >
            <Upload size={18} />
          </button>
          <input
            ref={importInputRef}
            type="file"
            accept="application/json"
            onChange={importBackup}
            style={{ display: 'none' }}
          />

          {/* 9-dot App Switcher */}
          <div className="ow-menu-anchor">
            <button
              className={`ow-icon-btn ${appLauncherOpen ? 'active' : ''}`}
              onClick={() => {
                setAppLauncherOpen((v) => !v);
                setNewMenuOpen(false);
              }}
              title="Aplikace OpenWorkspace"
              aria-label="Aplikace OpenWorkspace"
            >
              <Grip size={20} />
            </button>
            {appLauncherOpen && (
              <div className="ow-dropdown ow-app-grid-popover">
                <button className="ow-app-tile" onClick={() => navigateModule('docs')}>
                  <DocsIcon size={32} />
                  <span>Dokumenty</span>
                </button>
                <button className="ow-app-tile" onClick={() => navigateModule('sheets')}>
                  <SheetsIcon size={32} />
                  <span>Tabulky</span>
                </button>
                <button className="ow-app-tile" onClick={() => navigateModule('slides')}>
                  <SlidesIcon size={32} />
                  <span>Prezentace</span>
                </button>
                <button className="ow-app-tile" onClick={() => navigateModule('forms')}>
                  <FormsIcon size={32} />
                  <span>Formuláře</span>
                </button>
                <button className="ow-app-tile" onClick={() => navigateModule('keep')}>
                  <KeepIcon size={32} />
                  <span>Keep</span>
                </button>
                <button className="ow-app-tile" onClick={() => navigateModule('tasks')}>
                  <TasksIcon size={32} />
                  <span>Úkoly</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      <div className="ow-body">
        {navOpen && <div className="ow-drawer-backdrop" onClick={() => setNavOpen(false)} />}

        {/* Left Navigation Sidebar (hidden automatically on desktop when editing a file unless toggled) */}
        {(!isEditorOpen || navOpen) && (
          <nav className={`ow-left-nav ${navOpen ? 'open' : ''}`} aria-label="Navigace modulů">
            <button
              className={`ow-nav-item ${activeModule === 'home' && !isEditorOpen ? 'active' : ''}`}
              onClick={() => navigateModule('home')}
            >
              <Home size={18} />
              <span>Přehled</span>
              <span className="ow-nav-badge">
                {workspace.docs.length +
                  workspace.sheets.length +
                  workspace.slides.length +
                  workspace.forms.length}
              </span>
            </button>

            <div className="ow-nav-divider" />
            <div className="ow-nav-section-label">Kancelář</div>

            <button
              className={`ow-nav-item ${activeModule === 'docs' ? 'active' : ''}`}
              onClick={() => navigateModule('docs')}
            >
              <DocsIcon size={20} />
              <span>Dokumenty</span>
              <span className="ow-nav-badge">{workspace.docs.length}</span>
            </button>
            <button
              className={`ow-nav-item ${activeModule === 'sheets' ? 'active' : ''}`}
              onClick={() => navigateModule('sheets')}
            >
              <SheetsIcon size={20} />
              <span>Tabulky</span>
              <span className="ow-nav-badge">{workspace.sheets.length}</span>
            </button>
            <button
              className={`ow-nav-item ${activeModule === 'slides' ? 'active' : ''}`}
              onClick={() => navigateModule('slides')}
            >
              <SlidesIcon size={20} />
              <span>Prezentace</span>
              <span className="ow-nav-badge">{workspace.slides.length}</span>
            </button>
            <button
              className={`ow-nav-item ${activeModule === 'forms' ? 'active' : ''}`}
              onClick={() => navigateModule('forms')}
            >
              <FormsIcon size={20} />
              <span>Formuláře</span>
              <span className="ow-nav-badge">{workspace.forms.length}</span>
            </button>

            <div className="ow-nav-divider" />
            <div className="ow-nav-section-label">Organizace</div>

            <button
              className={`ow-nav-item ${activeModule === 'keep' ? 'active' : ''}`}
              onClick={() => navigateModule('keep')}
            >
              <KeepIcon size={20} />
              <span>Keep Poznámky</span>
              <span className="ow-nav-badge">{workspace.notes.filter((n) => !n.archived).length}</span>
            </button>
            <button
              className={`ow-nav-item ${activeModule === 'tasks' ? 'active' : ''}`}
              onClick={() => navigateModule('tasks')}
            >
              <TasksIcon size={20} />
              <span>Úkoly</span>
              <span className="ow-nav-badge">{openTasksCount}</span>
            </button>
          </nav>
        )}

        {/* Main Workspace Stage */}
        <main className="ow-main">
          {activeDoc ? (
            <DocsEditor
              doc={activeDoc}
              onChange={(updated) =>
                setWorkspace((w) => ({
                  ...w,
                  docs: w.docs.map((d) => (d.id === updated.id ? updated : d)),
                }))
              }
              onBack={closeEditor}
              onNotify={notify}
              insertPayload={docInsertPayload}
              onConsumeInsert={() => setDocInsertPayload(null)}
            />
          ) : activeSheet ? (
            <SheetsEditor
              sheet={activeSheet}
              onChange={(updated) =>
                setWorkspace((w) => ({
                  ...w,
                  sheets: w.sheets.map((s) => (s.id === updated.id ? updated : s)),
                }))
              }
              onBack={closeEditor}
              onNotify={notify}
            />
          ) : activeSlide ? (
            <SlidesEditor
              deck={activeSlide}
              onChange={(updated) =>
                setWorkspace((w) => ({
                  ...w,
                  slides: w.slides.map((s) => (s.id === updated.id ? updated : s)),
                }))
              }
              onBack={closeEditor}
              onNotify={notify}
            />
          ) : activeForm ? (
            <FormsEditor
              form={activeForm}
              onChange={(updated) =>
                setWorkspace((w) => ({
                  ...w,
                  forms: w.forms.map((f) => (f.id === updated.id ? updated : f)),
                }))
              }
              onBack={closeEditor}
              onExportToSheet={(newSheet) => {
                setWorkspace((w) => ({ ...w, sheets: [newSheet, ...w.sheets] }));
                openFile(newSheet);
                notify('Odpovědi formuláře byly otevřeny v nové Tabulce.');
              }}
              onNotify={notify}
            />
          ) : activeModule === 'keep' ? (
            <KeepView
              notes={workspace.notes}
              searchQuery={searchQuery}
              onChange={(notes) => setWorkspace((w) => ({ ...w, notes }))}
              onNotify={notify}
            />
          ) : activeModule === 'tasks' ? (
            <TasksView
              lists={workspace.taskLists}
              tasks={workspace.tasks}
              searchQuery={searchQuery}
              onChangeLists={(taskLists) => setWorkspace((w) => ({ ...w, taskLists }))}
              onChangeTasks={(tasks) => setWorkspace((w) => ({ ...w, tasks }))}
              onNotify={notify}
            />
          ) : (
            <HomeHub
              workspace={workspace}
              filterModule={activeModule}
              searchQuery={searchQuery}
              onOpenFile={openFile}
              onCreateTemplate={createFromTemplate}
              onToggleStar={toggleStar}
              onDuplicateFile={duplicateFile}
              onDeleteFile={deleteFile}
              onNavigateModule={navigateModule}
            />
          )}

          {!isEditorOpen && (
            <footer className="ow-footer">
              <form className="ow-footer-form" onSubmit={(e) => e.preventDefault()}>
                <select
                  className="ow-footer-select"
                  defaultValue="cs"
                  aria-label="Jazyk rozhraní"
                  onChange={() => notify('OpenWorkspace je připraven v češtině.')}
                >
                  <option value="cs">Čeština</option>
                  <option value="sk">Slovenčina</option>
                  <option value="en">English</option>
                </select>
              </form>
              <ul className="ow-footer-links">
                <li>
                  <button
                    type="button"
                    className="ow-footer-link-btn"
                    onClick={() => notify('Všechny změny se ukládají lokálně v prohlížeči. Zálohu vytvoříte v horní liště.')}
                  >
                    Nápověda
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    className="ow-footer-link-btn"
                    onClick={() => notify('Ochrana soukromí: Vaše dokumenty, tabulky i poznámky neopouštějí toto zařízení.')}
                  >
                    Ochrana soukromí
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    className="ow-footer-link-btn"
                    onClick={exportBackup}
                  >
                    Podmínky
                  </button>
                </li>
              </ul>
            </footer>
          )}
        </main>

        {/* Right Companion Drawer (Keep or Tasks side-by-side with any editor) */}
        {companion && (
          <CompanionPanel
            mode={companion}
            notes={workspace.notes}
            tasks={workspace.tasks}
            defaultListId={workspace.taskLists[0]?.id || 'list-my'}
            canInsertToDoc={Boolean(activeDoc)}
            onInsertToDoc={(text) => setDocInsertPayload({ id: uid('ins'), text })}
            onChangeNotes={(notes) => setWorkspace((w) => ({ ...w, notes }))}
            onChangeTasks={(tasks) => setWorkspace((w) => ({ ...w, tasks }))}
            onOpenFullApp={(mod) => {
              setCompanion(null);
              navigateModule(mod);
            }}
            onClose={() => setCompanion(null)}
          />
        )}

        {/* Right Quick Companion Rail */}
        <aside className="ow-companion-rail" aria-label="Rychlé nástroje">
          <button
            className={`ow-rail-btn ${companion === 'keep' ? 'active' : ''}`}
            onClick={() => setCompanion((c) => (c === 'keep' ? null : 'keep'))}
            title="Rychlé poznámky Keep"
            aria-label="Rychlé poznámky Keep"
          >
            <KeepIcon size={24} />
          </button>
          <button
            className={`ow-rail-btn ${companion === 'tasks' ? 'active' : ''}`}
            onClick={() => setCompanion((c) => (c === 'tasks' ? null : 'tasks'))}
            title="Rychlé Úkoly"
            aria-label="Rychlé Úkoly"
          >
            <TasksIcon size={24} />
            {openTasksCount > 0 && <span className="ow-rail-dot">{openTasksCount}</span>}
          </button>
        </aside>
      </div>

      {toast && (
        <div className="ow-toast" role="status" aria-live="polite">
          {toast}
        </div>
      )}
    </div>
  );
}

export default App;
