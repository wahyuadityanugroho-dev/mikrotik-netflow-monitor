import { config } from './config';

const LEVELS = { debug: 0, info: 1, warn: 2, error: 3 } as const;
type Level = keyof typeof LEVELS;
const min = LEVELS[config.logLevel as Level] ?? LEVELS.info;

/** Log satu baris per kejadian ke stdout/stderr; PM2 yang mengurus berkasnya. */
export function createLogger(scope: string) {
  const write = (level: Level, msg: string, extra?: Record<string, unknown>) => {
    if (LEVELS[level] < min) return;
    const line = `${new Date().toISOString()} ${level.toUpperCase()} [${scope}] ${msg}` +
      (extra ? ` ${JSON.stringify(extra)}` : '');
    (level === 'error' || level === 'warn' ? console.error : console.log)(line);
  };
  return {
    debug: (m: string, e?: Record<string, unknown>) => write('debug', m, e),
    info: (m: string, e?: Record<string, unknown>) => write('info', m, e),
    warn: (m: string, e?: Record<string, unknown>) => write('warn', m, e),
    error: (m: string, e?: Record<string, unknown>) => write('error', m, e),
  };
}

export const errText = (e: unknown): string => (e instanceof Error ? e.message || e.name : String(e));
