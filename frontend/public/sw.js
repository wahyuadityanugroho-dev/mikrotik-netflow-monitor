// Hanya menyimpan kerangka aplikasi. Data /api tidak pernah di-cache, supaya
// angka lama tidak tampil seolah-olah angka terkini.
const CACHE = 'netflow-shell-v1';
const MAX_ENTRIES = 60;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.add('/')).catch(() => undefined).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('netflow-shell-') && k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

async function store(key, res) {
  if (!res.ok || res.redirected) return;
  const cache = await caches.open(CACHE);
  await cache.put(key, res);
  // Buang aset versi lama; halaman utama "/" selalu dipertahankan.
  const keys = (await cache.keys()).filter((r) => new URL(r.url).pathname !== '/');
  for (const k of keys.slice(0, Math.max(0, keys.length - MAX_ENTRIES))) await cache.delete(k);
}

self.addEventListener('fetch', (e) => {
  const { request } = e;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;

  if (request.mode === 'navigate') {
    e.respondWith((async () => {
      try {
        const res = await fetch(request);
        // 502/503 dari proxy saat aplikasi restart: tampilkan kerangka, biarkan UI menyambung ulang.
        if (res.status >= 500) return (await caches.match('/')) ?? res;
        e.waitUntil(store('/', res.clone()));
        return res;
      } catch (err) {
        const hit = await caches.match('/');
        if (hit) return hit;
        throw err;
      }
    })());
  } else if (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/icons/')) {
    e.respondWith((async () => {
      const hit = await caches.match(request);
      if (hit) return hit;
      const res = await fetch(request);
      e.waitUntil(store(request, res.clone()));
      return res;
    })());
  }
});
