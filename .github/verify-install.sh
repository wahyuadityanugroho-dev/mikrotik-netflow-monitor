#!/usr/bin/env bash
# Dijalankan di dalam server uji: kirim flow tiruan, lalu pastikan semuanya tersimpan.
#   verify-install.sh <url> <user> <password>
set -euo pipefail
export PATH=/opt/netflow/node/bin:$PATH
url=$1 login="$2:$3"
web() { curl -fsk -u "$login" "$url$1"; }
total() { web "/api/flows?window=7200&limit=1&_=$RANDOM" | node -pe 'JSON.parse(require("fs").readFileSync(0)).totals.flows'; }
code() { curl -sk -o /dev/null -w '%{http_code}' "$@"; }

systemctl is-enabled flow-collector flow-web
while pgrep -f dist/mock/index.js >/dev/null; do sleep 1; done
sleep 4
before=$(total)
(cd /opt/netflow/current && COLLECTOR_PORT=$(sed -n 's/^COLLECTOR_PORT=//p' /etc/netflow/netflow.env) node dist/mock/index.js --rate 2000 --duration 10 --version mix) | tee /tmp/mock.log
sent=$(sed -n 's/^Selesai: \([0-9]*\) .*/\1/p' /tmp/mock.log)
sleep 13
stored=$(($(total) - before))
echo "terkirim=$sent tersimpan=$stored"
[[ $sent -gt 0 && $sent == "$stored" ]]

web /api/exporters | node -e 'const l=JSON.parse(require("fs").readFileSync(0));console.log(l);if(l[0].status!=="online"||l[0].parse_errors)process.exit(1)'
for r in 15m 1h 6h 24h 7d; do web "/api/overview?range=$r" >/dev/null; web "/api/platforms?range=$r" >/dev/null; done
web /noc | grep '<title>'
live=$(timeout 8 curl -skN -u "$login" "$url/api/live" || true)
grep -m1 '^data:' <<<"$live"
[[ $(code "$url/") == 401 ]]
[[ $(code -u "$2:salah-semua" "$url/api/exporters") == 401 ]]
[[ $(code "$url/api/health") == 200 && $(code "$url/manifest.webmanifest") == 200 && $(code "$url/icons/icon-192.png") == 200 ]]
echo OK
