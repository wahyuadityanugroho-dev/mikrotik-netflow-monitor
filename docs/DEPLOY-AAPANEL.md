# Deploy di Ubuntu + aaPanel

Contoh memakai nilai berikut; ganti sesuai server Anda.

| Nilai | Contoh |
|---|---|
| Folder aplikasi | `/www/wwwroot/netflow` |
| Domain dashboard | `flow.example.net` |
| IP server | `192.0.2.10` |
| IP router MikroTik | `192.0.2.1` |

Alurnya: router mengirim UDP 2055 ke `flow-collector`, yang menulis ke ClickHouse. `flow-web` membaca ClickHouse dan hanya mendengarkan di `127.0.0.1:3055`; Nginx yang membukanya ke pengguna.

## 1. Siapkan Node.js dan PM2

1. aaPanel > **App Store**: pasang **Nginx** dan **Node.js version manager**.
2. Di Node.js version manager, pasang Node **22.13 atau lebih baru** (disarankan LTS) dan jadikan versi command line.
3. Buka **Terminal** aaPanel:

```bash
node -v            # harus v22.13+
npm install -g pm2
```

Bila `node` tidak ditemukan, tambahkan foldernya ke PATH: `export PATH=/www/server/nodejs/v22.x.x/bin:$PATH` (sesuaikan versinya).

## 2. Pasang ClickHouse

aaPanel tidak menyediakan ClickHouse, jadi pasang dari repositori resminya:

```bash
apt-get install -y apt-transport-https ca-certificates curl gnupg
curl -fsSL https://packages.clickhouse.com/rpm/lts/repodata/repomd.xml.key \
  | gpg --dearmor -o /usr/share/keyrings/clickhouse-keyring.gpg
echo "deb [signed-by=/usr/share/keyrings/clickhouse-keyring.gpg arch=$(dpkg --print-architecture)] https://packages.clickhouse.com/deb stable main" \
  > /etc/apt/sources.list.d/clickhouse.list
apt-get update && apt-get install -y clickhouse-server clickhouse-client
systemctl enable --now clickhouse-server
```

Installer meminta password untuk user `default`; simpan. ClickHouse secara bawaan hanya mendengarkan di localhost, biarkan begitu.

Buat database dan user khusus aplikasi (`clickhouse-client --password`, lalu):

```sql
CREATE DATABASE IF NOT EXISTS netflow;
CREATE USER netflow IDENTIFIED BY 'password-kuat-anda';
GRANT ALL ON netflow.* TO netflow;
GRANT ALL ON netflow_test.* TO netflow;   -- untuk uji di langkah 3
```

Bila muncul `Not enough privileges`, aktifkan dulu `<access_management>1</access_management>` untuk user `default` di `/etc/clickhouse-server/users.xml`, lalu ulangi.

> **RAM kecil atau lab?** Lewati langkah ini dan pakai `DB_DRIVER=sqlite`. SQLite cocok sampai kira-kira ratusan flow per detik. Di atas itu, atau untuk riwayat panjang, pakai ClickHouse.

## 3. Pasang aplikasi

Repositori ini private, jadi server butuh izin baca. Buat *deploy key* khusus server ini:

```bash
apt-get install -y git
mkdir -p ~/.ssh && chmod 700 ~/.ssh
ssh-keygen -t ed25519 -f ~/.ssh/netflow_deploy -N "" -C "netflow-server"
cat >> ~/.ssh/config <<'EOF'
Host github-netflow
    HostName github.com
    User git
    IdentityFile ~/.ssh/netflow_deploy
    IdentitiesOnly yes
EOF
chmod 600 ~/.ssh/config
cat ~/.ssh/netflow_deploy.pub
```

Salin baris yang tampil ke GitHub: **Settings** repositori > **Deploy keys** > **Add deploy key**. Biarkan *Allow write access* tidak dicentang. Lalu:

```bash
git clone git@github-netflow:wahyuadityanugroho-dev/mikrotik-netflow-monitor.git /www/wwwroot/netflow
```

Tanpa Git, unggah folder proyek lewat **Files** di aaPanel, tanpa `node_modules`, `dist`, `data`, dan `.env`.

Kemudian pasang dan bangun:

```bash
cd /www/wwwroot/netflow
npm ci
npm run build
cp .env.example .env
chmod 600 .env
nano .env
```

Yang wajib disesuaikan:

| Variabel | Isi |
|---|---|
| `CLICKHOUSE_PASSWORD` | password dari langkah 2 |
| `ALLOWED_EXPORTERS` | IP router, misalnya `192.0.2.1` (pisahkan dengan koma) |
| `LOCAL_NETWORKS` | **semua prefix milik jaringan Anda, termasuk IP publik pelanggan** |

`LOCAL_NETWORKS` paling sering terlewat pada jaringan non-NAT. Bila IP publik pelanggan tidak didaftarkan, trafiknya terbaca sebagai *transit*, bukan In/Out.

Buat skema database:

```bash
npm run migrate
```

Pastikan aplikasi cocok dengan versi ClickHouse di server ini. Uji berikut hanya menyentuh database terpisah bernama `netflow_test`, yang dibuat ulang setiap kali dijalankan:

```bash
TEST_DB=clickhouse npm test
```

Hasilnya harus `fail 0`.

## 4. Database ASN (disarankan)

Tanpa database ini, platform dikenali dari prefix di `config/platforms.json` saja, dan platform yang hanya didaftarkan lewat ASN (AWS, Tencent, Alibaba, Google Cloud) masuk ke Lainnya.

1. Buat akun gratis di [maxmind.com](https://www.maxmind.com/en/geolite2/signup) dan buat license key.
2. Unduh **GeoLite2 ASN** format `.mmdb`.
3. Taruh sebagai `/www/wwwroot/netflow/data/GeoLite2-ASN.mmdb`.

Collector memuat berkas baru dalam satu menit tanpa restart. Untuk pembaruan berkala, pasang `geoipupdate` dan arahkan `DatabaseDirectory` ke folder `data`.

## 5. Jalankan dengan PM2

```bash
echo -e "net.core.rmem_max = 16777216\nnet.core.netdev_max_backlog = 5000" > /etc/sysctl.d/99-netflow.conf
sysctl --system

cd /www/wwwroot/netflow
pm2 start ecosystem.config.js
pm2 save
pm2 startup      # jalankan perintah yang ditampilkannya
pm2 install pm2-logrotate
```

```bash
pm2 status
pm2 logs flow-collector --lines 20
curl -s http://127.0.0.1:3055/api/health
```

Aplikasi tidak perlu didaftarkan lagi di menu *Node project* aaPanel. Pilih salah satu saja, jangan keduanya.

## 6. Nginx reverse proxy dan password

Dashboard **tidak punya login sendiri** dan berisi riwayat koneksi pelanggan. Lindungi di Nginx.

1. **Website > Add site**: domain `flow.example.net`, PHP `Static`, tanpa database.
2. Buat berkas password:

```bash
mkdir -p /www/server/pass
printf 'noc:%s\n' "$(openssl passwd -apr1)" > /www/server/pass/netflow.pass
chown root:www /www/server/pass/netflow.pass && chmod 640 /www/server/pass/netflow.pass
```

3. Buka **Website > flow.example.net > Config** dan tempel isi [`deploy/nginx-aapanel.conf`](../deploy/nginx-aapanel.conf) ke dalam blok `server { }`. Bila sudah ada `location /` atau `location ^~ /`, hapus agar tidak ganda.
4. Simpan, lalu uji: `nginx -t`.
5. **SSL > Let's Encrypt**: terbitkan sertifikat dan aktifkan *Force HTTPS*. HTTPS juga syarat untuk memasang PWA dan mencegah layar NOC tertidur.

Live feed memakai SSE, bukan WebSocket. Yang penting adalah `proxy_buffering off` di `/api/live`; header WebSocket tersedia sebagai komentar di berkas yang sama.

## 7. Firewall

Buka UDP 2055 **hanya** untuk IP router. NetFlow tidak punya autentikasi, sehingga siapa pun yang bisa mengirim ke port ini bisa memalsukan data.

```bash
ufw allow from 192.0.2.1 to any port 2055 proto udp comment 'NetFlow MikroTik core'
ufw status numbered
```

- Ulangi untuk setiap router. Jangan memakai `ufw allow 2055/udp`.
- Lewat aaPanel: **Security > Firewall > Add rule**, protokol UDP, port 2055, sumber *Specify IP*.
- Port 3055, 8123, dan 9000 jangan dibuka.
- Di VPS cloud, tambahkan aturan yang sama di security group penyedia.

## 8. Konfigurasi MikroTik (RouterOS v7)

```routeros
/ip traffic-flow set enabled=yes interfaces=all active-flow-timeout=1m inactive-flow-timeout=15s
/ip traffic-flow target add dst-address=192.0.2.10 port=2055 version=9
```

- `active-flow-timeout=1m` penting. Bawaannya 30 menit, sehingga unduhan panjang baru tercatat sekaligus dan muncul sebagai lonjakan palsu.
- IP sumber paket adalah IP router pada jalur menuju server. IP inilah yang harus ada di UFW dan `ALLOWED_EXPORTERS`.
- Trafik yang diteruskan switch chip (L3 HW offloading pada CRS3xx/CCR2xxx, bridge hardware offload) tidak melewati CPU dan tidak tercatat.
- Bila `packet-sampling` diaktifkan, isi `SAMPLING_RATE` di `.env` agar volume dikalikan kembali.
- Nomor ifIndex dapat dicocokkan ke nama interface dengan `/interface print oid` (angka terakhir OID).

## 9. Verifikasi UDP masuk

Periksa berurutan; langkah pertama yang gagal menunjukkan letak masalahnya.

| Periksa | Perintah | Hasil yang benar |
|---|---|---|
| Paket sampai di server | `tcpdump -ni any udp port 2055 -c 5` | paket dari IP router |
| Collector mendengarkan | `ss -lunp \| grep 2055` | proses `node` |
| Collector menerima | `pm2 logs flow-collector` | `Exporter baru terdeteksi` |
| Data tersimpan | `clickhouse-client -u netflow --password -q "SELECT count(), max(ts) FROM netflow.flows"` | jumlah bertambah |
| Paket tidak hilang | `nstat -az UdpRcvbufErrors` | tetap 0 |

`tcpdump` melihat paket sebelum firewall. Bila paket terlihat di sana tetapi collector diam, periksa UFW dan `ALLOWED_EXPORTERS` (log mencatat IP yang ditolak).

Menguji tanpa router (tambahkan `127.0.0.1` ke `ALLOWED_EXPORTERS` selama pengujian):

```bash
npm run mock -- --rate 200 --duration 120
```

Data uji tersimpan dengan exporter `127.0.0.1` (dan `127.0.0.2` dst. bila memakai `--exporters`). Untuk mengosongkan semuanya sebelum produksi:

```bash
pm2 stop flow-collector
for t in flows traffic_1m conversations_5m exporters; do
  clickhouse-client -u netflow --password 'password-kuat-anda' -q "TRUNCATE TABLE netflow.$t"
done
pm2 start flow-collector
```

## Pembaruan aplikasi

```bash
cd /www/wwwroot/netflow
git pull
npm ci && npm run build && npm run migrate
pm2 reload ecosystem.config.js
```

## Masalah umum

| Gejala | Penyebab dan tindakan |
|---|---|
| "Tanpa template" terus naik | Template v9/IPFIX tidak sampai. Turunkan `v9-template-refresh` pada target, atau pakai `version=5`. |
| Semua trafik berarah Transit | `LOCAL_NETWORKS` belum memuat prefix pelanggan. Hanya berlaku untuk flow baru. |
| Volume dua kali lipat | Dua router di jalur yang sama mengirim flow. Pilih satu router di filter. |
| Log "Buffer UDP dibatasi kernel" | Terapkan `99-netflow.conf` (langkah 5), lalu `pm2 restart flow-collector`. |
| Log "Buffer penuh, flow dibuang" | Database mati atau terlalu lambat. Periksa `systemctl status clickhouse-server`. |
| Bacaan langsung di header tidak muncul | `proxy_buffering off` belum aktif untuk `/api/live`. |
