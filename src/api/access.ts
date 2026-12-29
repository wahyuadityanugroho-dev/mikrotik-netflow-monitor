import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { FastifyInstance } from 'fastify';
import { parseIp, PrefixTable } from '../shared/ip';

const derive = promisify(scrypt) as (password: string, salt: Buffer, len: number) => Promise<Buffer>;
const MAX_FAILURES = 20;
const WINDOW_MS = 300_000;
/** Diambil browser/OS tanpa kredensial saat memasang PWA; isinya tidak sensitif. */
const PUBLIC = /^\/(manifest\.webmanifest|icons\/[\w.-]+|api\/health)(\?|$)/;

/** Nilai untuk WEB_AUTH: user:salt:hash. Password asli tidak disimpan. */
export async function hashLogin(user: string, password: string): Promise<string> {
  if (!/^[\w.@-]+$/.test(user)) throw new Error('Nama user hanya boleh huruf, angka, titik, garis, dan @');
  if (password.length < 8) throw new Error('Password minimal 8 karakter');
  const salt = randomBytes(16);
  return `${user}:${salt.toString('hex')}:${(await derive(password, salt, 32)).toString('hex')}`;
}

export interface AccessOptions { appName: string; auth: string; allowedIps: string[] }

export function protect(app: FastifyInstance, { appName, auth, allowedIps }: AccessOptions): void {
  const allowed = new PrefixTable<true>();
  for (const c of ['127.0.0.0/8', '::1/128', ...allowedIps]) allowed.add(c, true);

  const [user, saltHex, hashHex] = auth.split(':');
  if (auth && !(user && /^[0-9a-f]{32}$/.test(saltHex ?? '') && /^[0-9a-f]{64}$/.test(hashHex ?? ''))) {
    throw new Error('WEB_AUTH tidak valid; buat ulang dengan `npm run login -- <user>`');
  }
  const salt = Buffer.from(saltHex ?? '', 'hex'), hash = Buffer.from(hashHex ?? '', 'hex');
  // scrypt sengaja lambat, jadi header yang sudah terbukti benar tidak dihitung ulang.
  let accepted = '';
  const failures = new Map<string, { count: number; until: number }>();

  const verify = async (header: string): Promise<boolean> => {
    if (accepted && header === accepted) return true;
    const plain = Buffer.from(header.replace(/^Basic /i, ''), 'base64').toString('utf8');
    const i = plain.indexOf(':');
    if (i < 0) return false;
    const ok = timingSafeEqual(await derive(plain.slice(i + 1), salt, 32), hash) && plain.slice(0, i) === user;
    if (ok) accepted = header;
    return ok;
  };

  app.addHook('onRequest', async (req, reply) => {
    // Alamat koneksi sebenarnya, bukan X-Forwarded-For yang bisa dipalsukan.
    const peer = parseIp(req.socket.remoteAddress ?? '');
    if (allowedIps.length && !(peer && allowed.lookup(peer))) {
      return reply.code(403).send({ error: 'IP ini tidak diizinkan membuka dashboard. Periksa WEB_ALLOWED_IPS.' });
    }
    if (!auth || PUBLIC.test(req.url)) return;
    const now = Date.now();
    const f = failures.get(req.ip);
    if (f && f.until > now && f.count >= MAX_FAILURES) {
      return reply.code(429).header('retry-after', Math.ceil((f.until - now) / 1000)).send({ error: 'Terlalu banyak percobaan login. Coba lagi dalam 5 menit.' });
    }
    const header = req.headers.authorization;
    if (header) {
      if (await verify(header)) { failures.delete(req.ip); return; }
      if (failures.size > 10_000) failures.clear();
      failures.set(req.ip, { count: f && f.until > now ? f.count + 1 : 1, until: now + WINDOW_MS });
    }
    return reply.code(401).header('www-authenticate', `Basic realm="${appName.replace(/[^\x20-\x7e]|["\\]/g, '')}", charset="UTF-8"`).send({ error: 'Login diperlukan' });
  });
}
