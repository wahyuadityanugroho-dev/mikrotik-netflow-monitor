import { useCallback, useEffect, useRef, useState } from 'react';

export interface SeriesSet { times: number[]; series: { name: string; values: number[] }[] }
export interface Range { key: string; from: number; to: number; step: number; seconds: number }
export interface PlatformItem { name: string; slot: number | null; bytes: number; bytesIn: number; bytesOut: number; flows: number; mbps: number; share: number }
export interface PlatformShare { totalBytes: number; totalMbps: number; items: PlatformItem[] }
export interface TopIp { ip: string; label: string; bytes: number; mbps: number; flows: number }
export interface TopPort { protocol: string; port: number; app: string; bytes: number; mbps: number; flows: number }
export interface TopConversation { src: string; dst: string; platform: string; bytes: number; mbps: number; flows: number }
export interface Overview {
  range: Range;
  kpi: {
    mbps: number; prevMbps: number | null; bytes: number; flowsPerSec: number; prevFlowsPerSec: number | null;
    activeSources: number; topProtocol: { name: string; share: number } | null;
  };
  series: SeriesSet;
  top: { talkers: TopIp[]; destinations: TopIp[]; ports: TopPort[]; conversations: TopConversation[] };
  platforms: PlatformShare;
}
export interface PlatformPage extends PlatformShare { range: Range; series: SeriesSet; otherOrgs: { org: string; bytes: number; share: number }[] }
export interface Flow {
  t: number; exporter: string; src_ip: string; dst_ip: string; src_port: number; dst_port: number; protocol: string;
  input_if: number; output_if: number; bytes: number; packets: number; duration_ms: number; direction: string; platform: string; as_org: string;
}
export interface FlowResult { rows: Flow[]; totals: { flows: number; bytes: number; packets: number } }
export interface Exporter {
  exporter: string; version: string; first_seen: number; last_seen: number; packets: number; flows: number; bytes: number;
  missing_template: number; parse_errors: number; status: 'online' | 'stale' | 'offline'; age: number;
}
export interface FilterOptions { interfaces: number[]; exporters: string[]; platforms: string[] }
export interface Live { at: number; mbps: number; inMbps: number; outMbps: number; flowsPerSec: number; exportersOnline: number; exportersTotal: number }

async function getJson<T>(url: string, signal: AbortSignal): Promise<T> {
  const r = await fetch(url, { signal });
  if (r.ok) return r.json() as Promise<T>;
  const body = (await r.json().catch(() => null)) as { error?: string } | null;
  throw new Error(body?.error ?? `Server menjawab ${r.status}`);
}

/**
 * Mengambil `url` lalu mengulang tiap `everyMs` (0 = sekali). Data lama tetap
 * tampil selama pengambilan berikutnya; tab tersembunyi tidak melakukan polling.
 */
export function usePoll<T>(url: string, everyMs = 0) {
  const [state, setState] = useState<{ url: string; data: T | null; error: string | null }>({ url, data: null, error: null });
  const [loading, setLoading] = useState(true);
  const inflight = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    inflight.current?.abort();
    const ctl = (inflight.current = new AbortController());
    setLoading(true);
    try {
      const data = await getJson<T>(url, ctl.signal);
      setState({ url, data, error: null });
    } catch (e) {
      if (ctl.signal.aborted) return;
      const error = e instanceof TypeError ? 'Server tidak dapat dihubungi. Pastikan proses flow-web berjalan.' : (e as Error).message;
      setState((s) => ({ url, data: s.url === url ? s.data : null, error }));
    }
    if (inflight.current === ctl) setLoading(false);
  }, [url]);

  useEffect(() => {
    void load();
    return () => inflight.current?.abort();
  }, [load]);

  useEffect(() => {
    if (!everyMs) return;
    const id = setInterval(() => { if (!document.hidden) void load(); }, everyMs);
    return () => clearInterval(id);
  }, [load, everyMs]);

  return { data: state.data, error: state.error, loading, stale: state.url !== url, reload: load };
}

/** Server mengirim tiap 5 detik; lewat dari ini koneksi dianggap mati. */
const LIVE_TIMEOUT_MS = 20_000;

export function useLive(enabled: boolean): Live | null {
  const [live, setLive] = useState<Live | null>(null);
  useEffect(() => {
    if (!enabled) { setLive(null); return; }
    let es: EventSource;
    let lastEvent = 0;
    const open = () => {
      lastEvent = Date.now();
      es = new EventSource('/api/live');
      es.onmessage = (e) => { lastEvent = Date.now(); setLive(JSON.parse(e.data as string) as Live); };
      es.onerror = () => setLive(null);
      es.addEventListener('fault', () => { lastEvent = Date.now(); setLive(null); });
    };
    open();
    // EventSource berhenti selamanya setelah galat HTTP (mis. 502 saat restart) dan
    // tidak menyadari koneksi yang mati diam-diam; layar 24 jam butuh keduanya pulih.
    const watchdog = setInterval(() => {
      if (Date.now() - lastEvent < LIVE_TIMEOUT_MS) return;
      es.close();
      setLive(null);
      open();
    }, 5000);
    return () => { clearInterval(watchdog); es.close(); };
  }, [enabled]);
  return live;
}

export function query(params: Record<string, string | number | null | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined && v !== '') q.set(k, String(v));
  return q.toString();
}
