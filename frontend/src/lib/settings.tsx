import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

export const REFRESH = { '5s': 5000, '15s': 15_000, '1m': 60_000, paused: 0 } as const;
export type RefreshKey = keyof typeof REFRESH;
export type Theme = 'dark' | 'light';

interface Settings {
  theme: Theme; setTheme: (t: Theme) => void;
  refresh: RefreshKey; setRefresh: (r: RefreshKey) => void; refreshMs: number;
}
const Ctx = createContext<Settings | null>(null);

const read = <T extends string>(key: string, allowed: readonly T[], fallback: T): T => {
  try {
    const v = localStorage.getItem(key) as T | null;
    return v && allowed.includes(v) ? v : fallback;
  } catch { return fallback; }
};
const save = (key: string, v: string) => { try { localStorage.setItem(key, v); } catch { /* mode privat */ } };

export function SettingsProvider({ children }: { children: ReactNode }) {
  const [theme, setTheme] = useState<Theme>(() => read('theme', ['dark', 'light'], 'dark'));
  const [refresh, setRefresh] = useState<RefreshKey>(() => read('refresh', ['5s', '15s', '1m', 'paused'], '15s'));
  // Dipasang saat render agar grafik membaca warna tema yang benar pada render yang sama.
  document.documentElement.dataset['theme'] = theme;
  useEffect(() => save('theme', theme), [theme]);
  useEffect(() => save('refresh', refresh), [refresh]);
  const value = useMemo(() => ({ theme, setTheme, refresh, setRefresh, refreshMs: REFRESH[refresh] }), [theme, refresh]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSettings(): Settings {
  const v = useContext(Ctx);
  if (!v) throw new Error('SettingsProvider belum dipasang');
  return v;
}

/** Warna tema aktif untuk ECharts, yang tidak membaca variabel CSS. */
export function useColors() {
  const { theme } = useSettings();
  return useMemo(() => {
    const css = getComputedStyle(document.documentElement);
    const v = (n: string) => css.getPropertyValue(n).trim();
    return {
      series: [1, 2, 3, 4, 5, 6, 7].map((i) => v(`--s${i}`)),
      other: v('--other'), panel: v('--panel'), raised: v('--raised'), line: v('--line'), ink: v('--ink'), muted: v('--muted'),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [theme]);
}
export type Colors = ReturnType<typeof useColors>;
