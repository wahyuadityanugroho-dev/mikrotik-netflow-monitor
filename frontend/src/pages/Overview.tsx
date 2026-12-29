import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ExporterSelect, RangePicker, useFilterOptions, useParams } from '../components/Filters';
import { PlatformDonut, PlatformTable } from '../components/PlatformCharts';
import { RankTable } from '../components/RankTable';
import { TrafficChart, type SeriesBy } from '../components/TrafficChart';
import { ErrorNote, HostLink, Loading, NoTraffic, Panel, Segmented } from '../components/ui';
import { query, usePoll, type Overview as OverviewData, type TopIp } from '../lib/api';
import { count, decimal, percent, rate, volume } from '../lib/format';
import { label, RANGE_TEXT } from '../lib/labels';
import { useSettings } from '../lib/settings';

const BY: [SeriesBy, string][] = [['direction', 'In / Out'], ['protocol', 'Protokol'], ['platform', 'Platform']];

function delta(now: number, prev: number | null): string {
  if (!prev) return 'belum ada pembanding';
  const d = (now - prev) / prev;
  if (Math.abs(d) < 0.005) return 'sama dengan periode sebelumnya';
  return `${d > 0 ? 'naik' : 'turun'} ${percent(Math.abs(d))} dari periode sebelumnya`;
}

const Kpi = ({ name, value, detail }: { name: string; value: string; detail: ReactNode }) => (
  <div className="min-w-0 bg-panel px-4 py-3">
    <dt className="text-[13px] text-muted">{name}</dt>
    <dd className="mt-0.5 text-2xl leading-tight font-semibold">{value}</dd>
    <dd className="mt-0.5 text-[13px] text-muted">{detail}</dd>
  </div>
);

const ipRows = (rows: TopIp[]) => rows.map((r) => ({ key: r.ip, main: <HostLink ip={r.ip} />, sub: r.label, bytes: r.bytes, mbps: r.mbps }));

export function Overview() {
  const { get, set } = useParams();
  const { refreshMs } = useSettings();
  const options = useFilterOptions();
  const range = get('range') || '1h';
  const by = (get('by') || 'direction') as SeriesBy;
  const exporter = get('exporter');
  const { data, error, stale, reload } = usePoll<OverviewData>(`/api/overview?${query({ range, by, exporter })}`, refreshMs);
  // Data dan "by" harus berasal dari respons yang sama agar warnanya cocok.
  const shown = stale ? null : data;
  const k = data?.kpi;

  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="mr-auto text-lg font-semibold">Overview</h1>
        <ExporterSelect value={exporter} options={options?.exporters ?? []} onChange={(v) => set({ exporter: v })} />
        <RangePicker value={range} onChange={(v) => set({ range: v })} />
      </div>
      {error && <ErrorNote message={error} onRetry={reload} />}
      {!data && !error && <Loading />}
      {data && k && k.bytes === 0 && <NoTraffic range={RANGE_TEXT[data.range.key] ?? ''} />}
      {data && k && k.bytes > 0 && (
        <>
          <dl className="grid gap-px overflow-hidden rounded-md border border-line bg-line sm:grid-cols-2 xl:grid-cols-4">
            <Kpi name="Total throughput, rata-rata" value={rate(k.mbps)} detail={`${volume(k.bytes)}, ${delta(k.mbps, k.prevMbps)}`} />
            <Kpi name="Flow per detik" value={decimal(k.flowsPerSec)} detail={delta(k.flowsPerSec, k.prevFlowsPerSec)} />
            <Kpi name="Source IP aktif" value={count(k.activeSources)} detail={RANGE_TEXT[data.range.key]} />
            <Kpi name="Protokol teratas" value={k.topProtocol?.name ?? '-'} detail={k.topProtocol ? `${percent(k.topProtocol.share)} dari volume` : ''} />
          </dl>

          <div className="grid items-start gap-3 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
            <Panel title="Trafik" note={by === 'direction' ? 'In di atas garis nol, Out di bawah' : RANGE_TEXT[data.range.key]}
              actions={<Segmented label="Kelompokkan" value={by} options={BY} onChange={(v) => set({ by: v })} />}>
              {shown ? <TrafficChart data={shown.series} by={by} platforms={shown.platforms.items} height={370} /> : <div className="h-[370px]"><Loading /></div>}
            </Panel>
            <Panel title="Platform populer" note="porsi trafik internet" actions={<Link className="link" to={`/platforms?${query({ range, exporter })}`}>Rincian platform</Link>}>
              {data.platforms.items.length ? <><PlatformDonut data={data.platforms} /><PlatformTable data={data.platforms} /></> : <p className="px-3 pb-4 text-muted">Tidak ada trafik ke internet pada rentang ini. Periksa LOCAL_NETWORKS di .env.</p>}
            </Panel>
          </div>

          <div className="grid gap-3 lg:grid-cols-2">
            <RankTable title="Top Talkers" note="Source IP pengirim terbanyak" head="Source IP" rows={ipRows(data.top.talkers)} />
            <RankTable title="Top Destinations" note="Destination IP penerima terbanyak" head="Destination IP" rows={ipRows(data.top.destinations)} />
            <RankTable title="Top Ports / Applications" note="berdasarkan port layanan" head="Port"
              rows={data.top.ports.map((p) => ({ key: `${p.protocol}${p.port}`, main: p.port ? `${p.protocol} ${p.port}` : p.protocol, sub: p.app, bytes: p.bytes, mbps: p.mbps }))} />
            <RankTable title="Top Conversations" note="Src ke Dst" head="Src → Dst"
              rows={data.top.conversations.map((c) => ({ key: `${c.src}|${c.dst}`, main: <><HostLink ip={c.src} /> → <HostLink ip={c.dst} /></>, sub: label(c.platform), bytes: c.bytes, mbps: c.mbps }))} />
          </div>
        </>
      )}
    </div>
  );
}
