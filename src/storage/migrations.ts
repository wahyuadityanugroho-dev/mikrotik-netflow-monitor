import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT } from '../shared/config';

/** Berkas db/<driver>/*.sql urut nama. Semua pernyataan idempoten (IF NOT EXISTS). */
export function readMigrations(driver: 'clickhouse' | 'sqlite', vars: Record<string, number> = {}): string[] {
  const dir = path.join(ROOT, 'db', driver);
  return readdirSync(dir).filter((f) => f.endsWith('.sql')).sort().map((f) => {
    const sql = readFileSync(path.join(dir, f), 'utf8');
    return sql.replace(/\$\{(\w+)\}/g, (_, name: string) => {
      if (!(name in vars)) throw new Error(`${f}: variabel ${name} tidak dikenal`);
      return String(vars[name]);
    });
  });
}

/** Memecah skrip per pernyataan; klien ClickHouse hanya menerima satu per panggilan. */
export const splitStatements = (sql: string): string[] =>
  sql.replace(/^\s*--.*$/gm, '').split(/;\s*(?:\r?\n|$)/).map((s) => s.trim()).filter(Boolean);
