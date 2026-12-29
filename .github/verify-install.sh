#!/usr/bin/env bash
# Dijalankan di dalam container uji: kirim flow tiruan, lalu baca lewat HTTPS + password.
set -euo pipefail
export PATH=/opt/netflow/node/bin:$PATH
pass=$(sed -n 's/^Password: //p' /root/netflow-login.txt)
web() { curl -fsk -u "noc:$pass" "https://127.0.0.1$1" -H "Host: $(hostname -I | awk '{print $1}')"; }

systemctl is-enabled flow-collector flow-web
(cd /opt/netflow/current && node dist/mock/index.js --rate 2000 --duration 10 --version mix) | tee /tmp/mock.log
sent=$(sed -n 's/^Selesai: \([0-9]*\) .*/\1/p' /tmp/mock.log)
sleep 13
stored=$(web '/api/flows?window=3600&limit=1' | node -pe 'JSON.parse(require("fs").readFileSync(0)).totals.flows')
echo "terkirim=$sent tersimpan=$stored"
[[ $sent -gt 0 && $sent == "$stored" ]]

web /api/exporters | node -e 'const [e]=JSON.parse(require("fs").readFileSync(0));console.log(e);if(e.status!=="online"||e.flows!=='"$sent"'||e.parse_errors)process.exit(1)'
web '/api/overview?range=15m' >/dev/null
web /noc | grep -q '<div id="root">'
timeout 8 curl -skN -u "noc:$pass" https://127.0.0.1/api/live | grep -m1 '^data:'

code() { curl -sk -o /dev/null -w '%{http_code}' "$@"; }
[[ $(code https://127.0.0.1/) == 401 ]]
[[ $(code https://127.0.0.1/manifest.webmanifest) == 200 ]]
[[ $(code https://127.0.0.1/icons/icon-192.png) == 200 ]]
[[ $(code http://127.0.0.1/ -H "Host: $(hostname -I | awk '{print $1}')") == 301 ]]
# Database dan API tidak boleh terbuka ke jaringan.
ss -Hltn | awk '{print $4}' | grep -E ':(3055|8123|9000)$' | { ! grep -vE '^(127\.0\.0\.1|\[::1\]):'; }
echo OK
