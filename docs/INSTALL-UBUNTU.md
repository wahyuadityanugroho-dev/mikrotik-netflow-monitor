# Pasang di Ubuntu dengan satu perintah

Diuji otomatis di Ubuntu 20.04 dan 24.04 (lihat tab **Actions**). Installer bertanya dulu, menampilkan ringkasan, dan baru memasang setelah Anda setuju. Yang dipasang: Node.js, ClickHouse, dan dua layanan systemd yang menyala sendiri saat boot. Nginx hanya dipasang bila Anda memilih akses langsung.

**Kebutuhan server:** RAM 2 GB atau lebih dan ruang kosong 4 GB untuk pemasangan (di luar data flow). Pada RAM lebih kecil, installer menyarankan SQLite, yang hanya cocok untuk trafik kecil.

## Pasang

### Bila repositori public

```bash
curl -fsSL https://raw.githubusercontent.com/wahyuadityanugroho-dev/mikrotik-netflow-monitor/main/install.sh | sudo bash
```

### Bila repositori private

Server perlu token baca. Buat di GitHub: **Settings > Developer settings > Fine-grained tokens**, pilih repositori ini saja, izin **Contents: Read-only**. Lalu tempel satu baris ini dan masukkan token saat diminta (tidak tampil di layar):

```bash
read -rsp 'Token GitHub: ' GITHUB_TOKEN; export GITHUB_TOKEN; curl -fsSL -H "Authorization: Bearer $GITHUB_TOKEN" https://raw.githubusercontent.com/wahyuadityanugroho-dev/mikrotik-netflow-monitor/main/install.sh | sudo --preserve-env=GITHUB_TOKEN bash
```

Token tidak disimpan di server oleh installer.

### Dari folder yang sudah diunggah

```bash
sudo bash install.sh
```

## Pertanyaan yang muncul

Tekan Enter untuk memakai nilai yang disarankan. Jawaban yang salah format ditolak dengan penjelasan, lalu ditanyakan lagi.

| Pertanyaan | Isi |
|---|---|
| Nama aplikasi | Tampil di header, judul tab, layar NOC, dan ikon PWA. |
| Cara membuka dashboard | **1** lewat aaPanel/proxy di server lain, **2** lewat aaPanel di server ini, **3** langsung dengan Nginx dan HTTPS sendiri. |
| Domain | Domain dashboard, misalnya `netflow.kantor.id`. Boleh kosong. |
| IP server proxy (pilihan 1) | IP aaPanel seperti yang terlihat dari server NetFlow. IP lain ditolak, jadi tambahkan juga IP monitor NOC bila ingin membuka langsung tanpa proxy. |
| Port dashboard | Bawaan 3055. |
| Username dan password | Login dashboard. Password kosong berarti dibuatkan otomatis. |
| IP MikroTik | IP yang mengirim NetFlow. Paket dari IP lain ditolak. |
| Port NetFlow | Bawaan UDP 2055. |
| Prefix IP publik | Prefix publik milik jaringan Anda. IP private sudah termasuk; kosongkan bila tidak punya. |
| Database dan retensi | ClickHouse atau SQLite, dan lama penyimpanan data mentah. |

Di akhir, installer menampilkan target URL untuk aaPanel dan perintah MikroTik dengan IP yang sudah terisi. Bila password Anda ketik sendiri atau baru dibuatkan, installer juga menawarkan memeriksa apakah flow sudah masuk.

Untuk memasang tanpa pertanyaan, isi lewat variabel (daftarnya di awal `install.sh`):

```bash
sudo APP_NAME="NOC Kantor" ACCESS=proxy PROXY_IPS=192.168.1.5 DOMAIN=netflow.kantor.id ROUTER_IPS=192.168.1.1 bash install.sh </dev/null
```

## Membuka lewat aaPanel

```
Browser --HTTPS--> aaPanel (domain, SSL) --HTTP--> server NetFlow:3055 <--UDP 2055-- MikroTik
```

1. Arahkan DNS domain ke server aaPanel.
2. Dari server aaPanel, pastikan server NetFlow terjangkau. Hasilnya harus `{"ok":true}`:

   ```bash
   curl http://IP-SERVER-NETFLOW:3055/api/health
   ```

3. **Website > Add site**: isi domain, PHP `Static`, tanpa database.
4. Buka situs itu > **Reverse proxy > Add**: Target URL `http://IP-SERVER-NETFLOW:3055`, Sent domain `$host`, cache mati.
5. **SSL > Let's Encrypt**, lalu aktifkan *Force HTTPS*. HTTPS yang tepercaya diperlukan untuk memasang PWA.

Bila aaPanel berada di internet sementara server NetFlow di jaringan lokal, keduanya perlu dihubungkan dengan VPN (misalnya WireGuard di MikroTik). Isi IP VPN aaPanel sebagai IP proxy. Jangan membuka port 3055 ke internet, karena lalu lintasnya HTTP tanpa enkripsi.

| Gejala | Penyebab |
|---|---|
| `403 IP ini tidak diizinkan` | IP proxy yang terlihat server berbeda dari yang diisi. Perbaiki `WEB_ALLOWED_IPS` di `/etc/netflow/netflow.env`, lalu restart `flow-web`. |
| `502 Bad Gateway` | aaPanel tidak bisa mencapai server NetFlow. Ulangi langkah 2 dan periksa firewall. |
| Login diminta terus | Matikan *Access restriction* di situs aaPanel; aplikasi sudah punya login sendiri. |

## Sesudah terpasang

| Keperluan | Perintah |
|---|---|
| Status | `systemctl status flow-collector flow-web` |
| Log | `journalctl -u flow-collector -u flow-web -f` |
| Ubah konfigurasi | edit `/etc/netflow/netflow.env`, lalu `sudo systemctl restart flow-collector flow-web` |
| Ubah pemetaan platform | edit `/etc/netflow/platforms.json` (dimuat ulang sendiri) |
| Pasang database ASN | taruh `GeoLite2-ASN.mmdb` di `/var/lib/netflow/`, dapat dibaca user `netflow` |
| Ganti password, IP proxy, atau jawaban lain | jalankan installer lagi, lalu jawab `t` saat ditawari memakai pengaturan lama |
| Perbarui aplikasi | jalankan perintah pemasangan yang sama, lalu Enter untuk memakai pengaturan lama |
| Periksa paket router | `sudo tcpdump -ni any udp port 2055 -c 5` |

Pembaruan mempertahankan data, konfigurasi, dan password. Bila versi baru gagal berjalan, versi sebelumnya dipakai lagi.

Untuk melepas aplikasi, jalankan `sudo bash /opt/netflow/current/install.sh --uninstall`. Data dan konfigurasi tetap disimpan.

## Firewall

Bila UFW aktif, installer menambah aturan untuk UDP NetFlow dari IP MikroTik dan port dashboard dari IP proxy (atau 80 dan 443 pada akses langsung). Bila UFW tidak aktif, installer tidak menyalakannya karena bisa memutus akses SSH; aplikasi tetap menolak IP di luar daftar. Untuk menyalakannya sendiri:

```bash
sudo ufw allow OpenSSH
sudo ufw allow from 192.168.1.5 to any port 3055 proto tcp   # IP aaPanel
sudo ufw allow from 192.168.1.1 to any port 2055 proto udp   # IP MikroTik
sudo ufw enable
```

Di VPS cloud, buka port yang sama di security group penyedia.

## Tentang Ubuntu 20.04

Dukungan standar Ubuntu 20.04 berakhir pada Mei 2025, sehingga server tidak lagi mendapat perbaikan keamanan kecuali memakai Ubuntu Pro (ESM, gratis untuk pemakaian pribadi hingga 5 mesin). Untuk server baru, pilih 22.04 atau 24.04; perintah pemasangannya sama.
