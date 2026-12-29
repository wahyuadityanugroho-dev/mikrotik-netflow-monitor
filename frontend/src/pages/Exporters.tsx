import { useState } from 'react';
import { ErrorNote, Loading, Panel } from '../components/ui';
import { usePoll, type Exporter } from '../lib/api';
import { ago, count, stamp, volume } from '../lib/format';
import { useSettings } from '../lib/settings';

const STATUS = {
  online: ['bg-good', 'Aktif'], stale: ['bg-warn', 'Terlambat'], offline: ['bg-bad', 'Tidak mengirim'],
} as const;

function Cli() {
  const [server, setServer] = useState('');
  const [port, setPort] = useState('2055');
  const [version, setVersion] = useState('9');
  const [copied, setCopied] = useState<'ok' | 'fail' | null>(null);
  const script = [
    '/ip traffic-flow set enabled=yes interfaces=all active-flow-timeout=1m inactive-flow-timeout=15s',
    `/ip traffic-flow target add dst-address=${server || 'IP_SERVER'} port=${port || '2055'} version=${version}`,
  ].join('\n');
  const copy = async () => {
    try { await navigator.clipboard.writeText(script); setCopied('ok'); } catch { setCopied('fail'); }
    setTimeout(() => setCopied(null), 2500);
  };
  return (
    <Panel title="Aktifkan Traffic Flow di RouterOS v7" note="untuk router tanpa NAT">
      <div className="grid gap-3 px-3 pb-4">
        <div className="flex flex-wrap items-end gap-3">
          <label className="grid gap-1 text-[13px] text-muted">IP server collector<input className="control w-44" placeholder="IP_SERVER" value={server} onChange={(e) => setServer(e.target.value.trim())} /></label>
          <label className="grid gap-1 text-[13px] text-muted">Port UDP<input className="control w-24" value={port} onChange={(e) => setPort(e.target.value.trim())} /></label>
          <label className="grid gap-1 text-[13px] text-muted">Versi<select className="control" value={version} onChange={(e) => setVersion(e.target.value)}><option value="9">NetFlow v9</option><option value="ipfix">IPFIX</option><option value="5">NetFlow v5</option></select></label>
          <button type="button" className="control" onClick={copy}>{copied === 'ok' ? 'Perintah disalin' : copied === 'fail' ? 'Salin manual dari kotak' : 'Salin perintah'}</button>
        </div>
        <pre className="overflow-x-auto rounded bg-bg p-3 text-[13px] leading-relaxed"><code>{script}</code></pre>
        <ul className="grid max-w-[78ch] list-disc gap-1.5 pl-5 text-muted">
          <li>Pakai <code>active-flow-timeout=1m</code>. Bawaan RouterOS 30 menit, sehingga unduhan panjang baru muncul sekaligus dan membentuk lonjakan palsu.</li>
          <li>Periksa pengiriman dengan <code>/ip traffic-flow target print</code>, dan cocokkan ifIndex ke nama interface dengan <code>/interface print oid</code>.</li>
          <li>Trafik yang diteruskan oleh switch chip (L3 HW offloading, bridge hardware offload) tidak melewati CPU, jadi tidak tercatat di Traffic Flow.</li>
          <li>Bila dua router di jalur yang sama sama-sama mengirim flow, trafiknya terhitung dua kali. Pilih satu router di filter untuk angka yang tepat.</li>
        </ul>
      </div>
    </Panel>
  );
}

export function Exporters() {
  const { refreshMs } = useSettings();
  const { data, error, reload } = usePoll<Exporter[]>('/api/exporters', refreshMs);
  return (
    <div className="grid gap-3">
      <h1 className="text-lg font-semibold">Exporter</h1>
      {error && <ErrorNote message={error} onRetry={reload} />}
      {!data && !error && <Loading />}
      {data && (
        <Panel title="Router pengirim flow" note="status diperbarui tiap 10 detik oleh collector">
          {data.length === 0 ? (
            <p className="px-3 pb-4 text-muted">Belum ada router yang mengirim. Jalankan perintah di bawah pada MikroTik, lalu pastikan firewall server menerima UDP dari IP router.</p>
          ) : (
            <div className="overflow-x-auto pb-1">
              <table className="data-table whitespace-nowrap">
                <thead><tr><th>Router</th><th>Status</th><th>Terakhir terlihat</th><th>Versi</th><th className="num">Paket UDP</th><th className="num">Flow</th><th className="num">Volume</th><th className="num">Tanpa template</th><th className="num">Gagal dibaca</th><th>Pertama terlihat</th></tr></thead>
                <tbody>
                  {data.map((e) => {
                    const [dot, text] = STATUS[e.status];
                    return (
                      <tr key={e.exporter}>
                        <td className="font-semibold">{e.exporter}</td>
                        <td><span aria-hidden className={`mr-2 inline-block size-2 rounded-full ${dot}`} />{text}</td>
                        <td title={stamp(e.last_seen)}>{ago(e.age)}</td><td>{e.version || '-'}</td>
                        <td className="num">{count(e.packets)}</td><td className="num">{count(e.flows)}</td><td className="num">{volume(e.bytes)}</td>
                        <td className="num">{count(e.missing_template)}</td><td className="num">{count(e.parse_errors)}</td><td className="text-muted">{stamp(e.first_seen)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <p className="max-w-[78ch] px-3 pt-1 pb-3 text-[13px] text-muted">“Tanpa template” wajar bertambah sesaat setelah collector dimulai ulang, karena v9 dan IPFIX baru bisa dibaca setelah router mengirim ulang template-nya.</p>
        </Panel>
      )}
      <Cli />
    </div>
  );
}
