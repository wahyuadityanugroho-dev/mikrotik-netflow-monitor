import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useLive } from '../lib/api';
import { decimal, rate } from '../lib/format';
import { enterFullscreen } from '../lib/wall';
import { useSettings, type RefreshKey } from '../lib/settings';

/** Judul halaman diisi server dari APP_NAME. */
const APP_NAME = document.title;
const NAV = [['/', 'Overview'], ['/platforms', 'Popular Platforms'], ['/flows', 'Flow Explorer'], ['/exporters', 'Exporter']] as const;
const REFRESH_OPTIONS: [RefreshKey, string][] = [['5s', 'Tiap 5 detik'], ['15s', 'Tiap 15 detik'], ['1m', 'Tiap 1 menit'], ['paused', 'Dijeda']];

function LiveReadout() {
  const { refresh } = useSettings();
  const live = useLive(refresh !== 'paused');
  if (refresh === 'paused') return <span className="text-muted">Pembaruan dijeda</span>;
  if (!live) return <span className="text-muted">Menghubungkan ke data langsung…</span>;
  const ok = live.exportersOnline > 0;
  return (
    <span className="flex flex-wrap items-center gap-x-4 font-data" title="Rata-rata satu menit terakhir">
      <span><span className="text-muted">Masuk</span> {rate(live.inMbps)}</span>
      <span><span className="text-muted">Keluar</span> {rate(live.outMbps)}</span>
      <span>{decimal(live.flowsPerSec)} <span className="text-muted">flow/dtk</span></span>
      <span className="flex items-center"><span aria-hidden className={`mr-1.5 size-2 rounded-full ${ok ? 'bg-good' : 'bg-bad'}`} />{live.exportersOnline}/{live.exportersTotal} router aktif</span>
    </span>
  );
}

export function Layout() {
  const { theme, setTheme, refresh, setRefresh } = useSettings();
  const navigate = useNavigate();
  // Browser hanya mengizinkan fullscreen dari klik, jadi diminta sebelum pindah halaman.
  const openWall = () => { void enterFullscreen(); navigate('/noc'); };
  return (
    <>
      <header className="border-b border-line bg-panel">
        <div className="mx-auto flex max-w-[1800px] flex-wrap items-center gap-x-6 gap-y-2 px-4 py-2">
          <span className="text-base font-semibold">{APP_NAME}</span>
          <nav aria-label="Halaman" className="-mx-2 flex max-w-full overflow-x-auto">
            {NAV.map(([to, text]) => (
              <NavLink key={to} to={to} end={to === '/'}
                className={({ isActive }) => `rounded px-2.5 py-1.5 whitespace-nowrap ${isActive ? 'bg-raised font-semibold text-ink' : 'text-muted hover:text-ink'}`}>
                {text}
              </NavLink>
            ))}
          </nav>
          <div className="ml-auto flex flex-wrap items-center gap-x-4 gap-y-2">
            <LiveReadout />
            <select aria-label="Interval pembaruan" className="control" value={refresh} onChange={(e) => setRefresh(e.target.value as RefreshKey)}>
              {REFRESH_OPTIONS.map(([k, t]) => <option key={k} value={k}>{t}</option>)}
            </select>
            <button type="button" className="control" onClick={openWall}>Layar NOC</button>
            <button type="button" className="control" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>
              {theme === 'dark' ? 'Mode terang' : 'Mode gelap'}
            </button>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-[1800px] p-3 sm:p-4"><Outlet /></main>
    </>
  );
}
