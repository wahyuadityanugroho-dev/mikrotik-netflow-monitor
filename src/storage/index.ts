import { config } from '../shared/config';
import type { Storage } from './types';

export type { Storage } from './types';

export async function createStorage(): Promise<Storage> {
  const retention = { raw: config.db.rawRetentionDays, rollup: config.db.rollupRetentionDays };
  if (config.db.driver === 'sqlite') {
    const { SqliteStorage } = await import('./sqlite.js');
    return new SqliteStorage(config.db.sqlitePath, retention);
  }
  const { ClickHouseStorage } = await import('./clickhouse.js');
  return new ClickHouseStorage(config.db.clickhouse, retention);
}
