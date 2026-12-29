// Dua proses terpisah. Keduanya membaca .env di folder ini.
const common = {
  cwd: __dirname,
  exec_mode: 'fork', // collector memegang satu socket UDP; jangan pakai mode cluster
  instances: 1,
  autorestart: true,
  exp_backoff_restart_delay: 500,
  kill_timeout: 15000, // beri waktu menulis sisa buffer sebelum dimatikan
  time: false,
};

module.exports = {
  apps: [
    { ...common, name: 'flow-collector', script: 'dist/collector/index.js', max_memory_restart: '1G' },
    { ...common, name: 'flow-web', script: 'dist/api/index.js', max_memory_restart: '512M' },
  ],
};
