import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { formatIp, parseIp } from '../shared/ip';
import type { ExporterRow, FlowRow } from '../shared/types';
import { readMigrations } from './migrations';
import type { Dialect, Param, Row, Storage } from './types';

const dialect: Dialect = {
  placeholder: (i) => `$p${i}`,
  epoch: (col) => col,
  tsParam: (p) => p,
  bucket: (col, step, origin) => `((${col} - ${origin}) / ${step}) * ${step} + ${origin}`,
  countDistinct: (col) => `count(DISTINCT ${col})`,
};

const blob = (ip: string): Buffer => {
  const b = parseIp(ip);
  if (!b) throw new Error(`IP tidak valid: ${ip}`);
  return b;
};

const FLOW_COLUMNS = [
  'ts', 'exporter', 'src_ip', 'dst_ip', 'src_port', 'dst_port', 'protocol', 'tcp_flags', 'tos', 'input_if',
  'output_if', 'bytes', 'packets', 'duration_ms', 'direction', 'app_port', 'src_asn', 'dst_asn', 'platform', 'as_org',
] as const;
const TRAFFIC_KEY = ['ts', 'exporter', 'direction', 'protocol', 'input_if', 'output_if', 'platform', 'as_org'] as const;
const CONV_KEY = ['ts', 'exporter', 'src_ip', 'dst_ip', 'protocol', 'app_port', 'direction', 'input_if', 'output_if', 'platform', 'as_org'] as const;

const upsertSql = (table: string, key: readonly string[]): string =>
  `INSERT INTO ${table} (${key.join(', ')}, bytes, packets, flows)
   VALUES (${key.map(() => '?').join(', ')}, ?, ?, ?)
   ON CONFLICT DO UPDATE SET bytes = bytes + excluded.bytes, packets = packets + excluded.packets, flows = flows + excluded.flows`;

type Value = string | number | Buffer;
interface Sums { key: Value[]; bytes: number; packets: number; flows: number }

/** Fallback ringan untuk lab. Rollup dihitung per batch lalu di-upsert. */
export class SqliteStorage implements Storage {
  readonly driver = 'sqlite';
  readonly dialect = dialect;
  private db: DatabaseSync;
  private stmts?: { flow: StatementSync; traffic: StatementSync; conv: StatementSync };

  constructor(file: string, private retention: { raw: number; rollup: number }) {
    if (file !== ':memory:') mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA busy_timeout = 10000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA temp_store = MEMORY; PRAGMA cache_size = -65536;');
  }

  async migrate(): Promise<void> {
    for (const sql of readMigrations('sqlite')) this.db.exec(sql);
  }

  async insertFlows(rows: FlowRow[]): Promise<void> {
    this.stmts ??= {
      flow: this.db.prepare(`INSERT INTO flows (${FLOW_COLUMNS.join(', ')}) VALUES (${FLOW_COLUMNS.map(() => '?').join(', ')})`),
      traffic: this.db.prepare(upsertSql('traffic_1m', TRAFFIC_KEY)),
      conv: this.db.prepare(upsertSql('conversations_5m', CONV_KEY)),
    };
    const { flow, traffic, conv } = this.stmts;
    const ips = new Map<string, Buffer>();
    const ip = (s: string): Buffer => {
      let b = ips.get(s);
      if (!b) ips.set(s, (b = blob(s)));
      return b;
    };
    const value = (r: FlowRow, c: keyof FlowRow): Value =>
      c === 'exporter' || c === 'src_ip' || c === 'dst_ip' ? ip(r[c]) : r[c];

    const rollup = (key: readonly (keyof FlowRow)[], step: number): Iterable<Sums> => {
      const groups = new Map<string, Sums>();
      for (const r of rows) {
        const ts = Math.floor(r.ts / step) * step;
        const id = key.map((c) => (c === 'ts' ? ts : r[c])).join('|');
        const g = groups.get(id);
        if (g) { g.bytes += r.bytes; g.packets += r.packets; g.flows++; }
        else groups.set(id, { key: key.map((c) => (c === 'ts' ? ts : value(r, c))), bytes: r.bytes, packets: r.packets, flows: 1 });
      }
      return groups.values();
    };

    this.transaction(() => {
      for (const r of rows) flow.run(...FLOW_COLUMNS.map((c) => value(r, c)));
      for (const g of rollup(TRAFFIC_KEY, 60)) traffic.run(...g.key, g.bytes, g.packets, g.flows);
      for (const g of rollup(CONV_KEY, 300)) conv.run(...g.key, g.bytes, g.packets, g.flows);
    });
  }

  async loadExporters(): Promise<ExporterRow[]> {
    return (await this.query('SELECT * FROM exporters ORDER BY exporter', [])) as unknown as ExporterRow[];
  }

  async saveExporters(rows: ExporterRow[]): Promise<void> {
    const st = this.db.prepare('INSERT OR REPLACE INTO exporters (exporter, version, first_seen, last_seen, packets, flows, bytes, missing_template, parse_errors) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
    this.transaction(() => {
      for (const r of rows) st.run(blob(r.exporter), r.version, r.first_seen, r.last_seen, r.packets, r.flows, r.bytes, r.missing_template, r.parse_errors);
    });
  }

  async purge(): Promise<void> {
    const now = Math.floor(Date.now() / 1000);
    this.db.prepare('DELETE FROM flows WHERE ts < ?').run(now - this.retention.raw * 86_400);
    for (const t of ['traffic_1m', 'conversations_5m']) {
      this.db.prepare(`DELETE FROM ${t} WHERE ts < ?`).run(now - this.retention.rollup * 86_400);
    }
  }

  async query(sql: string, params: Param[]): Promise<Row[]> {
    const named = Object.fromEntries(params.map((p, i) => [`$p${i}`, p.type === 'Ip' ? blob(String(p.value)) : p.value]));
    const rows = this.db.prepare(sql).all(named) as Row[];
    for (const r of rows) {
      for (const k in r) {
        const v = r[k];
        if (v instanceof Uint8Array) r[k] = formatIp(v);
      }
    }
    return rows;
  }

  async close(): Promise<void> { this.db.close(); }

  private transaction(fn: () => void): void {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      fn();
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
}
