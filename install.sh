#!/usr/bin/env bash
# Installer NetFlow Monitor untuk Ubuntu 20.04, 22.04, dan 24.04.
# Aman dijalankan ulang: memperbarui aplikasi tanpa mengubah data dan konfigurasi.
#
#   sudo ./install.sh               pasang atau perbarui
#   sudo ./install.sh --uninstall   lepas aplikasi (data dan konfigurasi disimpan)
#
# Semua pertanyaan bisa dijawab lewat variabel lingkungan:
#   ROUTER_IPS      IP router pengirim NetFlow, dipisah koma
#   LOCAL_NETWORKS  prefix publik milik jaringan Anda, dipisah koma
#   DOMAIN          domain dashboard; memakai sertifikat Let's Encrypt
#   DB              clickhouse atau sqlite (bawaan: dipilih sesuai server)
#   REF             branch atau tag yang dipasang (bawaan: main)
#   GITHUB_TOKEN    token baca, hanya bila repositori private
set -Eeuo pipefail

REPO=wahyuadityanugroho-dev/mikrotik-netflow-monitor
REF=${REF:-main}
BASE=/opt/netflow
CONF=/etc/netflow
ENV_FILE=$CONF/netflow.env
DATA=/var/lib/netflow
LOGIN_FILE=/root/netflow-login.txt
SITE=/etc/nginx/sites-available/netflow
HTPASSWD=/etc/nginx/netflow.htpasswd
ACME_ROOT=/var/www/netflow-acme
NODE_CHANNEL=latest-v24.x
PRIVATE_NETS=10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,100.64.0.0/10,fc00::/7
WARNINGS=()
TMP=

say()  { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
note() { printf '    %s\n' "$*"; }
warn() { WARNINGS+=("$*"); printf '\033[1;33m    Perhatian: %s\033[0m\n' "$*"; }
die()  { printf '\n\033[1;31mGagal: %s\033[0m\n' "$*" >&2; exit 1; }
trap 'printf "\n\033[1;31mGagal pada baris %s: %s\033[0m\nPerbaiki penyebabnya, lalu jalankan perintah yang sama lagi.\n" "$LINENO" "$BASH_COMMAND" >&2' ERR
trap '[[ -z $TMP ]] || rm -rf "$TMP"' EXIT

apt_get() {
  DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a apt-get -qq -o DPkg::Lock::Timeout=300 \
    -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold "$@" >/dev/null
}
fetch() { curl -fsSL --retry 5 --retry-delay 2 --connect-timeout 20 "$@"; }
get_env() { [[ ! -f $ENV_FILE ]] || sed -n "s/^$1=//p" "$ENV_FILE" | tail -1; }
set_env() {
  if grep -q "^$1=" "$ENV_FILE"; then sed -i "s|^$1=.*|$1=$2|" "$ENV_FILE"; else echo "$1=$2" >>"$ENV_FILE"; fi
}
# Skrip bisa datang dari pipa, jadi jawaban dibaca langsung dari terminal.
has_tty() { { : </dev/tty; } 2>/dev/null; }
ask() { # variabel, pertanyaan
  [[ -z ${!1:-} ]] || return 0
  has_tty || return 0
  printf '\n%s\n> ' "$2" >/dev/tty
  read -r "${1?}" </dev/tty || true
}
trim() { tr -d '[:space:]' <<<"$1"; }
valid_list() { # daftar IP/CIDR dipisah koma
  local item o
  local -a items
  IFS=, read -ra items <<<"$1"
  for item in "${items[@]}"; do
    if [[ $item =~ ^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})(/([0-9]|[12][0-9]|3[0-2]))?$ ]]; then
      for o in "${BASH_REMATCH[@]:1:4}"; do ((10#$o <= 255)) || return 1; done
    elif ! [[ $item =~ ^[0-9a-fA-F:]*:[0-9a-fA-F:]+(/([0-9]{1,2}|1[01][0-9]|12[0-8]))?$ || $item =~ ^[0-9a-fA-F:]+::(/([0-9]{1,2}|1[01][0-9]|12[0-8]))?$ ]]; then
      return 1
    fi
  done
}
ask_list() { # variabel, pertanyaan
  local from_env=${!1:-}
  while :; do
    ask "$1" "$2"
    printf -v "$1" '%s' "$(trim "${!1:-}")"
    [[ -n ${!1} ]] || return 0
    valid_list "${!1}" && return 0
    [[ -z $from_env ]] && has_tty || die "$1 tidak valid: ${!1}"
    printf 'Bukan IP atau CIDR yang valid, coba lagi.\n' >/dev/tty
    printf -v "$1" ''
  done
}

uninstall() {
  say "Melepas NetFlow Monitor"
  systemctl disable --now flow-web flow-collector 2>/dev/null || true
  rm -f /etc/systemd/system/flow-{web,collector}.service /etc/sysctl.d/99-netflow.conf
  systemctl daemon-reload
  rm -f /etc/nginx/sites-enabled/netflow "$SITE" "$HTPASSWD"
  if systemctl is-active -q nginx && nginx -t 2>/dev/null; then systemctl reload nginx; fi
  rm -rf "$BASE"
  note "Aplikasi dilepas. Yang sengaja disimpan: $CONF, $DATA, dan database ClickHouse \"netflow\"."
  note "ClickHouse, Nginx, dan aturan UFW tidak dihapus karena mungkin dipakai layanan lain."
}

preflight() {
  [[ $EUID -eq 0 ]] || die "Jalankan sebagai root (pakai sudo)."
  [[ -r /etc/os-release ]] || die "Sistem operasi tidak dikenali."
  # shellcheck disable=SC1091
  . /etc/os-release
  [[ ${ID:-} == ubuntu ]] || die "Installer ini untuk Ubuntu; sistem ini ${PRETTY_NAME:-tidak dikenal}."
  case $VERSION_ID in
    20.04) warn "Dukungan standar Ubuntu 20.04 sudah berakhir. Aktifkan Ubuntu Pro (ESM) atau rencanakan upgrade ke 22.04/24.04." ;;
    22.04 | 24.04) ;;
    *) warn "Installer belum diuji di Ubuntu $VERSION_ID." ;;
  esac
  case $(dpkg --print-architecture) in
    amd64) NODE_ARCH=x64 ;;
    arm64) NODE_ARCH=arm64 ;;
    *) die "Arsitektur $(dpkg --print-architecture) tidak didukung." ;;
  esac
  [[ -d /run/systemd/system ]] || die "systemd tidak berjalan di sistem ini."
  [[ ! -d /www/server/panel ]] || die "Server ini memakai aaPanel. Ikuti docs/DEPLOY-AAPANEL.md agar Nginx tidak bentrok."
  local port owner
  for port in 80 443; do
    owner=$(ss -Hltnp "sport = :$port" 2>/dev/null | grep -o 'users:(("[^"]*"' | cut -d'"' -f2 | sort -u | head -1 || true)
    [[ -z $owner || $owner == nginx ]] || die "Port $port dipakai oleh $owner. Hentikan layanan itu dulu; dashboard memerlukan port 80 dan 443."
  done
  local free_mb
  free_mb=$(df -Pm /var | awk 'NR==2{print $4}')
  ((free_mb >= 4000)) || die "Ruang kosong di /var hanya ${free_mb} MB; dibutuhkan minimal 4 GB."

  RAM_MB=$(awk '/MemTotal/{print int($2/1024)}' /proc/meminfo)
  local current; current=$(get_env DB_DRIVER)
  DB=${DB:-$current}
  if [[ -z $DB ]]; then
    DB=clickhouse
    if ((RAM_MB < 1800)); then
      DB=sqlite; warn "RAM ${RAM_MB} MB terlalu kecil untuk ClickHouse; dipakai SQLite, yang hanya cocok untuk trafik kecil."
    elif [[ $NODE_ARCH == x64 ]] && ! grep -qw sse4_2 /proc/cpuinfo; then
      DB=sqlite; warn "CPU tidak mendukung SSE4.2 yang disyaratkan ClickHouse; dipakai SQLite."
    fi
  fi
  [[ $DB == clickhouse || $DB == sqlite ]] || die "DB harus clickhouse atau sqlite."
}

questions() {
  DOMAIN=${DOMAIN:-}; ROUTER_IPS=${ROUTER_IPS:-}; LOCAL_NETWORKS=${LOCAL_NETWORKS:-}
  if [[ ! -f $ENV_FILE ]]; then
    ask_list ROUTER_IPS "IP router MikroTik yang mengirim NetFlow (pisahkan dengan koma):"
    ask_list LOCAL_NETWORKS "Prefix IP PUBLIK milik jaringan Anda, misalnya 203.0.113.0/24. IP private sudah termasuk. Kosongkan bila tidak ada:"
    ask DOMAIN "Domain yang sudah mengarah ke server ini, untuk sertifikat Let's Encrypt (dengan mengisinya Anda menyetujui ketentuan layanannya). Kosongkan untuk akses lewat IP:"
  else
    [[ -z $ROUTER_IPS ]] || ask_list ROUTER_IPS ""
    [[ -z $LOCAL_NETWORKS ]] || ask_list LOCAL_NETWORKS ""
    [[ -n $DOMAIN ]] || DOMAIN=$(cat "$CONF/domain" 2>/dev/null || true)
  fi
  DOMAIN=$(trim "$DOMAIN")
  [[ -z $DOMAIN || $DOMAIN =~ ^([A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z]{2,}$ ]] || die "Domain tidak valid: $DOMAIN"
}

install_packages() {
  say "Memasang paket dasar dan Nginx"
  apt_get update
  apt_get install -y ca-certificates curl gnupg openssl xz-utils nginx
  systemctl enable -q --now nginx
  id netflow &>/dev/null || useradd --system --home-dir "$DATA" --shell /usr/sbin/nologin netflow
  install -d -m 755 "$BASE" "$BASE/releases"
  install -d -m 750 -o root -g netflow "$CONF"
  install -d -m 750 -o netflow -g netflow "$DATA"
}

install_node() {
  # Node dipasang terpisah di /opt/netflow agar tidak mengganggu Node lain di server.
  local url="https://nodejs.org/dist/$NODE_CHANNEL" line name
  line=$(fetch "$url/SHASUMS256.txt" | grep "linux-$NODE_ARCH.tar.xz") || die "Daftar rilis Node.js tidak dapat diambil."
  name=$(awk '{print $2}' <<<"$line")
  if [[ $(readlink "$BASE/node" || true) == "$BASE/${name%.tar.xz}" ]]; then return; fi
  say "Memasang ${name%.tar.xz}"
  fetch -o "$TMP/$name" "$url/$name"
  (cd "$TMP" && sha256sum -c --quiet <<<"$line") || die "Checksum Node.js tidak cocok."
  rm -rf "${BASE:?}/${name%.tar.xz}"
  tar -xJf "$TMP/$name" -C "$BASE" --no-same-owner
  local old; old=$(readlink "$BASE/node" || true)
  ln -sfn "$BASE/${name%.tar.xz}" "$BASE/node"
  OLD_NODE=$old
}

install_clickhouse() {
  [[ $DB == clickhouse ]] || return 0
  say "Memasang ClickHouse (beberapa ratus MB)"
  local fresh=0 pass sha
  if ! dpkg -s clickhouse-server &>/dev/null; then
    fresh=1
    fetch https://packages.clickhouse.com/rpm/lts/repodata/repomd.xml.key | gpg --batch --yes --dearmor -o /usr/share/keyrings/clickhouse-keyring.gpg
    echo "deb [signed-by=/usr/share/keyrings/clickhouse-keyring.gpg arch=$(dpkg --print-architecture)] https://packages.clickhouse.com/deb stable main" >/etc/apt/sources.list.d/clickhouse.list
    apt_get update
    apt_get install -y clickhouse-server clickhouse-client
  fi
  install -d -m 755 /etc/clickhouse-server/users.d /etc/clickhouse-server/config.d
  if ((fresh)); then
    # Hanya pada instalasi baru: kunci user default dan matikan log internal yang boros disk.
    sha=$(openssl rand -hex 24 | tr -d '\n' | tee "$CONF/clickhouse-default-password" | sha256sum | cut -d' ' -f1)
    chmod 600 "$CONF/clickhouse-default-password"
    rm -f /etc/clickhouse-server/users.d/default-password.xml
    cat >/etc/clickhouse-server/users.d/netflow-default.xml <<EOF
<clickhouse><users><default><password remove="1"/><password_sha256_hex>$sha</password_sha256_hex></default></users></clickhouse>
EOF
    cat >/etc/clickhouse-server/config.d/netflow.xml <<'EOF'
<clickhouse>
    <max_server_memory_usage_to_ram_ratio>0.6</max_server_memory_usage_to_ram_ratio>
    <asynchronous_metric_log remove="1"/>
    <metric_log remove="1"/>
    <trace_log remove="1"/>
    <text_log remove="1"/>
    <processors_profile_log remove="1"/>
</clickhouse>
EOF
    chown clickhouse:clickhouse /etc/clickhouse-server/users.d/netflow-default.xml /etc/clickhouse-server/config.d/netflow.xml
    chmod 640 /etc/clickhouse-server/users.d/netflow-default.xml
  fi
  pass=$(get_env CLICKHOUSE_PASSWORD)
  [[ -n $pass ]] || pass=$(openssl rand -hex 24)
  CH_PASS=$pass
  sha=$(printf %s "$pass" | sha256sum | cut -d' ' -f1)
  cat >/etc/clickhouse-server/users.d/netflow.xml <<EOF
<clickhouse>
    <users>
        <netflow>
            <password_sha256_hex>$sha</password_sha256_hex>
            <networks><ip>127.0.0.1</ip><ip>::1</ip></networks>
            <profile>default</profile>
            <quota>default</quota>
            <grants><query>GRANT ALL ON netflow.*</query></grants>
        </netflow>
    </users>
</clickhouse>
EOF
  chown clickhouse:clickhouse /etc/clickhouse-server/users.d/netflow.xml
  chmod 640 /etc/clickhouse-server/users.d/netflow.xml
  systemctl enable -q clickhouse-server
  if ((fresh)); then systemctl restart clickhouse-server; else systemctl start clickhouse-server; fi
  local i
  for i in {1..60}; do
    if curl -fs -o /dev/null -H 'X-ClickHouse-User: netflow' -H "X-ClickHouse-Key: $pass" 'http://127.0.0.1:8123/?query=SELECT%201'; then return 0; fi
    sleep 1
  done
  die "ClickHouse tidak menjawab setelah 60 detik. Lihat: journalctl -u clickhouse-server -n 50"
}

get_source() {
  local self=${BASH_SOURCE[0]:-} dir
  install -d "$TMP/src"
  dir=$([[ -n $self && -f $self ]] && cd "$(dirname "$self")" && pwd || true)
  if [[ -n $dir && -f $dir/ecosystem.config.js && -d $dir/src/collector ]]; then
    say "Memakai kode dari $dir"
    tar -C "$dir" --exclude=./node_modules --exclude=./dist --exclude=./frontend/dist --exclude=./frontend/node_modules --exclude=./data --exclude=./.env --exclude=./.git -cf - . | tar -C "$TMP/src" -xf -
  else
    say "Mengunduh aplikasi ($REPO, $REF)"
    local -a auth=()
    if [[ -n ${GITHUB_TOKEN:-} ]]; then
      (umask 077; printf 'Authorization: Bearer %s\n' "$GITHUB_TOKEN" >"$TMP/auth")
      auth=(-H "@$TMP/auth")
    fi
    fetch "${auth[@]}" -o "$TMP/app.tar.gz" "https://api.github.com/repos/$REPO/tarball/$REF" \
      || die "Kode tidak dapat diunduh. Bila repositori private, sertakan GITHUB_TOKEN yang punya izin baca (Contents: Read)."
    rm -f "$TMP/auth"
    tar -xzf "$TMP/app.tar.gz" -C "$TMP/src" --strip-components=1 --no-same-owner
  fi
}

build_app() {
  get_source
  say "Membangun aplikasi"
  RELEASE=$BASE/releases/$(date +%Y%m%d-%H%M%S)
  mv "$TMP/src" "$RELEASE"
  chown -R netflow:netflow "$RELEASE"
  chmod 755 "$RELEASE"
  install -d -o netflow -g netflow "$TMP/home"
  chmod 711 "$TMP"
  local log=$TMP/build.log
  # Dibangun di folder baru: bila gagal, versi yang sedang berjalan tidak tersentuh.
  if ! (cd "$RELEASE" && runuser -u netflow -- env -i HOME="$TMP/home" PATH="$BASE/node/bin:/usr/bin:/bin" \
    bash -c 'npm ci --no-audit --no-fund && npm run build && npm prune --omit=dev --no-audit --no-fund') >"$log" 2>&1; then
    tail -30 "$log" >&2
    rm -rf "$RELEASE"
    die "Build aplikasi gagal. Versi sebelumnya (bila ada) tetap berjalan."
  fi
  chown -R root:root "$RELEASE"
}

write_config() {
  say "Menulis konfigurasi"
  [[ -f $CONF/platforms.json ]] || install -m 640 -g netflow "$RELEASE/config/platforms.json" "$CONF/platforms.json"
  if [[ ! -f $ENV_FILE ]]; then
    install -m 640 -g netflow /dev/null "$ENV_FILE"
    cat >"$ENV_FILE" <<EOF
# Setelah mengubah berkas ini: sudo systemctl restart flow-collector flow-web
# Penjelasan semua variabel ada di .env.example pada repositori.
NODE_ENV=production
LOG_LEVEL=info
DB_DRIVER=$DB
CLICKHOUSE_URL=http://127.0.0.1:8123
CLICKHOUSE_DATABASE=netflow
CLICKHOUSE_USER=netflow
CLICKHOUSE_PASSWORD=
SQLITE_PATH=$DATA/netflow.db
RAW_RETENTION_DAYS=7
ROLLUP_RETENTION_DAYS=90
COLLECTOR_HOST=0.0.0.0
COLLECTOR_PORT=2055
ALLOWED_EXPORTERS=
LOCAL_NETWORKS=$PRIVATE_NETS
SAMPLING_RATE=1
PLATFORMS_FILE=$CONF/platforms.json
ASN_DB_FILE=$DATA/GeoLite2-ASN.mmdb
WEB_HOST=127.0.0.1
WEB_PORT=3055
EOF
  fi
  set_env DB_DRIVER "$DB"
  [[ -z ${CH_PASS:-} ]] || set_env CLICKHOUSE_PASSWORD "$CH_PASS"
  [[ -z $ROUTER_IPS ]] || set_env ALLOWED_EXPORTERS "$ROUTER_IPS"
  [[ -z $LOCAL_NETWORKS ]] || set_env LOCAL_NETWORKS "$PRIVATE_NETS,$LOCAL_NETWORKS"
  ROUTER_IPS=$(get_env ALLOWED_EXPORTERS)
  [[ -n $ROUTER_IPS ]] || warn "IP router belum diisi, jadi paket dari semua IP diterima. Isi ALLOWED_EXPORTERS di $ENV_FILE, lalu restart flow-collector."
  UDP_PORT=$(get_env COLLECTOR_PORT)

  cat >/etc/sysctl.d/99-netflow.conf <<'EOF'
net.core.rmem_max = 16777216
net.core.netdev_max_backlog = 5000
EOF
  sysctl -q -p /etc/sysctl.d/99-netflow.conf 2>/dev/null || warn "Buffer UDP kernel tidak dapat dinaikkan (biasa terjadi di dalam container)."
}

start_services() {
  say "Menjalankan layanan"
  local after=network-online.target name script
  [[ $DB != clickhouse ]] || after+=" clickhouse-server.service"
  for name in collector web; do
    [[ $name == collector ]] && script=collector || script=api
    [[ $name == collector ]] || after+=" flow-collector.service"
    cat >"/etc/systemd/system/flow-$name.service" <<EOF
[Unit]
Description=NetFlow Monitor ($name)
Wants=network-online.target
After=$after
StartLimitIntervalSec=0

[Service]
User=netflow
Group=netflow
WorkingDirectory=$BASE/current
EnvironmentFile=$ENV_FILE
ExecStart=$BASE/node/bin/node dist/$script/index.js
Restart=always
RestartSec=3
TimeoutStopSec=20
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
ReadWritePaths=$DATA

[Install]
WantedBy=multi-user.target
EOF
  done
  PREVIOUS=$(readlink "$BASE/current" || true)
  ln -sfn "$RELEASE" "$BASE/current"
  systemctl daemon-reload
  systemctl enable -q flow-collector flow-web
  systemctl restart flow-collector flow-web
  if ! wait_healthy; then
    journalctl -u flow-collector -u flow-web -n 30 --no-pager >&2 || true
    if [[ -n $PREVIOUS && -d $PREVIOUS ]]; then
      ln -sfn "$PREVIOUS" "$BASE/current"
      systemctl restart flow-collector flow-web
      die "Versi baru tidak berjalan; dikembalikan ke versi sebelumnya."
    fi
    die "Aplikasi tidak berjalan. Log ada di atas."
  fi
  # Simpan versi aktif dan satu sebelumnya.
  find "$BASE/releases" -mindepth 1 -maxdepth 1 -type d ! -path "$RELEASE" ! -path "${PREVIOUS:-$RELEASE}" -exec rm -rf {} +
  [[ -z ${OLD_NODE:-} || $OLD_NODE == "$(readlink "$BASE/node")" ]] || rm -rf "$OLD_NODE"
}

wait_healthy() {
  local i
  for i in {1..45}; do
    if systemctl is-active -q flow-collector && systemctl is-active -q flow-web \
      && curl -fs -o /dev/null "http://127.0.0.1:$(get_env WEB_PORT)/api/health" \
      && [[ -n $(ss -Hlun "sport = :$UDP_PORT") ]]; then return 0; fi
    sleep 1
  done
  return 1
}

site_config() { # sertifikat, kunci, nama server
  local port; port=$(get_env WEB_PORT)
  local proxy="proxy_pass http://127.0.0.1:$port;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;"
  cat <<EOF
# Dibuat oleh install.sh dan ditulis ulang setiap kali installer dijalankan.
server {
    listen 80;
    server_name $3;
    location ^~ /.well-known/acme-challenge/ { root $ACME_ROOT; }
    location / { return 301 https://\$host\$request_uri; }
}
server {
    listen 443 ssl;
    server_name $3;
    ssl_certificate $1;
    ssl_certificate_key $2;
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_session_cache shared:netflow:2m;

    auth_basic "NetFlow Monitor";
    auth_basic_user_file $HTPASSWD;

    location / {
        $proxy
        proxy_read_timeout 60s;
    }
    # Live feed (SSE): buffering harus mati.
    location = /api/live {
        $proxy
        proxy_set_header Connection "";
        proxy_buffering off;
        gzip off;
        proxy_read_timeout 1h;
    }
    # Manifest dan ikon PWA diambil browser tanpa password.
    location = /manifest.webmanifest { auth_basic off; $proxy }
    location ^~ /icons/ { auth_basic off; $proxy }
}
EOF
}

reload_nginx() {
  ln -sfn "$SITE" /etc/nginx/sites-enabled/netflow
  nginx -t 2>"$TMP/nginx.log" || { cat "$TMP/nginx.log" >&2; die "Konfigurasi Nginx tidak valid."; }
  systemctl reload-or-restart nginx
}

setup_nginx() {
  say "Menyiapkan HTTPS dan password"
  SERVER_IP=$(ip -4 route get 1.1.1.1 2>/dev/null | grep -oP 'src \K\S+' || hostname -I | awk '{print $1}')
  if [[ ! -s $HTPASSWD ]]; then
    local pass; pass=$(openssl rand -hex 8)
    printf 'noc:%s\n' "$(openssl passwd -apr1 "$pass")" >"$HTPASSWD"
    (umask 077; printf 'User: noc\nPassword: %s\n' "$pass" >"$LOGIN_FILE")
  fi
  chown root:www-data "$HTPASSWD"; chmod 640 "$HTPASSWD"
  install -d -m 755 "$ACME_ROOT"

  local names="$SERVER_IP" ip sans="IP:$SERVER_IP"
  for ip in $(hostname -I); do
    [[ $ip != "$SERVER_IP" && $ip != *:* ]] && { names+=" $ip"; sans+=",IP:$ip"; }
  done
  if [[ -n $DOMAIN ]]; then names="$DOMAIN $names"; sans="DNS:$DOMAIN,$sans"; fi

  local crt=$CONF/tls.crt key=$CONF/tls.key
  if [[ ! -s $crt || ! -s $key ]]; then
    cat >"$TMP/ssl.cnf" <<EOF
[req]
distinguished_name = dn
x509_extensions = ext
prompt = no
[dn]
CN = ${DOMAIN:-$SERVER_IP}
[ext]
subjectAltName = $sans
basicConstraints = critical,CA:false
extendedKeyUsage = serverAuth
EOF
    openssl req -x509 -newkey rsa:2048 -nodes -days 825 -config "$TMP/ssl.cnf" -keyout "$key" -out "$crt" 2>/dev/null
    chmod 600 "$key"
  fi
  TRUSTED=0
  local le=/etc/letsencrypt/live/$DOMAIN
  if [[ -n $DOMAIN && ! -s $le/fullchain.pem ]]; then
    site_config "$crt" "$key" "$names" >"$SITE"
    reload_nginx
    apt_get install -y certbot
    open_firewall_web
    certbot certonly --webroot -w "$ACME_ROOT" -d "$DOMAIN" -n --agree-tos --register-unsafely-without-email >"$TMP/certbot.log" 2>&1 \
      || { tail -15 "$TMP/certbot.log" >&2; warn "Sertifikat Let's Encrypt gagal dibuat. Pastikan $DOMAIN mengarah ke server ini dan port 80 terbuka, lalu jalankan installer lagi."; }
  fi
  if [[ -n $DOMAIN && -s $le/fullchain.pem ]]; then
    crt=$le/fullchain.pem; key=$le/privkey.pem; TRUSTED=1
    install -d /etc/letsencrypt/renewal-hooks/deploy
    printf '#!/bin/sh\nsystemctl reload nginx\n' >/etc/letsencrypt/renewal-hooks/deploy/netflow-nginx
    chmod 755 /etc/letsencrypt/renewal-hooks/deploy/netflow-nginx
  fi
  [[ -z $DOMAIN ]] || echo "$DOMAIN" >"$CONF/domain"
  site_config "$crt" "$key" "$names" >"$SITE"
  reload_nginx
}

ufw_active() { command -v ufw >/dev/null && ufw status 2>/dev/null | grep -q '^Status: active'; }
open_firewall_web() { if ufw_active; then ufw allow 80,443/tcp comment 'NetFlow dashboard' >/dev/null; fi; }
setup_firewall() {
  if ! ufw_active; then
    # Tidak diaktifkan otomatis: bisa memutus SSH atau layanan lain di server ini.
    note "UFW tidak aktif dan dibiarkan begitu. Collector tetap menyaring paket berdasarkan IP router."
    return 0
  fi
  say "Menambah aturan UFW"
  open_firewall_web
  local ip; local -a ips
  IFS=, read -ra ips <<<"$ROUTER_IPS"
  for ip in "${ips[@]}"; do ufw allow from "$ip" to any port "$UDP_PORT" proto udp comment 'NetFlow router' >/dev/null; done
}

summary() {
  local host=${DOMAIN:-$SERVER_IP}
  say "Selesai. NetFlow Monitor sudah berjalan."
  cat <<EOF

  Dashboard   https://$host
  Layar NOC   https://$host/noc
$(sed 's/^/  /' "$LOGIN_FILE" 2>/dev/null || echo "  Login: password yang sudah Anda buat")
              (tersimpan di $LOGIN_FILE)
  Database    $DB

  Jalankan di MikroTik (RouterOS v7):
    /ip traffic-flow set enabled=yes interfaces=all active-flow-timeout=1m inactive-flow-timeout=15s
    /ip traffic-flow target add dst-address=$SERVER_IP port=$UDP_PORT version=9

  Log         journalctl -u flow-collector -u flow-web -f
  Konfigurasi $ENV_FILE
EOF
  if ((!TRUSTED)); then
    printf '\n  Browser akan memberi peringatan karena sertifikatnya dibuat sendiri. Agar PWA bisa dipasang,\n  jalankan ulang dengan DOMAIN=domain-anda atau percayai %s di komputer klien.\n' "$CONF/tls.crt"
  fi
  if ((${#WARNINGS[@]})); then
    printf '\n\033[1;33m  Perlu diperhatikan:\033[0m\n'
    printf '  - %s\n' "${WARNINGS[@]}"
  fi
  echo
}

main() {
  if [[ ${1:-} == --uninstall ]]; then
    [[ $EUID -eq 0 ]] || die "Jalankan sebagai root (pakai sudo)."
    uninstall
    return
  fi
  [[ $# -eq 0 ]] || die "Opsi tidak dikenal: $1"
  preflight
  questions
  TMP=$(mktemp -d)
  install_packages
  install_node
  install_clickhouse
  build_app
  write_config
  start_services
  setup_nginx
  setup_firewall
  summary
}

main "$@"
