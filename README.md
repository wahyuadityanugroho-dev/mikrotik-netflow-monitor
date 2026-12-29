# NetFlow Monitor untuk MikroTik

Dashboard NetFlow v5, NetFlow v9, dan IPFIX untuk router MikroTik tanpa NAT (core/distribution).

```
MikroTik ──UDP 2055──> flow-collector ──batch insert──> ClickHouse / SQLite <──baca── flow-web ──> Nginx ──> browser
```

## Deploy ke server (Ubuntu + aaPanel)

**Panduan lengkap: [docs/DEPLOY-AAPANEL.md](docs/DEPLOY-AAPANEL.md)**

1. [Siapkan Node.js dan PM2](docs/DEPLOY-AAPANEL.md#1-siapkan-nodejs-dan-pm2)
2. [Pasang ClickHouse](docs/DEPLOY-AAPANEL.md#2-pasang-clickhouse)
3. [Pasang aplikasi dan isi `.env`](docs/DEPLOY-AAPANEL.md#3-pasang-aplikasi)
4. [Pasang database ASN](docs/DEPLOY-AAPANEL.md#4-database-asn-disarankan)
5. [Jalankan dengan PM2](docs/DEPLOY-AAPANEL.md#5-jalankan-dengan-pm2)
6. [Nginx reverse proxy, password, dan SSL](docs/DEPLOY-AAPANEL.md#6-nginx-reverse-proxy-dan-password)
7. [Buka firewall hanya untuk IP router](docs/DEPLOY-AAPANEL.md#7-firewall)
8. [Konfigurasi MikroTik](docs/DEPLOY-AAPANEL.md#8-konfigurasi-mikrotik-routeros-v7)
9. [Verifikasi UDP masuk](docs/DEPLOY-AAPANEL.md#9-verifikasi-udp-masuk)

Berkas pendukung: [`deploy/nginx-aapanel.conf`](deploy/nginx-aapanel.conf), [`ecosystem.config.js`](ecosystem.config.js), [`.env.example`](.env.example).

## Coba di komputer sendiri

Butuh Node.js 22.13 atau lebih baru. SQLite sudah bawaan Node, jadi tidak perlu memasang database.

```bash
npm ci
npm run build
cp .env.example .env      # ubah DB_DRIVER=sqlite
npm run start:collector   # terminal 1
npm run start:web         # terminal 2, buka http://127.0.0.1:3055
npm run mock              # terminal 3, pengirim flow tiruan
```

Rentang 24h dan 7d dapat diisi riwayat tiruan dengan `npm run seed -- --hours 168 --rate 4 --yes`. Perintah ini menulis ke database aktif, jadi jangan dipakai di produksi.

## Layar NOC 24 jam

Klik **Layar NOC** di header, atau buka `/noc`. Semua panel muat dalam satu layar tanpa scroll, dan ukuran huruf mengikuti resolusi monitor. Gerakkan mouse untuk memunculkan kontrol; tekan `F` untuk masuk atau keluar layar penuh. Pilihan rentang dan router tersimpan di URL, misalnya `/noc?range=6h&exporter=192.0.2.1`.

Yang membuatnya tahan menyala terus:

- Data diperbarui tiap 15 detik dan live feed tiap 5 detik, walaupun pembaruan di dashboard dijeda.
- Bila server atau jaringan putus, data terakhir tetap tampil dengan peringatan merah dan jamnya, lalu tersambung lagi sendiri.
- Peringatan merah juga muncul saat tidak ada satu pun router yang mengirim flow.
- Layar dicegah tidur (Wake Lock). Fitur ini hanya aktif lewat HTTPS atau `localhost`.
- Tampilan bergeser 3 piksel tiap 2 menit untuk mengurangi risiko gambar membekas.
- Halaman dimuat ulang sekali sehari bila dibuka dalam mode kiosk.

Untuk monitor yang harus langsung tampil setelah komputer menyala, jalankan browser dalam mode kiosk dari startup sistem:

```bash
chrome --kiosk --app=https://flow.example.net/noc
```

Matikan juga sleep dan screensaver di sistem operasinya. Bila Nginx memakai password, login sekali dan simpan passwordnya di browser tersebut.

## Pasang sebagai aplikasi (PWA)

Buka dashboard lewat HTTPS, lalu pilih **Install** di bilah alamat Chrome/Edge, atau **Add to Home Screen** di ponsel. Pintasan "Layar NOC" tersedia dari ikon aplikasi. Browser hanya mengizinkan pemasangan lewat HTTPS atau `localhost`, bukan `http://IP-server`.

Yang disimpan offline hanya kerangka aplikasi. Data trafik tidak pernah di-cache, supaya angka lama tidak terbaca sebagai angka terkini.

## Struktur

```
config/platforms.json     pemetaan ASN dan prefix ke nama platform
db/{clickhouse,sqlite}/   skema database
deploy/                   Nginx untuk aaPanel, sysctl
ecosystem.config.js       PM2: flow-collector dan flow-web
src/collector/            listener UDP, parser, batch insert
src/api/                  REST API, live feed SSE, penyaji frontend
src/storage/              driver ClickHouse dan SQLite
src/shared/               konfigurasi, IP/CIDR, klasifikasi platform
src/mock/                 pengirim NetFlow tiruan dan pengisi riwayat
frontend/                 React, Tailwind, ECharts
tests/                    parser, klasifikasi, API terhadap database sungguhan
```

## Cara kerja yang perlu diketahui

**Platform dibaca dari sisi internet.** Unduhan dari YouTube memiliki IP Google sebagai *source*, bukan destination. Karena itu kolom `platform` diisi dari sisi mana pun yang bukan jaringan Anda. `src_asn` dan `dst_asn` tetap disimpan apa adanya.

**Arah trafik bergantung pada `LOCAL_NETWORKS`.** `in` = internet ke jaringan Anda, `out` = sebaliknya, `internal` = keduanya jaringan Anda, `transit` = tidak satu pun. Trafik `internal` tidak ikut persentase platform.

**Batas ketelitian platform.** NetFlow tidak membawa nama domain (SNI). Facebook, Instagram, dan WhatsApp tampil sebagai Meta; situs di balik Cloudflare tampil sebagai Cloudflare. Cache CDN yang dipasang di jaringan ISP memakai IP ISP, jadi perlu ditambahkan sendiri sebagai prefix.

**Waktu flow memakai jam server**, dikurangi umur flow menurut router. Jam router yang salah tidak menggeser grafik.

**SQLite untuk lab saja.** Pada uji dengan sekitar 1,6 juta flow, Overview 7d butuh 7 detik di SQLite, dan selama itu proses web tidak menjawab permintaan lain. Hasilnya disimpan 60 detik. Untuk rentang panjang pakai ClickHouse.

**Tabel.** `flows` menyimpan data mentah (bawaan 7 hari), `traffic_1m` dan `conversations_5m` menyimpan agregat (bawaan 90 hari). Grafik dan persentase dibaca dari agregat.

## Mengubah pemetaan platform

Edit `config/platforms.json`:

```json
{ "name": "Nama Platform", "asns": [64500], "prefixes": ["198.51.100.0/24", "2001:db8::/32"] }
```

Prefix paling spesifik menang, lalu ASN. Berkas dimuat ulang otomatis dalam 10 detik dan berlaku untuk flow baru saja. Tujuh platform pertama mendapat warna tetap di grafik; sisanya tampil abu-abu.

## Mock generator

```bash
npm run mock -- --version mix --rate 500 --exporters 3 --duration 300
```

| Opsi | Arti |
|---|---|
| `--version` | `5`, `9`, `ipfix`, atau `mix` |
| `--rate` | flow per detik pada jam puncak; lebih rendah di jam sepi |
| `--exporters` | jumlah router tiruan (`127.0.0.1`, `127.0.0.2`, …) |
| `--host`, `--port`, `--duration` | tujuan dan lama pengiriman |

## API

| Endpoint | Parameter |
|---|---|
| `GET /api/overview` | `range` (15m, 1h, 6h, 24h, 7d), `by` (direction, protocol, platform), `exporter` |
| `GET /api/platforms` | `range`, `ip` (cocok di src atau dst), `iface`, `exporter` |
| `GET /api/flows`, `/api/flows.csv` | `window` detik atau `from`/`to` epoch, `src`, `dst`, `ip`, `port`, `protocol`, `iface`, `platform`, `direction`, `exporter`, `limit`, `sort` |
| `GET /api/exporters`, `/api/filters`, `/api/health` | |
| `GET /api/live` | Server-Sent Events tiap 5 detik |

## Pengembangan

`npm run dev:collector`, `npm run dev:api`, dan `npm run dev:web` (Vite di port 5173). Uji dengan `npm test`. Rangkaian yang sama dapat dijalankan terhadap ClickHouse; perintah ini membuat ulang database `netflow_test`:

```bash
TEST_DB=clickhouse npm test
```
