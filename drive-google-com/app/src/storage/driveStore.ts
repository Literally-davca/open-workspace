import { DriveItem, Workspace } from '../types/drive';
import { createSeedItems, createSeedWorkspaces } from '../data/seedData';

const STORAGE_KEY = 'opendrive_workspace_state_v1';
const THEME_KEY = 'opendrive_theme_v1';

export interface PersistedState {
  version: 1;
  workspaces: Workspace[];
  items: DriveItem[];
  activeWorkspaceId: string;
}

export function loadPersistedState(): PersistedState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<PersistedState>;
      if (Array.isArray(parsed.workspaces) && Array.isArray(parsed.items) && parsed.workspaces.length > 0) {
        return {
          version: 1,
          workspaces: parsed.workspaces,
          items: parsed.items,
          activeWorkspaceId:
            parsed.activeWorkspaceId && parsed.workspaces.some((w) => w.id === parsed.activeWorkspaceId)
              ? parsed.activeWorkspaceId
              : parsed.workspaces[0].id,
        };
      }
    }
  } catch {
    // Corrupted storage falls back cleanly to seed data
  }
  const workspaces = createSeedWorkspaces();
  return {
    version: 1,
    workspaces,
    items: createSeedItems(),
    activeWorkspaceId: workspaces[0].id,
  };
}

export function savePersistedState(state: PersistedState): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore quota errors gracefully
  }
}

export function loadTheme(): 'light' | 'dark' {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === 'dark' || saved === 'light') return saved;
  } catch {
    // ignore
  }
  return 'light';
}

export function saveTheme(theme: 'light' | 'dark'): void {
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {
    // ignore
  }
}

export function exportWorkspaceBundle(state: PersistedState): string {
  return JSON.stringify(
    {
      format: 'opendrive-backup',
      exportedAt: new Date().toISOString(),
      ...state,
    },
    null,
    2
  );
}

export function parseWorkspaceBackup(jsonText: string): PersistedState | null {
  try {
    const parsed = JSON.parse(jsonText) as Partial<PersistedState>;
    if (!Array.isArray(parsed.workspaces) || !Array.isArray(parsed.items)) {
      return null;
    }
    if (parsed.workspaces.length === 0) return null;
    return {
      version: 1,
      workspaces: parsed.workspaces,
      items: parsed.items,
      activeWorkspaceId: parsed.activeWorkspaceId ?? parsed.workspaces[0].id,
    };
  } catch {
    return null;
  }
}
