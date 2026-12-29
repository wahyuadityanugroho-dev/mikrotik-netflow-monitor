import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance, type FastifyReply } from 'fastify';
import { ROOT } from '../shared/config';
import { createLogger, errText } from '../shared/logger';
import { protect, type AccessOptions } from './access';
import { HttpError } from './errors';
import type { Query } from './filters';
import { LiveFeed } from './live';
import { CSV_LIMIT_MAX, type Queries } from './queries';
import { parseRange, type Range } from './range';

const log = createLogger('api');
const CACHE_MS = 3000;
/** Rentang panjang dibaca dari rollup 5 menit, jadi tidak perlu dihitung ulang tiap refresh. */
const LONG_CACHE_MS = 60_000;
const ttlFor = (range: Range): number => (range.step >= 300 ? LONG_CACHE_MS : CACHE_MS);

const CSV_COLUMNS = [
  't', 'exporter', 'src_ip', 'src_port', 'dst_ip', 'dst_port', 'protocol', 'tcp_flags', 'input_if', 'output_if', 'bytes', 'packets',
  'duration_ms', 'direction', 'src_asn', 'dst_asn', 'platform', 'as_org',
] as const;

/** Nama AS berasal dari luar: cegah spreadsheet menjalankannya sebagai rumus. */
export function csvCell(v: unknown): string {
  let s = String(v ?? '');
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export async function buildServer(
  queries: Queries, access: AccessOptions = { appName: 'NetFlow Monitor', auth: '', allowedIps: [] },
): Promise<FastifyInstance> {
  const app = Fastify({ trustProxy: ['127.0.0.1', '::1', ...access.allowedIps] });
  protect(app, access);
  const live = new LiveFeed(() => queries.live());
  app.addHook('preClose', async () => live.close());

  app.setErrorHandler((err, req, reply) => {
    const status = err instanceof HttpError ? err.statusCode : (err as { statusCode?: number }).statusCode ?? 500;
    if (status < 500) return reply.code(status).send({ error: errText(err) });
    log.error('Permintaan gagal', { path: req.url.split('?')[0], error: errText(err) });
    return reply.code(503).send({ error: 'Database tidak dapat dibaca. Periksa layanan database dan log flow-web.' });
  });

  // Beberapa layar NOC yang membuka halaman sama cukup memicu satu kueri.
  const cache = new Map<string, { until: number; value: Promise<unknown> }>();
  const cached = <T>(key: string, load: () => Promise<T>, ttl = CACHE_MS): Promise<T> => {
    const t = Date.now();
    const hit = cache.get(key);
    if (hit && t < hit.until) return hit.value as Promise<T>;
    for (const [k, v] of cache) if (t >= v.until) cache.delete(k);
    const value = load();
    cache.set(key, { until: t + ttl, value });
    value.catch(() => cache.delete(key));
    return value;
  };

  app.get('/api/health', (req) => cached(req.url.split('?')[0]!, async () => { await queries.live(); return { ok: true }; }));
  app.get('/api/filters', (req) => cached(req.url, () => queries.filterOptions()));
  app.get('/api/exporters', (req) => cached(req.url, () => queries.exporters()));
  app.get<{ Querystring: Query }>('/api/overview', async (req) => {
    const range = parseRange(req.query['range']);
    return cached(req.url, () => queries.overview(range, req.query), ttlFor(range));
  });
  app.get<{ Querystring: Query }>('/api/platforms', async (req) => {
    const range = parseRange(req.query['range']);
    return cached(req.url, () => queries.platformPage(range, req.query), ttlFor(range));
  });
  app.get<{ Querystring: Query }>('/api/flows', (req) =>
    cached(req.url, async () => {
      const [rows, totals] = await Promise.all([queries.flows(req.query), queries.flowTotals(req.query)]);
      return { rows, totals };
    }));
  app.get<{ Querystring: Query }>('/api/flows.csv', async (req, reply) => {
    const rows = await queries.flows({ ...req.query, limit: req.query['limit'] ?? String(CSV_LIMIT_MAX) }, CSV_LIMIT_MAX);
    const lines = [CSV_COLUMNS.join(',').replace(/^t,/, 'time_utc,')];
    for (const r of rows) {
      lines.push(CSV_COLUMNS.map((c) => (c === 't' ? new Date(Number(r['t']) * 1000).toISOString() : csvCell(r[c]))).join(','));
    }
    return reply
      .type('text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="flows-${new Date().toISOString().slice(0, 19).replaceAll(':', '')}.csv"`)
      .send(lines.join('\r\n') + '\r\n');
  });
  app.get('/api/live', (_req, reply) => {
    reply.hijack();
    live.attach(reply.raw);
  });

  const dist = path.join(ROOT, 'frontend', 'dist');
  const hasUi = existsSync(path.join(dist, 'index.html'));
  const sendIndex = (reply: FastifyReply) => reply.type('text/html; charset=utf-8').header('cache-control', 'no-cache')
    .send(readFileSync(path.join(dist, 'index.html'), 'utf8').replace(/<title>.*?<\/title>/, () => `<title>${escapeHtml(access.appName)}</title>`));
  if (hasUi) {
    // Nama aplikasi disisipkan saat disajikan, jadi cukup diganti lewat .env tanpa build ulang.
    app.get('/', (_req, reply) => sendIndex(reply));
    app.get('/index.html', (_req, reply) => sendIndex(reply));
    app.get('/manifest.webmanifest', (_req, reply) => {
      const m = JSON.parse(readFileSync(path.join(dist, 'manifest.webmanifest'), 'utf8')) as Record<string, unknown>;
      return reply.type('application/manifest+json').header('cache-control', 'no-cache').send(JSON.stringify({ ...m, name: access.appName, short_name: access.appName }));
    });
    await app.register(fastifyStatic, {
      root: dist,
      index: false,
      cacheControl: false,
      // Berkas di assets/ memakai hash di namanya; sisanya harus selalu dicek ulang
      // agar versi baru langsung terpakai setelah deploy.
      setHeaders: (res, file) => void res.header('cache-control', file.includes(`${path.sep}assets${path.sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache'),
    });
  } else log.warn('frontend/dist belum ada; jalankan `npm run build:web`');
  app.setNotFoundHandler((req, reply) => {
    if (hasUi && req.method === 'GET' && !/^\/(api|assets|icons)\//.test(req.url)) return sendIndex(reply);
    return reply.code(404).send({ error: 'Tidak ditemukan' });
  });
  return app;
}
