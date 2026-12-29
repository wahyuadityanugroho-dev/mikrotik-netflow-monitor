# Pasang di Ubuntu dengan satu perintah

Diuji otomatis di Ubuntu 20.04 dan 24.04 (lihat tab **Actions**). Installer memasang Node.js, ClickHouse, Nginx dengan HTTPS dan password, serta dua layanan systemd yang menyala sendiri saat boot.

**Kebutuhan server:** RAM 2 GB atau lebih, ruang kosong 4 GB untuk pemasangan (di luar data flow), port 80 dan 443 belum dipakai, tanpa aaPanel. Server dengan RAM lebih kecil otomatis memakai SQLite, yang hanya cocok untuk trafik kecil.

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

| Pertanyaan | Isi |
|---|---|
| IP router MikroTik | IP yang mengirim NetFlow. Paket dari IP lain ditolak. |
| Prefix IP publik | Prefix milik jaringan Anda. Tanpa ini, trafik pelanggan ber-IP publik terbaca sebagai transit. |
| Domain | Untuk sertifikat Let's Encrypt. Boleh kosong; dashboard dibuka lewat `https://IP-server` dengan peringatan sertifikat, dan PWA belum bisa dipasang. |

Agar tidak ada pertanyaan sama sekali, isi lewat variabel:

```bash
curl -fsSL https://raw.githubusercontent.com/wahyuadityanugroho-dev/mikrotik-netflow-monitor/main/install.sh \
  | sudo ROUTER_IPS=192.0.2.1 LOCAL_NETWORKS=203.0.113.0/24 DOMAIN=flow.example.net bash
```

Di akhir, installer menampilkan alamat dashboard, password, dan perintah untuk MikroTik. Password juga tersimpan di `/root/netflow-login.txt`.

## Sesudah terpasang

| Keperluan | Perintah |
|---|---|
| Status | `systemctl status flow-collector flow-web` |
| Log | `journalctl -u flow-collector -u flow-web -f` |
| Ubah konfigurasi | edit `/etc/netflow/netflow.env`, lalu `sudo systemctl restart flow-collector flow-web` |
| Ubah pemetaan platform | edit `/etc/netflow/platforms.json` (dimuat ulang sendiri) |
| Pasang database ASN | taruh `GeoLite2-ASN.mmdb` di `/var/lib/netflow/`, dapat dibaca user `netflow` |
| Ganti password | `printf 'noc:%s\n' "$(openssl passwd -apr1)" \| sudo tee /etc/nginx/netflow.htpasswd` |
| Perbarui aplikasi | jalankan perintah pemasangan yang sama |
| Periksa paket router | `sudo tcpdump -ni any udp port 2055 -c 5` |

Pembaruan mempertahankan data, konfigurasi, dan password. Bila versi baru gagal berjalan, versi sebelumnya dipakai lagi.

Untuk melepas aplikasi, jalankan `sudo bash /opt/netflow/current/install.sh --uninstall`. Data dan konfigurasi tetap disimpan.

## Firewall

Bila UFW aktif, installer membuka 80 dan 443, serta UDP 2055 hanya untuk IP router. Bila UFW tidak aktif, installer tidak menyalakannya karena bisa memutus akses SSH. Untuk menyalakannya sendiri:

```bash
sudo ufw allow OpenSSH
sudo ufw allow 80,443/tcp
sudo ufw allow from 192.0.2.1 to any port 2055 proto udp
sudo ufw enable
```

Di VPS cloud, buka port yang sama di security group penyedia.

## Tentang Ubuntu 20.04

Dukungan standar Ubuntu 20.04 berakhir pada Mei 2025, sehingga server tidak lagi mendapat perbaikan keamanan kecuali memakai Ubuntu Pro (ESM, gratis untuk pemakaian pribadi hingga 5 mesin). Untuk server baru, pilih 22.04 atau 24.04; perintah pemasangannya sama.
