import { useEffect, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { ExporterSelect, RangePicker, useFilterOptions, useParams } from '../components/Filters';
import { platformColor, TrafficChart } from '../components/TrafficChart';
import { query, useLive, usePoll, type Exporter, type Overview } from '../lib/api';
import { ago, clock, decimal, percent, rate } from '../lib/format';
import { label, RANGE_TEXT } from '../lib/labels';
import { useColors } from '../lib/settings';
import { enterFullscreen, useActivity, useDailyReload, useFullscreen, useNow, useViewportWidth, useWakeLock } from '../lib/wall';

const POLL_MS = 15_000;
const ROWS = 5;
const FORGET_AFTER_SEC = 86_400;
/** Geser beberapa piksel tiap 2 menit agar gambar statis tidak membekas di panel. */
const SHIFTS = [[0, 0], [3, 0], [3, 3], [0, 3], [-3, 3], [-3, 0], [-3, -3], [0, -3], [3, -3]] as const;

const today = new Intl.DateTimeFormat('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

const Tile = ({ title, note, children, className = '' }: { title: string; note?: string; children: ReactNode; className?: string }) => (
  <section className={`flex min-h-0 min-w-0 flex-col rounded-md border border-line bg-panel px-[0.8em] py-[0.55em] ${className}`}>
    <h2 className="mb-[0.3em] font-semibold">{title}{note && <span className="ml-[0.7em] text-[0.85em] font-normal text-muted">{note}</span>}</h2>
    {children}
  </section>
);

interface Row { key: string; name: string; sub?: string; bytes: number; mbps: number }
function TopTile({ title, rows }: { title: string; rows: Row[] }) {
  const max = Math.max(1, ...rows.map((r) => r.bytes));
  return (
    <Tile title={title}>
      <ol className="flex min-h-0 flex-1 flex-col justify-around font-data">
        {rows.slice(0, ROWS).map((r) => (
          <li key={r.key}>
            <div className="flex justify-between gap-[0.8em]">
              <span className="min-w-0 truncate">{r.name}{r.sub && <span className="ml-[0.5em] text-muted">{r.sub}</span>}</span>
              <span className="shrink-0 font-semibold">{rate(r.mbps)}</span>
            </div>
            <div className="mt-[0.15em] h-[0.22em] min-w-px rounded-r-sm bg-accent" style={{ width: `${(r.bytes / max) * 100}%` }} />
          </li>
        ))}
      </ol>
    </Tile>
  );
}

const Figure = ({ name, value }: { name: string; value: string }) => (
  <div><dt className="text-[0.85em] text-muted">{name}</dt><dd className="text-[2.1em] leading-none font-semibold whitespace-nowrap">{value}</dd></div>
);

const DOT = { online: 'bg-good', stale: 'bg-warn', offline: 'bg-bad' } as const;
const STATE = { online: 'aktif', stale: 'terlambat', offline: 'tidak mengirim' } as const;

export function Noc() {
  const { get, set } = useParams();
  const navigate = useNavigate();
  const c = useColors();
  const options = useFilterOptions();
  const range = get('range') || '1h', exporter = get('exporter');
  // Sengaja mengabaikan setelan "Dijeda": layar dinding harus selalu bergerak.
  const { data, error } = usePoll<Overview>(`/api/overview?${query({ range, by: 'direction', exporter })}`, POLL_MS);
  const routers = usePoll<Exporter[]>('/api/exporters', POLL_MS);
  const live = useLive(true);
  const now = useNow();
  const active = useActivity(4000);
  const full = useFullscreen();
  const awake = useWakeLock();
  const width = useViewportWidth();
  useDailyReload();

  useEffect(() => {
    const f = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'f' || e.ctrlKey || e.metaKey || e.altKey) return;
      void (document.fullscreenElement ? document.exitFullscreen() : enterFullscreen());
    };
    window.addEventListener('keydown', f);
    return () => window.removeEventListener('keydown', f);
  }, []);

  const leave = async () => {
    if (document.fullscreenElement) await document.exitFullscreen();
    navigate('/');
  };

  const [dx, dy] = SHIFTS[Math.floor(now.getTime() / 120_000) % SHIFTS.length]!;
  const known = (routers.data ?? []).filter((r) => r.age < FORGET_AFTER_SEC);
  const alarm = error
    ? `${error}${data ? ` Data terakhir pukul ${clock(data.range.to)}.` : ''}`
    : routers.data && !known.some((r) => r.status === 'online') ? 'Tidak ada router yang mengirim flow. Periksa Traffic Flow dan jalur UDP ke collector.' : null;

  const ipRows = (rows: Overview['top']['talkers']): Row[] => rows.map((r) => ({ key: r.ip, name: r.ip, sub: r.label, bytes: r.bytes, mbps: r.mbps }));
  const platforms = data?.platforms.items ?? [];
  const maxShare = Math.max(0.0001, ...platforms.map((p) => p.share));

  return (
    <div className={`min-h-dvh overflow-x-hidden bg-bg lg:h-dvh lg:overflow-hidden ${active ? '' : 'cursor-none'}`} style={{ fontSize: 'clamp(14px, 0.95vw, 40px)' }}>
      <div className="grid min-h-full gap-[0.6em] p-[0.7em] lg:h-full lg:grid-rows-[auto_minmax(0,1.35fr)_minmax(0,1fr)]" style={{ transform: `translate(${dx}px, ${dy}px)` }}>
        <header className="grid gap-[0.5em]">
          
          <div className="flex flex-wrap items-end justify-between gap-x-[2.5em] gap-y-[0.6em]">
            <h1 className="self-center text-[1.3em] font-semibold">{document.title}</h1>
            <dl className="flex flex-wrap gap-x-[2.5em] gap-y-[0.6em]">
              <Figure name="Masuk" value={live ? rate(live.inMbps) : '-'} />
              <Figure name="Keluar" value={live ? rate(live.outMbps) : '-'} />
              <Figure name="Flow per detik" value={live ? decimal(live.flowsPerSec) : '-'} />
            </dl>
            <ul className="flex flex-wrap gap-x-[1.5em] font-data">
              {known.map((r) => (
                <li key={r.exporter} className="flex items-center whitespace-nowrap">
                  <span aria-hidden className={`mr-[0.45em] size-[0.65em] rounded-full ${DOT[r.status]}`} />{r.exporter}
                  <span className="ml-[0.45em] text-muted">{STATE[r.status]}{r.status !== 'online' && `, ${ago(r.age)}`}</span>
                </li>
              ))}
            </ul>
            <div className="text-right">
              <div className="text-[0.85em] text-muted">{today.format(now)}</div>
              <time className="block text-[2.1em] leading-none font-semibold">{clock(now.getTime() / 1000)}</time>
            </div>
          </div>
          {alarm && <p role="alert" className="rounded-md bg-[#b3262a] px-[0.8em] py-[0.4em] text-[1.15em] font-semibold text-white">{alarm}</p>}
        </header>

        {data && data.kpi.bytes > 0 ? (
          <>
            <div className="grid min-h-0 gap-[0.6em] lg:grid-cols-[minmax(0,2.1fr)_minmax(0,1fr)]">
              <Tile title="Trafik" note={`${RANGE_TEXT[data.range.key]}, In di atas garis nol, Out di bawah`}>
                <div className="min-h-[260px] flex-1 lg:min-h-0"><TrafficChart data={data.series} by="direction" height="100%" table={false} fontSize={Math.max(12, Math.round(width * 0.008))} /></div>
              </Tile>
              <Tile title="Platform populer" note={`${rate(data.platforms.totalMbps)} trafik internet`}>
                <ol className="flex min-h-0 flex-1 flex-col justify-around font-data">
                  {platforms.map((p) => (
                    <li key={p.name} className="grid grid-cols-[9.5em_minmax(0,1fr)_3.6em_5.6em] items-center gap-[0.7em]">
                      <span className="truncate">{label(p.name)}</span>
                      <span className="h-[0.75em] min-w-px rounded-r" style={{ width: `${(p.share / maxShare) * 100}%`, background: platformColor(c, p.slot) }} />
                      <span className="text-right font-semibold">{percent(p.share)}</span>
                      <span className="text-right text-muted">{rate(p.mbps)}</span>
                    </li>
                  ))}
                </ol>
              </Tile>
            </div>
            <div className="grid min-h-0 gap-[0.6em] sm:grid-cols-2 lg:grid-cols-4">
              <TopTile title="Top Talkers" rows={ipRows(data.top.talkers)} />
              <TopTile title="Top Destinations" rows={ipRows(data.top.destinations)} />
              <TopTile title="Top Ports" rows={data.top.ports.map((p) => ({ key: `${p.protocol}${p.port}`, name: p.port ? `${p.protocol} ${p.port}` : p.protocol, sub: p.app, bytes: p.bytes, mbps: p.mbps }))} />
              <TopTile title="Top Conversations" rows={data.top.conversations.map((x) => ({ key: `${x.src}|${x.dst}`, name: `${x.src} → ${x.dst}`, bytes: x.bytes, mbps: x.mbps }))} />
            </div>
          </>
        ) : (
          <p className="grid place-content-center text-[1.4em] text-muted lg:row-span-2">{data ? `Belum ada flow pada ${RANGE_TEXT[data.range.key]}` : error ? '' : 'Memuat data…'}</p>
        )}
      </div>

      <div className={`fixed inset-x-0 bottom-4 z-10 flex justify-center px-3 text-sm transition-opacity focus-within:visible focus-within:opacity-100 ${active ? 'opacity-100' : 'invisible opacity-0'}`}>
        <div className="flex flex-wrap items-center justify-center gap-2 rounded-md border border-line bg-raised p-2 shadow-lg">
          <RangePicker value={range} onChange={(v) => set({ range: v })} />
          <ExporterSelect value={exporter} options={options?.exporters ?? []} onChange={(v) => set({ exporter: v })} />
          <button type="button" className="control" onClick={() => void (full ? document.exitFullscreen() : enterFullscreen())}>{full ? 'Keluar layar penuh (F)' : 'Layar penuh (F)'}</button>
          <button type="button" className="control" onClick={() => void leave()}>Kembali ke dashboard</button>
          {!awake && <span className="px-1 text-muted">Layar bisa tertidur: buka lewat HTTPS atau matikan sleep di sistem</span>}
        </div>
      </div>
    </div>
  );
}
