import { useEffect, useState } from 'react';
import { ExporterSelect, InterfaceSelect, RangePicker, useFilterOptions, useParams } from '../components/Filters';
import { PlatformCaveat, PlatformDonut, PlatformTable } from '../components/PlatformCharts';
import { TrafficChart } from '../components/TrafficChart';
import { ErrorNote, Loading, NoTraffic, Panel } from '../components/ui';
import { query, usePoll, type PlatformPage } from '../lib/api';
import { percent, volume } from '../lib/format';
import { RANGE_TEXT } from '../lib/labels';
import { useSettings } from '../lib/settings';

export function Platforms() {
  const { get, set } = useParams();
  const { refreshMs } = useSettings();
  const options = useFilterOptions();
  const range = get('range') || '1h', ip = get('ip'), iface = get('iface'), exporter = get('exporter');
  const [draft, setDraft] = useState(ip);
  useEffect(() => setDraft(ip), [ip]);
  const { data, error, reload } = usePoll<PlatformPage>(`/api/platforms?${query({ range, ip, iface, exporter })}`, refreshMs);
  const filtered = Boolean(ip || iface || exporter);

  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="mr-auto text-lg font-semibold">Popular Platforms</h1>
        <form className="flex gap-1" onSubmit={(e) => { e.preventDefault(); set({ ip: draft.trim() }); }}>
          <input className="control w-52" aria-label="Src IP atau CIDR klien" placeholder="Src IP / CIDR klien" value={draft} onChange={(e) => setDraft(e.target.value)} />
          <button className="control">Terapkan</button>
        </form>
        <InterfaceSelect value={iface} options={options?.interfaces ?? []} onChange={(v) => set({ iface: v })} />
        <ExporterSelect value={exporter} options={options?.exporters ?? []} onChange={(v) => set({ exporter: v })} />
        <RangePicker value={range} onChange={(v) => set({ range: v })} />
        {filtered && <button type="button" className="control" onClick={() => set({ ip: '', iface: '', exporter: '' })}>Hapus filter</button>}
      </div>
      {error && <ErrorNote message={error} onRetry={reload} />}
      {!data && !error && <Loading />}
      {data && data.totalBytes === 0 && (filtered
        ? <p className="rounded-md border border-line bg-panel px-6 py-12 text-center">Tidak ada trafik internet yang cocok dengan filter ini pada {RANGE_TEXT[range]}.</p>
        : <NoTraffic range={RANGE_TEXT[range] ?? ''} />)}
      {data && data.totalBytes > 0 && (
        <>
          <Panel title="Porsi per platform" note={`${volume(data.totalBytes)} trafik internet, ${RANGE_TEXT[data.range.key]}; trafik antar jaringan lokal tidak dihitung`}>
            <div className="grid items-center lg:grid-cols-[300px_minmax(0,1fr)]">
              <PlatformDonut data={data} height={260} />
              <PlatformTable data={data} detailed />
            </div>
            <PlatformCaveat />
          </Panel>
          <div className="grid items-start gap-3 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
            <Panel title="Trafik platform dari waktu ke waktu" note="ditumpuk"><TrafficChart data={data.series} by="platform" platforms={data.items} /></Panel>
            <Panel title="Isi kelompok Lainnya" note="jaringan yang belum dipetakan">
              {data.otherOrgs.length ? (
                <table className="data-table">
                  <thead><tr><th>Pemilik ASN</th><th className="num">Porsi</th><th className="num">Volume</th></tr></thead>
                  <tbody>{data.otherOrgs.map((o) => <tr key={o.org}><td>{o.org}</td><td className="num">{percent(o.share)}</td><td className="num text-muted">{volume(o.bytes)}</td></tr>)}</tbody>
                </table>
              ) : (
                <p className="px-3 pb-3 text-muted">Nama pemilik jaringan muncul setelah database ASN dipasang di <code>data/GeoLite2-ASN.mmdb</code>. Tambahkan platform baru lewat <code>config/platforms.json</code>.</p>
              )}
            </Panel>
          </div>
        </>
      )}
    </div>
  );
}
