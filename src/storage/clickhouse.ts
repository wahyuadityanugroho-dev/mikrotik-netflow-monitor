import { createClient, type ClickHouseClient } from '@clickhouse/client';
import type { ExporterRow, FlowRow } from '../shared/types';
import { readMigrations, splitStatements } from './migrations';
import type { Dialect, Param, Row, Storage } from './types';

const isV4 = (ip: string): boolean => !ip.includes(':');
const mapped = (ip: string): string => (isV4(ip) ? `::ffff:${ip}` : ip);
const unmapped = (v: string): string => (v.startsWith('::ffff:') && v.includes('.') ? v.slice(7) : v);
const IP_COLUMNS = ['exporter', 'src_ip', 'dst_ip'];

const dialect: Dialect = {
  placeholder: (i, type) => (type === 'Ip' ? `toIPv6({p${i}:String})` : `{p${i}:${type}}`),
  epoch: (col) => `toUnixTimestamp(${col})`,
  tsParam: (p) => `toDateTime(${p}, 'UTC')`,
  bucket: (col, step, origin) => `intDiv(toUnixTimestamp(${col}) - ${origin}, ${step}) * ${step} + ${origin}`,
  countDistinct: (col) => `uniq(${col})`,
};

export class ClickHouseStorage implements Storage {
  readonly driver = 'clickhouse';
  readonly dialect = dialect;
  private client: ClickHouseClient;

  constructor(
    private opts: { url: string; database: string; username: string; password: string },
    private retention: { raw: number; rollup: number },
  ) {
    this.client = createClient({
      ...opts,
      request_timeout: 30_000,
      clickhouse_settings: { output_format_json_quote_64bit_integers: 0, max_execution_time: 25 },
    });
  }

  async migrate(): Promise<void> {
    if (!/^\w+$/.test(this.opts.database)) throw new Error('CLICKHOUSE_DATABASE hanya boleh huruf, angka, dan garis bawah');
    // Dibuat lewat database `default` karena database tujuan mungkin belum ada.
    const admin = createClient({ ...this.opts, database: 'default' });
    try {
      await admin.command({ query: `CREATE DATABASE IF NOT EXISTS ${this.opts.database}` });
    } finally {
      await admin.close();
    }
    const vars = { RAW_RETENTION_DAYS: this.retention.raw, ROLLUP_RETENTION_DAYS: this.retention.rollup };
    for (const sql of readMigrations('clickhouse', vars)) {
      for (const query of splitStatements(sql)) await this.client.command({ query });
    }
    await this.applyRetention();
  }

  /** ALTER hanya saat nilainya berubah: MODIFY TTL menulis ulang seluruh part. */
  private async applyRetention(): Promise<void> {
    const days: Record<string, number> = { flows: this.retention.raw, traffic_1m: this.retention.rollup, conversations_5m: this.retention.rollup };
    const tables = await this.query('SELECT name, engine_full FROM system.tables WHERE database = {p0:String}', [{ type: 'String', value: this.opts.database }]);
    for (const t of tables) {
      const want = days[String(t['name'])];
      if (want === undefined || String(t['engine_full']).includes(`toIntervalDay(${want})`)) continue;
      await this.client.command({ query: `ALTER TABLE ${String(t['name'])} MODIFY TTL ts + INTERVAL ${want} DAY` });
    }
  }

  async insertFlows(rows: FlowRow[]): Promise<void> {
    await this.client.insert({
      table: 'flows',
      format: 'JSONEachRow',
      values: rows.map((r) => ({ ...r, exporter: mapped(r.exporter), src_ip: mapped(r.src_ip), dst_ip: mapped(r.dst_ip) })),
    });
  }

  async loadExporters(): Promise<ExporterRow[]> {
    return (await this.query(
      `SELECT exporter, version, toUnixTimestamp(e.first_seen) AS first_seen, toUnixTimestamp(e.last_seen) AS last_seen,
              packets, flows, bytes, missing_template, parse_errors
       FROM exporters AS e FINAL ORDER BY exporter`, [],
    )) as unknown as ExporterRow[];
  }

  async saveExporters(rows: ExporterRow[]): Promise<void> {
    // Teks, bukan angka: ClickHouse 26.3 menolak angka pecahan untuk DateTime64.
    const updated_at = new Date().toISOString().replace('T', ' ').slice(0, -1);
    await this.client.insert({
      table: 'exporters',
      format: 'JSONEachRow',
      values: rows.map((r) => ({ ...r, exporter: mapped(r.exporter), updated_at })),
    });
  }

  async purge(): Promise<void> { /* ditangani TTL */ }

  async query(sql: string, params: Param[]): Promise<Row[]> {
    const query_params = Object.fromEntries(params.map((p, i) => [`p${i}`, p.type === 'Ip' ? mapped(String(p.value)) : p.value]));
    const rs = await this.client.query({ query: sql, query_params, format: 'JSONEachRow' });
    const rows = await rs.json<Row>();
    for (const r of rows) {
      for (const c of IP_COLUMNS) if (typeof r[c] === 'string') r[c] = unmapped(r[c]);
    }
    return rows;
  }

  close(): Promise<void> { return this.client.close(); }
}

