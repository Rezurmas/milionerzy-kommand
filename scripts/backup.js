'use strict';
// Kopia bazy: VACUUM INTO do <DATA_DIR>/backups/app-RRRR-MM-DD-GGMM.db, usuwa kopie starsze niż KEEP_DAYS (domyślnie 14).
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const config = require('../server/config');

const keepDays = Number(process.env.KEEP_DAYS || 14);
const dir = path.join(config.dataDir, 'backups');
fs.mkdirSync(dir, { recursive: true });

const d = new Date();
const p = (n) => String(n).padStart(2, '0');
const name = `app-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}.db`;
const target = path.join(dir, name);

const db = new DatabaseSync(config.dbFile);
db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
db.close();
console.log('Kopia zapisana:', target);

const cutoff = Date.now() - keepDays * 86400000;
for (const f of fs.readdirSync(dir)) {
  const full = path.join(dir, f);
  if (/^app-.*\.db$/.test(f) && fs.statSync(full).mtimeMs < cutoff) {
    fs.unlinkSync(full);
    console.log('Usunięto starą kopię:', f);
  }
}
