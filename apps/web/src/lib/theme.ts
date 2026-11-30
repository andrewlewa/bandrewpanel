import { useCallback, useEffect, useState } from 'react';

export type Theme = 'light' | 'dark' | 'system';

function resolve(theme: Theme): 'light' | 'dark' {
  if (theme === 'system') return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  return theme;
}

export function useTheme() {
  const [theme, setThemeState] = useState<Theme>(() => (localStorage.getItem('bpa_theme') as Theme) || 'dark');

  const apply = useCallback((next: Theme) => {
    const effective = resolve(next);
    document.documentElement.classList.toggle('dark', effective === 'dark');
    document.documentElement.classList.toggle('light', effective === 'light');
    document.documentElement.style.colorScheme = effective;
  }, []);

  useEffect(() => {
    apply(theme);
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const listener = () => theme === 'system' && apply('system');
    media.addEventListener('change', listener);
    return () => media.removeEventListener('change', listener);
  }, [theme, apply]);

  const setTheme = useCallback((next: Theme) => {
    localStorage.setItem('bpa_theme', next);
    setThemeState(next);
    apply(next);
  }, [apply]);

  const toggle = useCallback(() => {
    setTheme(resolve(theme) === 'dark' ? 'light' : 'dark');
  }, [theme, setTheme]);

  return { theme, setTheme, toggle, resolved: resolve(theme) };
}
