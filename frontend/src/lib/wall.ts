import { useEffect, useState } from 'react';

export async function enterFullscreen(): Promise<void> {
  try { await document.documentElement.requestFullscreen?.(); } catch { /* ditolak browser; halaman tetap berfungsi */ }
}

export function useFullscreen(): boolean {
  const [on, setOn] = useState(!!document.fullscreenElement);
  useEffect(() => {
    const f = () => setOn(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', f);
    return () => document.removeEventListener('fullscreenchange', f);
  }, []);
  return on;
}

/** Mencegah layar tidur. Kunci lepas saat tab tersembunyi, jadi diminta ulang saat terlihat. */
export function useWakeLock(): boolean {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    let lock: WakeLockSentinel | null = null;
    let gone = false;
    const request = async () => {
      if (!('wakeLock' in navigator) || document.hidden || (lock && !lock.released)) return;
      try {
        const l = await navigator.wakeLock.request('screen');
        if (gone) { void l.release(); return; }
        lock = l;
        setHeld(true);
        l.addEventListener('release', () => setHeld(false));
      } catch { /* mis. mode hemat baterai; dicoba lagi oleh interval */ }
    };
    void request();
    const id = setInterval(() => void request(), 60_000);
    document.addEventListener('visibilitychange', request);
    return () => {
      gone = true;
      clearInterval(id);
      document.removeEventListener('visibilitychange', request);
      void lock?.release();
    };
  }, []);
  return held;
}

/** false setelah `ms` tanpa gerakan mouse, sentuhan, atau tombol. */
export function useActivity(ms: number): boolean {
  const [active, setActive] = useState(true);
  useEffect(() => {
    let id: ReturnType<typeof setTimeout>;
    const wake = () => { setActive(true); clearTimeout(id); id = setTimeout(() => setActive(false), ms); };
    wake();
    const events = ['pointermove', 'pointerdown', 'keydown'] as const;
    events.forEach((e) => window.addEventListener(e, wake));
    return () => { clearTimeout(id); events.forEach((e) => window.removeEventListener(e, wake)); };
  }, [ms]);
  return active;
}

export function useNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);
  return now;
}

export function useViewportWidth(): number {
  const [w, setW] = useState(window.innerWidth);
  useEffect(() => {
    const f = () => setW(window.innerWidth);
    window.addEventListener('resize', f);
    return () => window.removeEventListener('resize', f);
  }, []);
  return w;
}

const DAY_MS = 86_400_000;

/**
 * Muat ulang sekali sehari agar versi baru terpakai dan memori kembali bersih.
 * Dilewati saat fullscreen dari tombol, karena reload akan mengeluarkannya, dan
 * saat server tidak menjawab, supaya layar tidak berganti halaman galat.
 */
export function useDailyReload(): void {
  useEffect(() => {
    const started = Date.now();
    const id = setInterval(async () => {
      if (Date.now() - started < DAY_MS || document.fullscreenElement) return;
      const ok = await fetch('/api/health', { cache: 'no-store' }).then((r) => r.ok, () => false);
      if (ok) location.reload();
    }, 300_000);
    return () => clearInterval(id);
  }, []);
}
