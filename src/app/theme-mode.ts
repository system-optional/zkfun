import { useEffect, useSyncExternalStore } from 'react';

import { usePref } from './prefs';
import { THEMES, type ThemeColors, type ThemeMode } from './theme';

const QUERY = '(prefers-color-scheme: light)';

function subscribeSystem(listener: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {};
  const media = window.matchMedia(QUERY);
  media.addEventListener?.('change', listener);
  return () => media.removeEventListener?.('change', listener);
}

function systemMode(): ThemeMode {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(QUERY).matches ? 'light' : 'dark';
}

export function useThemeMode(): ThemeMode {
  const [choice] = usePref('theme');
  const system = useSyncExternalStore(subscribeSystem, systemMode, () => 'dark' as ThemeMode);
  return choice === 'system' ? system : choice;
}

export function useThemeColors(): ThemeColors {
  return THEMES[useThemeMode()];
}

export function useApplyTheme(): ThemeMode {
  const mode = useThemeMode();
  useEffect(() => {
    document.documentElement.dataset.theme = mode;
  }, [mode]);
  return mode;
}
