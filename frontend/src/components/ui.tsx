import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';

export function Panel({ title, note, actions, children, className = '' }: { title: string; note?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`min-w-0 rounded-md border border-line bg-panel ${className}`}>
      <header className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-2 px-3 pt-2.5 pb-1.5">
        <div className="flex flex-wrap items-baseline gap-x-3">
          <h2 className="text-[15px] font-semibold">{title}</h2>
          {note && <p className="text-[13px] text-muted">{note}</p>}
        </div>
        {actions}
      </header>
      {children}
    </section>
  );
}

export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: readonly (readonly [T, string])[]; onChange: (v: T) => void; label: string }) {
  return (
    <div role="group" aria-label={label} className="inline-flex h-8 overflow-hidden rounded border border-line bg-panel">
      {options.map(([key, text]) => (
        <button key={key} type="button" aria-pressed={value === key} onClick={() => onChange(key)}
          className={`px-2.5 text-sm not-first:border-l not-first:border-line ${value === key ? 'bg-raised font-semibold text-ink' : 'text-muted hover:text-ink'}`}>
          {text}
        </button>
      ))}
    </div>
  );
}

export const ErrorNote = ({ message, onRetry }: { message: string; onRetry: () => void }) => (
  <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-bad bg-panel px-3 py-2">
    <span>{message}</span>
    <button type="button" className="control" onClick={onRetry}>Coba lagi</button>
  </div>
);

export const Loading = () => <p role="status" className="px-3 py-10 text-center text-muted">Memuat data…</p>;

export const NoTraffic = ({ range }: { range: string }) => (
  <div className="rounded-md border border-line bg-panel px-6 py-12 text-center">
    <p className="text-lg font-semibold">Belum ada flow pada {range}</p>
    <p className="mx-auto mt-2 max-w-[60ch] text-muted">
      Data muncul beberapa menit setelah router mulai mengirim. Periksa status router dan perintah RouterOS di halaman{' '}
      <Link className="link text-ink" to="/exporters">Exporter</Link>, atau jalankan <code>npm run mock</code> untuk data uji.
    </p>
  </div>
);

export const Swatch = ({ color }: { color: string }) => (
  <span aria-hidden className="mr-2 inline-block size-2.5 shrink-0 rounded-[2px]" style={{ background: color }} />
);

export const HostLink = ({ ip }: { ip: string }) => <Link className="link" to={`/flows?window=3600&ip=${encodeURIComponent(ip)}`}>{ip}</Link>;
