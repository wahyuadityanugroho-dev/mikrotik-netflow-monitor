import { readFileSync } from 'node:fs';
import { hashLogin } from './api/access';

/** Mencetak nilai WEB_AUTH. Password dibaca dari stdin agar tidak tampil di daftar proses. */
const user = process.argv[2];
if (!user) {
  console.error("Pakai: printf '%s' 'password' | npm run -s login -- <user>");
  process.exit(1);
}
hashLogin(user, readFileSync(0, 'utf8').replace(/\r?\n$/, ''))
  .then((v) => console.log(v))
  .catch((e: Error) => { console.error(e.message); process.exit(1); });
