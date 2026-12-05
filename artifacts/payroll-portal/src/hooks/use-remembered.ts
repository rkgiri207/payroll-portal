import { useCallback, useState } from 'react';

/** A value remembered in this browser (a tab, a filter). Never throws: a private window just forgets it. */
export function useRemembered(key: string, fallback: string, allowed?: string[]): [string, (value: string) => void] {
  const read = (): string => {
    try {
      const v = typeof window !== 'undefined' ? window.localStorage.getItem(`remember.${key}`) : null;
      return v !== null && (!allowed || allowed.includes(v)) ? v : fallback;
    } catch { return fallback; }
  };
  const [value, setValue] = useState(read);
  const save = useCallback((next: string) => {
    setValue(next);
    try { window.localStorage.setItem(`remember.${key}`, next); } catch { /* not remembered: harmless */ }
  }, [key]);
  return [value, save];
}
