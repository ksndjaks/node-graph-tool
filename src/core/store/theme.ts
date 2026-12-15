import { create } from 'zustand';

export type ThemeMode = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'node-graph-tool:theme:v1';

interface ThemeState {
  theme: ThemeMode;
  setTheme: (theme: ThemeMode) => void;
  toggleTheme: () => void;
}

function readStoredTheme(): ThemeMode {
  try {
    const raw = globalThis.localStorage?.getItem(THEME_STORAGE_KEY);
    return raw === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

function writeStoredTheme(theme: ThemeMode): void {
  try {
    globalThis.localStorage?.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Ignore storage errors in restricted/headless contexts.
  }
}

function applyThemeToDocument(theme: ThemeMode): void {
  if (typeof document === 'undefined') return;
  document.documentElement.classList.toggle('dark', theme === 'dark');
  document.documentElement.dataset.theme = theme;
}

export const useThemeStore = create<ThemeState>()((set, get) => ({
  theme: readStoredTheme(),

  setTheme: (theme) => {
    applyThemeToDocument(theme);
    writeStoredTheme(theme);
    set({ theme });
  },

  toggleTheme: () => {
    const next: ThemeMode = get().theme === 'dark' ? 'light' : 'dark';
    get().setTheme(next);
  },
}));

/** Synchronizes `html.dark` and Zustand state with the persisted theme on startup. */
export function initTheme(): ThemeMode {
  const theme = readStoredTheme();
  applyThemeToDocument(theme);
  useThemeStore.setState({ theme });
  return theme;
}
