export type FlowVersion = 'v5' | 'v9' | 'ipfix';
export type Direction = 'in' | 'out' | 'internal' | 'transit';

/** Hasil parsing satu record, sebelum pengayaan ASN/platform. */
export interface RawFlow {
  srcIp: string;
  dstIp: string;
  srcPort: number;
  dstPort: number;
  protocol: number;
  tcpFlags: number;
  tos: number;
  inputIf: number;
  outputIf: number;
  bytes: number;
  packets: number;
  /** Umur akhir flow relatif terhadap saat router mengirim paket (ms). */
  ageMs: number;
  durationMs: number;
}

/** Baris yang ditulis ke tabel `flows`. Nama kolom sama dengan skema DB. */
export interface FlowRow {
  ts: number;
  exporter: string;
  src_ip: string;
  dst_ip: string;
  src_port: number;
  dst_port: number;
  protocol: number;
  tcp_flags: number;
  tos: number;
  input_if: number;
  output_if: number;
  bytes: number;
  packets: number;
  duration_ms: number;
  direction: Direction;
  app_port: number;
  src_asn: number;
  dst_asn: number;
  platform: string;
  as_org: string;
}

export interface ExporterRow {
  exporter: string;
  version: string;
  first_seen: number;
  last_seen: number;
  packets: number;
  flows: number;
  bytes: number;
  missing_template: number;
  parse_errors: number;
}

export const PLATFORM_OTHER = 'Other';
export const PLATFORM_INTERNAL = 'Internal';
