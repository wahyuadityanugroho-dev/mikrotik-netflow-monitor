import { badRequest } from './errors';

const PRESETS = {
  '15m': { seconds: 900, step: 30 },
  '1h': { seconds: 3600, step: 60 },
  '6h': { seconds: 21_600, step: 300 },
  '24h': { seconds: 86_400, step: 300 },
  '7d': { seconds: 604_800, step: 3600 },
} as const;

export type RangeKey = keyof typeof PRESETS;
export interface Range { key: RangeKey; from: number; to: number; step: number; seconds: number }

/**
 * Rentang [from, to). Ujungnya dibulatkan ke butiran rollup (paling lebar 5
 * menit) agar bucket yang masih berjalan tidak membuat grafik terlihat anjlok.
 */
export function parseRange(input: unknown, nowSec = Math.floor(Date.now() / 1000)): Range {
  const key = (input === undefined || input === '' ? '1h' : String(input)) as RangeKey;
  if (!Object.hasOwn(PRESETS, key)) throw badRequest(`Rentang "${key}" tidak dikenal. Pilihan: ${Object.keys(PRESETS).join(', ')}`);
  const { seconds, step } = PRESETS[key];
  const align = Math.min(step, 300);
  const to = Math.floor(nowSec / align) * align;
  return { key, from: to - seconds, to, step, seconds };
}
