import type { ExporterRow, FlowRow } from '../shared/types';

export type ParamType = 'UInt32' | 'String' | 'Ip';
export type Row = Record<string, unknown>;

/** Potongan SQL yang berbeda antara ClickHouse dan SQLite; sisanya SQL standar. */
export interface Dialect {
  /** Placeholder parameter ke-i. Nilai tidak pernah disisipkan ke teks SQL. */
  placeholder(i: number, type: ParamType): string;
  /** Kolom ts sebagai detik Unix. */
  epoch(col: string): string;
  /** Ekspresi pembanding ts dari parameter detik Unix. */
  tsParam(placeholder: string): string;
  /** Awal bucket selebar `step` detik, dihitung mulai dari `origin`. */
  bucket(col: string, step: number, origin: number): string;
  countDistinct(col: string): string;
}

export type Param = { type: ParamType; value: string | number };

export interface Storage {
  readonly driver: 'clickhouse' | 'sqlite';
  readonly dialect: Dialect;
  migrate(): Promise<void>;
  insertFlows(rows: FlowRow[]): Promise<void>;
  loadExporters(): Promise<ExporterRow[]>;
  saveExporters(rows: ExporterRow[]): Promise<void>;
  /** Menghapus data melewati retensi (ClickHouse melakukannya sendiri lewat TTL). */
  purge(): Promise<void>;
  query(sql: string, params: Param[]): Promise<Row[]>;
  close(): Promise<void>;
}
