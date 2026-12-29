import type { Enricher } from '../shared/enricher';
import type { FlowRow, RawFlow } from '../shared/types';

/**
 * Waktu flow = jam server saat paket diterima dikurangi umur flow. Dengan begitu
 * jam router yang meleset (tanpa NTP) tidak menggeser data di grafik.
 */
export function toFlowRow(f: RawFlow, exporter: string, receivedMs: number, sampling: number, enricher: Enricher): FlowRow {
  return {
    ts: Math.floor((receivedMs - f.ageMs) / 1000),
    exporter,
    src_ip: f.srcIp,
    dst_ip: f.dstIp,
    src_port: f.srcPort,
    dst_port: f.dstPort,
    protocol: f.protocol,
    tcp_flags: f.tcpFlags,
    tos: f.tos,
    input_if: f.inputIf,
    output_if: f.outputIf,
    bytes: Math.round(f.bytes * sampling),
    packets: Math.round(f.packets * sampling),
    duration_ms: f.durationMs,
    ...enricher.classify(f),
  };
}
