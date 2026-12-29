#!/usr/bin/env bash
# Installer interaktif NetFlow Monitor untuk Ubuntu 20.04, 22.04, dan 24.04.
# Aman dijalankan ulang: memperbarui aplikasi tanpa menghapus data.
#
#   sudo bash install.sh               pasang, perbarui, atau ubah pengaturan
#   sudo bash install.sh --uninstall   lepas aplikasi (data dan konfigurasi disimpan)
#
# Setiap jawaban bisa diisi lebih dulu lewat variabel lingkungan; tanpa terminal,
# pertanyaan yang tersisa memakai nilai bawaan:
#   APP_NAME        nama yang tampil di dashboard dan PWA
#   ACCESS          proxy   = dibuka lewat aaPanel/proxy di server lain
#                   aapanel = aaPanel terpasang di server ini
#                   direct  = server ini memakai Nginx + HTTPS sendiri
#   PROXY_IPS       (proxy) IP yang boleh terhubung ke port dashboard
#   DOMAIN          domain dashboard
#   LETSENCRYPT     (direct) y = minta sertifikat Let's Encrypt, setuju ketentuannya
#   WEB_PORT        port dashboard (3055)
#   LOGIN_USER, LOGIN_PASSWORD
#   ROUTER_IPS      IP MikroTik pengirim NetFlow, dipisah koma
#   UDP_PORT        port NetFlow (2055)
#   LOCAL_NETWORKS  prefix publik milik jaringan Anda, dipisah koma
#   DB              clickhouse atau sqlite
#   RETENTION_DAYS  lama penyimpanan data mentah (7)
#   REF             branch atau tag yang dipasang (main)
#   GITHUB_TOKEN    token baca, hanya bila repositori private
set -Eeuo pipefail
export LC_ALL=C.UTF-8

REPO=wahyuadityanugroho-dev/mikrotik-netflow-monitor
REF=${REF:-main}
BASE=/opt/netflow
CONF=/etc/netflow
ENV_FILE=$CONF/netflow.env
STATE=$CONF/installer.conf
DATA=/var/lib/netflow
LOGIN_FILE=/root/netflow-login.txt
SITE=/etc/nginx/sites-available/netflow
ACME_ROOT=/var/www/netflow-acme
NODE_CHANNEL=latest-v24.x
PRIVATE_NETS=10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,100.64.0.0/10,fc00::/7
ANSWERS=(APP_NAME ACCESS DOMAIN PROXY_IPS LETSENCRYPT WEB_PORT LOGIN_USER ROUTER_IPS UDP_PORT LOCAL_NETWORKS DB RETENTION_DAYS)
WARNINGS=()
TRUSTED=0
SERVER_IP=
TMP=
KEEP=0

say()  { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
note() { printf '    %s\n' "$*"; }
warn() { WARNINGS+=("$*"); printf '\033[1;33m    Perhatian: %s\033[0m\n' "$*"; }
die()  { printf '\n\033[1;31mGagal: %s\033[0m\n' "$*" >&2; exit 1; }
trap 'printf "\n\033[1;31mGagal pada baris %s: %s\033[0m\nPerbaiki penyebabnya, lalu jalankan perintah yang sama lagi.\n" "$LINENO" "$BASH_COMMAND" >&2' ERR
trap '[[ -z $TMP ]] || rm -rf "$TMP"' EXIT

apt_get() {
  local log=$TMP/apt.log
  if ! DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a apt-get -q -o DPkg::Lock::Timeout=300 \
    -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold "$@" >"$log" 2>&1 </dev/null; then
    printf '\n' >&2
    tail -n 25 "$log" >&2
    die "Perintah \"apt-get $*\" gagal. Penyebabnya ada pada baris di atas."
  fi
}
cpu_has() { [[ $NODE_ARCH != x64 ]] || grep -qw "$1" /proc/cpuinfo; }
pkg_ok() { [[ $(dpkg-query -W -f '${Status}' "$1" 2>/dev/null || true) == "install ok installed" ]]; }
fetch() { curl -fsSL --retry 5 --retry-delay 2 --connect-timeout 20 "$@"; }
read_conf() { [[ ! -f $1 ]] || sed -n "s/^$2=//p" "$1" | tail -1; }
get_env() { read_conf "$ENV_FILE" "$1"; }
set_env() {
  if grep -q "^$1=" "$ENV_FILE"; then sed -i "s|^$1=.*|$1=$2|" "$ENV_FILE"; else echo "$1=$2" >>"$ENV_FILE"; fi
}

# ---------- Pertanyaan ----------
# Skrip bisa datang dari pipa (curl | bash), jadi jawaban dibaca langsung dari terminal.
has_tty() { { : </dev/tty; } 2>/dev/null; }
tty() { printf '%b' "$*" >/dev/tty; }

# prompt VARIABEL pertanyaan nilai-bawaan pemeriksa
# Pemeriksa menerima jawaban, mencetak alasan bila ditolak. "-" berarti dikosongkan.
prompt() {
  local var=$1 question=$2 default=$3 check=$4 value reason
  if [[ -n ${!var:-} ]]; then
    reason=$("$check" "${!var}") || die "$var tidak valid: $reason"
    return 0
  fi
  if ((KEEP)) || ! has_tty; then
    reason=$("$check" "$default") || die "$var tidak valid: $reason"
    printf -v "$var" %s "$default"
    return 0
  fi
  while :; do
    tty "\n\033[1m$question\033[0m\n"
    [[ -z $default ]] || tty "Enter = \033[36m$default\033[0m\n"
    tty "> "
    IFS= read -r value </dev/tty || die "Dibatalkan."
    value=$(sed 's/^[[:space:]]*//; s/[[:space:]]*$//' <<<"$value")
    [[ $check != ok_list* ]] || value=${value//[[:space:]]/}
    [[ -n $value ]] || value=$default
    [[ $value != - ]] || value=
    if reason=$("$check" "$value"); then break; fi
    tty "\033[1;33m$reason\033[0m\n"
  done
  printf -v "$var" %s "$value"
}

ok_any()  { :; }
ok_name() { [[ $1 =~ ^[A-Za-z0-9][A-Za-z0-9\ ._\(\)-]{0,39}$ ]] || { echo "Pakai 1-40 huruf, angka, spasi, titik, atau tanda hubung."; return 1; }; }
ok_user() { [[ $1 =~ ^[A-Za-z0-9_.@-]{1,32}$ ]] || { echo "Pakai huruf, angka, titik, garis, atau @ tanpa spasi."; return 1; }; }
ok_days() { [[ $1 =~ ^[0-9]{1,4}$ ]] && ((10#$1 >= 1 && 10#$1 <= 3650)) || { echo "Isi angka 1 sampai 3650."; return 1; }; }
ok_yes()  { [[ $1 =~ ^[yYtTnN]$ ]] || { echo "Jawab y atau t."; return 1; }; }
ok_db() {
  [[ $1 == clickhouse || $1 == sqlite ]] || { echo "Ketik clickhouse atau sqlite."; return 1; }
  [[ $1 == sqlite ]] || cpu_has sse4_2 || { echo "Prosesor server ini tidak mendukung ClickHouse (tanpa SSE4.2). Ketik sqlite."; return 1; }
}
ok_access() {
  case $1 in
    1 | 2 | proxy | aapanel) ;;
    3 | direct) [[ ! -d /www/server/panel ]] || { echo "Server ini memakai aaPanel; pilih 2 agar Nginx tidak bentrok."; return 1; } ;;
    *) echo "Ketik 1, 2, atau 3."; return 1 ;;
  esac
}
ok_domain() {
  [[ -z $1 || $1 =~ ^([A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z][A-Za-z0-9-]*$ ]] || { echo "Tulis domainnya saja, misalnya netflow.kantor.id, tanpa https://."; return 1; }
}
ok_port_number() { [[ $1 =~ ^[0-9]{1,5}$ ]] && ((10#$1 >= 1024 && 10#$1 <= 65535)) || { echo "Isi port 1024 sampai 65535."; return 1; }; }
ok_web_port() {
  ok_port_number "$1" || return 1
  if [[ -n $(ss -Hltn "sport = :$1") ]] && ! { systemctl is-active -q flow-web && [[ $1 == "$(get_env WEB_PORT)" ]]; }; then
    echo "Port TCP $1 sudah dipakai program lain. Pilih port lain."; return 1
  fi
}
ok_udp_port() {
  ok_port_number "$1" || return 1
  if [[ -n $(ss -Hlun "sport = :$1") ]] && ! { systemctl is-active -q flow-collector && [[ $1 == "$(get_env COLLECTOR_PORT)" ]]; }; then
    echo "Port UDP $1 sudah dipakai program lain. Pilih port lain."; return 1
  fi
}
ok_list() { # daftar IP/CIDR dipisah koma, boleh kosong
  local item o
  local -a items
  IFS=, read -ra items <<<"$1"
  for item in "${items[@]}"; do
    if [[ $item =~ ^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})(/([0-9]|[12][0-9]|3[0-2]))?$ ]]; then
      for o in "${BASH_REMATCH[@]:1:4}"; do ((10#$o <= 255)) || { echo "\"$item\" bukan IP yang valid."; return 1; }; done
    elif ! [[ $item =~ ^[0-9a-fA-F:]*:[0-9a-fA-F:]*(/([0-9]{1,2}|1[01][0-9]|12[0-8]))?$ ]]; then
      echo "\"$item\" bukan IP atau CIDR. Contoh: 192.168.88.1 atau 203.0.113.0/24, dipisah koma."; return 1
    fi
  done
}
ok_list_required() { [[ -n $1 ]] || { echo "Wajib diisi."; return 1; }; ok_list "$1"; }

ask_password() {
  [[ -z ${LOGIN_PASSWORD:-} ]] || { ((${#LOGIN_PASSWORD} >= 8)) || die "LOGIN_PASSWORD minimal 8 karakter."; return 0; }
  LOGIN_PASSWORD=
  ((KEEP)) || ! has_tty && return 0
  local again hint="Enter = dibuatkan otomatis"
  [[ -z $OLD_AUTH ]] || hint="Enter = tetap memakai password lama"
  while :; do
    tty "\n\033[1mPassword dashboard, minimal 8 karakter (tidak tampil saat diketik):\033[0m\n$hint\n> "
    IFS= read -rs LOGIN_PASSWORD </dev/tty || die "Dibatalkan."
    tty "\n"
    [[ -n $LOGIN_PASSWORD ]] || return 0
    if ((${#LOGIN_PASSWORD} < 8)); then tty "\033[1;33mMinimal 8 karakter.\033[0m\n"; continue; fi
    tty "Ulangi password:\n> "
    IFS= read -rs again </dev/tty || die "Dibatalkan."
    tty "\n"
    [[ $again != "$LOGIN_PASSWORD" ]] || return 0
    tty "\033[1;33mKedua password tidak sama.\033[0m\n"
  done
}

confirm() { # pertanyaan, bawaan (y/t)
  local a=
  has_tty || { [[ $2 == y ]]; return; }
  tty "\n\033[1m$1\033[0m [$([[ $2 == y ]] && echo Y/t || echo y/T)] "
  IFS= read -r a </dev/tty || die "Dibatalkan."
  [[ ${a:-$2} =~ ^[yY] ]]
}

route_ip() { ip -4 route get "${1%%/*}" 2>/dev/null | grep -oP 'src \K\S+' || hostname -I | awk '{print $1}'; }

load_defaults() {
  local gw nets
  gw=$(ip -4 route show default 2>/dev/null | awk '{print $3; exit}')
  nets=$(get_env LOCAL_NETWORKS)
  D_APP_NAME=$(get_env APP_NAME);              D_APP_NAME=${D_APP_NAME:-NetFlow Monitor}
  D_ACCESS=$(read_conf "$STATE" ACCESS)
  [[ -n $D_ACCESS ]] || { [[ -d /www/server/panel ]] && D_ACCESS=aapanel || D_ACCESS=proxy; }
  D_DOMAIN=$(read_conf "$STATE" DOMAIN)
  D_LETSENCRYPT=$(read_conf "$STATE" LETSENCRYPT); D_LETSENCRYPT=${D_LETSENCRYPT:-t}
  D_PROXY_IPS=$(get_env WEB_ALLOWED_IPS)
  D_WEB_PORT=$(get_env WEB_PORT);              D_WEB_PORT=${D_WEB_PORT:-3055}
  OLD_AUTH=$(get_env WEB_AUTH)
  D_LOGIN_USER=${OLD_AUTH%%:*};                D_LOGIN_USER=${D_LOGIN_USER:-noc}
  D_UDP_PORT=$(get_env COLLECTOR_PORT);        D_UDP_PORT=${D_UDP_PORT:-2055}
  D_RETENTION_DAYS=$(get_env RAW_RETENTION_DAYS); D_RETENTION_DAYS=${D_RETENTION_DAYS:-7}
  D_DB=$(get_env DB_DRIVER);                   D_DB=${D_DB:-$RECOMMENDED_DB}
  D_LOCAL_NETWORKS=
  [[ $nets != "$PRIVATE_NETS",* ]] || D_LOCAL_NETWORKS=${nets#"$PRIVATE_NETS",}
  if [[ -f $ENV_FILE ]]; then D_ROUTER_IPS=$(get_env ALLOWED_EXPORTERS); else D_ROUTER_IPS=$gw; fi
}

questions() {
  load_defaults
  local v
  if [[ -f $ENV_FILE ]]; then
    if ! has_tty || confirm "Pengaturan lama ditemukan. Pakai lagi tanpa bertanya ulang?" y; then KEEP=1; fi
  elif has_tty; then
    tty "\n\033[1;36mNetFlow Monitor: pemasangan di $(hostname) ($(route_ip 1.1.1.1))\033[0m\nTekan Enter untuk memakai nilai yang disarankan. Ketik - untuk mengosongkan.\nBelum ada yang diubah sampai Anda menyetujui ringkasan di akhir.\n"
  fi
  case $D_ACCESS in proxy) D_ACCESS=1 ;; aapanel) D_ACCESS=2 ;; direct) D_ACCESS=3 ;; esac
  while :; do
    prompt APP_NAME "1. Nama aplikasi yang tampil di dashboard:" "$D_APP_NAME" ok_name
    prompt ACCESS "2. Bagaimana dashboard akan dibuka?\033[0m\n  1  Lewat aaPanel atau proxy di server LAIN\n  2  Lewat aaPanel di server INI\n  3  Langsung ke server ini, dengan Nginx dan HTTPS sendiri\033[1m" "$D_ACCESS" ok_access
    case $ACCESS in 1) ACCESS=proxy ;; 2) ACCESS=aapanel ;; 3) ACCESS=direct ;; esac
    prompt DOMAIN "3. Domain dashboard, misalnya netflow.kantor.id (boleh kosong bila belum ada):" "$D_DOMAIN" ok_domain
    case $ACCESS in
      proxy) prompt PROXY_IPS "4. IP server aaPanel/proxy seperti yang terlihat dari server ini. Tambahkan juga IP monitor NOC bila ingin membuka langsung, dipisah koma. IP lain ditolak:" "$D_PROXY_IPS" ok_list_required; LETSENCRYPT=t ;;
      aapanel) PROXY_IPS=; LETSENCRYPT=t ;;
      direct)
        PROXY_IPS=
        if [[ -n $DOMAIN ]]; then
          prompt LETSENCRYPT "4. Minta sertifikat Let's Encrypt untuk $DOMAIN? Hanya bisa bila domain ini dapat dibuka dari internet lewat port 80. Dengan menjawab y Anda menyetujui ketentuan layanan Let's Encrypt. (y/t)" "$D_LETSENCRYPT" ok_yes
        else LETSENCRYPT=t; fi ;;
    esac
    prompt WEB_PORT "5. Port dashboard di server ini:" "$D_WEB_PORT" ok_web_port
    prompt LOGIN_USER "6. Username untuk login dashboard:" "$D_LOGIN_USER" ok_user
    ask_password
    prompt ROUTER_IPS "7. IP MikroTik yang mengirim NetFlow, dipisah koma. Paket dari IP lain ditolak:" "$D_ROUTER_IPS" ok_list
    prompt UDP_PORT "8. Port UDP penerima NetFlow:" "$D_UDP_PORT" ok_udp_port
    prompt LOCAL_NETWORKS "9. Prefix IP PUBLIK milik jaringan Anda, misalnya 203.0.113.0/24. IP private (10.x, 172.16.x, 192.168.x) sudah termasuk. Kosongkan bila tidak punya:" "$D_LOCAL_NETWORKS" ok_list
    prompt DB "10. Database: clickhouse (disarankan, RAM minimal 2 GB) atau sqlite (ringan, trafik kecil). RAM server ini $RAM_MB MB:" "$D_DB" ok_db
    prompt RETENTION_DAYS "11. Simpan data flow mentah berapa hari? Ringkasan grafik disimpan 90 hari:" "$D_RETENTION_DAYS" ok_days
    WEB_PORT=$((10#$WEB_PORT)); UDP_PORT=$((10#$UDP_PORT)); RETENTION_DAYS=$((10#$RETENTION_DAYS))

    if ((KEEP)) || ! has_tty; then break; fi
    review
    if confirm "Semua sudah benar? Mulai memasang?" y; then break; fi
    confirm "Ulangi pertanyaan? (t = batalkan pemasangan)" y || die "Dibatalkan. Tidak ada yang diubah."
    for v in "${ANSWERS[@]}"; do printf -v "D_$v" %s "${!v}"; printf -v "$v" ''; done
    case $D_ACCESS in proxy) D_ACCESS=1 ;; aapanel) D_ACCESS=2 ;; direct) D_ACCESS=3 ;; esac
    LOGIN_PASSWORD=
  done
  check_access
}

review() {
  local access router status
  case $ACCESS in
    proxy) access="lewat proxy dari $PROXY_IPS" ;;
    aapanel) access="lewat aaPanel di server ini" ;;
    direct) access="langsung, Nginx + HTTPS $([[ $LETSENCRYPT == [yY] ]] && echo "Let's Encrypt" || echo "sertifikat sendiri")" ;;
  esac
  tty "\n\033[1;36mRingkasan\033[0m\n"
  tty "  Nama aplikasi    $APP_NAME\n  Akses            $access\n  Domain           ${DOMAIN:--}\n  Port dashboard   $WEB_PORT\n"
  tty "  Login            $LOGIN_USER, password $([[ -n $LOGIN_PASSWORD ]] && echo "sesuai isian" || { [[ -n $OLD_AUTH ]] && echo "tetap" || echo "dibuatkan otomatis"; })\n"
  tty "  MikroTik         ${ROUTER_IPS:-semua IP diterima (tidak disarankan)}\n"
  if command -v ping >/dev/null; then
    for router in ${ROUTER_IPS//,/ }; do
      [[ $router != */* ]] || continue
      ping -c1 -W1 "$router" >/dev/null 2>&1 && status="menjawab ping" || status="\033[1;33mtidak menjawab ping, pastikan IP-nya benar\033[0m"
      tty "                   $router $status\n"
    done
  fi
  tty "  Port NetFlow     $UDP_PORT/udp\n  Prefix publik    ${LOCAL_NETWORKS:--}\n  Database         $DB, data mentah $RETENTION_DAYS hari\n"
}

check_access() {
  [[ $ACCESS == direct ]] || return 0
  local port owner
  for port in 80 443; do
    owner=$(ss -Hltnp "sport = :$port" 2>/dev/null | grep -o 'users:(("[^"]*"' | cut -d'"' -f2 | sort -u | head -1 || true)
    [[ -z $owner || $owner == nginx ]] || die "Port $port dipakai oleh $owner. Hentikan layanan itu dulu, atau pilih akses lewat proxy."
  done
}

remove_site() {
  [[ -e $SITE || -L /etc/nginx/sites-enabled/netflow ]] || return 0
  rm -f /etc/nginx/sites-enabled/netflow "$SITE"
  if systemctl is-active -q nginx && nginx -t 2>/dev/null; then systemctl reload nginx; fi
}

uninstall() {
  say "Melepas NetFlow Monitor"
  systemctl disable --now flow-web flow-collector 2>/dev/null || true
  rm -f /etc/systemd/system/flow-{web,collector}.service /etc/sysctl.d/99-netflow.conf
  systemctl daemon-reload
  remove_site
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
  local free_mb
  free_mb=$(df -Pm /var | awk 'NR==2{print $4}')
  ((free_mb >= 4000)) || die "Ruang kosong di /var hanya ${free_mb} MB; dibutuhkan minimal 4 GB."

  RAM_MB=$(awk '/MemTotal/{print int($2/1024)}' /proc/meminfo)
  RECOMMENDED_DB=clickhouse
  if ((RAM_MB < 1800)) || ! cpu_has sse4_2; then RECOMMENDED_DB=sqlite; fi
}

install_packages() {
  say "Memasang paket dasar"
  # Paket ClickHouse yang gagal di tengah jalan menghambat semua perintah apt berikutnya.
  # `dpkg --remove` hanya melepas program; data dan konfigurasinya tetap ada.
  local pkg
  for pkg in clickhouse-server clickhouse-client; do
    case $(dpkg-query -W -f '${Status}' "$pkg" 2>/dev/null || true) in
      *half-configured | *half-installed | *unpacked)
        note "Membersihkan $pkg yang gagal terpasang sebelumnya."
        dpkg --remove --force-remove-reinstreq "$pkg" >/dev/null ;;
    esac
  done
  apt_get update
  apt_get install -y ca-certificates curl gnupg openssl xz-utils
  if [[ $ACCESS == direct ]]; then
    apt_get install -y nginx
    systemctl enable -q --now nginx
  fi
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
  # Penanda ini membuat pengamanan di bawah tetap dijalankan bila pemasangan sempat terputus.
  local marker=$CONF/.clickhouse-baru
  if ! pkg_ok clickhouse-server; then
    [[ -d /var/lib/clickhouse/metadata ]] || touch "$marker"
    # Sejak 26.6 paket resminya mewajibkan AVX2. Prosesor lama dan sebagian VM memakai LTS terakhir sebelum itu.
    if cpu_has avx2; then
      rm -f /etc/apt/preferences.d/netflow-clickhouse
    else
      printf 'Package: clickhouse-*\nPin: version 26.3.*\nPin-Priority: 1001\n' >/etc/apt/preferences.d/netflow-clickhouse
      warn "Prosesor server ini tanpa AVX2, jadi dipasang ClickHouse 26.3 LTS. Bila ini VM, mengubah tipe CPU menjadi \"host\" memungkinkan versi terbaru."
    fi
    fetch https://packages.clickhouse.com/rpm/lts/repodata/repomd.xml.key | gpg --batch --yes --dearmor -o /usr/share/keyrings/clickhouse-keyring.gpg
    echo "deb [signed-by=/usr/share/keyrings/clickhouse-keyring.gpg arch=$(dpkg --print-architecture)] https://packages.clickhouse.com/deb stable main" >/etc/apt/sources.list.d/clickhouse.list
    apt_get update
    apt_get install -y --allow-downgrades clickhouse-server clickhouse-client clickhouse-common-static
  fi
  [[ ! -f $marker ]] || fresh=1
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
  rm -f "$marker"
  for _ in {1..60}; do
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
APP_NAME=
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
LOCAL_NETWORKS=
SAMPLING_RATE=1
PLATFORMS_FILE=$CONF/platforms.json
ASN_DB_FILE=$DATA/GeoLite2-ASN.mmdb
WEB_HOST=127.0.0.1
WEB_PORT=3055
WEB_ALLOWED_IPS=
WEB_AUTH=
EOF
  fi
  set_env APP_NAME "$APP_NAME"
  set_env DB_DRIVER "$DB"
  [[ -z ${CH_PASS:-} ]] || set_env CLICKHOUSE_PASSWORD "$CH_PASS"
  set_env RAW_RETENTION_DAYS "$RETENTION_DAYS"
  set_env ALLOWED_EXPORTERS "$ROUTER_IPS"
  set_env COLLECTOR_PORT "$UDP_PORT"
  set_env LOCAL_NETWORKS "$PRIVATE_NETS${LOCAL_NETWORKS:+,$LOCAL_NETWORKS}"
  set_env WEB_PORT "$WEB_PORT"
  # Hanya mode proxy yang membuka port ke jaringan, dan hanya untuk IP yang didaftarkan.
  if [[ $ACCESS == proxy ]]; then set_env WEB_HOST 0.0.0.0; else set_env WEB_HOST 127.0.0.1; fi
  set_env WEB_ALLOWED_IPS "$PROXY_IPS"
  printf 'ACCESS=%s\nDOMAIN=%s\nLETSENCRYPT=%s\n' "$ACCESS" "$DOMAIN" "$LETSENCRYPT" >"$STATE"
  [[ -n $ROUTER_IPS ]] || warn "IP MikroTik belum diisi, jadi paket dari semua IP diterima."

  if [[ -n $LOGIN_PASSWORD || -z $OLD_AUTH || $LOGIN_USER != "${OLD_AUTH%%:*}" ]]; then
    local auth
    rm -f "$LOGIN_FILE"
    if [[ -z $LOGIN_PASSWORD ]]; then
      LOGIN_PASSWORD=$(openssl rand -hex 8)
      (umask 077; printf 'User: %s\nPassword: %s\n' "$LOGIN_USER" "$LOGIN_PASSWORD" >"$LOGIN_FILE")
    fi
    auth=$(printf %s "$LOGIN_PASSWORD" | "$BASE/node/bin/node" "$RELEASE/dist/login.js" "$LOGIN_USER") || die "Login tidak dapat dibuat."
    set_env WEB_AUTH "$auth"
  fi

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
  for _ in {1..45}; do
    if systemctl is-active -q flow-collector && systemctl is-active -q flow-web \
      && curl -fs -o /dev/null "http://127.0.0.1:$WEB_PORT/api/health" \
      && [[ -n $(ss -Hlun "sport = :$UDP_PORT") ]]; then return 0; fi
    sleep 1
  done
  return 1
}

site_config() { # sertifikat, kunci, nama server
  local proxy="proxy_pass http://127.0.0.1:$WEB_PORT;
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
}
EOF
}

reload_nginx() {
  ln -sfn "$SITE" /etc/nginx/sites-enabled/netflow
  nginx -t 2>"$TMP/nginx.log" || { cat "$TMP/nginx.log" >&2; die "Konfigurasi Nginx tidak valid."; }
  systemctl reload-or-restart nginx
}

setup_nginx() {
  if [[ $ACCESS != direct ]]; then remove_site; return 0; fi
  say "Menyiapkan HTTPS"
  install -d -m 755 "$ACME_ROOT"

  SERVER_IP=$(route_ip 1.1.1.1)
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
  local le=/etc/letsencrypt/live/$DOMAIN
  if [[ $LETSENCRYPT == [yY] && -n $DOMAIN && ! -s $le/fullchain.pem ]]; then
    site_config "$crt" "$key" "$names" >"$SITE"
    reload_nginx
    apt_get install -y certbot
    open_firewall_web
    certbot certonly --webroot -w "$ACME_ROOT" -d "$DOMAIN" -n --agree-tos --register-unsafely-without-email >"$TMP/certbot.log" 2>&1 \
      || { tail -15 "$TMP/certbot.log" >&2; warn "Sertifikat Let's Encrypt gagal dibuat. Pastikan $DOMAIN mengarah ke server ini dan port 80 terbuka, lalu jalankan installer lagi."; }
  fi
  if [[ $LETSENCRYPT == [yY] && -n $DOMAIN && -s $le/fullchain.pem ]]; then
    crt=$le/fullchain.pem; key=$le/privkey.pem; TRUSTED=1
    install -d /etc/letsencrypt/renewal-hooks/deploy
    printf '#!/bin/sh\nsystemctl reload nginx\n' >/etc/letsencrypt/renewal-hooks/deploy/netflow-nginx
    chmod 755 /etc/letsencrypt/renewal-hooks/deploy/netflow-nginx
  fi
  site_config "$crt" "$key" "$names" >"$SITE"
  reload_nginx
}

ufw_active() { command -v ufw >/dev/null && ufw status 2>/dev/null | grep -q '^Status: active'; }
open_firewall_web() {
  ufw_active || return 0
  local ip
  case $ACCESS in
    direct) ufw allow 80,443/tcp comment 'NetFlow dashboard' >/dev/null ;;
    proxy) for ip in ${PROXY_IPS//,/ }; do ufw allow from "$ip" to any port "$WEB_PORT" proto tcp comment 'NetFlow proxy' >/dev/null; done ;;
  esac
}
setup_firewall() {
  if ! ufw_active; then
    # Tidak diaktifkan otomatis: bisa memutus SSH atau layanan lain di server ini.
    note "UFW tidak aktif dan dibiarkan begitu. Aplikasi tetap menyaring IP router dan IP proxy sendiri."
    return 0
  fi
  say "Menambah aturan UFW"
  open_firewall_web
  local ip
  for ip in ${ROUTER_IPS//,/ }; do ufw allow from "$ip" to any port "$UDP_PORT" proto udp comment 'NetFlow router' >/dev/null; done
}

summary() {
  local collector_ip web_ip target url
  collector_ip=$(route_ip "${ROUTER_IPS%%,*}")
  web_ip=$(route_ip "${PROXY_IPS%%,*}")
  case $ACCESS in
    proxy) target="http://$web_ip:$WEB_PORT"; url="https://${DOMAIN:-domain-anda}" ;;
    aapanel) target="http://127.0.0.1:$WEB_PORT"; url="https://${DOMAIN:-domain-anda}" ;;
    direct) target=; url="https://${DOMAIN:-$SERVER_IP}" ;;
  esac
  say "Selesai. $APP_NAME sudah berjalan."
  printf '\n  Dashboard    %s\n  Layar NOC    %s/noc\n  User         %s\n' "$url" "$url" "$LOGIN_USER"
  if [[ -f $LOGIN_FILE ]]; then printf '  Password     %s (tersimpan di %s)\n' "$(sed -n 's/^Password: //p' "$LOGIN_FILE")" "$LOGIN_FILE"; else printf '  Password     yang Anda tentukan sendiri\n'; fi
  if [[ -n $target ]]; then
    cat <<EOF

  Di aaPanel:
    1. Website > Add site, isi domain ${DOMAIN:-dashboard}, PHP: Static.
    2. Buka situs itu > Reverse proxy > Add. Target URL: $target
       Sent domain: \$host. Biarkan cache mati.
    3. SSL > Let's Encrypt, lalu nyalakan Force HTTPS.
EOF
    [[ $ACCESS != proxy ]] || printf '    Uji dari server aaPanel (hasilnya harus {"ok":true}):\n      curl %s/api/health\n' "$target"
  fi
  cat <<EOF

  Di MikroTik (RouterOS v7):
    /ip traffic-flow set enabled=yes interfaces=all active-flow-timeout=1m inactive-flow-timeout=15s
    /ip traffic-flow target add dst-address=$collector_ip port=$UDP_PORT version=9

  Log          journalctl -u flow-collector -u flow-web -f
  Pengaturan   $ENV_FILE (atau jalankan installer ini lagi)
EOF
  if [[ $ACCESS == direct ]] && ((!TRUSTED)); then
    printf '\n  Browser akan memberi peringatan karena sertifikatnya dibuat sendiri. Agar PWA bisa dipasang,\n  percayai %s di komputer klien.\n' "$CONF/tls.crt"
  fi
  if ((${#WARNINGS[@]})); then
    printf '\n\033[1;33m  Perlu diperhatikan:\033[0m\n'
    printf '  - %s\n' "${WARNINGS[@]}"
  fi
  echo
}

# Memastikan flow benar-benar tiba, selagi pengguna masih di depan terminal.
check_flow() {
  has_tty && ((!KEEP)) && [[ -n $LOGIN_PASSWORD ]] || return 0
  confirm "Jalankan dua perintah MikroTik di atas. Periksa sekarang apakah flow sudah masuk?" y || return 0
  local out
  printf '    Menunggu flow, paling lama 90 detik'
  for _ in {1..30}; do
    out=$(printf 'user = "%s:%s"\n' "$LOGIN_USER" "$(sed 's/[\\"]/\\&/g' <<<"$LOGIN_PASSWORD")" | curl -sS -m 10 -K - -w '\nHTTP %{http_code}' "http://127.0.0.1:$WEB_PORT/api/exporters" 2>&1 || true)
    # Bedakan dashboard yang bermasalah dari router yang memang belum mengirim.
    if [[ $out != *$'\n'"HTTP 200" ]]; then
      printf '\n'
      note "Dashboard tidak bisa dibaca, jadi flow belum dapat diperiksa: $(tail -c 300 <<<"$out")"
      note "Lihat penyebabnya: journalctl -u flow-web -n 50"
      return 0
    fi
    if [[ $out == *'"status":"online"'* ]]; then
      printf '\n\033[1;32m    Flow diterima dari: %s\033[0m\n' "$(grep -o '"exporter":"[^"]*"' <<<"$out" | cut -d'"' -f4 | paste -sd' ')"
      return 0
    fi
    printf .; sleep 3
  done
  printf '\n'
  note "Belum ada flow. Jawaban terakhir dashboard: $(head -c 300 <<<"$out")"
  note "Periksa berurutan:"
  note "1. Di MikroTik: /ip traffic-flow target print (dst-address dan port harus benar)"
  note "2. Di server ini: sudo tcpdump -ni any udp port $UDP_PORT -c 5"
  note "3. IP yang terlihat di tcpdump harus sama dengan IP MikroTik yang Anda isi: ${ROUTER_IPS:-semua}"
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
  check_flow
}

main "$@"
